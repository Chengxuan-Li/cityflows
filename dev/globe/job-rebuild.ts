// Prototype (not for main): the job that makes the buildings of a tile's own view anew after an edit
// that changes the shape of some of them, and nothing else of the tile: those alone, to be put in the
// place of what they were (replace.ts), or else all of them.
import { createTerrain } from '../../src/render3d/terrain';
import { assembleBuildings, neighboursNeeded, type Pick as Picked } from './assemble';
import { transferOf } from './cache';
import { checkpoint } from './cancel';
import { terrainGrid } from './ground';
import { buildingMesh, packedBytes, type Packed } from './job-build';
import { tileFrame, type TileId } from './overture';
import type { TileReport } from './patch-report';
import type { TilePatches } from './patches';
import { readAlike, readAs, usesOf, type Uses } from './rebuild';
import { replacementOf, roomsOf, type LayerTable, type Replacement, type Unfit } from './replace';
import { paintKey, sheetsAt, type Sheets } from './sheets';
import { generatorsOf } from './stored';
import { heightAt, loadBuildings, loadHeights, post } from './worker-data';

export interface RebuildJob {
  type: 'rebuild';
  id: number;
  tile: TileId;
  /** As the tile was built (`BuildJob`). */
  detail: 'near' | 'far';
  sheets: Sheets;
  patches?: TilePatches;
  /** The buildings whose shape is another now, by their places in the tile's list. */
  changed: number[];
  /** What the page has of the tile's buildings. */
  table?: LayerTable;
  /** What the tile was read as (`Uses.read`), and how many buildings it has. If it is read otherwise
   * now, as where a neighbour came that did not come then, the answer is an `UnlikeMessage`. */
  read: Uses['read'];
  count: number | undefined;
}

/** The facts are not those that the tile was built of, or not as many buildings: nothing was made, and
 * the tile is to be built whole. */
export interface UnlikeMessage {
  type: 'unlike';
  id: number;
  tile: TileId;
  why: 'read' | 'count';
}

/** The other answer, with either of `replacement` and `buildings`. */
export interface RebuiltMessage {
  type: 'rebuilt';
  id: number;
  tile: TileId;
  /** The buildings that are put in place. */
  replacement?: Replacement;
  /** All of them, where some do not fit or they are many. */
  buildings?: Packed;
  /** Why, then. */
  unfit?: Unfit;
  /** The colours they have (sheets.ts `paintKey`): the page may want others by now. */
  paint: string;
  /** What is known now of the buildings that were made, and their places in the tile's list. */
  picks: { at: number; pick: Picked }[];
  patches: TileReport;
  uses: Uses;
  /** Of all buildings, where all were made. */
  bytes?: number;
  triangles?: number;
  /** From the start of the job, milliseconds. */
  ms: number;
}

export async function rebuild(job: RebuildJob) {
  const start = performance.now();
  const { id, tile, detail } = job;
  const level = detail === 'near' ? 'L1' : 'L1-plain';
  const frame = tileFrame(tile),
    sheets = sheetsAt(job.sheets, level),
    { patches, hash } = job.patches ?? { patches: [], hash: '' };
  // Whatever of this cannot be read fails the job, and the page has the whole tile built.
  const [own] = await Promise.all([loadBuildings(id, tile), loadHeights(tile)]);
  const neighbours = await Promise.all(
    neighboursNeeded(tile, own).map(([dx, dy]) =>
      loadBuildings(id, { z: tile.z, x: tile.x + dx, y: tile.y + dy }),
    ),
  );
  await checkpoint(id);
  const assembled = assembleBuildings(frame, own, neighbours, sheets, patches);
  const grid = terrainGrid(frame, heightAt),
    read = readAs(assembled, grid);
  const isCount = assembled.picks.length === job.count;
  if (!isCount || !readAlike(read, job.read)) {
    const why = isCount ? 'read' : 'count';
    return post({ type: 'unlike', id, tile, why } satisfies UnlikeMessage);
  }
  const terrain = createTerrain(grid, []);
  const key = paintKey(sheets, tile, patches);
  const { changed, table } = job;
  const found = replacementOf(frame, assembled, terrain, detail, key, changed, table);
  const unfit = typeof found === 'string' ? found : undefined,
    replacement = typeof found === 'string' ? undefined : found;
  let all: Pick<RebuiltMessage, 'buildings' | 'unfit' | 'bytes' | 'triangles'> = {};
  if (!replacement) {
    await checkpoint(id);
    const { packed } = buildingMesh(frame, assembled, terrain, detail, key);
    all = {
      buildings: { ...packed, rooms: roomsOf(packed) },
      unfit,
      bytes: packedBytes(packed),
      triangles: ((packed.index as Uint32Array | undefined)?.length ?? 0) / 3,
    };
  }
  await checkpoint(id);
  const made = replacement?.buildings.map(({ at }) => at) ?? assembled.picks.map((_, at) => at);
  const message: RebuiltMessage = {
    type: 'rebuilt',
    id,
    tile,
    ...(replacement ? { replacement } : all),
    picks: made.map((at) => ({ at, pick: assembled.picks[at]! })),
    patches: { hash, ...assembled.patches },
    paint: key,
    uses: { ...usesOf(frame, assembled.picks, { sheets, patches }, generatorsOf(level)), read },
    ms: performance.now() - start,
  };
  post(message, transferOf([message.replacement, message.buildings]));
}
