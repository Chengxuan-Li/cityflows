import { latticeUnit } from '../geo/seed';
import {
  BufferGeometry,
  Color,
  ConeGeometry,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshLambertMaterial,
  OctahedronGeometry,
  PlaneGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { coverAxis, landCoverOf } from '../render/land-cover';
import type { QualityPreset, Season } from '../render/lighting';
import type { City } from '../schema';
import { valueNoise } from './ground-cover';
import { finish, type Steps } from './steps';
import { BoxGrid } from '../geo/box-grid';

// Crop plants (docs/findings/2026-12-12-land-cover/README.md): small instanced plants on the fields
// near the camera, in rows along the field's drilling (its long axis, `coverAxis`, on the rows its
// texture draws), shaped and coloured by the crop and the season, with jitter and gaps, the
// tramlines' wheel tracks left bare. They shrink into the field's texture toward the edge of their
// circle; under snow there are none (the scene hides them).

type Features = readonly NonNullable<City['context']>['features'][number][];
type Area = Extract<Features[number], { kind: 'area' }>;
interface P {
  x: number;
  y: number;
}

type Shape = 'tuft' | 'stalk' | 'bush' | 'head' | 'sprout';
/** A crop in a season: its shape, colour, height (m) and, for rapeseed in flower, its tops. */
interface Stand {
  shape: Shape;
  colour: number;
  heightM: number;
  tops?: number;
}
interface Crop {
  /** Every `rows`-th row of the texture's (its period, land-cover.ts), m along a row. */
  rows: number;
  alongM: number;
  /** Rows in beds: of each `bed` rows the last is a path. */
  bed?: number;
  season: Partial<Record<Season, Stand>>;
}
const cereal: Crop = {
  rows: 1,
  alongM: 0.3,
  season: {
    spring: { shape: 'tuft', colour: 0x6f9a3e, heightM: 0.45 },
    summer: { shape: 'tuft', colour: 0xd2b25a, heightM: 0.8 },
    autumn: { shape: 'tuft', colour: 0xc8b27c, heightM: 0.2 },
    winter: { shape: 'sprout', colour: 0x7fa04a, heightM: 0.12 },
  },
};
/** The crops by land cover kind; the others (grass, flowers, ploughed land) grow none. */
export const crops: Record<string, Crop> = {
  farmland: cereal,
  'farmland:cereal': cereal,
  'farmland:maize': {
    rows: 1,
    alongM: 0.4,
    season: {
      spring: { shape: 'sprout', colour: 0x7aa84a, heightM: 0.3 },
      summer: { shape: 'stalk', colour: 0x5e8f36, heightM: 2.2 },
      autumn: { shape: 'stalk', colour: 0xb5a062, heightM: 2.1 },
    },
  },
  'farmland:rapeseed': {
    rows: 2,
    alongM: 0.55,
    season: {
      spring: { shape: 'bush', colour: 0x6f9440, heightM: 1.2, tops: 0xf2d02a },
      summer: { shape: 'bush', colour: 0x8b9450, heightM: 1.3 },
      autumn: { shape: 'bush', colour: 0x5f8a3c, heightM: 0.35 },
      winter: { shape: 'bush', colour: 0x56803a, heightM: 0.25 },
    },
  },
  'farmland:vegetables': {
    rows: 1,
    alongM: 0.45,
    bed: 4,
    season: {
      spring: { shape: 'head', colour: 0x8fb55a, heightM: 0.18 },
      summer: { shape: 'head', colour: 0x6f9a4a, heightM: 0.3 },
      autumn: { shape: 'head', colour: 0x5f8a52, heightM: 0.3 },
    },
  },
  // An allotment's vegetable beds (src/render/allotments.ts): heads on the texture's green rows.
  'allotments:bed': {
    rows: 1,
    alongM: 0.4,
    season: {
      spring: { shape: 'head', colour: 0x8fb55a, heightM: 0.16 },
      summer: { shape: 'head', colour: 0x6f9a4a, heightM: 0.32 },
      autumn: { shape: 'head', colour: 0x6a8a4c, heightM: 0.26 },
    },
  },
  'allotments:bed:potatoes': {
    rows: 1,
    alongM: 0.45,
    season: {
      spring: { shape: 'sprout', colour: 0x86ad55, heightM: 0.15 },
      summer: { shape: 'bush', colour: 0x5f8a3e, heightM: 0.55 },
      autumn: { shape: 'bush', colour: 0x8a8a4e, heightM: 0.35 },
    },
  },
  // Beans and peas up their canes.
  'allotments:bed:beans': {
    rows: 1,
    alongM: 0.4,
    season: {
      spring: { shape: 'sprout', colour: 0x7fa850, heightM: 0.3 },
      summer: { shape: 'stalk', colour: 0x557f34, heightM: 1.9 },
      autumn: { shape: 'stalk', colour: 0x8a8550, heightM: 1.7 },
    },
  },
  'allotments:flowers': {
    rows: 1,
    alongM: 0.35,
    season: {
      spring: { shape: 'bush', colour: 0x6f9a4a, heightM: 0.35 },
      summer: { shape: 'bush', colour: 0x6a9446, heightM: 0.7, tops: 0xe58fb2 },
      autumn: { shape: 'bush', colour: 0x7a8a4a, heightM: 0.6, tops: 0xe0a040 },
    },
  },
  'farmland:young': {
    rows: 2,
    alongM: 0.22,
    season: {
      spring: { shape: 'sprout', colour: 0x8fbf55, heightM: 0.14 },
      summer: { shape: 'sprout', colour: 0x86b450, heightM: 0.18 },
      autumn: { shape: 'sprout', colour: 0x8fbf55, heightM: 0.1 },
      winter: { shape: 'sprout', colour: 0x7fa04a, heightM: 0.08 },
    },
  },
};

/** How far crops grow round the camera's target, m, and how many at most, by preset; none on
 * Low. Custom settings take Balanced's. */
export const cropReach: Record<QualityPreset | 'custom', { radiusM: number; budget: number }> = {
  low: { radiusM: 0, budget: 0 },
  balanced: { radiusM: 90, budget: 30000 },
  custom: { radiusM: 90, budget: 30000 },
  high: { radiusM: 140, budget: 60000 },
  ultra: { radiusM: 200, budget: 100000 },
  cinematic: { radiusM: 200, budget: 100000 },
};

const hash2 = (x: number, y: number) => latticeUnit(x, y);

/** Blades and stalks: finer than a pixel soonest, so lit as the ground and toned toward it. */
const thin = (shape: Shape) => shape === 'tuft' || shape === 'sprout' || shape === 'stalk';

/** The unit shapes (1 m tall), base at 0. */
function shapeGeometry(shape: Shape): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const blade = (lean: number, turn: number, height = 1, width = 0.05) => {
    const g = new ConeGeometry(width, height, 3, 1, true);
    g.translate(0, height / 2, 0);
    g.rotateZ(lean);
    g.rotateY(turn);
    parts.push(g);
  };
  if (shape === 'tuft' || shape === 'sprout')
    for (let i = 0; i < (shape === 'tuft' ? 4 : 3); i++)
      blade(0.18 + 0.1 * (i % 2), (i / 4) * Math.PI * 2, 1, shape === 'tuft' ? 0.06 : 0.1);
  else if (shape === 'stalk') {
    blade(0, 0, 1, 0.04);
    // Long leaves arching out from the stalk.
    for (let i = 0; i < 3; i++) {
      const leaf = new PlaneGeometry(0.12, 0.5);
      leaf.translate(0, 0.25, 0);
      leaf.rotateZ(0.9);
      leaf.translate(0, 0.3 + 0.2 * i, 0);
      leaf.rotateY((i * 2.4) % (Math.PI * 2));
      parts.push(leaf);
    }
  } else if (shape === 'bush')
    parts.push(new OctahedronGeometry(0.5, 0).scale(0.7, 1, 0.7).translate(0, 0.5, 0));
  else parts.push(new OctahedronGeometry(0.5, 0).scale(1.3, 1, 1.3).translate(0, 0.5, 0));
  const flat = parts.map((g) => {
    g.deleteAttribute('uv');
    return g.index ? g.toNonIndexed() : g;
  });
  const merged = mergeGeometries(flat)!;
  // Blades lit as the ground they stand on (every normal up): blade by blade shading would flicker
  // as the camera moves, finer than the pixels; they read by their colour and outline.
  const normals = merged.getAttribute('normal');
  if (thin(shape)) for (let i = 0; i < normals.count; i++) normals.setXYZ(i, 0, 1, 0);
  // White vertex colours, under the plants' own: the drawn styles keep a vertex-coloured
  // marking's colour (style-pass.ts), as the instance colour multiplies it.
  merged.setAttribute(
    'color',
    new Float32BufferAttribute(
      new Float32Array(merged.getAttribute('position').count * 3).fill(1),
      3,
    ),
  );
  parts.forEach((g) => g.dispose());
  flat.forEach((g) => g.dispose());
  return merged;
}

/** A plant shrinks away between these distances from the camera, m: farther its blades would be
 * finer than a pixel, and a moving camera would make them shimmer. */
export const CROP_FADE_M = [30, 50] as const;

/** The plants' material: their own colours, each plant shrinking to its root with the camera's
 * distance (`CROP_FADE_M`); the drawn styles' copies take the same (style-pass.ts). `CF_CROP` tells
 * the drawn styles they are plants (style-looks.ts), and `CF_CROP_BLOOM` that they are flowers.
 * Two for every build, kept. */
const materials: Partial<Record<'plant' | 'bloom', MeshLambertMaterial>> = {};
function cropMaterial(bloom: boolean) {
  const which = bloom ? 'bloom' : 'plant';
  const kept = materials[which];
  if (kept) return kept;
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.defines = bloom ? { CF_CROP: '', CF_CROP_BLOOM: '' } : { CF_CROP: '' };
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
      transformed *= 1.0 - smoothstep(${CROP_FADE_M[0].toFixed(1)}, ${CROP_FADE_M[1].toFixed(1)},
        distance((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, cameraPosition));
      #endif`,
    );
  };
  material.customProgramCacheKey = () => (bloom ? 'crops-bloom' : 'crops');
  return (materials[which] = material);
}

/** The unit shapes, made once and kept. */
const shapes = new Map<Shape, BufferGeometry>();
const shapeOf = (shape: Shape) => {
  let g = shapes.get(shape);
  if (!g) shapes.set(shape, (g = shapeGeometry(shape)));
  return g;
};

export interface Crops {
  group: Group;
  count: number;
  dispose(): void;
}

/** Crop plants on the fields within `radiusM` of `focus`, the nearest first, at most `budget`. */
export function cropPlants(...args: Parameters<typeof cropPlantsSteps>): Crops {
  return finish(cropPlantsSteps(...args));
}

/** A place's fields that grow a crop, found once per feature list: their kind, axis, bounds and a
 * grid of them, so a build visits only the fields round it. */
interface Fields {
  areas: Area[];
  covers: NonNullable<ReturnType<typeof landCoverOf>>[];
  crops: Crop[];
  axes: Float64Array;
  bounds: Float64Array;
  grid: BoxGrid;
}
const fieldsOf = new WeakMap<Features, Fields>();
function fieldIndex(features: Features): Fields {
  let fields = fieldsOf.get(features);
  if (fields) return fields;
  const areas: Area[] = [],
    covers: Fields['covers'] = [],
    kinds: Crop[] = [];
  for (const f of features) {
    if (f.kind !== 'area' || (f.class !== 'landuse' && f.class !== 'green')) continue;
    const cover = landCoverOf(f);
    const crop = cover && crops[cover.key];
    if (!crop) continue;
    areas.push(f);
    covers.push(cover);
    kinds.push(crop);
  }
  const bounds = new Float64Array(areas.length * 4),
    axes = new Float64Array(areas.length).fill(NaN);
  areas.forEach((f, i) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of f.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    bounds[4 * i] = x0;
    bounds[4 * i + 1] = y0;
    bounds[4 * i + 2] = x1;
    bounds[4 * i + 3] = y1;
  });
  fields = { areas, covers, crops: kinds, axes, bounds, grid: new BoxGrid(bounds, 256) };
  fieldsOf.set(features, fields);
  return fields;
}

/** A growable typed array. */
function grow<T extends Float64Array | Int32Array>(array: T, n: number, make: (n: number) => T): T {
  if (array.length >= n) return array;
  const grown = make(Math.max(n, array.length * 2));
  grown.set(array);
  return grown;
}

/** The plants found so far: per plant x, y, its size, its field's colour, its stand, and its
 * distance; with the scan lines' scratch. Grown as needed. */
interface Found {
  plants: Float64Array;
  count: number;
  edges: Float64Array;
  crossings: Float64Array;
}
const PLANT = 6;

/** `cropPlants` a field at a time (steps.ts). Each field's rows are cut by its outline as scan
 * lines (no test a plant), in typed arrays grown as needed: nothing is allocated a plant
 * (TASK-523). The work is in plain functions: a generator's own numbers are boxed. */
export function* cropPlantsSteps(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: P,
  radiusM: number,
  season: Season,
  budget: number,
  /** For a drawn style, whose ground takes the kinds' model colours. */
  drawn = false,
): Steps<Crops> {
  const fields = fieldIndex(features);
  // The fields round the focus, in the place's order.
  const near: number[] = [];
  fields.grid.forEach(
    focus.x - radiusM,
    focus.y - radiusM,
    focus.x + radiusM,
    focus.y + radiusM,
    (i) => void near.push(i),
  );
  near.sort((a, b) => a - b);
  const stands: Stand[] = [];
  const found: Found = {
    plants: new Float64Array(4096 * PLANT),
    count: 0,
    edges: new Float64Array(256),
    crossings: new Float64Array(16),
  };
  for (const i of near) {
    const stand = fields.crops[i]!.season[season];
    if (!stand) continue;
    let standIndex = stands.indexOf(stand);
    if (standIndex < 0) standIndex = stands.push(stand) - 1;
    scanField(fields, i, standIndex, focus, radiusM, drawn, found);
    yield;
  }
  const limit = budgetLimit(found, budget, radiusM);
  yield;
  return plantMeshes(found, stands, limit, radiusM, groundAt, drawn);
}

/** Field `i`'s plants within `radiusM` of `focus`, into `found`. */
function scanField(
  fields: Fields,
  i: number,
  standIndex: number,
  focus: P,
  radiusM: number,
  drawn: boolean,
  found: Found,
) {
  const crop = fields.crops[i]!,
    cover = fields.covers[i]!,
    area = fields.areas[i]!;
  if (Number.isNaN(fields.axes[i]!)) fields.axes[i] = coverAxis(area.rings[0]!);
  const axis = fields.axes[i]!;
  const c = Math.cos(axis),
    s = Math.sin(axis);
  // Along (u) and across (v) the field, as the texture's frame (land-cover.ts's cfCover).
  const period = cover.type.periodM,
    tram = cover.type.tramM ?? 0;
  const step = period * crop.rows;
  const fu = c * focus.x + s * focus.y,
    fv = -s * focus.x + c * focus.y;
  // Every edge of every ring in (u, v), for the scan lines.
  let e = 0;
  for (const r of area.rings) {
    const edges = (found.edges = grow(found.edges, e + 4 * r.length, f64));
    for (let k = 0; k + 1 < r.length; k++) {
      const a = r[k]!,
        b = r[k + 1]!;
      edges[e++] = c * a.x + s * a.y;
      edges[e++] = -s * a.x + c * a.y;
      edges[e++] = c * b.x + s * b.y;
      edges[e++] = -s * b.x + c * b.y;
    }
  }
  const colour = drawn ? cover.type.model : cover.type.light;
  // The rows between the texture's soil lines, the nearest to the focus first.
  const first = Math.ceil((fv - radiusM) / step - 0.5),
    last = Math.floor((fv + radiusM) / step - 0.5);
  for (let row = first; row <= last; row++) {
    if (crop.bed && ((row % crop.bed) + crop.bed) % crop.bed === crop.bed - 1) continue;
    const v = (row + 0.5) * step;
    // The tramlines' wheel tracks, 1 m either side of each centre, stay bare.
    if (tram > 0) {
      const d = Math.abs(((((v / tram + 0.5) % 1) + 1) % 1) - 0.5) * tram;
      if (Math.abs(d - 1) < 0.35) continue;
    }
    const half = Math.sqrt(Math.max(0, radiusM * radiusM - (v - fv) * (v - fv)));
    if (half)
      scanRow(found, e, v, half, fu, c, s, step, crop.alongM, focus, radiusM, colour, standIndex);
  }
}

const f64 = (n: number) => new Float64Array(n),
  i32 = (n: number) => new Int32Array(n);

/** One row's plants (at `v` across the field, within `half` of `fu` along it), into `found`: a
 * function of its own, called row by row, so the engine optimises it whole. */
function scanRow(
  found: Found,
  e: number,
  v: number,
  half: number,
  fu: number,
  c: number,
  s: number,
  step: number,
  alongM: number,
  focus: P,
  radiusM: number,
  colour: number,
  standIndex: number,
) {
  const edges = found.edges;
  // The row's crossings with the outline, in order as they come (a handful a row).
  let n = 0;
  for (let k = 0; k < e; k += 4) {
    const v0 = edges[k + 1]!,
      v1 = edges[k + 3]!;
    if (v0 > v === v1 > v) continue;
    const crossings = (found.crossings = grow(found.crossings, n + 1, f64));
    const u = edges[k]! + ((v - v0) / (v1 - v0)) * (edges[k + 2]! - edges[k]!);
    let at = n++;
    while (at > 0 && crossings[at - 1]! > u) {
      crossings[at] = crossings[at - 1]!;
      at--;
    }
    crossings[at] = u;
  }
  const crossings = found.crossings;
  for (let k = 0; k + 1 < n; k += 2) {
    const from = Math.max(crossings[k]!, fu - half),
      to = Math.min(crossings[k + 1]!, fu + half);
    // TASK-706: each plant's place along the row a product, not a running sum: `hash2` hashes the
    // float's bits, and a sum started elsewhere (round another focus) ends a rounding apart.
    for (let q = Math.ceil(from / alongM); q * alongM < to; q++) {
      const u = q * alongM;
      const jitterU = u + (hash2(u, v) - 0.5) * 0.5 * alongM;
      const jitterV = v + (hash2(v, u) - 0.5) * 0.12 * step;
      const x = c * jitterU - s * jitterV,
        y = s * jitterU + c * jitterV;
      // Gaps: thin and missing patches where the noise is low.
      const gap = valueNoise(x / 7 + 3.1, y / 7 - 1.7) * 0.7 + hash2(x * 3.1, y * 1.7) * 0.3;
      if (gap < 0.22) continue;
      const dx = x - focus.x,
        dy = y - focus.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > radiusM) continue;
      const plants = (found.plants = grow(found.plants, (found.count + 1) * PLANT, f64));
      const o = found.count++ * PLANT;
      plants[o] = x;
      plants[o + 1] = y;
      plants[o + 2] = 0.75 + 0.5 * hash2(y, x) * Math.min(1, (gap - 0.22) * 4);
      plants[o + 3] = colour;
      plants[o + 4] = standIndex;
      plants[o + 5] = d;
    }
  }
}

/** The budget goes to the nearest: the distance each plant must be within. */
function budgetLimit(found: Found, budget: number, radiusM: number) {
  if (found.count <= budget) return radiusM + 1;
  const all = new Float64Array(found.count);
  for (let k = 0; k < found.count; k++) all[k] = found.plants[k * PLANT + 5]!;
  all.sort();
  return all[budget]!;
}

/** The plants as instanced meshes, a stand (and its tops) at a time. */
function plantMeshes(
  found: Found,
  stands: Stand[],
  limit: number,
  radiusM: number,
  groundAt: (x: number, z: number) => number,
  drawn: boolean,
): Crops {
  const { plants, count } = found;
  const group = new Group();
  group.name = 'crops';
  const meshes: InstancedMesh[] = [];
  const tint = new Color(),
    ground = new Color();
  // Shrinking into the texture over the outer third of their circle; gone before its edge.
  const reach = Math.min(limit, radiusM);
  const fade = (d: number) => Math.min(1, Math.max(0, (reach - d) / (0.35 * reach)));
  let kept = new Int32Array(1024);
  let total = 0;
  for (let si = 0; si < stands.length; si++) {
    const stand = stands[si]!;
    let m = 0;
    for (let k = 0; k < count; k++) {
      const o = k * PLANT;
      if (plants[o + 4] !== si) continue;
      const d = plants[o + 5]!;
      if (d < limit && fade(d) > 0.08) {
        kept = grow(kept, m + 1, i32);
        kept[m++] = k;
      }
    }
    if (!m) continue;
    const layers: [Shape, number, number][] = [[stand.shape, stand.colour, 1]];
    // The same flowers in every style: the drawn styles make up for their light (style-looks.ts).
    if (stand.tops) layers.push(['head', stand.tops, 0.5]);
    for (const [shape, hex, size] of layers) {
      const mesh = new InstancedMesh(shapeOf(shape), cropMaterial(size < 1), m);
      const matrices = mesh.instanceMatrix.array as Float32Array;
      const colours = new Float32Array(m * 3);
      const toned = size < 1 || !thin(shape) ? 0 : drawn ? 0.3 : 0.15;
      for (let n = 0; n < m; n++) {
        const o = kept[n]! * PLANT;
        const x = plants[o]!,
          y = plants[o + 1]!,
          f = fade(plants[o + 5]!) * plants[o + 2]!;
        const h = stand.heightM * f,
          w = (stand.shape === 'bush' || stand.shape === 'head' ? stand.heightM : 1) * f;
        const turn = hash2(x + 1.3, y) * Math.PI * 2;
        const cs = Math.cos(turn),
          sn = Math.sin(turn);
        const sx = w * size,
          sy = h * size;
        // Column-major: rotation about y, then scale; the tops sit on the bush.
        const q = n * 16;
        matrices[q] = cs * sx;
        matrices[q + 2] = -sn * sx;
        matrices[q + 5] = sy;
        matrices[q + 8] = sn * sx;
        matrices[q + 10] = cs * sx;
        matrices[q + 12] = x;
        matrices[q + 13] = groundAt(x, y) + (size < 1 ? h * 0.75 : 0);
        matrices[q + 14] = y;
        matrices[q + 15] = 1;
        // Part of the way to the field's own colour in the style, so the rows read without a
        // speckle of strong contrasts that would flicker as the camera moves.
        tint
          .setHex(hex)
          .lerp(ground.setHex(plants[o + 3]!), toned)
          .multiplyScalar(0.94 + 0.12 * hash2(y * 2.3, x));
        colours[n * 3] = tint.r;
        colours[n * 3 + 1] = tint.g;
        colours[n * 3 + 2] = tint.b;
      }
      mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.name = `crops ${shape}`;
      group.add(mesh);
      meshes.push(mesh);
      total += m;
    }
  }
  return {
    group,
    count: total,
    dispose() {
      group.removeFromParent();
      // The shapes and materials are kept for the next build.
      for (const m of meshes) m.dispose();
    },
  };
}
