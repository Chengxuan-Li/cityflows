// Prototype (not for main): the job that makes the near detail of a tile already drawn.
import { assembleBuildings, neighboursNeeded, type TileBuildings } from './assemble';
import { checkpoint } from './cancel';
import { buildDetail, type DetailLayer, type DetailStats } from './detail';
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
 * the app's own generators (detail.ts). */
export interface DetailJob {
  type: 'detail';
  id: number;
  tile: TileId;
  sheets: Sheets;
  layers: DetailLayer[];
  cells: number;
  landCover: boolean;
  crowns: 'model' | 'kit';
}

export type DetailTimes = DetailStats & {
  /** Waiting for the tiles and the heights, and decoding them. */
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
};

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
  // The last chance: what follows is one long stage.
  await checkpoint(job.id);
  const layers = baseFor(base, tile);
  const built = buildDetail(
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
    { layers: job.layers, cells: job.cells, landCover: job.landCover, crowns: job.crowns },
  );
  const stats: DetailTimes = { ...built.stats, fetchMs, decodeMs, assembleMs };
  post(
    {
      type: 'detail',
      id: job.id,
      tile,
      layer: built.layer,
      offset: built.offset,
      density: built.density,
      stats,
    },
    [...built.transfer, ...(built.density ? [built.density.data.buffer as ArrayBuffer] : [])],
  );
}
