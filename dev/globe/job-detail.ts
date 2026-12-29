// Prototype (not for main): the job that makes the near detail of a tile already drawn, and sends
// each layer of it as soon as it is there.
import { assembleBuildings } from './assemble';
import { transferOf } from './cache';
import { checkpoint } from './cancel';
import {
  coreFits,
  detailParts,
  lanesFit,
  type Core,
  type DetailLayer,
  type DetailPart,
  type DetailStats,
} from './detail';
import { kept, KeptCity, type Basis } from './kept';
import { EXTENT, parentsOf, tileFrame, tileKey, tilesRound, type TileId } from './overture';
import { nowhereIn } from './pack';
import type { TilePatches } from './patches';
import { nearUses, type NearEdit, type NearUses } from './near-rebuild';
import { buildingsBeside, factsRound, regionOf, type Box, type Region } from './seams';
import { sheetsAt, type Sheets } from './sheets';
import { sweep } from './sweep';
import { mustHave, nearKeys, skipped, storeTile, storedTile, used } from './stored';
import {
  NetworkFailure,
  decodedMs,
  forgetTiles,
  heightAt,
  isLate,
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
  /** Those that touch the tile or one beside it (patches.ts `PatchSet.round`). */
  patches?: TilePatches;
  release: string;
  useCache: boolean;
  layers: DetailLayer[];
  cells: number;
  landCover: boolean;
  crowns: 'model' | 'kit';
  /** After an edit: these layers and blocks alone (near-rebuild.ts), the rest being as it was. */
  only?: NearEdit;
  /** In quarters, in this order (`nearestFirst`); without it the tile is built at once. */
  quarters?: readonly number[];
  /** The city is kept in the worker for the next edit of the tile (kept.ts), and one that is kept is used.
   * The page asks for it; without it every job imports, as a baker's must. */
  keepsCity?: true;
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
  /** What the worker keeps of the tile for the next edit (kept.ts), and whether this one used that: one
   * from the store does not. Left out where it keeps nothing. */
  kept?: { bytes: number; used: boolean };
}

export type DetailTimes = DetailStats & {
  cache: 'hit' | 'miss';
  /** Waiting for the tiles and the heights (of a stored one: for the store), and decoding them. */
  fetchMs: number;
  decodeMs: number;
  assembleMs: number;
  uses: NearUses;
};

/** A part as the browser keeps it. `offset` tells the store where the layer's frame starts (cache.ts
 * `packTile`). */
export interface KeptPart extends Pick<DetailPart, 'layer'> {
  offset: { x: number; y: number };
  /** All else that is said of it; among that `rest`, which marks the second part of the streets. */
  about: Omit<DetailPart, 'transfer' | 'layer'>;
}
/** What is stored of a near detail as one value: all of a tile, or of a quarter. */
interface Stored {
  parts: KeptPart[];
  stats: DetailTimes;
}

/** Copies a part, since its buffers leave this thread with it. */
export const keptOf = ({ layer, ...about }: Omit<DetailPart, 'transfer'>): KeptPart => {
  const { x, y, scale } = about.place;
  return structuredClone({ layer, offset: { x: x / scale, y: y / scale }, about });
};

/** What the page hears of what is kept (`DetailMessage`). */
const keptNow = ({ bytes }: KeptCity, used: boolean) => bytes > 0 && { kept: { bytes, used } };

const wants = ({ layers, blocks }: NearEdit, { name, block }: PartMessage) =>
  layers.includes(name) && blocks.includes(block);

/** Posts a near detail that is stored, all its parts at once. False if not all of it is. */
async function postStored(
  job: DetailJob,
  keys: readonly string[],
  start: number,
  cities: KeptCity,
) {
  const { id, tile } = job;
  const units = await Promise.all(
    keys.map((key) =>
      storedTile(key, ({ parts, stats }: Stored) => {
        mustHave(stats, 'ok', 'errors', 'uses', 'lanes');
        const messages = parts.map(({ layer, about }) => {
          mustHave(layer, 'buffers', 'geometries', 'textures');
          mustHave(about, 'name', 'place', 'block');
          const message: PartMessage = { type: 'part', id, tile, atMs: 0, ...about, layer };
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
    for (const { message, transfer } of units[unit]!.messages)
      if (!job.only || wants(job.only, message)) post({ ...message, atMs }, transfer);
  for (const key of keys) await used(key);
  const none = { stages: {}, totalMs: 0, decodeMs: 0, assembleMs: 0 };
  const stats: DetailTimes = { ...units[0]!.stats, ...none, cache: 'hit', fetchMs: atMs };
  post({ type: 'detail', id, tile, stats, ...keptNow(cities, false) } satisfies DetailMessage);
  return true;
}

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

/** Reads what a near detail is made of. A function of its own, so that the decoded tiles are let go of
 * once what is needed of them is joined: the generators then have the room to themselves. With the
 * `known` ground of a city that is kept, only what is not in that: the buildings and the heights. */
async function factsOf(job: DetailJob, start: number, alive: () => void, known?: Region) {
  const { tile } = job;
  const frame = tileFrame(tile);
  const decodedBefore = decodedMs();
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
          const Failure = isLate(cause) ? NetworkFailure : Error;
          throw new Failure(`facts of ${tileKey(at)}: ${String(cause)}`, { cause });
        }
      }),
    );
  const [buildings, bases, streets] = await Promise.all([
    all(tiles, loadBuildings),
    known ? [] : all(parentsOf(tiles), loadBase),
    known ? [] : all(tiles, loadStreets),
    loadHeights(tile),
  ]);
  await checkpoint(job.id);
  const joining = performance.now();
  const facts = known ? undefined : factsRound(frame, streets, bases);
  const region = known ?? regionOf(frame, facts!);
  const joinMs = performance.now() - joining;
  // The ground under all that is imported: where no height is loaded it would lie at the sea's level.
  await Promise.all(under(region.read, tile.z).map(loadHeights));
  const decodeMs = decodedMs() - decodedBefore;
  const fetchMs = performance.now() - start - decodeMs - joinMs;
  alive();
  await checkpoint(job.id);
  const assembling = performance.now();
  const sheets = sheetsAt(job.sheets, 'N');
  const patches = job.patches?.patches ?? [];
  const assembled = assembleBuildings(frame, buildings[0]!, buildings.slice(1), sheets, patches);
  const beside = buildingsBeside(frame, buildings, region, sheets, patches);
  const uses = nearUses(frame, assembled, beside.picks, { sheets, patches }, !!job.quarters);
  const assembleMs = joinMs + performance.now() - assembling;
  await checkpoint(job.id);
  forgetTiles();
  const { features } = assembled;
  return { facts, region, features, beside, uses, fetchMs, decodeMs, assembleMs };
}

/** Makes a tile's near detail and posts it. */
export async function detail(job: DetailJob) {
  const start = performance.now();
  const { tile, only, release, landCover } = job;
  const frame = tileFrame(tile);
  // It is the near tile now, also if it is stored: what is kept of another is of no more use.
  const basis: Basis = { tile, release, landCover, quartered: !!job.quarters };
  const cities = job.keepsCity ? kept : new KeptCity(0);
  if (cities.claim(basis)) sweep();

  // The browser's store, first.
  const found = job.useCache ? await nearKeys(tile, job, job) : undefined;
  if (found && (await postStored(job, found, start, cities))) return;
  // It keeps whole near details: not some layers of one.
  const keys = only ? undefined : found;
  const toStore: KeptPart[] = [];

  let heard = start;
  /** Asks once more for a tile the page has at hand: any word of a worker says that it lives. */
  const alive = () => {
    heard = performance.now();
    request(job.id, 'transportation', tile).catch(() => undefined);
  };
  const sheets = sheetsAt(job.sheets, 'N');
  const quarters = job.quarters?.filter((quarter) => !only || only.blocks.includes(quarter));
  // The city that is kept, if an import would give the same.
  const blocks = quarters ?? [0];
  let known = cities.of(basis, blocks);
  // Before others are made in their place: some of these quarters may be there, of a build that was stopped.
  if (!known) cities.drop(blocks);
  const fits = (test: (core: Core) => boolean) => {
    if (!known || [...known.cores.values()].every(test)) return true;
    known = undefined;
    cities.drop(blocks);
    return false;
  };
  fits((core) => lanesFit(core, sheets));
  let read = await factsOf(job, start, alive, known?.region);
  if (!fits((core) => coreFits(frame, core, sheets, read.features, read.beside.features)))
    read = await factsOf(job, start, alive);
  // `took` has the record too (`uses`), beside the times.
  const { facts, region, features, beside, ...took } = read;
  // Not within it: until it has returned, its own variables hold the decoded tiles.
  sweep();
  const steps = detailParts(
    frame,
    facts,
    features,
    heightAt,
    {
      layers: only?.layers ?? job.layers,
      cells: job.cells,
      landCover: job.landCover,
      crowns: job.crowns,
      sheets,
      quarters,
    },
    beside.features,
    { kept: known?.cores, keep: (block, core) => cities.keep(basis, region, block, core) },
  );
  let looked = performance.now();
  let step = steps.next();
  for (; !step.done; step = steps.next()) {
    if (step.value) {
      const { transfer, ...part } = step.value;
      // The page has it, and no edit changes it: it comes with a block's first part, whichever that is.
      if (only) delete part.density;
      if (import.meta.env.DEV)
        for (const what of nowhereIn(part.layer))
          console.error(`near detail ${tileKey(tile)} is nowhere in ${what}`);
      if (keys) toStore.push(keptOf(part));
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
  const stats: DetailTimes = { ...step.value, cache: 'miss', ...took };

  // Stored before the page hears that the tile is complete, and gives this worker its next job. One
  // that lacks a layer is not, since it may come out whole the next time, unless the importer stops on
  // the facts themselves.
  const whole = stats.ok && stats.errors.length === (stats.lasting ?? 0);
  if (keys && !whole) skipped();
  if (keys && whole)
    for (const [unit, key] of keys.entries())
      await storeTile(key, tile, (): Stored => {
        return { parts: toStore.filter(({ about }) => about.block === unit), stats };
      });

  const holds = keptNow(cities, known !== undefined);
  post({ type: 'detail', id: job.id, tile, stats, ...holds } satisfies DetailMessage);
}
