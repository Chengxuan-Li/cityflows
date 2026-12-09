import {
  BufferGeometry,
  Color,
  ConeGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ClimateZone, Season } from '../render/lighting';
import type { City } from '../schema';

// The model city's ground cover (docs/decisions/2026-12-09-model-city-style.md): grass tufts,
// wildflowers and low shrubs on lawns and meadows near the camera. Where they grow comes from a
// noise map over the world, not a scatter: dense drifts and bare stretches, the same on every
// rebuild. The climate sets how much grows and how dry it is, the season whether it flowers.

type Features = NonNullable<City['context']>['features'];
interface P {
  x: number;
  y: number;
}

const hash2 = (x: number, y: number) => {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
/** Smooth value noise, 0 to 1. */
export function valueNoise(x: number, y: number) {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  let fx = x - ix,
    fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy),
    b = hash2(ix + 1, iy),
    c = hash2(ix, iy + 1),
    d = hash2(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
/** The noise map that places the cover: drifts tens of metres across, broken up finer. */
export function coverDensity(x: number, y: number) {
  return valueNoise(x / 31, y / 31) * 0.65 + valueNoise(x / 7.7 + 13, y / 7.7 - 5) * 0.35;
}

function inside(ring: readonly P[], p: P) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}

/** How much grows in a zone (0 to 1), and the tuft colours, green to straw. */
const growth: Record<ClimateZone, { amount: number; tuft: [number, number] }> = {
  temperate: { amount: 1, tuft: [0x557f30, 0x8e9450] },
  boreal: { amount: 0.85, tuft: [0x4f7535, 0x86865a] },
  mediterranean: { amount: 0.7, tuft: [0x6b8a3a, 0xb09c5c] },
  arid: { amount: 0.35, tuft: [0x7c8a45, 0xb7a26a] },
  tropical: { amount: 1, tuft: [0x46852b, 0x76913a] },
};
const flowers: Record<Season, number[]> = {
  spring: [0xf2efe6, 0xf0d35a, 0xd98aa3, 0x9f8fd6],
  summer: [0xf2efe6, 0xe6c34a, 0xc8473a, 0x8f86cf],
  autumn: [0xe2cf6a, 0xb1503a],
  winter: [],
};
const shrubs: Record<Season, number[]> = {
  spring: [0x4c6b37, 0x5a7440],
  summer: [0x405a34, 0x4d6338],
  autumn: [0x5d5a34, 0x7a5530],
  winter: [0x4e5040, 0x5a5648],
};

/** A tuft: a few thin blades leaning out, in the unit (half a metre tall at scale 1). */
function tuftGeometry() {
  const blades: BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const g = new ConeGeometry(0.035, 0.5, 3, 1, true);
    g.deleteAttribute('uv');
    g.translate(0, 0.25, 0);
    g.rotateZ(0.55 + 0.12 * (i % 2));
    g.rotateY(a);
    blades.push(g.toNonIndexed());
  }
  const g = mergeGeometries(blades)!;
  blades.forEach((b) => b.dispose());
  return g;
}

export interface GroundCover {
  group: Group;
  /** The tufts (drawn as the ground they grow from), flowers and shrubs, for the styles. */
  parts: { tufts?: InstancedMesh; blooms?: InstancedMesh; bushes?: InstancedMesh };
  count: number;
  dispose(): void;
}

/** Tufts, flowers and low shrubs on the grass within `radiusM` of `focus`, where the noise map
 * is dense enough; at most `budget` in all. */
export function groundCover(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: P,
  radiusM: number,
  zone: ClimateZone,
  season: Season,
  budget = 24000,
): GroundCover {
  const { amount, tuft } = growth[zone];
  const tufts: { at: Vector3; s: number; c: Color }[] = [],
    blooms: { at: Vector3; s: number; c: Color }[] = [],
    bushes: { at: Vector3; s: number; c: Color }[] = [];
  const green = new Color(tuft[0]),
    straw = new Color(tuft[1]);
  const dryness =
    zone === 'arid' ? 0.7 : zone === 'mediterranean' && season === 'summer' ? 0.6 : 0.2;
  const palette = flowers[season],
    shrubColours = shrubs[season];
  // Nearest areas first, so the budget goes where the camera looks.
  const areas = features
    .filter(
      (f): f is Extract<Features[number], { kind: 'area' }> =>
        f.kind === 'area' &&
        f.class === 'green' &&
        f.sub !== 'pitch' &&
        f.sub !== 'wood' &&
        f.sub !== 'forest' &&
        !!f.rings[0],
    )
    .map((f) => {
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
      const d = Math.hypot(
        Math.max(minX - focus.x, 0, focus.x - maxX),
        Math.max(minY - focus.y, 0, focus.y - maxY),
      );
      return { f, ring, minX, minY, maxX, maxY, d };
    })
    .filter((a) => a.d < radiusM)
    .sort((a, b) => a.d - b.d);

  const step = 1.6;
  let used = 0;
  for (const { f, ring, minX, minY, maxX, maxY } of areas) {
    if (used >= budget) break;
    const holes = f.rings.slice(1);
    const meadow = f.sub === 'meadow' ? 1 : 0;
    // A lawn is mown: fewer tufts, only at its rough edges and in the drifts.
    const threshold = 0.62 - 0.18 * meadow - 0.1 * (amount - 0.5);
    for (let gx = Math.floor(minX / step) * step; gx < maxX && used < budget; gx += step)
      for (let gy = Math.floor(minY / step) * step; gy < maxY && used < budget; gy += step) {
        // Jittered on the grid, by world position, so it holds across rebuilds.
        const p = { x: gx + hash2(gx, gy) * step, y: gy + hash2(gy + 7, gx - 3) * step };
        if (Math.hypot(p.x - focus.x, p.y - focus.y) > radiusM) continue;
        const n = coverDensity(p.x, p.y);
        if (n < threshold) continue;
        if (!inside(ring, p) || holes.some((h) => inside(h, p))) continue;
        const r = hash2(p.x * 3.7, p.y * 1.9);
        const at = new Vector3(p.x, groundAt(p.x, p.y), p.y);
        const dry = Math.min(1, dryness * (0.6 + 0.8 * valueNoise(p.x / 19, p.y / 19)));
        if (r < 0.06 * amount && n > threshold + 0.12) {
          const c = new Color(shrubColours[Math.floor(r * 1000) % shrubColours.length]!);
          bushes.push({ at, s: 0.5 + 0.6 * hash2(p.y, p.x), c });
        } else if (palette.length && r > 1 - (0.08 + 0.12 * meadow) && n > threshold + 0.05) {
          // Flowers come in patches of one colour, by the noise cell they fall in.
          const c = new Color(
            palette[Math.floor(valueNoise(p.x / 9, p.y / 9) * palette.length * 0.999)]!,
          );
          blooms.push({ at, s: 0.6 + 0.5 * r, c });
        } else {
          const c = green
            .clone()
            .lerp(straw, dry)
            .multiplyScalar(0.85 + 0.3 * r);
          tufts.push({
            at,
            s: (0.6 + 0.7 * (n - threshold) * 2 + 0.3 * meadow) * (0.8 + 0.4 * r),
            c,
          });
        }
        used++;
      }
  }

  const group = new Group();
  group.name = 'ground-cover';
  const geometries = {
    tuft: tuftGeometry(),
    bloom: new IcosahedronGeometry(0.09, 0).translate(0, 0.32, 0),
    bush: new IcosahedronGeometry(0.6, 1).scale(1, 0.7, 1).translate(0, 0.3, 0),
  };
  const meshes: InstancedMesh[] = [];
  const parts: GroundCover['parts'] = {};
  const matrix = new Matrix4(),
    turn = new Quaternion(),
    up = new Vector3(0, 1, 0),
    scale = new Vector3();
  for (const [list, geometry, shadows, key] of [
    [tufts, geometries.tuft, false, 'tufts'],
    [blooms, geometries.bloom, false, 'blooms'],
    [bushes, geometries.bush, true, 'bushes'],
  ] as const) {
    if (!list.length) continue;
    // A material each: the styles draw the three apart (scene.ts).
    const mesh = new InstancedMesh(geometry, new MeshLambertMaterial(), list.length);
    list.forEach((item, i) => {
      turn.setFromAxisAngle(up, hash2(i, 1.3) * Math.PI * 2);
      mesh.setMatrixAt(i, matrix.compose(item.at, turn, scale.setScalar(item.s)));
      mesh.setColorAt(i, item.c);
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    meshes.push(mesh);
    parts[key] = mesh;
  }
  return {
    group,
    parts,
    count: used,
    dispose() {
      group.removeFromParent();
      meshes.forEach((m) => {
        (m.material as MeshLambertMaterial).dispose();
        m.dispose();
      });
      Object.values(geometries).forEach((g) => g.dispose());
    },
  };
}
