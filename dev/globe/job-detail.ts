// Prototype (not for main): the job that makes the near detail of a tile already drawn, and sends
// each layer of it as soon as it is there.
import { assembleBuildings } from './assemble';
import { checkpoint } from './cancel';
import { detailParts, type DetailLayer, type DetailPart, type DetailStats } from './detail';
import { EXTENT, parentsOf, tileFrame, tileKey, tilesRound, type TileId } from './overture';
import { buildingsBeside, factsRound, regionOf, type Box } from './seams';
import { sheetsAt, type Sheets } from './sheets';
import {
  NetworkFailure,
  Refused,
  decodedMs,
  heightAt,
  loadBase,
  loadBuildings,
  loadHeights,
  loadStreets,
  post,
  request,
} from './worker-data';

/** The near detail of a tile already drawn: streets, the graded ground, trees and the rest, by
 * the app's own generators (detail.ts). Answered with a `part` for each layer (of each quarter), two
 * for the streets, and a `detail` once all are sent. */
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

/** A layer of the near detail, or one of the two parts of the streets, sent once it is made. What there is to know of it is `DetailPart`. */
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
/** Between two stages the page hears of the job once it has been silent this long, milliseconds: it
 * ends a worker after a minute without a word (tile-plan.ts `STUCK_MS`), so that this measures a
 * stage and not all that comes before the first part. */
const SILENT_MS = 5000;

/** The tiles a box of units lies on. */
const under = ([west, north, east, south]: Box, z: number): TileId[] => {
  const tiles: TileId[] = [];
  for (let y = Math.floor(north / EXTENT); y <= Math.floor(south / EXTENT); y++)
    for (let x = Math.floor(west / EXTENT); x <= Math.floor(east / EXTENT); x++)
      tiles.push({ z, x, y });
  return tiles;
};
/** Makes a tile's near detail and posts it. */
export async function detail(job: DetailJob) {
  const start = performance.now();
  const { tile } = job;
  const frame = tileFrame(tile);
  const decodedBefore = decodedMs();
  let heard = start;
  /** Asks once more for a tile the page has at hand: any word of a worker says that it lives. */
  const alive = () => {
    heard = performance.now();
    request(job.id, 'transportation', tile).catch(() => undefined);
  };
  // The tile and the eight beside it, for the margin it is imported with (seams.ts). All of them must
  // come: without the facts of its margin a tile would be another one than with them. Where an archive
  // has no tile the loader gives an empty one, which is an answer like any other.
  const tiles = tilesRound(tile);
  const all = <T>(list: readonly TileId[], load: (job: number, at: TileId) => Promise<T>) =>
    Promise.all(
      list.map(async (at) => {
        try {
          return { tile: at, ...(await load(job.id, at)) };
        } catch (cause) {
          // One that came and cannot be read is no better the next time.
          const Failure = cause instanceof Refused ? NetworkFailure : Error;
          throw new Failure(`facts of ${tileKey(at)}: ${String(cause)}`, { cause });
        }
      }),
    );
  const [buildings, bases, streets] = await Promise.all([
    all(tiles, loadBuildings),
    all(parentsOf(tiles), loadBase),
    all(tiles, loadStreets),
    loadHeights(tile),
  ]);
  await checkpoint(job.id);
  const joining = performance.now();
  const facts = factsRound(frame, streets, bases);
  const region = regionOf(frame, facts);
  const joinMs = performance.now() - joining;
  // The ground under all that is imported: where no height is loaded it would lie at the sea's level.
  await Promise.all(under(region.read, tile.z).map(loadHeights));
  const decodeMs = decodedMs() - decodedBefore;
  const fetchMs = performance.now() - start - decodeMs - joinMs;
  alive();
  await checkpoint(job.id);
  const assembling = performance.now();
  const sheets = sheetsAt(job.sheets, 'N');
  const assembled = assembleBuildings(frame, buildings[0]!, buildings.slice(1), sheets);
  const beside = buildingsBeside(frame, buildings, region, sheets);
  const assembleMs = joinMs + performance.now() - assembling;
  await checkpoint(job.id);
  const steps = detailParts(
    frame,
    facts,
    assembled.features,
    heightAt,
    {
      layers: job.layers,
      cells: job.cells,
      landCover: job.landCover,
      crowns: job.crowns,
      quarters: job.quarters,
    },
    beside,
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
      heard = performance.now();
    } else if (performance.now() - looked < LOOK_MS) continue;
    if (performance.now() - heard > SILENT_MS) alive();
    await checkpoint(job.id);
    looked = performance.now();
  }
  // Here the parts can be stored in the browser, as one value, before the page hears that the tile
  // is complete. They are gone from this thread by now: what is stored must be kept before `post`.
  const stats: DetailTimes = { ...step.value, fetchMs, decodeMs, assembleMs };
  post({ type: 'detail', id: job.id, tile, stats } satisfies DetailMessage);
}
