// Prototype (not for main): the job that makes the near detail of a tile already drawn, and sends
// each layer of it as soon as it is there.
import { assembleBuildings, neighboursNeeded, type TileBuildings } from './assemble';
import { transferOf } from './cache';
import { checkpoint } from './cancel';
import { detailParts, type DetailLayer, type DetailPart, type DetailStats } from './detail';
import { tileFrame, type TileId } from './overture';
import type { TilePatches } from './patches';
import { sheetsAt, type Sheets } from './sheets';
import { mustHave, nearKeys, storeTile, storedTile, used } from './stored';
import {
  baseFor,
  decodedMs,
  heightAt,
  loadBase,
  loadBuildings,
  loadHeights,
  loadStreets,
  post,
} from './worker-data';

/** The near detail of a tile already drawn: streets, the graded ground, trees and the rest, by
 * the app's own generators (detail.ts). Answered with a `part` for each layer (of each quarter), and
 * a `detail` once all are sent. */
export interface DetailJob {
  type: 'detail';
  id: number;
  tile: TileId;
  sheets: Sheets;
  /** Those that touch the tile. */
  patches?: TilePatches;
  release: string;
  useCache: boolean;
  layers: DetailLayer[];
  cells: number;
  landCover: boolean;
  crowns: 'model' | 'kit';
  /** In quarters, in this order (`nearestFirst`); without it the tile is built at once. */
  quarters?: readonly number[];
}

/** A layer of the near detail, sent once it is made. What there is to know of it is `DetailPart`. */
export interface PartMessage extends Omit<DetailPart, 'transfer'> {
  type: 'part';
  id: number;
  tile: TileId;
  /** Milliseconds from the start of the job. */
  atMs: number;
}

/** The job is done: all its parts were sent before. A layer without one failed. */
export interface DetailMessage {
  type: 'detail';
  id: number;
  tile: TileId;
  stats: DetailTimes;
}

export type DetailTimes = DetailStats & {
  cache: 'hit' | 'miss';
  /** Waiting for the tiles and the heights (of a stored one: for the store), and decoding them. */
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
};

/** A part as the browser keeps it. `offset` tells the store where the layer's frame starts (cache.ts
 * `packTile`). */
interface KeptPart extends Pick<DetailPart, 'layer'> {
  offset: { x: number; y: number };
  rest: Omit<DetailPart, 'transfer' | 'layer'>;
}
/** What is stored of a near detail as one value: all of a tile, or of a quarter. */
interface Stored {
  parts: KeptPart[];
  stats: DetailTimes;
}

/** Copies a part, since its buffers leave this thread with it. */
const keptOf = ({ layer, ...rest }: Omit<DetailPart, 'transfer'>): KeptPart => {
  const { x, y, scale } = rest.place;
  return structuredClone({ layer, offset: { x: x / scale, y: y / scale }, rest });
};

/** Posts a near detail that is stored, all its parts at once. False if not all of it is. */
async function postStored(job: DetailJob, keys: readonly string[], start: number) {
  const { id, tile } = job;
  const units = await Promise.all(
    keys.map((key) =>
      storedTile(key, ({ parts, stats }: Stored) => {
        mustHave(stats, 'ok', 'errors');
        const messages = parts.map(({ layer, rest }) => {
          mustHave(layer, 'buffers', 'geometries', 'textures');
          mustHave(rest, 'name', 'place', 'block');
          const message: PartMessage = { type: 'part', id, tile, atMs: 0, ...rest, layer };
          return { message, transfer: transferOf(message) };
        });
        return { stats, messages };
      }),
    ),
  );
  if (!units.every((unit) => unit !== undefined)) return false;
  await checkpoint(id);
  const atMs = performance.now() - start;
  for (const unit of job.quarters ?? [0])
    for (const { message, transfer } of units[unit]!.messages) post({ ...message, atMs }, transfer);
  for (const key of keys) await used(key);
  const none = { stages: {}, totalMs: 0, decodeMs: 0, assembleMs: 0 };
  const stats: DetailTimes = { ...units[0]!.stats, ...none, cache: 'hit', fetchMs: atMs };
  post({ type: 'detail', id, tile, stats } satisfies DetailMessage);
  return true;
}

/** The job looks whether it is still wanted (`checkpoint`) after each part, and between two stages
 * once this long has passed since it last did, milliseconds: the app's generators pause more often
 * than that is worth. */
const LOOK_MS = 25;

/** Makes a tile's near detail and posts it. */
export async function detail(job: DetailJob) {
  const start = performance.now();
  const { tile } = job;
  const frame = tileFrame(tile);

  // The browser's store, first.
  const keys = job.useCache ? await nearKeys(tile, job, job) : undefined;
  if (keys && (await postStored(job, keys, start))) return;
  const kept: KeptPart[] = [];
  /** False once something of it could not be read: it is drawn, and not stored. */
  let whole = true;

  const parent = { z: 13, x: tile.x >> 1, y: tile.y >> 1 };
  const decodedBefore = decodedMs();
  const [own, base, streets] = await Promise.all([
    loadBuildings(job.id, tile),
    loadBase(job.id, parent),
    loadStreets(job.id, tile),
    loadHeights(tile),
  ]);
  const neighbours = await Promise.all(
    neighboursNeeded(tile, own).map(([dx, dy]) =>
      loadBuildings(job.id, { z: tile.z, x: tile.x + dx, y: tile.y + dy }).catch(
        (): TileBuildings => {
          whole = false;
          return { buildings: [], parts: [] };
        },
      ),
    ),
  );
  const decodeMs = decodedMs() - decodedBefore;
  const fetchMs = performance.now() - start - decodeMs;
  await checkpoint(job.id);
  const assembling = performance.now();
  const sheets = sheetsAt(job.sheets, 'N');
  const assembled = assembleBuildings(frame, own, neighbours, sheets, job.patches?.patches);
  const assembleMs = performance.now() - assembling;
  await checkpoint(job.id);
  const layers = baseFor(base, tile);
  const steps = detailParts(
    frame,
    {
      segments: streets.segments,
      connectors: streets.connectors,
      land: layers.land,
      landUse: layers.landUse,
      water: layers.water,
      infrastructure: layers.infrastructure,
      landCover: layers.landCover,
    },
    assembled.features,
    heightAt,
    {
      layers: job.layers,
      cells: job.cells,
      landCover: job.landCover,
      crowns: job.crowns,
      quarters: job.quarters,
    },
  );
  let looked = performance.now();
  let step = steps.next();
  for (; !step.done; step = steps.next()) {
    if (step.value) {
      const { transfer, ...part } = step.value;
      if (keys) kept.push(keptOf(part));
      const message = {
        type: 'part' as const,
        id: job.id,
        tile,
        atMs: performance.now() - start,
        ...part,
      };
      post(message satisfies PartMessage, [
        ...transfer,
        ...(part.density ? [part.density.data.buffer as ArrayBuffer] : []),
      ]);
    } else if (performance.now() - looked < LOOK_MS) continue;
    await checkpoint(job.id);
    looked = performance.now();
  }
  const stats: DetailTimes = { ...step.value, cache: 'miss', fetchMs, decodeMs, assembleMs };

  // Stored before the page hears that the tile is complete, and gives this worker its next job. One
  // that lacks a layer is not: it may come out whole the next time.
  if (keys && whole && stats.ok && !stats.errors.length)
    for (const [unit, key] of keys.entries())
      await storeTile(key, tile, (): Stored => {
        return { parts: kept.filter(({ rest }) => rest.block === unit), stats };
      });

  post({ type: 'detail', id: job.id, tile, stats } satisfies DetailMessage);
}
