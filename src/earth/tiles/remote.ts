/** The page's side of the worker that reads tiles (../tiles.worker.ts): the same questions as
 * index.ts answers, asked across. */
import type { SourceState, TilesStats } from '.';
import type { FetchTile } from '../contract';
import type { CoarseId } from '../page/footprint';
import { unpack } from './packed';
import type { Asked, Question, ReadReply, ReadRequest } from './wire';

interface Waiting {
  resolve(value: never): void;
  reject(error: unknown): void;
}

export class Reader {
  private worker?: Worker;
  private last = 0;
  private readonly waiting = new Map<number, Waiting>();
  private readonly listeners = new Set<(state: SourceState) => void>();
  private counts: TilesStats = {
    requests: 0,
    bytes: 0,
    leftOut: { underground: 0, tooSmall: 0 },
  };

  constructor(private readonly newWorker: () => Worker) {}

  ask<Q extends Question>(
    ask: Q,
    give: Asked[Q]['give'],
    signal?: AbortSignal,
  ): Promise<Asked[Q]['get']> {
    const gone = () =>
      (signal!.reason as Error | undefined) ?? new DOMException('Aborted', 'AbortError');
    if (signal?.aborted) return Promise.reject(gone());
    const worker = (this.worker ??= this.start());
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      const stop = () => {
        this.waiting.delete(id);
        worker.postMessage({ id, ask: 'stop' } satisfies ReadRequest);
        reject(gone());
      };
      const ended = <T>(then: (value: T) => void) => {
        return (value: T) => {
          signal?.removeEventListener('abort', stop);
          then(value);
        };
      };
      signal?.addEventListener('abort', stop, { once: true });
      this.waiting.set(id, { resolve: ended(resolve), reject: ended(reject) });
      worker.postMessage({ id, ask, give } as ReadRequest);
    });
  }

  private start() {
    const worker = this.newWorker();
    worker.onmessage = ({ data }: MessageEvent<ReadReply>) => {
      if ('source' in data) {
        for (const heard of this.listeners) heard(data.source);
        return;
      }
      this.counts = data.stats;
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ('error' in data) waiting?.reject(new Error(data.error));
      else waiting?.resolve(data.value as never);
    };
    // Its script did not load, or it broke down: all who wait hear it, and the next question gets a
    // new one.
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      worker.terminate();
      this.worker = undefined;
      const all = [...this.waiting.values()];
      this.waiting.clear();
      for (const { reject } of all) reject(new Error(event.message || 'The tile reader failed'));
    };
    return worker;
  }

  readonly fetchTile: FetchTile = (z, x, y, signal) => this.ask('tile', { z, x, y }, signal);
  readonly fetchTileFirst: FetchTile = (z, x, y, signal) => this.ask('first', { z, x, y }, signal);
  /** A tile with one of its buildings alone, as it was read. */
  readonly fetchBuilding = async (tile: Asked['tile']['give'], ref: string) =>
    unpack(await this.ask('building', { tile, ref }));
  readonly fetchBlocks = (tile: CoarseId, signal?: AbortSignal) => this.ask('blocks', tile, signal);
  readonly fetchCover = (tile: CoarseId, signal?: AbortSignal) => this.ask('cover', tile, signal);
  readonly fetchTowns = (tile: CoarseId, signal?: AbortSignal) => this.ask('towns', tile, signal);
  readonly fetchElevation = (tile: CoarseId, signal?: AbortSignal) =>
    this.ask('elevation', tile, signal);
  readonly fetchFarLand = (at: Asked['farLand']['give']) => this.ask('farLand', at);
  readonly countryAt = (lon: number, lat: number, signal?: AbortSignal) =>
    this.ask('country', { lon, lat }, signal);
  /** Never rejects. */
  readonly warm = () => this.ask('warm', undefined).catch(() => {});
  readonly stats = () => this.counts;
  readonly onSourceChange = (heard: (state: SourceState) => void) => {
    this.listeners.add(heard);
    return () => void this.listeners.delete(heard);
  };
}

const newWorker = () =>
  new Worker(new URL('../tiles.worker.ts', import.meta.url), { type: 'module' });

/** The page's own: one for the buildings, and one for what a town is from afar, which else would wait
 * while a large tile is taken apart. */
export const { fetchBlocks, fetchCover, fetchTowns } = new Reader(newWorker);
export const { fetchTile, fetchTileFirst, fetchBuilding, countryAt, warm, stats, onSourceChange } =
  new Reader(newWorker);
/** For the heights of the ground, which are many numbers. It starts with the first question. */
export const { fetchElevation, fetchFarLand, stats: elevationStats } = new Reader(newWorker);
