/** The water of a tile of the plain town on ground with heights: its surface, its banks and its piers, by
 * the app's own code (render3d/water.ts), at the level that the full piece has too (water-level.ts). No
 * DOM: it runs in the tile's worker. In the tile's frame, metres. */
import { type BufferGeometry, type InstancedMesh, type Mesh, MeshLambertMaterial } from 'three';
import type { Vec2 } from '../../geo/vec2';
import { mapPalettes, overWater } from '../../render/style';
import { createTerrain, type Terrain } from '../../render3d/terrain';
import { banksWithin, buildWater } from '../../render3d/water';
import type { ContextFeature, Road, WalkLink } from '../../schema/city';
import { arraysOf, packed, type Arrays } from './arrays';
import { merged } from './laid';
import type { Grid } from './land';
import { joinedArrays } from './roofs';
import { levelIn, type WaterGrid } from './water-level';

/** A tile's shores are made so far over its edge, metres, so that both tiles make the same at it: no bank
 * reaches further into the water. */
export const ROUND_M = 60;
/** And the water goes on over it so far: nothing shows between two tiles'. */
const OVER_M = 0.3;

/** The water, as loose triangles without an `index`: at each corner its current and how far the wind blows
 * over it, metres. */
export interface Surface {
  corners: Float32Array;
  fetch: Float32Array;
  flow?: Float32Array;
  index?: Uint32Array;
}
export interface Shores {
  water: Surface;
  /** The walls, slopes and beaches beside it, coloured by corner. */
  banks?: Arrays;
  /** Piers on their piles, weirs and dams. */
  docks?: Arrays;
}

const kinds = new Set(['water', 'waterway', 'weir', 'dam', 'lock_gate']);
const isShore = (f: ContextFeature) => kinds.has(f.class) || overWater(f);

/** The ground with the water cut out, which knows the water's level. `around`: what the map has to
 * `ROUND_M` over the tile's edge. */
export function shoreTerrain(grid: Grid, level: WaterGrid, around: readonly ContextFeature[]) {
  const terrain = createTerrain(grid, around.filter(isShore));
  terrain.waterAt = levelIn(level);
  return terrain;
}

/** Whether a place lies in the water that is cut out. */
export const wetIn =
  ({ patchAreas, patches }: Terrain) =>
  (p: Vec2) =>
    !!patchAreas
      ?.near(p.x, p.y, p.x, p.y)
      .some((area) => patches[area]!.water && patchAreas.contains(area, p));

/** A street or a path as what stands beside the water: it walls the bank. */
export interface Beside {
  kind: string;
  line: Vec2[];
  wide: number;
  /** Of a street. */
  pavement: number | undefined;
  rail: boolean;
}

export function shoresOf(
  terrain: Terrain,
  features: readonly ContextFeature[],
  ways: readonly Beside[],
  half: number,
): Shores {
  const roads = ways.flatMap(({ line, wide, pavement }) =>
    pavement === undefined
      ? []
      : [{ centerline: line, lanes: [{ widthM: wide }] } as unknown as Road],
  );
  const walks = ways.flatMap(({ kind, line, pavement, rail }) =>
    pavement === undefined && !rail ? [{ kind, line } as unknown as WalkLink] : [],
  );
  const water = buildWater(
    { ...roads } as unknown as Record<string, Road>,
    features,
    mapPalettes.light,
    walks,
    terrain,
  );
  if (water.empty) return { water: { corners: new Float32Array(), fetch: new Float32Array() } };
  banksWithin(water, { min: { x: -half, y: -half }, max: { x: half, y: half } });
  const { body, surface, wallVertices } = water;
  const arrays = arraysOf(body.geometry);
  const banks = Object.fromEntries(
    ['position', 'normal', 'color'].map((name) => [
      name,
      { array: arrays[name]!.array.subarray(0, 3 * wallVertices), itemSize: 3 },
    ]),
  );
  const docks = meshesIn(body, half);
  return {
    water: clipped(surface.geometry, half + OVER_M),
    ...withCorners('banks', drawn(banks)),
    ...withCorners('docks', docks),
  };
}
const withCorners = (name: 'banks' | 'docks', mesh: Arrays | undefined) =>
  mesh?.position!.array.length ? { [name]: merged(packed(mesh)) } : {};

/** Loose triangles without those that have no area. */
function drawn(mesh: Arrays): Arrays {
  const at = mesh.position!.array;
  const keep: number[] = [];
  for (let i = 0; i < at.length; i += 9)
    if ([0, 1, 2].some((k) => at[i + k] !== at[i + 3 + k] || at[i + k] !== at[i + 6 + k]))
      keep.push(i);
  return Object.fromEntries(
    Object.entries(mesh).map(([name, { array }]) => {
      const out = new Float32Array(keep.length * 9);
      keep.forEach((i, n) => out.set(array.subarray(i, i + 9), 9 * n));
      return [name, { array: out, itemSize: 3 }];
    }),
  );
}

/** What stands on the water in the tile, each triangle with its colours: the piles are many of one mesh. */
function meshesIn(body: Mesh, half: number): Arrays | undefined {
  let all: Arrays | undefined;
  for (const group of body.children)
    group.traverse((one) => {
      const mesh = one as Mesh | InstancedMesh;
      // Foam and what lies under the water are half clear, which a tile's one material is not.
      if (!mesh.isMesh || !(mesh.material instanceof MeshLambertMaterial)) return;
      if (mesh.material.alphaHash || mesh.material.transparent) return;
      const part = looseOf(mesh, half);
      all = all ? joinedArrays(all, part) : part;
    });
  return all;
}
function looseOf(mesh: Mesh | InstancedMesh, half: number): Arrays {
  const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const [at, up, tone] = ['position', 'normal', 'color'].map((name) => geometry.getAttribute(name));
  const { color } = mesh.material as MeshLambertMaterial;
  const places =
    'instanceMatrix' in mesh
      ? Array.from({ length: mesh.count }, (_, i) =>
          mesh.instanceMatrix.array.slice(16 * i, 16 * i + 16),
        )
      : [Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)];
  const out = { position: [] as number[], normal: [] as number[], color: [] as number[] };
  for (const m of places)
    for (let i = 0; i < at!.count; i += 3) {
      const corners = [i, i + 1, i + 2].map((k) => {
        const [x, y, z] = [at!.getX(k), at!.getY(k), at!.getZ(k)];
        return [0, 1, 2].map((r) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!);
      }) as [number, number, number][];
      const middle = [0, 2].map((r) => (corners[0]![r]! + corners[1]![r]! + corners[2]![r]!) / 3);
      if (middle.some((n) => Math.abs(n) > half)) continue;
      corners.forEach((corner, n) => {
        out.position.push(...corner);
        // None is turned: they are only moved and drawn out upward.
        out.normal.push(up?.getX(i + n) ?? 0, up?.getY(i + n) ?? 1, up?.getZ(i + n) ?? 0);
        out.color.push(
          color.r * (tone?.getX(i + n) ?? 1),
          color.g * (tone?.getY(i + n) ?? 1),
          color.b * (tone?.getZ(i + n) ?? 1),
        );
      });
    }
  return Object.fromEntries(
    Object.entries(out).map(([name, list]) => [
      name,
      { array: Float32Array.from(list), itemSize: 3 },
    ]),
  );
}

/** The water's surface cut to a square round the middle. */
function clipped(geometry: BufferGeometry, half: number): Surface {
  const at = geometry.getAttribute('position').array,
    flow = geometry.getAttribute('flow').array,
    fetch = geometry.userData.fetch as Float32Array;
  const out = { corners: [] as number[], flow: [] as number[], fetch: [] as number[] };
  const put = ([x, y, z, fx, fy, boil, far]: readonly number[]) => {
    out.corners.push(x!, y!, z!);
    out.flow.push(fx!, fy!, boil!);
    out.fetch.push(far!);
  };
  for (let i = 0; i < at.length; i += 9) {
    let ring = [0, 1, 2].map((n) => [
      ...at.subarray(i + 3 * n, i + 3 * n + 3),
      ...flow.subarray(i + 3 * n, i + 3 * n + 3),
      fetch[i / 3 + n]!,
    ]);
    for (const axis of [0, 2])
      for (const side of [-1, 1]) {
        if (ring.every((p) => side * p[axis]! <= half)) continue;
        const cut: number[][] = [];
        ring.forEach((p, n) => {
          const q = ring[(n + 1) % ring.length]!;
          const [a, b] = [half - side * p[axis]!, half - side * q[axis]!];
          if (a >= 0) cut.push(p);
          if (a >= 0 !== b >= 0) cut.push(p.map((v, k) => v + ((q[k]! - v) * a) / (a - b)));
        });
        ring = cut;
      }
    for (let n = 1; n + 1 < ring.length; n++) {
      put(ring[0]!);
      put(ring[n]!);
      put(ring[n + 1]!);
    }
  }
  const once = merged({
    position: { array: Float32Array.from(out.corners), itemSize: 3 },
    fetch: { array: Float32Array.from(out.fetch), itemSize: 1 },
    // Still water has none.
    ...(out.flow.some((v) => v !== 0) && {
      flow: { array: Float32Array.from(out.flow), itemSize: 3 },
    }),
  });
  return {
    corners: once.position!.array as Float32Array,
    fetch: once.fetch!.array as Float32Array,
    ...(once.flow && { flow: once.flow.array as Float32Array }),
    index: once.index!.array as Uint32Array,
  };
}
