// Prototype (not for main): the job that makes a coarse tile (levels L2 to L5): a ground mesh, a
// painted picture for it and, at L2, boxes for the larger buildings. One message, in the shape of
// a tile's own view (tile-layer.ts, `TileResult`).
import { assembleBuildings, neighboursNeeded, type Pick } from './assemble';
import {
  PICTURE_PX,
  boxMesh,
  boxesOf,
  builtUp,
  closeSea,
  coarseErrorM,
  coarseGround,
  coarseHeights,
  coarseLevels,
  linesFor,
  pixelU,
  surfaceOf,
  tintPicture,
  type CoarseLevel,
} from './coarse';
import { land, paintGround, paintRoads, type groundMesh } from './ground';
import type { Packed, TileStats } from './job-build';
import { stepsAt } from './levels';
import { WORLD, tileFrame, type TileFrame, type TileId } from './overture';
import { zoomOf } from './select';
import { sheetsAt, type Sheets } from './sheets';
import {
  decodedBytes,
  decodedMs,
  heldBuildings,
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
  /** None: a box is not picked. */
  picks: Pick[];
  stats: CoarseStats;
}

/** How strongly rail is drawn: at its least width a yard's tracks would be one dark patch. */
const RAIL_SHARE = 0.45;

/** The larger buildings of the zoom-14 tiles below that this worker holds, in the coarse frame. */
function heldBoxes(frame: TileFrame, sheets: Sheets) {
  const { tile } = frame,
    across = 2 ** (14 - tile.z);
  const children: TileId[] = [],
    features: ReturnType<typeof assembleBuildings>['features'] = [];
  for (let dy = 0; dy < across; dy++)
    for (let dx = 0; dx < across; dx++) {
      const child = { z: 14, x: tile.x * across + dx, y: tile.y * across + dy };
      const own = heldBuildings(child);
      if (!own) continue;
      children.push(child);
      const neighbours = neighboursNeeded(child, own).flatMap(([x, y]) => {
        const found = heldBuildings({ z: 14, x: child.x + x, y: child.y + y });
        return found ? [found] : [];
      });
      // The frame's tile says which buildings are the child's; its metres are the coarse tile's.
      features.push(
        ...assembleBuildings({ ...frame, tile: child }, own, neighbours, sheets).features,
      );
    }
  return { children, boxes: boxesOf(features, coarseErrorM(frame)) };
}

/** Makes a coarse tile and posts it, as one `coarse` message. */
export async function coarse(job: CoarseJob) {
  const start = performance.now();
  const since = () => performance.now() - start;
  const { tile, level } = job;
  if (tile.z !== zoomOf(level)) throw new Error(`${level} is not made of zoom ${tile.z}`);
  const frame = tileFrame(tile);

  const before = { ms: decodedMs(), bytes: decodedBytes() };
  const [base, footprints, lines, heightAt] = await Promise.all([
    loadCoarseBase(tile, level),
    coarseLevels[level].footprints ? loadFootprints(tile) : { features: [], skipped: 0 },
    loadLines(tile, level),
    loadCoarseHeights(tile),
  ]);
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

  const { children, boxes } = stepsAt('building', level).includes('box')
    ? heldBoxes(frame, sheetsAt(job.sheets, level))
    : { children: [], boxes: [] };
  const assembleMs = lap();
  const buildings = boxes.length ? boxMesh(boxes, surfaceOf(frame, heights)) : undefined;
  const buildMs = lap();

  const canvas = new OffscreenCanvas(PICTURE_PX, PICTURE_PX);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const span = WORLD / 2 ** tile.z;
  const painter = { ctx, k: 1 / pixelU(tile), x0: tile.x * span, y0: tile.y * span };
  // `paintGround` lays its open land over a zoom-14 tile's square only.
  ctx.fillStyle = land;
  ctx.fillRect(0, 0, PICTURE_PX, PICTURE_PX);
  paintGround(painter, frame, { ...base, water: closeSea(base.water) });
  const picture = ctx.getImageData(0, 0, PICTURE_PX, PICTURE_PX);
  const urban = base.landCover.filter((feature) => feature.props.subtype === 'urban');
  tintPicture(picture.data, builtUp(tile, footprints.features, urban));
  ctx.putImageData(picture, 0, 0);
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
  const bitmap = canvas.transferToImageBitmap();
  const groundMs = lap();

  const buffers = [
    ...(buildings ? Object.values(buildings.attributes).map((a) => a.array.buffer) : []),
    ...(buildings?.index ? [buildings.index.buffer] : []),
    ground.positions.buffer,
    ground.normals.buffer,
    ground.uvs.buffer,
    ground.indices.buffer,
  ] as ArrayBuffer[];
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
    bytes: buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0),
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
    picks: [],
    stats,
  };
  post(result, [bitmap, ...buffers]);
}
