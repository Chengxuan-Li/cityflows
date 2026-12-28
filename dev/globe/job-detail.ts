// Prototype (not for main): the job that makes the near detail of a tile already drawn, and sends
// each layer of it as soon as it is there.
import { assembleBuildings, neighboursNeeded, type TileBuildings } from './assemble';
import { checkpoint } from './cancel';
import { detailParts, type DetailLayer, type DetailPart, type DetailStats } from './detail';
import { tileFrame, type TileId } from './overture';
import { sheetsAt, type Sheets } from './sheets';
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
  /** Waiting for the tiles and the heights, and decoding them. */
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
};

/** The job looks whether it is still wanted (`checkpoint`) after each part, and between two stages
 * once this long has passed since it last did, milliseconds: the app's generators pause more often
 * than that is worth. */
const LOOK_MS = 25;

/** Makes a tile's near detail and posts it. */
export async function detail(job: DetailJob) {
  const start = performance.now();
  const { tile } = job;
  const frame = tileFrame(tile);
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
        (): TileBuildings => ({ buildings: [], parts: [] }),
      ),
    ),
  );
  const decodeMs = decodedMs() - decodedBefore;
  const fetchMs = performance.now() - start - decodeMs;
  await checkpoint(job.id);
  const assembling = performance.now();
  const assembled = assembleBuildings(frame, own, neighbours, sheetsAt(job.sheets, 'N'));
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
  // Here the parts can be stored in the browser, as one value, before the page hears that the tile
  // is complete. They are gone from this thread by now: what is stored must be kept before `post`.
  const stats: DetailTimes = { ...step.value, fetchMs, decodeMs, assembleMs };
  post({ type: 'detail', id: job.id, tile, stats } satisfies DetailMessage);
}
