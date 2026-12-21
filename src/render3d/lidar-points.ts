import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Frustum,
  Matrix4,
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
import { utmToLonLat } from '../importers/lidar/utm';
import type { Bounds } from '../render/camera';
import type { DebugPalette } from '../render/debug-geometry';
import { lidarClassKeys, type LidarSettings } from '../render/debug-settings';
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
}

/** A survey (easting and northing in the UTM zone of the city's longitude) in the city's local
 * frame, its points outside `frame` dropped. */
export function placeLas(las: LasPoints, geo: GeoReference, frame: Bounds): PlacedPoints {
  const zone = utmZone(geo.origin.lon);
  const x = new Float32Array(las.count),
    y = new Float32Array(las.count),
    z = new Float32Array(las.count),
    code = new Uint8Array(las.count);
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
    kept++;
  }
  return {
    count: kept,
    x: x.slice(0, kept),
    y: y.slice(0, kept),
    z: z.slice(0, kept),
    code: code.slice(0, kept),
  };
}

export interface LidarTile {
  minX: number;
  minY: number;
  zMin: number;
  zMax: number;
  /** Where each class group's points start in the cloud, and where the last ends (GROUPS + 1). */
  runs: Uint32Array;
}

export interface LidarCloud {
  /** The geographic origin of the city it was placed in. */
  origin: LonLat;
  count: number;
  tileM: number;
  /** x east, elevation, y south (three's axes), by tile, then class group, shuffled within. */
  position: Float32Array;
  code: Uint8Array;
  tiles: LidarTile[];
  files: { name: string; points: number; kept: number }[];
  /** How long the reader took, ms. */
  readMs: number;
}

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
      const key = (ty + 2 ** 20) * 2 ** 21 + (tx + 2 ** 20);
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
      }
  return { origin, count, tileM, position, code, tiles, files, readMs };
}

/**
 * The level of detail: per tile and class group (`out[tile * GROUPS + group]`), the length of the
 * prefix to draw. A tile in view draws the share min(1, k / d²) of each shown group, d its
 * distance from the eye (`distance2`, the square; not finite: out of view), so that the points'
 * density on the screen is even where they are thinned and nearer tiles are drawn whole before
 * farther ones are thinned; k is the largest that keeps every tile together within `budget`.
 * Returns the points drawn.
 */
export function lidarDetail(
  tiles: readonly LidarTile[],
  distance2: Float64Array,
  shown: readonly boolean[],
  budget: number,
  out: Uint32Array,
) {
  const totals = new Float64Array(tiles.length);
  let total = 0,
    far = 0;
  tiles.forEach(({ runs }, t) => {
    if (!Number.isFinite(distance2[t]!)) return;
    for (let g = 0; g < GROUPS; g++) if (shown[g]) totals[t]! += runs[g + 1]! - runs[g]!;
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
      const n = shown[g] ? Math.floor(share * (runs[g + 1]! - runs[g]!)) : 0;
      out[t * GROUPS + g] = n;
      drawn += n;
    }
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
void main() {
  vec4 mv = modelViewMatrix * vec4(position.x, position.y + offset, position.z, 1.0);
  // A little toward the eye, so a point on a drawn surface is not lost in it.
  float d = length(mv.xyz);
  mv.xyz *= max(0.0, 1.0 - (0.15 + 0.002 * d) / d);
  gl_Position = projectionMatrix * mv;
  // As wide as the survey's spacing where that is wider than the size: near the eye the points
  // close up into the surface they sample.
  gl_PointSize = max(size, spacing * projScale / max(1.0, -mv.z));
  float group = mod(code, 8.0);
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

/** The points of a cloud as the view draws them, over the finished frame. */
export class LidarPoints {
  /** Drawn on its own after the scene, so the drawn styles' frame passes leave the points alone. */
  readonly scene = new Scene();
  readonly offsetM: number;
  readonly groundM: number | null;
  /** The survey's point spacing, metres: a tile's area over its points, the median tile's. */
  readonly spacingM: number;
  drawn = 0;
  private readonly runs: (Points | undefined)[];
  private readonly boxes: Box3[];
  private readonly counts: Uint32Array;
  private readonly distance2: Float64Array;
  private readonly geometries: BufferGeometry[] = [];
  private readonly material: ShaderMaterial;
  private readonly frustum = new Frustum();
  private readonly matrix = new Matrix4();
  private readonly closest = new Vector3();

  constructor(
    readonly cloud: LidarCloud,
    ground: LidarGround,
  ) {
    const { position, code, tiles } = cloud;
    // The offset and its check from the ground points, a prefix of each tile's (an even sample).
    const sample: number[] = [];
    for (const { runs } of tiles)
      for (let i = runs[0]!; i < Math.min(runs[1]!, runs[0]! + 4000); i++) sample.push(i);
    const rawGround = median(Float64Array.from(sample, (i) => position[i * 3 + 1]!));
    this.offsetM = ground.terrain
      ? 0
      : -(Number.isFinite(rawGround) ? rawGround : median(Float64Array.from(tiles, (t) => t.zMin)));
    const groundM = median(
      Float64Array.from(
        sample,
        (i) =>
          position[i * 3 + 1]! + this.offsetM - ground.at(position[i * 3]!, position[i * 3 + 2]!),
      ),
    );
    this.groundM = Number.isFinite(groundM) ? groundM : null;
    this.spacingM = median(
      Float64Array.from(tiles, (t) => cloud.tileM / Math.sqrt(t.runs[GROUPS]! - t.runs[0]!)),
    );
    const above = new Float32Array(cloud.count);
    for (let i = 0; i < cloud.count; i++)
      above[i] =
        position[i * 3 + 1]! + this.offsetM - ground.at(position[i * 3]!, position[i * 3 + 2]!);
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        size: { value: 2 },
        spacing: { value: this.spacingM },
        projScale: { value: 1 },
        offset: { value: this.offsetM },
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
    const attributes = {
      position: new BufferAttribute(position, 3),
      code: new BufferAttribute(code, 1),
      above: new BufferAttribute(above, 1),
    };
    this.boxes = tiles.map(
      (t) =>
        new Box3(
          new Vector3(t.minX, t.zMin + this.offsetM, t.minY),
          new Vector3(t.minX + cloud.tileM, t.zMax + this.offsetM, t.minY + cloud.tileM),
        ),
    );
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

  /** The level of detail and the look for this view; returns the points drawn. */
  update(camera: PerspectiveCamera, settings: LidarSettings, palette: DebugPalette) {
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
    this.drawn = lidarDetail(this.cloud.tiles, this.distance2, shown, settings.budget, this.counts);
    this.runs.forEach((points, r) => {
      if (!points) return;
      points.visible = this.counts[r]! > 0;
      points.geometry.drawRange.count = this.counts[r]!;
    });
    const u = this.material.uniforms;
    u.size!.value = settings.size;
    u.round!.value = settings.size >= 2 ? 1 : 0;
    u.mode!.value = ['class', 'height', 'return'].indexOf(settings.colour);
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
    };
  }

  dispose() {
    for (const geometry of this.geometries) geometry.dispose();
    this.material.dispose();
  }
}

/** Reads, places and tiles LAS files off the main thread; `progress` hears each step. */
export function loadLidar(
  files: readonly File[],
  city: City,
  progress: (text: string) => void,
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
    } satisfies LidarRequest);
  });
}

export interface LidarRequest {
  files: readonly File[];
  geo: GeoReference;
  frame: Bounds;
}
export type LidarMessage =
  | { kind: 'progress'; text: string }
  | { kind: 'done'; cloud: LidarCloud }
  | { kind: 'error'; message: string };
