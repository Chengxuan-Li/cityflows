// Prototype (not for main): the job that makes a coarse tile (levels L2 to L5): a ground mesh, a
// painted picture for it and, at L2, boxes for the larger buildings. One message, in the shape of
// a tile's own view (tile-layer.ts, `TileResult`).
import { neighboursNeeded, type Pick as Picked, type TileBuildings } from './assemble';
import { transferOf } from './cache';
import { checkpoint } from './cancel';
import {
  PICTURE_PX,
  boxMesh,
  builtGround,
  closeSea,
  coarseErrorM,
  coarseGround,
  coarseHeights,
  coarseLevels,
  heldBoxes,
  townUses,
  linesFor,
  missingAt,
  pixelU,
  surfaceOf,
  type BuiltGround,
  type CoarseLevel,
} from './coarse';
import { land, paintGround, paintRoads } from './ground';
import type { Packed, TileStats } from './job-build';
import { lightGround, type Ground } from './layout';
import { stepsAt } from './levels';
import { paintingBytes, repaint } from './palette';
import { WORLD, tileFrame, tileKey, type TileFrame, type TileId } from './overture';
import { zoomOf } from './select';
import type { TilePatches } from './patches';
import { joinUses, usesOf, type Uses } from './rebuild';
import { paintKey, sheetsAt, type Sheets } from './sheets';
import { generatorsOf, mustHave, storeTile, storedTile, used, viewKey } from './stored';
import {
  decodedBytes,
  decodedMs,
  loadBuildings,
  loadCoarseBase,
  loadCoarseHeights,
  loadFootprints,
  loadLines,
  post,
} from './worker-data';

export interface CoarseJob {
  type: 'coarse';
  id: number;
  /** At the level's zoom (`zoomOf`). */
  tile: TileId;
  level: CoarseLevel;
  sheets: Sheets;
  /** Those of the zoom-14 tiles in it. */
  patches?: TilePatches;
  release: string;
  useCache: boolean;
  /** The zoom-14 tiles in it whose buildings the page has at hand, here or in the browser's store, and
   * those round it: the boxes are made of these and of nothing else, so that they do not depend on
   * which worker makes the tile. Only an `L2` tile has any. */
  children?: readonly TileId[];
  beside?: readonly TileId[];
}

export interface CoarseStats extends TileStats {
  level: CoarseLevel;
  /** A pixel of the picture, metres. */
  errorM: number;
  /** Bytes of the archive tiles decoded for this job, unpacked; 0 when the worker had them all. */
  decodedBytes: number;
  /** Base features and footprints drawn, and left out as too small or without a class. */
  kept: number;
  skipped: number;
  /** The zoom-14 tiles whose buildings were at hand: boxes stand in these alone. */
  children: TileId[];
}

export interface CoarseResult {
  type: 'coarse';
  id: number;
  tile: TileId;
  level: CoarseLevel;
  /** The boxes; absent where there are none. */
  buildings?: Packed;
  ground: Ground;
  bitmap: ImageBitmap;
  /** Its built-up ground, by its own facts alone; absent where it has none. */
  built?: BuiltGround;
  /** None: a box is not picked. */
  picks: Picked[];
  uses: Uses;
  stats: CoarseStats;
}

/** How strongly rail is drawn: at its least width a yard's tracks would be one dark patch. */
const RAIL_SHARE = 0.45;

/** A coarse tile without its boxes: its own facts alone make it, so that is what is stored. */
interface Own {
  /** The heights of its corners (`coarseHeights`), which the boxes stand on. */
  heights: Float32Array;
  ground: Ground;
  built?: BuiltGround;
  stats: OwnStats;
}
type OwnStats = Pick<
  CoarseStats,
  | 'decodedBytes'
  | 'kept'
  | 'skipped'
  | 'segments'
  | 'fetchMs'
  | 'decodeMs'
  | 'terrainMs'
  | 'assembleMs'
  | 'groundMs'
>;
interface Stored extends Own {
  picture: Blob;
}

const stopwatch = () => {
  let mark = performance.now();
  return () => {
    const now = performance.now(),
      took = now - mark;
    mark = now;
    return took;
  };
};

/** Makes a coarse tile but for its boxes, and its picture on a canvas. */
async function make(job: CoarseJob, frame: TileFrame, sheets: Sheets) {
  const { id, tile, level } = job;
  const lap = stopwatch(),
    before = { ms: decodedMs(), bytes: decodedBytes() };
  const [base, footprints, lines, heightAt] = await Promise.all([
    loadCoarseBase(id, tile, level),
    coarseLevels[level].footprints ? loadFootprints(id, tile) : { features: [], skipped: 0 },
    loadLines(id, tile, level),
    loadCoarseHeights(tile),
  ]);
  await checkpoint(id);
  const decodeMs = decodedMs() - before.ms,
    fetchMs = lap() - decodeMs;
  const heights = coarseHeights(tile, heightAt);
  const ground = lightGround(coarseGround(frame, heights));
  const terrainMs = lap();
  const built = builtGround(frame, footprints.features, base, sheets, paintKey(sheets, tile));
  const assembleMs = lap();
  await checkpoint(id);

  const canvas = new OffscreenCanvas(PICTURE_PX, PICTURE_PX);
  const ctx = canvas.getContext('2d')!;
  const span = WORLD / 2 ** tile.z;
  const painter = { ctx, k: 1 / pixelU(tile), x0: tile.x * span, y0: tile.y * span };
  // `paintGround` lays its open land over a zoom-14 tile's square only.
  ctx.fillStyle = land;
  ctx.fillRect(0, 0, PICTURE_PX, PICTURE_PX);
  paintGround(painter, frame, { ...base, water: closeSea(base.water) });
  const roads = linesFor(level, tile, lines.segments, lines.seen);
  const isRail = (line: (typeof roads)[number]) => line.props.subtype === 'rail';
  ctx.globalAlpha = RAIL_SHARE;
  paintRoads(painter, frame, roads.filter(isRail));
  ctx.globalAlpha = 1;
  paintRoads(
    painter,
    frame,
    roads.filter((line) => !isRail(line)),
  );
  const stats: OwnStats = {
    fetchMs,
    decodeMs,
    decodedBytes: decodedBytes() - before.bytes,
    kept: base.kept + footprints.features.length,
    skipped: base.skipped + footprints.skipped,
    assembleMs,
    terrainMs,
    groundMs: lap(),
    segments: roads.reduce((sum, road) => sum + road.geometry.length, 0),
  };
  const own: Own = { heights, ground, ...(built && { built }), stats };
  return { own, canvas };
}

/** The buildings of a coarse tile's children, and of the tiles round it that they reach into. One that
 * cannot be read is left out: a box more or less. */
async function loadChildren({ id, children = [], beside = [] }: CoarseJob) {
  const facts = new Map<string, TileBuildings>();
  const round = new Map(beside.map((tile) => [tileKey(tile), tile]));
  let next = [...children];
  while (next.length) {
    const came = await Promise.all(
      next.map(async (tile) => ({
        tile,
        own: await loadBuildings(id, tile).catch(() => undefined),
      })),
    );
    next = [];
    for (const { tile, own } of came) {
      if (!own) continue;
      facts.set(tileKey(tile), own);
      for (const [dx, dy] of neighboursNeeded(tile, own)) {
        const key = tileKey({ z: tile.z, x: tile.x + dx, y: tile.y + dy });
        const reached = round.get(key);
        round.delete(key);
        if (reached) next.push(reached);
      }
    }
  }
  return facts;
}

/** Makes a coarse tile and posts it, as one `coarse` message. The boxes are made each time, from the
 * zoom-14 tiles at hand; the rest is read from the browser's store if it is there. */
export async function coarse(job: CoarseJob) {
  const start = performance.now();
  const since = () => performance.now() - start;
  const { tile, level } = job;
  if (tile.z !== zoomOf(level)) throw new Error(`${level} is not made of zoom ${tile.z}`);
  const frame = tileFrame(tile);
  const sheets = sheetsAt(job.sheets, level),
    patches = job.patches?.patches ?? [],
    paint = paintKey(sheets, tile, patches);
  const key = job.useCache ? await viewKey(level, tile, job, PICTURE_PX) : undefined;
  /** Its built-up ground may be stored under other colours, or is to be painted by patches: so the
   * page paints a tile it holds. It would paint one that joins too, but looks at the boxes for how
   * that is painted. */
  const painted = ({ built }: Own) => {
    if (!built || built.town.painting.key === paint) return;
    repaint(built.town.painting, [], sheets, paint, patches);
    built.missing = missingAt(tile, sheets);
  };
  const hit =
    key &&
    (await storedTile(key, async (own: Stored) => {
      mustHave(own, 'heights', 'ground', 'stats');
      transferOf(own.ground);
      painted(own);
      return { own, bitmap: await createImageBitmap(own.picture) };
    }));
  const made = hit ? undefined : await make(job, frame, sheets);
  const kept = key && made ? structuredClone(made.own) : undefined;
  if (made) painted(made.own);
  const { heights, ground, built, stats: ownStats } = hit ? hit.own : made!.own;

  const facts = await loadChildren(job);
  await checkpoint(job.id);
  const lap = stopwatch();
  // The boxes alone read finer tiles: the ground is the tile's own.
  const { children, boxes, painting, uses } = stepsAt('building', level).includes('box')
    ? heldBoxes(frame, (child) => facts.get(tileKey(child)), sheets, paint, patches)
    : { children: [], boxes: [], uses: [] };
  const buildings: Packed | undefined = boxes.length
    ? { ...boxMesh(boxes, surfaceOf(frame, heights)), painting }
    : undefined;
  const buildMs = lap();
  const bitmap = hit ? hit.bitmap : await createImageBitmap(made!.canvas);

  const own = [
    ...(buildings ? Object.values(buildings.attributes).map((a) => a.array.buffer) : []),
    ...(buildings?.index ? [buildings.index.buffer] : []),
    ...(built ? [built.shares.buffer] : []),
  ] as ArrayBuffer[];
  const paintings = [buildings?.painting, built?.town.painting].filter(
    (painting) => painting !== undefined,
  );
  const stats: CoarseStats = {
    ...ownStats,
    level,
    errorM: coarseErrorM(frame),
    cache: hit ? 'hit' : 'miss',
    firstMs: since(),
    completeMs: since(),
    buildMs,
    children,
    buildings: boxes.length,
    parts: 0,
    joined: 0,
    osm: 0,
    other: 0,
    datasets: {},
    triangles: boxes.length * 10,
    // Its ground is counted with its picture (tile-layer.ts `bytesOf`).
    bytes:
      own.reduce((sum, buffer) => sum + buffer.byteLength, 0) +
      // The smaller copies of the shares.
      (built ? built.shares.byteLength / 3 : 0) +
      paintings.reduce((sum, painting) => sum + paintingBytes(painting), 0),
  };
  const result: CoarseResult = {
    type: 'coarse',
    id: job.id,
    tile,
    level,
    ...(buildings && { buildings }),
    ground,
    bitmap,
    ...(built && { built }),
    picks: [],
    uses: joinUses(
      usesOf(frame, [], { sheets, patches }, generatorsOf(level)),
      ...(built ? townUses(frame, built.town, sheets) : []),
      ...uses,
    ),
    stats,
  };
  post(result, transferOf(result));
  if (hit) await used(key!);
  else if (key && kept)
    await storeTile(key, tile, async (): Promise<Stored> => {
      const picture = await made!.canvas.convertToBlob({ type: 'image/png' });
      return { ...kept, picture };
    });
}
