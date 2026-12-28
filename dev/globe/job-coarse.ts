// Prototype (not for main): the job that makes a coarse tile (levels L2 to L5): a ground mesh, a
// painted picture for it and, at L2, boxes for the larger buildings. One message, in the shape of
// a tile's own view (tile-layer.ts, `TileResult`).
import type { Pick } from './assemble';
import { checkpoint } from './cancel';
import {
  PICTURE_PX,
  boxMesh,
  builtUp,
  closeSea,
  coarseErrorM,
  coarseGround,
  coarseHeights,
  coarseLevels,
  heldBoxes,
  leftOut,
  linesFor,
  pixelU,
  surfaceOf,
  shareInAlpha,
  townOf,
  type CoarseLevel,
} from './coarse';
import { land, paintGround, paintRoads, type groundMesh } from './ground';
import type { Packed, TileStats } from './job-build';
import { stepsAt } from './levels';
import { paintingBytes, type Town } from './palette';
import { WORLD, tileFrame, tileKey, type TileId } from './overture';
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
  /** Zoom-14 tiles along its outside that are at hand too, as are the footprints of the coarse tiles
   * they are in: they say what this one's footprints leave out where it has no children. */
  around?: readonly TileId[];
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
  ground: ReturnType<typeof groundMesh>;
  bitmap: ImageBitmap;
  /** Buildings that its built-up ground takes its look from; absent where it knows of none. */
  town?: Town;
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
  const around = job.around ?? [];
  const homes = new Map(
    around.map(({ x, y }) => {
      const home = { z: tile.z, x: x >> (14 - tile.z), y: y >> (14 - tile.z) };
      return [tileKey(home), home];
    }),
  );
  const none = { features: [], skipped: 0 };
  const [others] = await Promise.all([
    Promise.all([...homes.values()].map((home) => loadFootprints(job.id, home).catch(() => none))),
    ...[...(job.children ?? []), ...around].map((child) =>
      loadBuildings(job.id, child).catch(() => undefined),
    ),
  ]);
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
  const ground = coarseGround(frame, heights);
  const terrainMs = lap();

  const sheets = sheetsAt(job.sheets, level),
    key = paintKey(sheets, tile);
  const { children, boxes, painting } = stepsAt('building', level).includes('box')
    ? heldBoxes(frame, heldBuildings, sheets, key)
    : { children: [], boxes: [] };
  const footprintsOf = (list: readonly TileId[]) =>
    list.map((child) => ({ tile: child, footprints: heldBuildings(child)?.buildings ?? [] }));
  const held = footprintsOf(children);
  const missing = leftOut(
    [...held, ...footprintsOf(around)],
    [footprints, ...others].flatMap(({ features }) => features),
  );
  const town = townOf(frame, footprints.features, held, missing, sheets, key);
  const assembleMs = lap();
  await checkpoint(job.id);
  const buildings: Packed | undefined = boxes.length
    ? { ...boxMesh(boxes, surfaceOf(frame, heights)), painting }
    : undefined;
  const buildMs = lap();

  const canvas = new OffscreenCanvas(PICTURE_PX, PICTURE_PX);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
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
  const picture = ctx.getImageData(0, 0, PICTURE_PX, PICTURE_PX);
  shareInAlpha(picture.data, builtUp(tile, footprints.features, held, missing.each, base.water));
  ctx.putImageData(picture, 0, 0);
  // Its alpha is no transparency: the colours stay as they are.
  const bitmap = await createImageBitmap(canvas, { premultiplyAlpha: 'none' });
  const groundMs = lap();

  const buffers = [
    ...(buildings ? Object.values(buildings.attributes).map((a) => a.array.buffer) : []),
    ...(buildings?.index ? [buildings.index.buffer] : []),
    ground.positions.buffer,
    ground.normals.buffer,
    ground.uvs.buffer,
    ground.indices.buffer,
  ] as ArrayBuffer[];
  const paintings = [buildings?.painting, town?.painting].filter(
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
    bytes:
      buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0) +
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
    ...(town && { town }),
    picks: [],
    stats,
  };
  const texels = paintings.map((painting) => painting.texels.buffer as ArrayBuffer);
  post(result, [bitmap, ...buffers, ...texels]);
}
