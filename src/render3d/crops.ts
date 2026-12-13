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

// Crop plants (docs/findings/2026-12-12-land-cover/README.md): small instanced plants on the fields
// near the camera, in rows along the field's drilling (its long axis, `coverAxis`, on the rows its
// texture draws), shaped and coloured by the crop and the season, with jitter and gaps, the
// tramlines' wheel tracks left bare. They shrink into the field's texture toward the edge of their
// circle; under snow there are none (the scene hides them).

type Features = NonNullable<City['context']>['features'];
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

const hash2 = (x: number, y: number) => {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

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
 * the drawn styles they are plants (style-looks.ts), and `CF_CROP_BLOOM` that they are flowers. */
function cropMaterial(bloom: boolean) {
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
  return material;
}

export interface Crops {
  group: Group;
  count: number;
  dispose(): void;
}

/** Crop plants on the fields within `radiusM` of `focus`, the nearest first, at most `budget`. */
export function cropPlants(...args: Parameters<typeof cropPlantsSteps>): Crops {
  return finish(cropPlantsSteps(...args));
}

/** `cropPlants` a field at a time (steps.ts). Each field's rows are cut by its outline as scan
 * lines (no test a plant), in typed arrays. */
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
  // Per stand (crop and shape), per plant: x, y, its size, its field's colour.
  const stands = new Map<Stand, { at: number[]; distance: number[] }>();
  const fields = features.filter(
    (f): f is Area => f.kind === 'area' && (f.class === 'landuse' || f.class === 'green'),
  );
  for (const f of fields) {
    const cover = landCoverOf(f);
    const crop = cover && crops[cover.key];
    const stand = crop?.season[season];
    if (!crop || !stand) continue;
    const ring = f.rings[0]!;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const boxDistance = Math.hypot(
      Math.max(minX - focus.x, 0, focus.x - maxX),
      Math.max(minY - focus.y, 0, focus.y - maxY),
    );
    if (boxDistance > radiusM) continue;
    const axis = coverAxis(ring);
    const c = Math.cos(axis),
      s = Math.sin(axis);
    // Along (u) and across (v) the field, as the texture's frame (land-cover.ts's cfCover).
    const toU = (x: number, y: number) => c * x + s * y,
      toV = (x: number, y: number) => -s * x + c * y;
    const period = cover.type.periodM,
      tram = cover.type.tramM ?? 0;
    const step = period * crop.rows;
    const fu = toU(focus.x, focus.y),
      fv = toV(focus.x, focus.y);
    // Every edge of every ring in (u, v), for the scan lines.
    const edges: number[] = [];
    for (const r of f.rings)
      for (let k = 0; k + 1 < r.length; k++)
        edges.push(
          toU(r[k]!.x, r[k]!.y),
          toV(r[k]!.x, r[k]!.y),
          toU(r[k + 1]!.x, r[k + 1]!.y),
          toV(r[k + 1]!.x, r[k + 1]!.y),
        );
    const list = stands.get(stand) ?? { at: [], distance: [] };
    stands.set(stand, list);
    const crossings: number[] = [];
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
      const half = Math.sqrt(Math.max(0, radiusM * radiusM - (v - fv) ** 2));
      if (!half) continue;
      crossings.length = 0;
      for (let e = 0; e < edges.length; e += 4) {
        const v0 = edges[e + 1]!,
          v1 = edges[e + 3]!;
        if (v0 > v === v1 > v) continue;
        crossings.push(edges[e]! + ((v - v0) / (v1 - v0)) * (edges[e + 2]! - edges[e]!));
      }
      crossings.sort((a, b) => a - b);
      for (let k = 0; k + 1 < crossings.length; k += 2) {
        const from = Math.max(crossings[k]!, fu - half),
          to = Math.min(crossings[k + 1]!, fu + half);
        for (let u = Math.ceil(from / crop.alongM) * crop.alongM; u < to; u += crop.alongM) {
          const jitterU = u + (hash2(u, v) - 0.5) * 0.5 * crop.alongM;
          const jitterV = v + (hash2(v, u) - 0.5) * 0.12 * step;
          const x = c * jitterU - s * jitterV,
            y = s * jitterU + c * jitterV;
          // Gaps: thin and missing patches where the noise is low.
          const gap = valueNoise(x / 7 + 3.1, y / 7 - 1.7) * 0.7 + hash2(x * 3.1, y * 1.7) * 0.3;
          if (gap < 0.22) continue;
          const d = Math.hypot(x - focus.x, y - focus.y);
          if (d > radiusM) continue;
          list.at.push(
            x,
            y,
            0.75 + 0.5 * hash2(y, x) * Math.min(1, (gap - 0.22) * 4),
            drawn ? cover.type.model : cover.type.light,
          );
          list.distance.push(d);
        }
      }
    }
    yield;
  }
  // The budget goes to the nearest: a distance each stand's plants must be within.
  let total = 0;
  for (const { distance } of stands.values()) total += distance.length;
  let limit = radiusM + 1;
  if (total > budget) {
    const all = new Float64Array(total);
    let i = 0;
    for (const { distance } of stands.values()) for (const d of distance) all[i++] = d;
    all.sort();
    limit = all[budget]!;
  }
  yield;
  const group = new Group();
  group.name = 'crops';
  const geometries = new Map<Shape, BufferGeometry>();
  const geometryOf = (shape: Shape) => {
    let g = geometries.get(shape);
    if (!g) geometries.set(shape, (g = shapeGeometry(shape)));
    return g;
  };
  const meshes: InstancedMesh[] = [];
  const colour = new Color(),
    ground = new Color();
  let count = 0;
  for (const [stand, { at, distance }] of stands) {
    const kept: number[] = [];
    // Shrinking into the texture over the outer third of their circle; gone before its edge.
    const reach = Math.min(limit, radiusM);
    const fade = (d: number) => Math.min(1, Math.max(0, (reach - d) / (0.35 * reach)));
    for (let i = 0; i < distance.length; i++)
      if (distance[i]! < limit && fade(distance[i]!) > 0.08) kept.push(i);
    if (!kept.length) continue;
    const layers: [Shape, number, number][] = [[stand.shape, stand.colour, 1]];
    // The same flowers in every style: the drawn styles make up for their light (style-looks.ts).
    if (stand.tops) layers.push(['head', stand.tops, 0.5]);
    for (const [shape, hex, size] of layers) {
      const mesh = new InstancedMesh(geometryOf(shape), cropMaterial(size < 1), kept.length);
      const matrices = mesh.instanceMatrix.array as Float32Array;
      const colours = new Float32Array(kept.length * 3);
      kept.forEach((i, n) => {
        const x = at[4 * i]!,
          y = at[4 * i + 1]!,
          f = fade(distance[i]!) * at[4 * i + 2]!;
        const h = stand.heightM * f,
          w = (stand.shape === 'bush' || stand.shape === 'head' ? stand.heightM : 1) * f;
        const turn = hash2(x + 1.3, y) * Math.PI * 2;
        const cs = Math.cos(turn),
          sn = Math.sin(turn);
        const sx = w * size,
          sy = h * size;
        // Column-major: rotation about y, then scale; the tops sit on the bush.
        const o = n * 16;
        matrices[o] = cs * sx;
        matrices[o + 2] = -sn * sx;
        matrices[o + 5] = sy;
        matrices[o + 8] = sn * sx;
        matrices[o + 10] = cs * sx;
        matrices[o + 12] = x;
        matrices[o + 13] = groundAt(x, y) + (size < 1 ? h * 0.75 : 0);
        matrices[o + 14] = y;
        matrices[o + 15] = 1;
        // Part of the way to the field's own colour in the style, so the rows read without a
        // speckle of strong contrasts that would flicker as the camera moves.
        colour
          .setHex(hex)
          .lerp(ground.setHex(at[4 * i + 3]!), size < 1 || !thin(shape) ? 0 : drawn ? 0.3 : 0.15)
          .multiplyScalar(0.94 + 0.12 * hash2(y * 2.3, x));
        colours.set([colour.r, colour.g, colour.b], n * 3);
      });
      mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.name = `crops ${shape}`;
      group.add(mesh);
      meshes.push(mesh);
      count += kept.length;
    }
  }
  return {
    group,
    count,
    dispose() {
      group.removeFromParent();
      for (const m of meshes) {
        (m.material as MeshLambertMaterial).dispose();
        m.dispose();
      }
      for (const g of geometries.values()) g.dispose();
    },
  };
}
