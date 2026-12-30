/** Which tiles a view needs: those its ground covers, nearest the middle first. Pure numbers. */
import { TILE_Z, frameOf, tileAt, type Camera, type TileId } from '../contract';

const SIDE = 2 ** TILE_Z;
const RAD = Math.PI / 180;
/** The map's vertical field of view (MapLibre's own). */
export const FOV_DEG = 36.87;
/** The furthest ground drawn from the middle of the view, metres: towards the horizon a tilted
 * view covers without end. Near the ground the first rows of houses hide what is behind them. */
export const furthestM = (eyeM: number) => Math.min(4500, 1500 + 6 * eyeM);
const EQUATOR_M = 2 * Math.PI * 6378137;

/** A point in tiles from the grid's corner: x east, y south. */
interface At {
  x: number;
  y: number;
}

/** Where the middle of the view is, in tiles. */
export function middleOf({ lon, lat }: Pick<Camera, 'lon' | 'lat'>): At {
  const s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * RAD);
  return {
    x: ((lon + 180) / 360) * SIDE,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * SIDE,
  };
}

/** Metres on the ground to a CSS pixel in the middle of the view. */
export const metresPerPixel = ({ lat, zoom }: Pick<Camera, 'lat' | 'zoom'>) =>
  (EQUATOR_M * Math.cos(lat * RAD)) / (512 * 2 ** zoom);

/** The ground in view: a convex outline, in tiles. It ends where `reachOf` says, in metres from
 * the middle for an eye so many metres high. */
export function footprint(camera: Camera, reachOf: (eyeM: number) => number = furthestM): At[] {
  const middle = middleOf(camera);
  const { sideM } = frameOf(tileAt(camera.lon, camera.lat));
  const perPixel = metresPerPixel(camera);
  const half = (FOV_DEG / 2) * RAD;
  const away = ((0.5 * camera.heightPx) / Math.tan(half)) * perPixel;
  const pitch = camera.pitchDeg * RAD;
  const high = away * Math.cos(pitch);
  const furthest = reachOf(high);
  const across = (Math.tan(half) * camera.widthPx) / camera.heightPx;
  const [sin, cos] = [Math.sin(camera.bearingDeg * RAD), Math.cos(camera.bearingDeg * RAD)];
  /** The ground an edge of the view meets, by its angle above the middle. */
  const edge = (angle: number, side: number): At => {
    const down = pitch + angle;
    const reach = high * Math.tan(Math.min(down, 89 * RAD)) - away * Math.sin(pitch);
    const ahead = Math.min(furthest, reach);
    // A ray to the ground this far ahead runs this far along the view's axis.
    const deep = (ahead + away * Math.sin(pitch)) * Math.sin(pitch) + high * Math.cos(pitch);
    const aside = side * Math.min(furthest, deep * across);
    return {
      x: middle.x + (sin * ahead + cos * aside) / sideM,
      y: middle.y + (-cos * ahead + sin * aside) / sideM,
    };
  };
  return [edge(-half, -1), edge(half, -1), edge(half, 1), edge(-half, 1)];
}

/** Whether a convex outline and the unit square at `x`, `y` meet, the square grown by `margin`. */
function meets(outline: At[], x: number, y: number, margin: number) {
  const [x0, y0, x1, y1] = [x - margin, y - margin, x + 1 + margin, y + 1 + margin];
  const corners = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  const axes = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    ...outline.map((a, i) => {
      const b = outline[(i + 1) % outline.length]!;
      return { x: a.y - b.y, y: b.x - a.x };
    }),
  ];
  return axes.every((axis) => {
    const on = (points: At[]) => points.map((p) => p.x * axis.x + p.y * axis.y);
    const [a, b] = [on(outline), on(corners)];
    return Math.max(...a) >= Math.min(...b) && Math.max(...b) >= Math.min(...a);
  });
}

/** The tiles a view needs, nearest the middle first; `margin` adds those so near its edge, in
 * tiles. None below the view's `minZoom`. */
export function tilesInView(camera: Camera, margin = 0): TileId[] {
  if (camera.zoom < camera.minZoom || !(camera.widthPx > 0) || !(camera.heightPx > 0)) return [];
  const outline = footprint(camera);
  const middle = middleOf(camera);
  const range = (of: (p: At) => number) => {
    const all = outline.map(of);
    return [Math.floor(Math.min(...all) - margin), Math.floor(Math.max(...all) + margin)] as const;
  };
  const [x0, x1] = range((p) => p.x);
  const [y0, y1] = range((p) => p.y);
  const found: { tile: TileId; far: number }[] = [];
  for (let y = Math.max(0, y0); y <= Math.min(SIDE - 1, y1); y++)
    for (let x = x0; x <= x1; x++) {
      if (!meets(outline, x, y, margin)) continue;
      const tile: TileId = { z: TILE_Z, x: ((x % SIDE) + SIDE) % SIDE, y };
      found.push({ tile, far: Math.hypot(x + 0.5 - middle.x, y + 0.5 - middle.y) });
    }
  // Equal distances keep the order of the rows: the sort is stable.
  return found.sort((a, b) => a.far - b.far).map(({ tile }) => tile);
}

/** Tells whether a tile is in a view or `margin` tiles from its edge, whatever the view's zoom. */
export function seesTile(camera: Camera, margin = 0) {
  const outline = footprint(camera);
  const middle = middleOf(camera);
  return ({ x, y }: TileId) =>
    meets(outline, x + Math.round((middle.x - x - 0.5) / SIDE) * SIDE, y, margin);
}

/** A tile of a zoom above `TILE_Z`'s: one of zoom 13 is four of ours. */
export interface CoarseId {
  z: number;
  x: number;
  y: number;
}
export const coarseKey = ({ z, x, y }: CoarseId) => `${z}/${x}/${y}`;

/** What is far off is drawn in blocks, so it may reach further than the buildings, metres. */
export const furthestBlocksM = (eyeM: number) => Math.min(9000, 1500 + 6 * eyeM);

/** The tiles of zoom `z` that a view shows, nearest the middle first. */
export function coarseInView(camera: Camera, z: number): CoarseId[] {
  const scale = 2 ** (TILE_Z - z);
  const side = SIDE / scale;
  const small = ({ x, y }: At): At => ({ x: x / scale, y: y / scale });
  const outline = footprint(camera, furthestBlocksM).map(small);
  const middle = small(middleOf(camera));
  const [xs, ys] = [outline.map((p) => p.x), outline.map((p) => p.y)];
  const found: { tile: CoarseId; far: number }[] = [];
  for (
    let y = Math.max(0, Math.floor(Math.min(...ys)));
    y <= Math.min(side - 1, Math.max(...ys));
    y++
  )
    for (let x = Math.floor(Math.min(...xs)); x <= Math.max(...xs); x++)
      if (meets(outline, x, y, 0))
        found.push({
          tile: { z, x: ((x % side) + side) % side, y },
          far: Math.hypot(x + 0.5 - middle.x, y + 0.5 - middle.y),
        });
  return found.sort((a, b) => a.far - b.far).map(({ tile }) => tile);
}

/** Metres on the ground from the middle of a view to the nearest point of a tile. */
export function distanceTo(tile: TileId, camera: Pick<Camera, 'lon' | 'lat'>) {
  const middle = middleOf(camera);
  // The short way round the world.
  const east = ((tile.x + 0.5 - middle.x + SIDE * 1.5) % SIDE) - SIDE / 2;
  const south = tile.y + 0.5 - middle.y;
  const past = (n: number) => Math.max(0, Math.abs(n) - 0.5);
  return Math.hypot(past(east), past(south)) * frameOf(tile).sideM;
}
