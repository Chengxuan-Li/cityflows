/** `fetchTile` (../contract.ts): a tile's buildings as features, from Overture's published tiles,
 * or from OpenFreeMap's once Overture's cannot be read. No DOM: it runs in a page, in a worker and
 * in node. */
import { TILE_Z, frameOf, type BuildingSource, type FetchTile, type TileId } from '../contract';
import type { TileFeatures } from '../contract';
import { Countries, type Where } from './country';
import { Host, Kept, netDefaults, type NetOptions } from './net';
import { OpenFreeMapTiles } from './openfreemap';
import { OVERTURE_RELEASE, OvertureTiles, type LeftOut } from './overture';

export { OVERTURE_RELEASE } from './overture';
export type { LeftOut } from './overture';
export type { Where } from './country';

/** Where the session reads buildings from. */
export interface SourceState {
  source: BuildingSource;
  /** Empty until the first OpenFreeMap tile is asked for, when that is the source. */
  release: string;
  /** Why it is not Overture any more. */
  why?: string;
}
export interface TilesStats {
  requests: number;
  /** Over the link, as they came. */
  bytes: number;
  leftOut: LeftOut;
}
export interface Tiles {
  fetchTile: FetchTile;
  /** The source of the tiles fetched from now on. It changes once at most, to OpenFreeMap. */
  buildingSource: () => SourceState;
  /** Told when the source changes. The result ends that. */
  onSourceChange: (heard: (state: SourceState) => void) => () => void;
  /** The country a place lies in, by Overture's borders; empty where it is not known. */
  countryAt: (lon: number, lat: number, signal?: AbortSignal) => Promise<Where>;
  stats: () => TilesStats;
}

export interface TilesOptions extends Partial<NetOptions> {
  release?: string;
  /** Leave out the woods, which cost a request to OpenFreeMap for each tile (default: with them). */
  woods?: boolean;
}

/** Tiles kept as they were given. */
const KEPT = 32;
/** So many tiles one after the other that cannot be read end the use of Overture, though its
 * archive answers. */
const FAILURES = 3;

/** A session's reader. The page uses the one below; tests make their own. */
export function createTiles(options: TilesOptions = {}): Tiles {
  const net = { ...netDefaults, ...options },
    withWoods = options.woods ?? true;
  const overtureHost = new Host(net),
    freeHost = new Host(net);
  const overture = new OvertureTiles(overtureHost, options.release ?? OVERTURE_RELEASE),
    countries = new Countries(overtureHost, overture.release),
    free = new OpenFreeMapTiles(freeHost);
  const kept = new Kept<TileFeatures>(KEPT);
  const listeners = new Set<(state: SourceState) => void>();
  let failures = 0,
    fellBack: string | undefined;

  const buildingSource = (): SourceState =>
    fellBack === undefined
      ? { source: 'overture', release: overture.release }
      : { source: 'openfreemap', release: free.release, why: fellBack };

  /** The country of a tile is no reason to go without its buildings, nor are its woods. */
  const orElse = <T>(value: Promise<T>, other: T, signal: AbortSignal) =>
    value.catch(() => {
      signal.throwIfAborted();
      return other;
    });

  async function buildings(tile: TileId, signal: AbortSignal) {
    if (fellBack === undefined) {
      try {
        const features = await overture.read(tile, signal);
        failures = 0;
        return { features, source: 'overture', release: overture.release } as const;
      } catch (error) {
        signal.throwIfAborted();
        failures++;
        // One tile that fails while the archive is there is asked for again by who wants it.
        if (failures < FAILURES && (await overture.isThere())) throw error;
        let features;
        try {
          features = await free.read(tile, signal);
        } catch {
          // Neither can be read: it is this side's connection, and says nothing of Overture.
          signal.throwIfAborted();
          throw error;
        }
        if (fellBack === undefined) {
          fellBack = String((error as Error).message ?? error);
          const state = buildingSource();
          for (const heard of listeners) heard(state);
        }
        return { features, source: 'openfreemap', release: free.release } as const;
      }
    }
    const features = await free.read(tile, signal);
    return { features, source: 'openfreemap', release: free.release } as const;
  }

  async function load(tile: TileId, signal: AbortSignal): Promise<TileFeatures> {
    const frame = frameOf(tile);
    const [{ features, source, release }, where, woods] = await Promise.all([
      buildings(tile, signal),
      orElse<Where>(countries.at(frame.lon, frame.lat, signal), {}, signal),
      withWoods ? orElse(free.woods(tile, signal), [], signal) : [],
    ]);
    return { tile, frame, features: [...features, ...woods], ...where, source, release };
  }

  return {
    fetchTile: (z, x, y, signal) =>
      z === TILE_Z
        ? kept.get(`${x}/${y}`, (stop) => load({ z, x, y }, stop), signal)
        : Promise.reject(new Error(`tiles are of zoom ${TILE_Z}, not ${String(z)}`)),
    buildingSource,
    onSourceChange(heard) {
      listeners.add(heard);
      return () => void listeners.delete(heard);
    },
    countryAt: (lon, lat, signal) =>
      countries.at(lon, lat, signal).catch((error: unknown) => {
        if (signal?.aborted) throw error;
        return {};
      }),
    stats: () => ({
      requests: overtureHost.requests + freeHost.requests,
      bytes: overtureHost.bytes + freeHost.bytes,
      leftOut: { ...overture.leftOut },
    }),
  };
}

/** The session's own. */
export const { fetchTile, buildingSource, onSourceChange, countryAt, stats } = createTiles();
