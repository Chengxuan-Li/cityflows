// Prototype (not for main): the job that makes a coarse tile (levels L2 to L5): a ground mesh, a
// painted picture for it and, at L2, boxes for the larger buildings. One message, in the shape of
// a tile's own view (tile-layer.ts, `TileResult`).
import type { Pick } from './assemble';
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
  linesFor,
  pixelU,
  surfaceOf,
  type BuiltGround,
  type CoarseLevel,
} from './coarse';
import { land, paintGround, paintRoads } from './ground';
import type { Packed, TileStats } from './job-build';
import { lightGround, type Ground } from './layout';
import { stepsAt } from './levels';
import { paintingBytes } from './palette';
import { WORLD, tileFrame, type TileId } from './overture';
import { zoomOf } from './select';
import { paintKey, sheetsAt, type Sheets } from './sheets';
import {
  decodedBytes,
  decodedMs,
  heldBuildings,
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
  /** The zoom-14 tiles in it whose buildings the page has at hand: read before the boxes are made,
   * so that they do not depend on which worker makes the tile. Only an `L2` tile has any. */
  children?: readonly TileId[];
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
  /** The zoom-14 tiles whose buildings the worker held: boxes stand in these alone. */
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
  picks: Pick[];
  stats: CoarseStats;
}

/** How strongly rail is drawn: at its least width a yard's tracks would be one dark patch. */
const RAIL_SHARE = 0.45;

/** Makes a coarse tile and posts it, as one `coarse` message. */
export async function coarse(job: CoarseJob) {
  const start = performance.now();
  const since = () => performance.now() - start;
  const { tile, level } = job;
  if (tile.z !== zoomOf(level)) throw new Error(`${level} is not made of zoom ${tile.z}`);
  const frame = tileFrame(tile);

  const before = { ms: decodedMs(), bytes: decodedBytes() };
  const [base, footprints, lines, heightAt] = await Promise.all([
    loadCoarseBase(job.id, tile, level),
    coarseLevels[level].footprints ? loadFootprints(job.id, tile) : { features: [], skipped: 0 },
    loadLines(job.id, tile, level),
    loadCoarseHeights(tile),
  ]);
  // A box more or less: one that cannot be read is left out.
  await Promise.all(
    (job.children ?? []).map((child) => loadBuildings(job.id, child).catch(() => undefined)),
  );
  await checkpoint(job.id);
  const decodeMs = decodedMs() - before.ms,
    fetchMs = since() - decodeMs;

  let mark = performance.now();
  const lap = () => {
    const now = performance.now(),
      took = now - mark;
    mark = now;
    return took;
  };
  const heights = coarseHeights(tile, heightAt);
  const ground = lightGround(coarseGround(frame, heights));
  const terrainMs = lap();

  const sheets = sheetsAt(job.sheets, level),
    key = paintKey(sheets, tile);
  const { children, boxes, painting } = stepsAt('building', level).includes('box')
    ? heldBoxes(frame, heldBuildings, sheets, key)
    : { children: [], boxes: [] };
  // The boxes alone read finer tiles: the ground is the tile's own.
  const built = builtGround(frame, footprints.features, base, sheets, key);
  const assembleMs = lap();
  await checkpoint(job.id);
  const buildings: Packed | undefined = boxes.length
    ? { ...boxMesh(boxes, surfaceOf(frame, heights)), painting }
    : undefined;
  const buildMs = lap();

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
  const bitmap = await createImageBitmap(canvas);
  const groundMs = lap();

  const own = [
    ...(buildings ? Object.values(buildings.attributes).map((a) => a.array.buffer) : []),
    ...(buildings?.index ? [buildings.index.buffer] : []),
    ...(built ? [built.shares.buffer] : []),
  ] as ArrayBuffer[];
  const buffers = [
    ...own,
    ground.positions.buffer,
    ground.normals.buffer,
    ground.uvs.buffer,
    ground.indices.buffer,
  ] as ArrayBuffer[];
  const paintings = [buildings?.painting, built?.town.painting].filter(
    (painting) => painting !== undefined,
  );
  const stats: CoarseStats = {
    level,
    errorM: coarseErrorM(frame),
    cache: 'miss',
    firstMs: since(),
    completeMs: since(),
    fetchMs,
    decodeMs,
    decodedBytes: decodedBytes() - before.bytes,
    kept: base.kept + footprints.features.length,
    skipped: base.skipped + footprints.skipped,
    assembleMs,
    terrainMs,
    buildMs,
    groundMs,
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
    segments: roads.reduce((sum, road) => sum + road.geometry.length, 0),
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
    stats,
  };
  const texels = paintings.map((painting) => painting.texels.buffer as ArrayBuffer);
  post(result, [bitmap, ...buffers, ...texels]);
}
