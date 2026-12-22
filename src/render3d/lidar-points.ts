import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Frustum,
  Matrix4,
  NearestFilter,
  Points,
  Scene,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  type DepthTexture,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { lonLatToLocal, type GeoReference, type LonLat } from '../geo/projection';
import { createRandom } from '../geo/random';
import type { LasPoints } from '../importers/lidar/las';
import type { ClassEntry, Sidecar } from '../importers/lidar/sidecar';
import { utmToLonLat } from '../importers/lidar/utm';
import type { Bounds } from '../render/camera';
import type { DebugPalette } from '../render/debug-geometry';
import {
  lidarClassKeys,
  lidarColours,
  lidarColourShown,
  type LidarSettings,
} from '../render/debug-settings';
import type { City } from '../schema/city';

// TASK-585: a survey's points as a 3D debug view, to set the drawn roofs, crowns and ground against
// what they were fitted to. Local LAS files only (the importer's reader and projection), binned
// into square tiles, each tile's points in a shuffled order per class group so that any prefix is
// an even sample; each frame every tile in view draws a prefix that shrinks with its distance, all
// within a point budget. Never part of the project or the simulation.

/** The tiles' side, metres: about 40,000 points of a 3DEP survey each, and a draw call per class
 * group in view. */
export const lidarTileM = 80;
const GROUPS = lidarClassKeys.length;
/** Height above the drawn ground at the top of the colour ramp, metres: a house's ridge reaches
 * the ramp's middle. */
export const lidarRampTopM = 20;

/** The class group (`lidarClasses`) of an ASPRS class. */
export function classGroup(survey: number) {
  if (survey === 2) return 0;
  if (survey >= 3 && survey <= 5) return 1;
  if (survey === 6) return 2;
  if (survey === 9) return 3;
  return survey <= 1 ? 4 : 5;
}

/** 0 the only return, 1 the first of several, 2 the last of several, 3 one between. */
export function returnKind(returnNumber: number, returns: number) {
  if (returns <= 1) return 0;
  if (returnNumber <= 1) return 1;
  return returnNumber >= returns ? 2 : 3;
}

/** The northern UTM zone of a longitude, which a survey of the city is assumed to be in. */
export const utmZone = (lon: number) => Math.floor((lon + 180) / 6) + 1;

/** The city's frame: its geographic box, with the terrain grid where it reaches farther. */
export function cityFrame(city: City): Bounds {
  if (!city.geo) throw new Error('The city has no geographic reference to place a survey in');
  const [west, south, east, north] = city.geo.bbox;
  const a = lonLatToLocal(city.geo, { lon: west, lat: north }),
    b = lonLatToLocal(city.geo, { lon: east, lat: south });
  const frame = { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  const grid = city.terrain;
  if (grid) {
    frame.minX = Math.min(frame.minX, grid.originM.x);
    frame.minY = Math.min(frame.minY, grid.originM.y);
    frame.maxX = Math.max(frame.maxX, grid.originM.x + (grid.cols - 1) * grid.cellM);
    frame.maxY = Math.max(frame.maxY, grid.originM.y + (grid.rows - 1) * grid.cellM);
  }
  return frame;
}

/** A survey's points in the city's frame, as they will be drawn. */
export interface PlacedPoints {
  count: number;
  x: Float32Array;
  y: Float32Array;
  /** Elevation, metres, as the survey gives it. */
  z: Float32Array;
  /** The class group, and the return kind times 8. */
  code: Uint8Array;
  /** TASK-591: each point's class from the survey's sidecar. */
  cls?: Uint8Array;
  /** TASK-592: each point's crown id (unique over the surveys opened together), −1 for none. */
  crown?: Float32Array;
}

/** A survey (easting and northing in the UTM zone of the city's longitude) in the city's local
 * frame, its points outside `frame` dropped; `classes`, its sidecar's byte a point, stays with
 * each point kept, and so does (TASK-592) its crown id from `crowns`, raised by `crownBase`. */
export function placeLas(
  las: LasPoints,
  geo: GeoReference,
  frame: Bounds,
  classes?: Uint8Array,
  crowns?: Int32Array,
  crownBase = 0,
): PlacedPoints {
  const zone = utmZone(geo.origin.lon);
  const x = new Float32Array(las.count),
    y = new Float32Array(las.count),
    z = new Float32Array(las.count),
    code = new Uint8Array(las.count),
    cls = classes && new Uint8Array(las.count),
    crown = crowns && new Float32Array(las.count);
  let kept = 0;
  for (let i = 0; i < las.count; i++) {
    const p = lonLatToLocal(geo, utmToLonLat(zone, las.x[i]!, las.y[i]!));
    if (p.x < frame.minX || p.x > frame.maxX || p.y < frame.minY || p.y > frame.maxY) continue;
    x[kept] = p.x;
    y[kept] = p.y;
    z[kept] = las.z[i]!;
    code[kept] =
      classGroup(las.classification[i]!) |
      (returnKind(las.returnNumber[i]!, las.numberOfReturns[i]!) << 3);
    if (cls) cls[kept] = classes![i]!;
    if (crown) crown[kept] = crowns![i]! < 0 ? -1 : crowns![i]! + crownBase;
    kept++;
  }
  return {
    count: kept,
    x: x.slice(0, kept),
    y: y.slice(0, kept),
    z: z.slice(0, kept),
    code: code.slice(0, kept),
    ...(cls && { cls: cls.slice(0, kept) }),
    ...(crown && { crown: crown.slice(0, kept) }),
  };
}

export interface LidarTile {
  minX: number;
  minY: number;
  zMin: number;
  zMax: number;
  /** Where each class group's points start in the cloud, and where the last ends (GROUPS + 1). */
  runs: Uint32Array;
  /** TASK-591: the tile's points by their sidecar class, with sidecars. */
  classes?: Uint32Array;
}

export interface LidarCloud {
  /** The geographic origin of the city it was placed in. */
  origin: LonLat;
  count: number;
  tileM: number;
  /** x east, elevation, y south (three's axes), by tile, then class group, shuffled within. */
  position: Float32Array;
  code: Uint8Array;
  /** Each point's height above the survey's own ground (`aboveSurveyGround`), metres. */
  above: Float32Array;
  tiles: LidarTile[];
  files: { name: string; points: number; kept: number }[];
  /** How long the reader took, ms. */
  readMs: number;
  /** TASK-591: each point's class from the surveys' sidecars, and the classes' table; absent
   * without sidecars. */
  cls?: Uint8Array;
  table?: ClassEntry[];
  /** TASK-592: each point's crown id when every survey has crowns, −1 for none; and the crowns
   * and the points in them. */
  crown?: Float32Array;
  crowns?: { count: number; points: number };
}

const tileKey = (tx: number, ty: number) => (ty + 2 ** 20) * 2 ** 21 + (tx + 2 ** 20);

/** The points binned into tiles, ordered by tile (row by row), then class group, each run shuffled
 * (seeded) so that any prefix is an even sample of it. */
export function tileCloud(
  parts: readonly PlacedPoints[],
  origin: LonLat,
  files: LidarCloud['files'],
  readMs = 0,
  tileM = lidarTileM,
  seed = 585,
): LidarCloud {
  const count = parts.reduce((sum, part) => sum + part.count, 0);
  const keys = new Float64Array(count);
  const found = new Map<number, { tx: number; ty: number }>();
  let k = 0;
  for (const part of parts)
    for (let i = 0; i < part.count; i++, k++) {
      const tx = Math.floor(part.x[i]! / tileM),
        ty = Math.floor(part.y[i]! / tileM);
      const key = tileKey(tx, ty);
      keys[k] = key;
      if (!found.has(key)) found.set(key, { tx, ty });
    }
  const order = [...found.keys()].sort((a, b) => a - b);
  const index = new Map(order.map((key, t) => [key, t]));
  const sizes = new Uint32Array(order.length * GROUPS);
  const tileOf = new Uint32Array(count);
  k = 0;
  for (const part of parts)
    for (let i = 0; i < part.count; i++, k++) {
      const t = index.get(keys[k]!)!;
      tileOf[k] = t;
      sizes[t * GROUPS + (part.code[i]! & 7)]!++;
    }
  const cursor = new Uint32Array(sizes.length);
  for (let r = 1; r < sizes.length; r++) cursor[r] = cursor[r - 1]! + sizes[r - 1]!;
  const tiles: LidarTile[] = order.map((key, t) => {
    const { tx, ty } = found.get(key)!;
    const runs = new Uint32Array(GROUPS + 1);
    for (let g = 0; g < GROUPS; g++) runs[g] = cursor[t * GROUPS + g]!;
    runs[GROUPS] = runs[GROUPS - 1]! + sizes[t * GROUPS + GROUPS - 1]!;
    return { minX: tx * tileM, minY: ty * tileM, zMin: Infinity, zMax: -Infinity, runs };
  });
  const position = new Float32Array(count * 3),
    code = new Uint8Array(count);
  // TASK-591: the sidecar's classes go with their points, if every part has them.
  const cls = parts.length && parts.every((part) => part.cls) ? new Uint8Array(count) : undefined;
  if (cls) for (const tile of tiles) tile.classes = new Uint32Array(256);
  // TASK-592: and their crowns.
  const crown =
    parts.length && parts.every((part) => part.crown) ? new Float32Array(count) : undefined;
  k = 0;
  for (const part of parts)
    for (let i = 0; i < part.count; i++, k++) {
      const tile = tiles[tileOf[k]!]!;
      const at = cursor[tileOf[k]! * GROUPS + (part.code[i]! & 7)]!++;
      const z = part.z[i]!;
      position[at * 3] = part.x[i]!;
      position[at * 3 + 1] = z;
      position[at * 3 + 2] = part.y[i]!;
      code[at] = part.code[i]!;
      if (cls) tile.classes![(cls[at] = part.cls![i]!)]!++;
      if (crown) crown[at] = part.crown![i]!;
      if (z < tile.zMin) tile.zMin = z;
      if (z > tile.zMax) tile.zMax = z;
    }
  const random = createRandom(seed);
  for (const { runs } of tiles)
    for (let g = 0; g < GROUPS; g++)
      for (let i = runs[g + 1]! - 1; i > runs[g]!; i--) {
        const j = runs[g]! + Math.floor(random.next() * (i - runs[g]! + 1));
        for (let c = 0; c < 3; c++) {
          const v = position[i * 3 + c]!;
          position[i * 3 + c] = position[j * 3 + c]!;
          position[j * 3 + c] = v;
        }
        const v = code[i]!;
        code[i] = code[j]!;
        code[j] = v;
        if (cls) {
          const c = cls[i]!;
          cls[i] = cls[j]!;
          cls[j] = c;
        }
        if (crown) {
          const c = crown[i]!;
          crown[i] = crown[j]!;
          crown[j] = c;
        }
      }
  const above = aboveSurveyGround(position, code);
  return {
    origin,
    count,
    tileM,
    position,
    code,
    above,
    tiles,
    files,
    readMs,
    ...(cls && { cls }),
    ...(crown && { crown, crowns: crownsIn(crown) }),
  };
}

/** TASK-592: the distinct crowns among the points, and the points in one. */
function crownsIn(crown: Float32Array) {
  let max = -1;
  for (const id of crown) if (id > max) max = id;
  const seen = new Uint8Array(max + 1);
  let count = 0,
    points = 0;
  for (const id of crown)
    if (id >= 0) {
      points++;
      if (!seen[id]) count += seen[id] = 1;
    }
  return { count, points };
}

/**
 * TASK-588: each point's height above the survey's own ground, the height colour until the
 * drawn ground is there: the lowest ground point in its cell (4 m, coarser over a frame of more
 * than four million such cells), an empty cell taking the nearest cell's (two raster sweeps);
 * with no ground point at all, the lowest point.
 */
export function aboveSurveyGround(position: Float32Array, code: Uint8Array) {
  const count = code.length;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    lowest = Infinity;
  for (let i = 0; i < count; i++) {
    const x = position[i * 3]!,
      y = position[i * 3 + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (position[i * 3 + 1]! < lowest) lowest = position[i * 3 + 1]!;
  }
  const cellM = Math.max(4, Math.sqrt(((maxX - minX) * (maxY - minY)) / 4e6));
  const cols = Math.floor((maxX - minX) / cellM) + 1,
    rows = Math.floor((maxY - minY) / cellM) + 1;
  const cellOf = (i: number) =>
    Math.floor((position[i * 3 + 2]! - minY) / cellM) * cols +
    Math.floor((position[i * 3]! - minX) / cellM);
  const ground = new Float32Array(cols * rows).fill(Infinity);
  for (let i = 0; i < count; i++)
    if ((code[i]! & 7) === 0) {
      const c = cellOf(i);
      ground[c] = Math.min(ground[c]!, position[i * 3 + 1]!);
    }
  // The nearest cell with ground, by cell, propagated from the neighbours already swept.
  const from = new Int32Array(cols * rows).fill(-1);
  for (let c = 0; c < from.length; c++) if (ground[c] !== Infinity) from[c] = c;
  const distance = (c: number, s: number) => {
    const dx = (c % cols) - (s % cols),
      dy = Math.floor(c / cols) - Math.floor(s / cols);
    return dx * dx + dy * dy;
  };
  const take = (c: number, n: number) => {
    const s = from[n]!;
    if (s >= 0 && (from[c]! < 0 || distance(c, s) < distance(c, from[c]!))) from[c] = s;
  };
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const c = row * cols + col;
      if (col > 0) take(c, c - 1);
      if (row > 0) {
        take(c, c - cols);
        if (col > 0) take(c, c - cols - 1);
        if (col < cols - 1) take(c, c - cols + 1);
      }
    }
  for (let row = rows - 1; row >= 0; row--)
    for (let col = cols - 1; col >= 0; col--) {
      const c = row * cols + col;
      if (col < cols - 1) take(c, c + 1);
      if (row < rows - 1) {
        take(c, c + cols);
        if (col < cols - 1) take(c, c + cols + 1);
        if (col > 0) take(c, c + cols - 1);
      }
    }
  const above = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const s = from[cellOf(i)]!;
    above[i] = position[i * 3 + 1]! - (s >= 0 ? ground[s]! : lowest);
  }
  return above;
}

/**
 * The level of detail: per tile and class group (`out[tile * GROUPS + group]`), the length of the
 * prefix to draw. A tile in view draws the share min(1, k / d²) of each shown group, d its
 * distance from the eye (`distance2`, the square; not finite: out of view), so that the points'
 * density on the screen is even where they are thinned and nearer tiles are drawn whole before
 * farther ones are thinned; k is the largest that keeps every tile together within `budget`.
 * Returns the points drawn.
 *
 * TASK-591: with `codes`, the sidecar classes shown, the groups are all drawn and the shader hides
 * the other classes' points: a tile's share is set by its points of those classes alone, which
 * the budget counts and the return gives.
 */
export function lidarDetail(
  tiles: readonly LidarTile[],
  distance2: Float64Array,
  shown: readonly boolean[],
  budget: number,
  out: Uint32Array,
  codes?: readonly number[],
) {
  const totals = new Float64Array(tiles.length);
  let total = 0,
    far = 0;
  tiles.forEach(({ runs, classes }, t) => {
    if (!Number.isFinite(distance2[t]!)) return;
    if (codes) for (const c of codes) totals[t]! += classes![c]!;
    else for (let g = 0; g < GROUPS; g++) if (shown[g]) totals[t]! += runs[g + 1]! - runs[g]!;
    total += totals[t]!;
    far = Math.max(far, distance2[t]!);
  });
  const sum = (k: number) => {
    let s = 0;
    for (let t = 0; t < tiles.length; t++)
      if (totals[t]) s += totals[t]! * Math.min(1, k / distance2[t]!);
    return s;
  };
  let k = far;
  if (total > budget) {
    let lo = 0,
      hi = far;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (sum(mid) <= budget) lo = mid;
      else hi = mid;
    }
    k = lo;
  }
  let drawn = 0;
  tiles.forEach(({ runs }, t) => {
    const share = totals[t] ? Math.min(1, k / distance2[t]!) : 0;
    for (let g = 0; g < GROUPS; g++) {
      const n = codes || shown[g] ? Math.floor(share * (runs[g + 1]! - runs[g]!)) : 0;
      out[t * GROUPS + g] = n;
      if (!codes) drawn += n;
    }
    if (codes) drawn += Math.floor(share * totals[t]!);
  });
  return drawn;
}

/** The surface the points are set against: the drawn ground's height at a point, and whether the
 * city has terrain (without, the ground is level at 0). */
export interface LidarGround {
  at(x: number, y: number): number;
  terrain: boolean;
}

export interface LidarStats {
  loaded: number;
  drawn: number;
  /** Added to the survey's elevations: 0 on terrain, which is in the survey's vertical frame;
   * on level ground, what brings the survey's median ground to 0. */
  offsetM: number;
  /** The survey's ground points above the drawn ground, median, metres; null without any. */
  groundM: number | null;
  /** TASK-588: what the heights are measured from: the survey's own ground until the drawn
   * ground is there, then (`fitting` while the points are being set against it) the drawn ground. */
  ground: 'survey' | 'fitting' | 'drawn';
}

const median = (values: Float64Array) => {
  if (!values.length) return NaN;
  const sorted = values.toSorted();
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
};

const vertexShader = /* glsl */ `
attribute float code;
attribute float above;
uniform float size;
uniform float spacing;
uniform float projScale;
uniform float offset;
uniform float mode;
uniform float rampTop;
uniform vec3 classColours[${GROUPS}];
uniform vec3 returnColours[4];
uniform vec3 ramp[5];
varying vec3 vColour;
#ifdef CLASSES
// TASK-591: by the sidecar's class: its colour, and whether it is shown (alpha).
attribute float cls;
uniform sampler2D classTable;
#endif
#ifdef CROWNS
// TASK-592: each crown its own colour, from a hash of its id (a bright hue, a little lightness
// varied); the points of no crown grey.
attribute float crown;
vec3 crownColour(float id) {
  if (id < 0.0) return vec3(0.55);
  uint h = uint(id);
  h ^= h >> 16;
  h *= 0x7feb352du;
  h ^= h >> 15;
  h *= 0x846ca68bu;
  h ^= h >> 16;
  float hue = float(h & 0xffffu) / 65536.0;
  vec3 pure = clamp(abs(mod(hue * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return (0.7 + 0.3 * float((h >> 16) & 0xffu) / 255.0) * mix(vec3(1.0), pure, 0.8);
}
#endif
void main() {
#ifdef CLASSES
  vec4 entry = texture2D(classTable, vec2((cls + 0.5) / 256.0, 0.5));
  if (entry.a < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColour = vec3(0.0);
    return;
  }
#endif
  vec4 mv = modelViewMatrix * vec4(position.x, position.y + offset, position.z, 1.0);
  // A little toward the eye, so a point on a drawn surface is not lost in it.
  float d = length(mv.xyz);
  mv.xyz *= max(0.0, 1.0 - (0.15 + 0.002 * d) / d);
  gl_Position = projectionMatrix * mv;
  // As wide as the survey's spacing where that is wider than the size: near the eye the points
  // close up into the surface they sample.
  gl_PointSize = max(size, spacing * projScale / max(1.0, -mv.z));
  float group = mod(code, 8.0);
#ifdef CROWNS
  if (mode > 3.5) vColour = crownColour(crown); else
#endif
#ifdef CLASSES
  if (mode > 2.5) vColour = entry.rgb; else
#endif
  if (mode < 0.5) vColour = classColours[int(group)];
  else if (mode < 1.5) {
    float t = clamp(above / rampTop, 0.0, 1.0) * 4.0;
    int i = int(min(floor(t), 3.0));
    vColour = mix(ramp[i], ramp[i + 1], t - float(i));
  } else vColour = returnColours[int(floor(code / 8.0))];
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D sceneDepth;
uniform float useDepth;
uniform float round;
uniform vec2 viewport;
varying vec3 vColour;
void main() {
  if (round > 0.5) {
    vec2 p = gl_PointCoord - 0.5;
    if (dot(p, p) > 0.25) discard;
  }
  // Over a finished frame (a drawn style, the focal blur), the scene's depth comes as a texture.
  if (useDepth > 0.5 && gl_FragCoord.z > texture2D(sceneDepth, gl_FragCoord.xy / viewport).x)
    discard;
  gl_FragColor = vec4(vColour, 1.0);
}`;

/** sRGB components of a palette colour, written to the canvas as they are. */
const rgb = (hex: number) =>
  new Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

/** Points of each tile's ground run measured for the offset and the ground check: an even sample. */
const GROUND_SAMPLE = 4000;

/** The points of a cloud as the view draws them, over the finished frame. Drawn at the survey's
 * own elevations as soon as they are tiled, coloured by height over the survey's own ground;
 * `fitGround` then sets them against the drawn ground, a slice a frame (TASK-588). */
export class LidarPoints {
  /** Drawn on its own after the scene, so the drawn styles' frame passes leave the points alone. */
  readonly scene = new Scene();
  offsetM = 0;
  groundM: number | null = null;
  /** The survey's point spacing, metres: a tile's area over its points, the median tile's. */
  readonly spacingM: number;
  drawn = 0;
  private ground: LidarStats['ground'] = 'survey';
  /** The drawn ground being fitted to, and the next point to set against it. */
  private fit: { ground: LidarGround; next: number } | undefined;
  /** The survey's ground elevation, median, metres (from an even sample). */
  private readonly surveyGroundM: number;
  private readonly tileAt = new Map<number, number>();
  private readonly runs: (Points | undefined)[];
  private readonly boxes: Box3[];
  private readonly counts: Uint32Array;
  private readonly distance2: Float64Array;
  private readonly geometries: BufferGeometry[] = [];
  private readonly material: ShaderMaterial;
  private readonly above: BufferAttribute;
  private readonly frustum = new Frustum();
  private readonly matrix = new Matrix4();
  private readonly closest = new Vector3();
  /** TASK-591: with sidecars, the class table the shader reads (`classTable`), the codes
   * present, and the hidden codes it was last filled with. */
  private readonly classTable: DataTexture | undefined;
  private readonly codes: number[] = [];
  private hidden = '';

  constructor(readonly cloud: LidarCloud) {
    const { position, code, tiles } = cloud;
    const sample: number[] = [];
    for (const { runs } of tiles)
      for (let i = runs[0]!; i < Math.min(runs[1]!, runs[0]! + 500); i++) sample.push(i);
    const raw = median(Float64Array.from(sample, (i) => position[i * 3 + 1]!));
    this.surveyGroundM = Number.isFinite(raw)
      ? raw
      : median(Float64Array.from(tiles, (t) => t.zMin));
    this.spacingM = median(
      Float64Array.from(tiles, (t) => cloud.tileM / Math.sqrt(t.runs[GROUPS]! - t.runs[0]!)),
    );
    tiles.forEach((t, k) =>
      this.tileAt.set(tileKey(t.minX / cloud.tileM, t.minY / cloud.tileM), k),
    );
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        size: { value: 2 },
        spacing: { value: this.spacingM },
        projScale: { value: 1 },
        offset: { value: 0 },
        mode: { value: 0 },
        rampTop: { value: lidarRampTopM },
        classColours: { value: Array.from({ length: GROUPS }, () => new Vector3()) },
        returnColours: { value: Array.from({ length: 4 }, () => new Vector3()) },
        ramp: { value: Array.from({ length: 5 }, () => new Vector3()) },
        sceneDepth: { value: null },
        useDepth: { value: 0 },
        round: { value: 1 },
        viewport: { value: new Vector2(1, 1) },
      },
    });
    if (cloud.cls) {
      this.classTable = new DataTexture(new Uint8Array(1024), 256, 1);
      this.classTable.magFilter = this.classTable.minFilter = NearestFilter;
      for (const { code, colour } of cloud.table!) {
        const hex = parseInt(colour.slice(1), 16);
        this.classTable.image.data!.set([hex >> 16, (hex >> 8) & 255, hex & 255], code * 4);
      }
      this.material.defines = { CLASSES: '', ...(cloud.crown && { CROWNS: '' }) };
      this.material.uniforms.classTable = { value: this.classTable };
      const present = new Uint8Array(256);
      for (const t of tiles) t.classes!.forEach((n, c) => (present[c] ||= n ? 1 : 0));
      this.codes = [...present.keys()].filter((c) => present[c]);
      this.hidden = '-';
    }
    // The view's own copy: the cloud keeps the survey's heights for a view built again.
    this.above = new BufferAttribute(cloud.above.slice(), 1);
    const attributes = {
      position: new BufferAttribute(position, 3),
      code: new BufferAttribute(code, 1),
      above: this.above,
      ...(cloud.cls && { cls: new BufferAttribute(cloud.cls, 1) }),
      ...(cloud.crown && { crown: new BufferAttribute(cloud.crown, 1) }),
    };
    this.boxes = tiles.map(() => new Box3());
    this.placeBoxes();
    // One geometry per run, all on the same buffers (three uploads an attribute once), each with
    // its tile's sphere: three would otherwise measure every point of the buffers for each.
    this.runs = tiles.flatMap(({ runs }, t) =>
      Array.from({ length: GROUPS }, (_, g) => {
        if (runs[g + 1] === runs[g]) return undefined;
        const geometry = new BufferGeometry();
        for (const [name, attribute] of Object.entries(attributes))
          geometry.setAttribute(name, attribute);
        geometry.setDrawRange(runs[g]!, 0);
        geometry.boundingSphere = this.boxes[t]!.getBoundingSphere(new Sphere());
        this.geometries.push(geometry);
        const points = new Points(geometry, this.material);
        points.frustumCulled = false;
        points.matrixAutoUpdate = false;
        points.visible = false;
        this.scene.add(points);
        return points;
      }),
    );
    this.counts = new Uint32Array(tiles.length * GROUPS);
    this.distance2 = new Float64Array(tiles.length);
    this.scene.matrixWorldAutoUpdate = false;
  }

  /** The tiles' boxes at the drawn heights. */
  private placeBoxes() {
    const { tiles, tileM } = this.cloud;
    tiles.forEach((t, k) => {
      this.boxes[k]!.min.set(t.minX, t.zMin + this.offsetM, t.minY);
      this.boxes[k]!.max.set(t.minX + tileM, t.zMax + this.offsetM, t.minY + tileM);
    });
  }

  /** The survey's own ground at a point (its tile's sampled ground, else the whole survey's), at
   * the drawn heights: where to aim before the drawn ground is there. */
  surveyGroundAt(x: number, y: number) {
    const { tileM, tiles, position } = this.cloud;
    const t = this.tileAt.get(tileKey(Math.floor(x / tileM), Math.floor(y / tileM)));
    const runs = t === undefined ? undefined : tiles[t]!.runs;
    if (!runs || runs[1] === runs[0]) return this.surveyGroundM + this.offsetM;
    const n = Math.min(256, runs[1]! - runs[0]!);
    const sample = Float64Array.from({ length: n }, (_, k) => position[(runs[0]! + k) * 3 + 1]!);
    return median(sample) + this.offsetM;
  }

  /** TASK-588: sets the points against the drawn ground, a slice of them at each `update`; the
   * colour changes once they all are. On level ground the survey is lowered to it at once. */
  fitGround(ground: LidarGround) {
    this.offsetM = ground.terrain ? 0 : -this.surveyGroundM;
    this.material.uniforms.offset!.value = this.offsetM;
    this.placeBoxes();
    this.runs.forEach((points, r) => {
      if (points)
        this.boxes[Math.floor(r / GROUPS)]!.getBoundingSphere(points.geometry.boundingSphere!);
    });
    this.fit = { ground, next: 0 };
    this.ground = 'fitting';
  }

  /** Whether `fitGround` is still under way: each frame should draw until it is done. */
  get fitting() {
    return this.ground === 'fitting';
  }

  private fitSlice(budgetMs: number) {
    const fit = this.fit!;
    const { position, count, tiles } = this.cloud;
    const above = this.above.array as Float32Array;
    const start = performance.now();
    while (fit.next < count && performance.now() - start < budgetMs) {
      const end = Math.min(count, fit.next + 65536);
      for (let i = fit.next; i < end; i++)
        above[i] =
          position[i * 3 + 1]! +
          this.offsetM -
          fit.ground.at(position[i * 3]!, position[i * 3 + 2]!);
      fit.next = end;
    }
    if (fit.next < count) return;
    const sample: number[] = [];
    for (const { runs } of tiles)
      for (let i = runs[0]!; i < Math.min(runs[1]!, runs[0]! + GROUND_SAMPLE); i++) sample.push(i);
    const groundM = median(Float64Array.from(sample, (i) => above[i]!));
    this.groundM = Number.isFinite(groundM) ? groundM : null;
    this.above.needsUpdate = true;
    this.fit = undefined;
    this.ground = 'drawn';
  }

  /** The level of detail and the look for this view; returns the points drawn. A part of
   * `fitGround`'s work, if any, takes up to 8 ms of it. */
  update(camera: PerspectiveCamera, settings: LidarSettings, palette: DebugPalette) {
    if (this.fit) this.fitSlice(8);
    this.frustum.setFromProjectionMatrix(
      this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const eye = camera.position;
    this.boxes.forEach((box, t) => {
      if (!this.frustum.intersectsBox(box)) this.distance2[t] = Infinity;
      else
        this.distance2[t] = Math.max(1, box.clampPoint(eye, this.closest).distanceToSquared(eye));
    });
    const shown = lidarClassKeys.map((key) => settings.classes[key]);
    const codes = this.classTable && this.showClasses(settings.hidden);
    this.drawn = lidarDetail(
      this.cloud.tiles,
      this.distance2,
      shown,
      settings.budget,
      this.counts,
      codes,
    );
    this.runs.forEach((points, r) => {
      if (!points) return;
      points.visible = this.counts[r]! > 0;
      points.geometry.drawRange.count = this.counts[r]!;
    });
    const u = this.material.uniforms;
    u.size!.value = settings.size;
    u.round!.value = settings.size >= 2 ? 1 : 0;
    // The shader's modes are lidarColours' order.
    const colour = lidarColourShown(settings.colour, !!this.classTable, !!this.cloud.crown);
    u.mode!.value = lidarColours.findIndex(([key]) => key === colour);
    const { ink, ramp } = palette;
    [ink.amber, ink.green, ink.red, ink.blue, ink.purple, ink.grey].forEach((hex, g) =>
      (u.classColours!.value as Vector3[])[g]!.copy(rgb(hex)),
    );
    [ink.blue, ink.green, ink.amber, ink.purple].forEach((hex, k) =>
      (u.returnColours!.value as Vector3[])[k]!.copy(rgb(hex)),
    );
    ramp.forEach((hex, k) => (u.ramp!.value as Vector3[])[k]!.copy(rgb(hex)));
    return this.drawn;
  }

  /** TASK-591: the class table's shown flags for `hidden`, uploaded only when they change (1 KB);
   * the codes present and shown. */
  private showClasses(hidden: readonly number[]) {
    const key = hidden.join();
    const data = this.classTable!.image.data!;
    if (key !== this.hidden) {
      this.hidden = key;
      for (let c = 0; c < 256; c++) data[c * 4 + 3] = hidden.includes(c) ? 0 : 255;
      this.classTable!.needsUpdate = true;
    }
    return this.codes.filter((c) => data[c * 4 + 3]);
  }

  /** Over the frame just drawn: `depth` is the scene's depth as a texture where the frame was
   * drawn through a target, null where the canvas's own depth buffer still holds it. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture | null) {
    if (!this.drawn) return;
    const u = this.material.uniforms;
    u.sceneDepth!.value = depth;
    u.useDepth!.value = depth ? 1 : 0;
    u.size!.value = (u.size!.value as number) * renderer.getPixelRatio();
    renderer.getDrawingBufferSize(u.viewport!.value as Vector2);
    u.projScale!.value =
      (u.viewport!.value as Vector2).y / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const autoClear = renderer.autoClear,
      autoReset = renderer.info.autoReset;
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    try {
      if (depth) renderer.clearDepth();
      renderer.render(this.scene, camera);
    } finally {
      renderer.autoClear = autoClear;
      renderer.info.autoReset = autoReset;
      u.size!.value = (u.size!.value as number) / renderer.getPixelRatio();
    }
  }

  stats(): LidarStats {
    return {
      loaded: this.cloud.count,
      drawn: this.drawn,
      offsetM: this.offsetM,
      groundM: this.groundM,
      ground: this.ground,
    };
  }

  dispose() {
    for (const geometry of this.geometries) geometry.dispose();
    this.material.dispose();
    this.classTable?.dispose();
  }
}

/** Reads, places and tiles LAS files off the main thread, with their class sidecars if any
 * (`classes`, one a file); `progress` hears each step. */
export function loadLidar(
  files: readonly File[],
  city: City,
  progress: (text: string) => void,
  classes?: Pick<LidarRequest, 'classes' | 'table'>,
): Promise<LidarCloud> {
  const frame = cityFrame(city);
  const worker = new Worker(new URL('./lidar-worker.ts', import.meta.url), { type: 'module' });
  return new Promise<LidarCloud>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<LidarMessage>) => {
      if (data.kind === 'progress') return progress(data.text);
      worker.terminate();
      if (data.kind === 'done') resolve(data.cloud);
      else reject(new Error(data.message));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'The LiDAR reader failed'));
    };
    worker.postMessage({
      files,
      geo: { origin: city.geo!.origin, scale: city.geo!.scale },
      frame,
      ...classes,
    } satisfies LidarRequest);
  });
}

export interface LidarRequest {
  files: readonly File[];
  geo: GeoReference;
  frame: Bounds;
  /** TASK-591: each survey's sidecar (its `.bin` and parsed `.json`, TASK-592 its crown ids if
   * it declares them), and their table; or none. */
  classes?: { points: File; sidecar: Sidecar; crowns?: File | null }[];
  table?: ClassEntry[];
}
export type LidarMessage =
  | { kind: 'progress'; text: string }
  | { kind: 'done'; cloud: LidarCloud }
  | { kind: 'error'; message: string };
