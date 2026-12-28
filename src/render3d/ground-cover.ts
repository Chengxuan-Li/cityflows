import { latticeUnit } from '../geo/seed';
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
import { modelExtra } from '../render/land-cover';
import type { ClimateZone, Season } from '../render/lighting';
import { leafy } from './crowns';
import { shrubMeshes, type Shrub, type ShrubShape } from './shrubs';
import { finish, type Steps } from './steps';
import type { City } from '../schema';

// The model city's ground cover (docs/decisions/2026-12-09-model-city-style.md): grass tufts,
// wildflowers and shrubs on lawns and meadows near the camera. The tufts cover the grass evenly;
// shrubs and flowers follow noise maps over the world, in thickets and patches, the same on every
// rebuild. The climate sets how much grows and how dry it is, the season the shrubs' colour and
// whether flowers bloom.

type Features = NonNullable<City['context']>['features'];
interface P {
  x: number;
  y: number;
}

/** TASK-593: a lattice hash, no sine. TASK-706: exported, as Frankfurt's tuft tiles place their
 * tufts with it at bake time and in the view (tiled/layers/vegetation/tufts.ts): both change
 * together, and tuft tiles baked with the sine hash before need a rebake. */
export const hash2 = (x: number, y: number) => latticeUnit(x, y);
/** TASK-706: the jittered point of cell (`k`, `m`) of a lattice of side `step`, hashed by the
 * cell's indices rather than its corner's float (a bit hash tells apart corners that a sum and a
 * product reach a rounding apart): every grid that reaches the cell (an area's, the open ground's,
 * a tile's mask, tiled/layers/vegetation/tufts.ts) puts its point at the same place. */
export function latticePoint(k: number, m: number, step: number, salt = 0) {
  return {
    x: k * step + latticeUnit(k, m, salt + 1) * step,
    y: m * step + latticeUnit(k, m, salt + 2) * step,
  };
}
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
/** The noise map that places groves (groves.ts) and shrub thickets: about 0 to 1, groves where
 * it is high, clearings where it is low; large drifts broken up by smaller clumps. */
export function groveDensity(x: number, y: number) {
  return valueNoise(x / 60 - 17, y / 60 + 5) * 0.7 + valueNoise(x / 19 + 31, y / 19 - 9) * 0.3;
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
export const growth: Record<ClimateZone, { amount: number; tuft: [number, number] }> = {
  temperate: { amount: 1, tuft: [0x557f30, 0x8e9450] },
  boreal: { amount: 0.85, tuft: [0x4f7535, 0x86865a] },
  mediterranean: { amount: 0.7, tuft: [0x6b8a3a, 0xb09c5c] },
  arid: { amount: 0.35, tuft: [0x7c8a45, 0xb7a26a] },
  tropical: { amount: 1, tuft: [0x46852b, 0x76913a] },
};
/** The wildflowers' colours by season (none in winter). */
export const wildflowers: Record<Season, number[]> = {
  spring: [0xf2efe6, 0xf0d35a, 0xd98aa3, 0x9f8fd6],
  summer: [0xf2efe6, 0xe6c34a, 0xc8473a, 0x8f86cf],
  autumn: [0xe2cf6a, 0xb1503a],
  winter: [],
};

/** The model city's shrubs in a season, by a uniform value `u`: fresh greens in spring, deeper
 * greens in summer, oranges, reds and browns in autumn with a few evergreens, and in winter bare
 * brown twigs among dark evergreens. Bright enough to read as leaves under the style's light. */
export function modelShrub(season: Season, u: number): { colour: number; shape?: ShrubShape } {
  const of = (list: number[], v: number) =>
    list[Math.min(list.length - 1, Math.floor(v * list.length))]!;
  const evergreen = [0x4f7a3e, 0x557f38, 0x4a7446];
  if (season === 'spring') return { colour: of([0x7fae4a, 0x8fbb55, 0x6f9f45, 0x9cc25e], u) };
  if (season === 'summer') return { colour: of([0x5f8f3a, 0x6c9a44, 0x5a873c, 0x67924a], u) };
  if (season === 'autumn')
    return u < 0.2
      ? { colour: of(evergreen, u / 0.2) }
      : {
          colour: of([0xc0682e, 0xa04a2e, 0xd09a3e, 0x8f5a30, 0x93402c, 0xb8802f], (u - 0.2) / 0.8),
        };
  return u < 0.35
    ? { colour: of([0x2f5536, 0x355c3a, 0x325a33], u / 0.35) }
    : { colour: of([0x7c6a58, 0x8a7864, 0x6e5e4e], (u - 0.35) / 0.65), shape: 'twigs' };
}

/** A tuft: a few thin blades leaning out, in the unit (half a metre tall at scale 1). */
export function tuftGeometry() {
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
  parts: { tufts?: InstancedMesh; blooms?: InstancedMesh; bushes?: Group };
  count: number;
  dispose(): void;
}

/** Grass tufts, flowers and shrubs on the lawns and meadows within `radiusM` of `focus`.
 * - Tufts cover the grass evenly, nearest the focus first, at most `budget`.
 * - Shrubs gather in thickets at the edges of the groves' noise map (groves.ts) and stand alone
 *   here and there; flowers grow in patches of one colour.
 * - Nothing grows where `clear(p, r)` says no: roads, paths, buildings, water, track beds. */
export function groundCover(...args: Parameters<typeof groundCoverSteps>): GroundCover {
  return finish(groundCoverSteps(...args));
}

/** The even tufts' grid cell where `amount` grows, and how many tufts a build keeps at most: the
 * tiled region's tufts (src/tiled/layers/vegetation/tufts.ts) are cells of the same grid. */
export const tuftStep = (amount: number) => 1.1 / Math.sqrt(amount);
export const TUFT_BUDGET = 60000;

/** `groundCover` a column of its grids or a clearance test at a time (steps.ts). */
export function* groundCoverSteps(
  features: Features,
  groundAt: (x: number, z: number) => number,
  focus: P,
  radiusM: number,
  zone: ClimateZone,
  season: Season,
  clear: (p: P, radius: number) => boolean = () => true,
  budget = TUFT_BUDGET,
  /** Open ground outside the green areas that is drawn as lawn (the model city's `openGround`):
   * it takes tufts too, within `openM` of the focus. */
  openAt?: (x: number, y: number) => boolean,
  openM = 260,
): Steps<GroundCover> {
  const { amount, tuft } = growth[zone];
  const tuftSpots: { x: number; y: number; d: number; meadow: number }[] = [],
    blooms: { at: Vector3; s: number; c: Color }[] = [],
    bushes: Shrub[] = [];
  // One even colour, the zone's green turned a little to straw in a dry climate or season.
  const dryness =
    zone === 'arid' ? 0.6 : zone === 'mediterranean' && season === 'summer' ? 0.5 : 0.15;
  const green = new Color(tuft[0]).lerp(new Color(tuft[1]), dryness);
  const palette = wildflowers[season];
  const areas = features
    .filter(
      (f): f is Extract<Features[number], { kind: 'area' }> =>
        f.kind === 'area' && modelExtra(f, 'tufts') && !!f.rings[0],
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

  // Even tufts: a jittered grid, denser where more grows.
  const step = tuftStep(amount);
  // Shrubs and flowers: a coarser grid, by the noise maps.
  const coarse = 2.0;
  for (const { f, ring, minX, minY, maxX, maxY } of areas) {
    yield;
    const holes = f.rings.slice(1);
    const meadow = f.sub === 'meadow' || f.sub === 'grassland' ? 1 : 0;
    const within = (p: P) =>
      Math.hypot(p.x - focus.x, p.y - focus.y) <= radiusM &&
      inside(ring, p) &&
      !holes.some((h) => inside(h, p));
    const on = (p: P, r: number) => within(p) && clear(p, r);
    // The lattice's cells over the whole area (`latticePoint`), but no point made where none can
    // fall within `radiusM`: a large field's grid is millions of points (TASK-523: most of a pan's
    // memory churn).
    const far = (g: number, at: number, cell: number) => Math.abs(g - at) > radiusM + cell;
    for (let k = Math.floor(minX / step); k * step < maxX; k++) {
      if (far(k * step, focus.x, step)) continue;
      for (let m = Math.floor(minY / step); m * step < maxY; m++) {
        if (far(m * step, focus.y, step)) continue;
        const p = latticePoint(k, m, step);
        if (within(p))
          tuftSpots.push({ ...p, d: Math.hypot(p.x - focus.x, p.y - focus.y), meadow });
      }
      yield;
    }
    for (let k = Math.floor(minX / coarse); k * coarse < maxX; k++) {
      if (far(k * coarse, focus.x, coarse)) continue;
      for (let m = Math.floor(minY / coarse); m * coarse < maxY; m++) {
        if (far(m * coarse, focus.y, coarse)) continue;
        const p = latticePoint(k, m, coarse, 2);
        const r = hash2(p.x * 3.7, p.y * 1.9);
        const g = groveDensity(p.x, p.y);
        // Thickets at the groves' edges, an understorey under them, a lone shrub now and then.
        const thicket = Math.max(0, 1 - Math.abs(g - 0.55) / 0.1);
        const chance = amount * (0.02 + 0.55 * thicket + (g > 0.65 ? 0.16 : 0));
        if (r < chance) {
          const s = 0.55 + 0.6 * hash2(p.y, p.x);
          const ok = on(p, s);
          yield;
          if (!ok) continue;
          bushes.push({
            at: new Vector3(p.x, groundAt(p.x, p.y), p.y),
            r: s,
            ...modelShrub(season, hash2(p.x * 0.7 + 3, p.y * 1.3)),
          });
        } else if (
          palette.length &&
          r > 1 - (0.1 + 0.25 * meadow) &&
          valueNoise(p.x / 13 + 4, p.y / 13) > 0.62
        ) {
          const ok = on(p, 0.3);
          yield;
          if (!ok) continue;
          // Flowers come in patches of one colour, by the noise cell they fall in.
          const c = new Color(
            palette[Math.floor(valueNoise(p.x / 9, p.y / 9) * palette.length * 0.999)]!,
          );
          for (let k = 0; k < 4; k++) {
            const q = {
              x: p.x + (hash2(p.x + k, p.y) - 0.5) * 2,
              y: p.y + (hash2(p.y, p.x - k) - 0.5) * 2,
            };
            if (!inside(ring, q)) continue;
            blooms.push({ at: new Vector3(q.x, groundAt(q.x, q.y), q.y), s: 0.6 + 0.5 * r, c });
          }
        }
      }
      yield;
    }
  }
  // Grass on the open ground round the focus that the green areas leave out: the verges, yards
  // and unbuilt plots the ground's shader draws as lawn.
  if (openAt) {
    const inGreen = (p: P) =>
      areas.some(
        (a) =>
          p.x >= a.minX &&
          p.x <= a.maxX &&
          p.y >= a.minY &&
          p.y <= a.maxY &&
          inside(a.ring, p) &&
          !a.f.rings.slice(1).some((h) => inside(h, p)),
      );
    const near = areas.filter((a) => a.d < openM);
    for (let k = Math.floor((focus.x - openM) / step); k * step < focus.x + openM; k++) {
      yield;
      for (let m = Math.floor((focus.y - openM) / step); m * step < focus.y + openM; m++) {
        const p = latticePoint(k, m, step);
        const d = Math.hypot(p.x - focus.x, p.y - focus.y);
        if (d > openM || !openAt(p.x, p.y)) continue;
        if (near.length && inGreen(p)) continue;
        tuftSpots.push({ ...p, d, meadow: 0 });
      }
    }
  }
  // The budget goes to the tufts nearest the focus, so the cover ends in a circle round it. Only
  // the nearest are tested for clearance (the costly test), until the budget is filled.
  tuftSpots.sort((a, b) => a.d - b.d);
  const kept: typeof tuftSpots = [];
  for (let i = 0; i < tuftSpots.length && kept.length < budget; i++) {
    if (clear(tuftSpots[i]!, 0.2)) kept.push(tuftSpots[i]!);
    yield;
  }
  const tufts = kept.map((p) => {
    const r = hash2(p.x * 3.7, p.y * 1.9);
    return {
      at: new Vector3(p.x, groundAt(p.x, p.y), p.y),
      s: (0.75 + 0.25 * p.meadow) * (0.85 + 0.3 * r),
      c: green.clone().multiplyScalar(0.94 + 0.12 * r),
    };
  });

  const group = new Group();
  group.name = 'ground-cover';
  const geometries = {
    tuft: tuftGeometry(),
    bloom: new IcosahedronGeometry(0.09, 0).translate(0, 0.32, 0),
  };
  const meshes: InstancedMesh[] = [];
  const parts: GroundCover['parts'] = {};
  const matrix = new Matrix4(),
    turn = new Quaternion(),
    up = new Vector3(0, 1, 0),
    scale = new Vector3();
  for (const [list, geometry, key] of [
    [tufts, geometries.tuft, 'tufts'],
    [blooms, geometries.bloom, 'blooms'],
  ] as const) {
    if (!list.length) continue;
    // A material each: the styles draw them apart (scene.ts).
    const mesh = new InstancedMesh(geometry, new MeshLambertMaterial(), list.length);
    list.forEach((item, i) => {
      turn.setFromAxisAngle(up, hash2(item.at.x, item.at.z + 1.3) * Math.PI * 2);
      mesh.setMatrixAt(i, matrix.compose(item.at, turn, scale.setScalar(item.s)));
      mesh.setColorAt(i, item.c);
    });
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    meshes.push(mesh);
    parts[key] = mesh;
  }
  // Shrubs painted as the model city's crowns are: one leafy volume of fine flakes.
  const shrubMaterial = leafy(new MeshLambertMaterial(), false, false);
  const shrubs = shrubMeshes(bushes, shrubMaterial);
  if (shrubs.meshes.length) {
    parts.bushes = new Group().add(...shrubs.meshes);
    parts.bushes.name = 'ground-cover-shrubs';
    group.add(parts.bushes);
  }
  return {
    group,
    parts,
    count: tufts.length + blooms.length + bushes.length,
    dispose() {
      group.removeFromParent();
      meshes.forEach((m) => {
        (m.material as MeshLambertMaterial).dispose();
        m.dispose();
      });
      shrubs.dispose();
      shrubMaterial.dispose();
      Object.values(geometries).forEach((g) => g.dispose());
    },
  };
}
