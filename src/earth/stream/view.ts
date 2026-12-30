/** Which zoom-14 tiles a camera sees, and how far each is from the eye. Pure: a camera in, a list
 * out, nearest first. The ground is taken as flat and the map's own projection is followed
 * (MapLibre: a vertical field of view of about 36.87 degrees, 512 px tiles), so what is listed is
 * what the map draws, give or take the last row at the horizon. */
import { TILE_Z, frameOf, tileAt, tileKey, type Camera, type TileId } from '../contract';

export interface ViewOptions {
  /** Nothing further from the eye is loaded, metres. */
  farthestM: number;
  /** Further than this from the eye a tile is drawn plainly, metres. */
  nearM: number;
  /** Rings of tiles round the view that are loaded once the view is full. */
  margin: number;
}
export const viewDefaults: ViewOptions = { farthestM: 9000, nearM: 3500, margin: 1 };

export interface WantedTile {
  tile: TileId;
  key: string;
  /** From the eye to the tile's middle, metres. */
  distM: number;
  /** In the view; otherwise in the margin round it. */
  inView: boolean;
  /** Beyond `nearM`. */
  far: boolean;
}

const FOV = 0.6435011087932844; // MapLibre's default, 2 * atan(3 / 8)
const SIDE = 2 ** TILE_Z;
const EARTH_M = 2 * Math.PI * 6378137;

type V3 = [number, number, number];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** The tiles a camera sees, nearest the eye first, then the margin round them. Empty below the
 * camera's `minZoom`. */
export function tilesForView(camera: Camera, options: Partial<ViewOptions> = {}): WantedTile[] {
  if (camera.zoom < camera.minZoom) return [];
  return tilesAround(camera, options);
}

/** As `tilesForView`, whatever the zoom: for a camera the view will have (a destination). */
export function tilesAround(camera: Camera, options: Partial<ViewOptions> = {}): WantedTile[] {
  const o = { ...viewDefaults, ...options };
  const lat = Math.max(-85, Math.min(85, camera.lat));
  // Metres a CSS pixel at the middle of the view.
  const mPerPx = (EARTH_M * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** camera.zoom);
  const focal = (0.5 * camera.heightPx) / Math.tan(FOV / 2);
  const b = (camera.bearingDeg * Math.PI) / 180;
  const p = (Math.min(camera.pitchDeg, 85) * Math.PI) / 180;
  // Ground frame: x east, y north, z up, metres from the middle of the view.
  const dist = focal * mPerPx;
  const eye: V3 = [
    -Math.sin(b) * Math.sin(p) * dist,
    -Math.cos(b) * Math.sin(p) * dist,
    Math.cos(p) * dist,
  ];
  const fwd: V3 = [Math.sin(b) * Math.sin(p), Math.cos(b) * Math.sin(p), -Math.cos(p)];
  const right: V3 = [Math.cos(b), -Math.sin(b), 0];
  const up: V3 = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  /** Where the ray through a screen point meets the ground, or the farthest point along it. */
  const ground = (sx: number, sy: number): [number, number] => {
    const dir = add(add(fwd.map((v) => v * focal) as V3, right, sx), up, -sy);
    const flat = Math.hypot(dir[0], dir[1]) || 1;
    const reach = Math.sqrt(Math.max(0, o.farthestM ** 2 - eye[2] ** 2));
    if (dir[2] < 0) {
      const t = -eye[2] / dir[2];
      const x = eye[0] + dir[0] * t,
        y = eye[1] + dir[1] * t;
      const d = Math.hypot(x - eye[0], y - eye[1]);
      if (d <= reach) return [x, y];
    }
    return [eye[0] + (dir[0] / flat) * reach, eye[1] + (dir[1] / flat) * reach];
  };
  const w = camera.widthPx / 2,
    h = camera.heightPx / 2;
  // The outline of what is seen, round the screen's edge, with points between the corners so that
  // the far edge's curve at the horizon is followed.
  const outline: [number, number][] = [];
  const steps = 6;
  for (let i = 0; i < steps; i++) outline.push(ground(-w + (2 * w * i) / steps, -h));
  for (let i = 0; i < steps; i++) outline.push(ground(w, -h + (2 * h * i) / steps));
  for (let i = 0; i < steps; i++) outline.push(ground(w - (2 * w * i) / steps, h));
  for (let i = 0; i < steps; i++) outline.push(ground(-w, h - (2 * h * i) / steps));

  // Into tile units: the tile the middle of the view lies in, and the fraction across it.
  const centre = tileAt(camera.lon, camera.lat);
  const cf = frameOf(centre);
  const fx = ((camera.lon + 180) / 360) * SIDE - centre.x;
  const s = Math.sin((lat * Math.PI) / 180);
  const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * SIDE - centre.y;
  const toTile = ([x, y]: [number, number]): [number, number] => [
    fx + x / cf.sideM,
    fy - y / cf.sideM,
  ];
  const poly = outline.map(toTile);
  const eyeT = toTile([eye[0], eye[1]]);

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of poly) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const inView = new Set<string>();
  const out: WantedTile[] = [];
  const put = (dx: number, dy: number, seen: boolean) => {
    const x = (((centre.x + dx) % SIDE) + SIDE) % SIDE,
      y = centre.y + dy;
    if (y < 0 || y >= SIDE) return;
    const tile: TileId = { z: TILE_Z, x, y };
    const key = tileKey(tile);
    if (inView.has(key)) return;
    const along = Math.hypot((dx + 0.5 - eyeT[0]) * cf.sideM, (dy + 0.5 - eyeT[1]) * cf.sideM);
    const distM = Math.hypot(along, eye[2]);
    if (!seen && distM > o.farthestM + cf.sideM) return;
    inView.add(key);
    out.push({ tile, key, distM, inView: seen, far: distM > o.nearM });
  };
  for (let dy = Math.floor(minY); dy <= Math.floor(maxY); dy++)
    for (let dx = Math.floor(minX); dx <= Math.floor(maxX); dx++)
      if (squareMeets(poly, dx, dy)) put(dx, dy, true);
  const seenTiles = out.slice();
  for (let ring = 1; ring <= o.margin; ring++)
    for (const t of seenTiles) {
      const dx0 = t.tile.x - centre.x,
        dy0 = t.tile.y - centre.y;
      for (let dy = -ring; dy <= ring; dy++)
        for (let dx = -ring; dx <= ring; dx++) put(dx0 + dx, dy0 + dy, false);
    }
  return out.sort((a, b) => Number(b.inView) - Number(a.inView) || a.distM - b.distM);
}

/** Whether the unit square at (dx, dy) and the polygon overlap. */
function squareMeets(poly: [number, number][], dx: number, dy: number): boolean {
  if (inside(poly, dx + 0.5, dy + 0.5)) return true;
  for (const [x, y] of poly) if (x >= dx && x <= dx + 1 && y >= dy && y <= dy + 1) return true;
  const sq: [number, number][] = [
    [dx, dy],
    [dx + 1, dy],
    [dx + 1, dy + 1],
    [dx, dy + 1],
  ];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!,
      b = poly[(i + 1) % poly.length]!;
    for (let j = 0; j < 4; j++) if (cross(a, b, sq[j]!, sq[(j + 1) % 4]!)) return true;
  }
  return false;
}

function inside(poly: [number, number][], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!,
      [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function cross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const o = (p: [number, number], q: [number, number], r: [number, number]) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}
