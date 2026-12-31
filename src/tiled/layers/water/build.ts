import Flatbush from 'flatbush';
import type { BufferGeometry, Mesh } from 'three';
import type { Vec2 } from '../../../geo/vec2';
import {
  focusSource,
  inFocus,
  roadsNear,
  tileBox,
  tileFocus,
  type Focus,
} from '../../../render/focus';
import { heightAt, raisedRoad } from '../../../render3d/heights';
import { cropRings } from '../../../render3d/terrain';
import { finish } from '../../../render3d/steps';
import {
  buildFarWaterSteps,
  buildWaterSteps,
  shoreDistance,
  SHORE_MAX_M,
  waterLevelAt,
  waterLevels,
  type WaterLevel,
} from '../../../render3d/water';
import { overWater, waterwayWidthM } from '../../../render/style';
import type { ContextFeature, Road, WalkLink } from '../../../schema';
import { FAR_STEP_M, NEAR_STEP_M } from '../../geometry3d';
import { openedTerrain } from '../ground/build';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { TriangleCut, type SoupAttributes, type Square } from './cut';
import {
  FAR_WATER,
  NEAR_WATER,
  SHORE_CELL_M,
  type FarWaterExtra,
  type LevelBox,
  type NearWaterExtra,
} from './tile';

export type { FarWaterExtra, LevelBox, NearWaterExtra };

/**
 * Tiled region, phase D: the water, as the app's 3D view draws it on flat ground (TASK-488,
 * TASK-512, TASK-523; render3d/water.ts), in two layers:
 *
 * - `water` (near, 500 m): each tile's own water, `buildWaterSteps` with the whole place's outline
 *   cut to the tile's square (as `Scene3D.waterSteps` cuts it to its focus, the cut open: no bank
 *   along it), the roads, walks and features within the tile's margin deciding its banks. Meshes:
 *   `banks` (the body's banks, aprons and copings, without its flat surface: the reflective
 *   surface draws instead), `footprint` (the stencil mark), `surface` (with `flow` and `fetch`),
 *   `wet` (the wet line on the quays); instances `feet` (the bridge piers' feet in the water: x, z,
 *   bottom, top); a shore grid (metres to the bank, `SHORE_MAX_M` at most, 2 m cells over the
 *   tile's square) in the instance set `shore`; `extra` the levels and the grid's size.
 * - `water-far` (ground, 2 km): `buildFarWaterSteps` over the whole place once, its banks and
 *   surface cut into the squares (cut.ts); the view makes the footprint from the surface.
 *
 * On terrain (step 3) both are cut from the place's water made once as the app's 3D view makes it
 * there (`terrainPlace`): the terrain's ground leaves the water's hole, and the water model's
 * banks, surface (falling along each river, stepping at weirs), falls and foam fill it.
 */

const levelBox = (l: WaterLevel): LevelBox => [
  Math.round(l.minX * 10) / 10,
  Math.round(l.minY * 10) / 10,
  Math.round(l.maxX * 10) / 10,
  Math.round(l.maxY * 10) / 10,
  Math.round(l.y * 1000) / 1000,
];

/** A box index over items, by their boxes (min x, min y, max x, max y). */
function boxIndex<T>(items: readonly T[], box: (item: T) => [number, number, number, number]) {
  const index = new Flatbush(Math.max(1, items.length));
  for (const item of items) index.add(...box(item));
  if (!items.length) index.add(0, 0, 0, 0);
  index.finish();
  return (b: { minX: number; minY: number; maxX: number; maxY: number }) =>
    items.length ? index.search(b.minX, b.minY, b.maxX, b.maxY).map((i) => items[i]!) : [];
}

function lineBox(line: readonly Vec2[]): [number, number, number, number] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of line) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return [minX, minY, maxX, maxY];
}

/** What the near builder makes once a place. */
interface NearPlace {
  levels: (b: Focus) => WaterLevel[];
  roads: (b: Focus) => [string, Road][];
  walks: (b: Focus) => WalkLink[];
}
const nearPlaces = new WeakMap<LayerBuildContext, NearPlace>();

function nearPlace(ctx: LayerBuildContext): NearPlace {
  let place = nearPlaces.get(ctx);
  if (!place) {
    const features = ctx.source.context?.features ?? [];
    const levels = waterLevels(features);
    const roads = Object.entries(ctx.source.roads ?? {});
    const walks = Object.values(ctx.source.walk?.links ?? {});
    place = {
      levels: boxIndex(levels, (l) => [l.minX, l.minY, l.maxX, l.maxY]),
      roads: boxIndex(roads, ([, road]) => lineBox(road.centerline)),
      walks: boxIndex(walks, (link) => lineBox(link.line)),
    };
    nearPlaces.set(ctx, place);
  }
  return place;
}

/** The bridge piers standing in `own` (geometry.ts `buildGeometrySteps`'s, as the 3D tiles carry
 * them), from the roads meeting `focus`. */
function piersIn(ctx: LayerBuildContext, focus: Focus, own: Focus) {
  const piers: { x: number; y: number; base: number }[] = [];
  const mix = (a: Vec2, b: Vec2, t: number) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  for (const road of roadsNear(ctx.painted, focus)) {
    const height = ctx.heights.roads[road.idx]!;
    if (!raisedRoad(height) || !inFocus(focus, road.surface)) continue;
    const left = road.surface.slice(0, road.surface.length / 2);
    const right = road.surface.slice(road.surface.length / 2).reverse();
    let i = 1;
    for (let s = 15; s < height.lengthM; s += 30) {
      const top = heightAt(height, s) - 0.8;
      if (top <= 0) continue;
      const station = s + road.stations[0]!;
      while (i < road.stations.length - 1 && road.stations[i]! < station) i++;
      const t = (station - road.stations[i - 1]!) / (road.stations[i]! - road.stations[i - 1]!);
      const a = mix(left[i - 1]!, left[i]!, t),
        b = mix(right[i - 1]!, right[i]!, t);
      const x = (a.x + b.x) / 2,
        y = (a.y + b.y) / 2;
      const base = ctx.heights.terrain.groundAt(x, y);
      if (top <= base) continue;
      if (x < own.minX || x >= own.maxX || y < own.minY || y >= own.maxY) continue;
      piers.push({ x, y, base });
    }
  }
  return piers;
}

/** Tile (i, j)'s water (`water`, near). */
export function nearWaterTile(
  ctx: LayerBuildContext,
  i: number,
  j: number,
): LayerTileContent | null {
  const place = nearPlace(ctx);
  const origin = ctx.origin;
  const own: Focus = { ...tileBox(origin, i, j, ctx.tileM), centre: { x: 0, y: 0 } };
  own.centre = { x: (own.minX + own.maxX) / 2, y: (own.minY + own.maxY) / 2 };
  if (!place.levels(own).length) return null;
  // Round it: what its banks look at (as a focus built round the camera, without a tile's `own`).
  const wide: Focus = { ...tileFocus(origin, i, j, ctx.tileM), own: undefined };
  const roads = Object.fromEntries(
    place.roads(wide).filter(([, road]) => inFocus(wide, road.centerline)),
  );
  const walks = place.walks(wide).filter((link) => inFocus(wide, link.line));
  const features = focusSource(ctx.source, wide).context?.features ?? [];
  const water = finish(
    buildWaterSteps(roads, features, ctx.palette, walks, undefined, {
      features: ctx.source.context?.features ?? [],
      box: own,
    }),
  );
  if (water.empty) return null;
  const body = water.body.geometry;
  const banks = slice(body, 0, water.wallVertices);
  const surface = water.surface.geometry;
  const wet = (water.surface.children[0] as { geometry?: BufferGeometry } | undefined)?.geometry;
  const meshes: NonNullable<LayerTileContent['meshes']> = {
    footprint: water.footprint.geometry,
    surface: {
      attributes: {
        position: plain(surface, 'position'),
        flow: plain(surface, 'flow'),
        fetch: {
          array: surface.userData.fetch as Float32Array,
          itemSize: 1,
          normalized: false,
        },
      },
      index: null,
    },
  };
  if (banks) meshes.banks = banks;
  if (wet?.getAttribute('position')?.count) meshes.wet = wet;
  const { instances, shore } = feetAndShore(ctx, wide, own, water.levels, water.rings);
  const extra: NearWaterExtra = { levels: water.levels.map(levelBox), shore };
  return { meshes, instances, extra };
}

/** A near tile's bridge pier feet in the water and its shore grid (instances `feet` and
 * `shore`), from the water's levels and its rings cut to the tile's square widened by
 * `SHORE_MAX_M`; the grid's cells a side, 0 without one. */
function feetAndShore(
  ctx: LayerBuildContext,
  wide: Focus,
  own: Focus,
  levels: readonly WaterLevel[],
  rings: readonly (readonly Vec2[])[],
) {
  const instances: NonNullable<LayerTileContent['instances']> = {};
  // The bridge piers' feet, from 0.6 m under the water to the pier's base (`addPierFeet`).
  const feet: number[] = [];
  for (const pier of piersIn(ctx, wide, own)) {
    const level = waterLevelAt(levels, pier.x, pier.y);
    if (level === undefined || pier.base <= level) continue;
    feet.push(pier.x, pier.y, level - 0.6, pier.base);
  }
  if (feet.length) instances.feet = { spot: { array: new Float32Array(feet), itemSize: 4 } };
  // Metres to the bank over the tile's square, for the drawn styles' water (`shoreDistance` of
  // the rings cut to the square widened by `SHORE_MAX_M`, so its cut is no bank).
  const cells = Math.round((own.maxX - own.minX) / SHORE_CELL_M);
  let shore = 0;
  const grid = shoreDistance(rings, SHORE_CELL_M);
  if (grid) {
    const bytes = new Uint8Array(cells * cells);
    for (let r = 0; r < cells; r++)
      for (let c = 0; c < cells; c++) {
        const m = grid.at(own.minX + (c + 0.5) * SHORE_CELL_M, own.minY + (r + 0.5) * SHORE_CELL_M);
        bytes[r * cells + c] = Math.round(Math.min(1, m / SHORE_MAX_M) * 255);
      }
    grid.texture.dispose();
    instances.shore = { metres: { array: bytes, itemSize: 1 } };
    shore = cells;
  }
  return { instances, shore };
}

const plain = (geometry: BufferGeometry, name: string) => {
  const a = geometry.getAttribute(name);
  return { array: a.array as Float32Array, itemSize: a.itemSize, normalized: a.normalized };
};

/** The first `count` vertices of a non-indexed geometry, as a mesh source (null if none). */
function slice(geometry: BufferGeometry, from: number, count: number) {
  if (count <= 0) return null;
  const attributes: Record<string, { array: Float32Array; itemSize: number; normalized: boolean }> =
    {};
  for (const [name, a] of Object.entries(geometry.attributes))
    attributes[name] = {
      array: (a.array as Float32Array).slice(from * a.itemSize, (from + count) * a.itemSize),
      itemSize: a.itemSize,
      normalized: a.normalized,
    };
  return { attributes, index: null };
}

/** The far water cut once a place. */
interface FarPlace {
  banks: TriangleCut;
  surface: TriangleCut;
  levels: (b: { minX: number; minY: number; maxX: number; maxY: number }) => WaterLevel[];
}
const farPlaces = new WeakMap<LayerBuildContext, FarPlace>();

function farPlace(ctx: LayerBuildContext): FarPlace {
  let place = farPlaces.get(ctx);
  if (!place) {
    const far = finish(buildFarWaterSteps(ctx.source.context?.features ?? [], ctx.palette));
    const body = far.body.geometry;
    const wall = far.wallVertices;
    const bankAttributes: SoupAttributes = {};
    for (const name of ['position', 'normal', 'color'])
      bankAttributes[name] = {
        array: (body.getAttribute(name).array as Float32Array).subarray(
          0,
          wall * body.getAttribute(name).itemSize,
        ),
        itemSize: body.getAttribute(name).itemSize,
      };
    const s = far.surface.geometry;
    place = {
      banks: new TriangleCut(bankAttributes),
      surface: new TriangleCut({
        position: { array: s.getAttribute('position').array, itemSize: 3 },
        flow: { array: s.getAttribute('flow').array, itemSize: 3 },
        fetch: { array: s.userData.fetch as Float32Array, itemSize: 1 },
      }),
      levels: boxIndex(far.levels, (l) => [l.minX, l.minY, l.maxX, l.maxY]),
    };
    farPlaces.set(ctx, place);
  }
  return place;
}

/** Far square (c, r)'s water (`water-far`, ground). */
export function farWaterTile(
  ctx: LayerBuildContext,
  c: number,
  r: number,
): LayerTileContent | null {
  const place = farPlace(ctx);
  const minX = ctx.origin.x + c * ctx.farM,
    minZ = ctx.origin.y + r * ctx.farM;
  const square = { minX, minZ, maxX: minX + ctx.farM, maxZ: minZ + ctx.farM };
  const surface = place.surface.cut(square);
  const banks = place.banks.cut(square);
  if (!surface && !banks) return null;
  const mesh = (cut: NonNullable<typeof surface>) => ({
    attributes: Object.fromEntries(
      Object.entries(cut).map(([name, a]) => [name, { ...a, normalized: false }]),
    ),
    index: null,
  });
  const meshes: NonNullable<LayerTileContent['meshes']> = {};
  if (banks) meshes.banks = mesh(banks);
  if (surface) meshes.surface = mesh(surface);
  const extra: FarWaterExtra = {
    levels: place.levels({ minX, minY: minZ, maxX: square.maxX, maxY: square.maxZ }).map(levelBox),
  };
  return { meshes, extra };
}

/** The water on terrain, made once a place (`terrainPlace`). */
interface TerrainPlace {
  banks: TriangleCut;
  surface: TriangleCut;
  falls: TriangleCut | null;
  wet: TriangleCut | null;
  levels: WaterLevel[];
  levelsNear: (b: { minX: number; minY: number; maxX: number; maxY: number }) => WaterLevel[];
  rings: Vec2[][];
  ringsNear: (b: { minX: number; minY: number; maxX: number; maxY: number }) => Vec2[][];
}
const terrainPlaces = new WeakMap<LayerBuildContext, TerrainPlace>();

/** A geometry's attributes as a soup to cut (`fetch` from its user data, as the surface keeps
 * it), the first `count` vertices (all by default). */
function soupOf(geometry: BufferGeometry, names: string[], count?: number): SoupAttributes {
  const out: SoupAttributes = {};
  for (const name of names) {
    const a = geometry.getAttribute(name);
    const array =
      name === 'fetch' ? (geometry.userData.fetch as Float32Array) : (a.array as Float32Array);
    const size = name === 'fetch' ? 1 : a.itemSize;
    out[name] = {
      array: count === undefined ? array : array.subarray(0, count * size),
      itemSize: size,
    };
  }
  return out;
}

/**
 * The place's water on terrain, as the app's 3D view builds it there (scene.ts `waterSteps`: no
 * focus cut on terrain, the whole place's roads, features and walks, on the terrain with the rail
 * cuttings open): the water model's levels (water.ts `terrainWater`: each course falling as the
 * ground does, stepping at weirs), its banks, reflective surface, falls and foam, and wet line,
 * made once and cut by tile (cut.ts `TriangleCut`, walls and falls upright included), so the
 * tiles meet the whole on the same points. The waterworks and docks the body carries are left
 * out: the `waterworks` layer draws the former, and the near water on flat ground has no docks
 * either. On the global grid, the area's (`prepareAreaWater`).
 */
function terrainPlace(ctx: LayerBuildContext): TerrainPlace {
  if (ctx.byArea) {
    const area = areaPlaces.get(ctx)?.at(-1);
    if (!area) throw new Error('water on terrain: no area prepared');
    return area.place;
  }
  let place = terrainPlaces.get(ctx);
  if (!place) terrainPlaces.set(ctx, (place = makeTerrainPlace(ctx)));
  return place;
}

/**
 * Large regions, Stage 1: on the global grid the water on terrain is made for each shard
 * (`prepareArea`), not for the whole place: from the water networks that come within
 * `WATER_MARGIN_M` of its square, whole, and the other context features, roads and walks whose
 * box comes that near (what the banks, beaches, piers and bank colours there look at). A body's
 * mean width sets its depth and the size of its surface's grid cells, and a course's level is the
 * running lowest of the ground along it from its source, starting no higher than the courses that
 * flow into it (water.ts `modelWater`): so every water area, waterway, dam, weir, lock gate and
 * area over the water joined to one near the square (their boxes touching, `waterNetworks`) comes
 * too, and the bodies, levels and surfaces there are the whole place's. A network as large as the
 * Rhine and Main's is then made for each shard it reaches. The tiles' triangles are sorted
 * (`canonical`): made from another set of bodies, they come in another order.
 */
export const WATER_MARGIN_M = 1500;

/** What the water's outline and model read (water.ts `waterOutline`, `modelWater`). */
const watery = (f: ContextFeature) =>
  (f.kind === 'area' && f.class === 'water') ||
  (f.kind === 'line' &&
    (f.class === 'waterway' ||
      f.class === 'dam' ||
      f.class === 'weir' ||
      f.class === 'lock_gate')) ||
  overWater(f);

const featureBox = (f: ContextFeature) =>
  lineBox(f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos]);

const networks = new WeakMap<LayerBuildContext, Int32Array>();
/** Each context feature's water network (the least index of the water features whose boxes,
 * grown by a waterway's half width and a metre, join it to them), -1 for the others. */
function waterNetworks(ctx: LayerBuildContext): Int32Array {
  let network = networks.get(ctx);
  if (network) return network;
  const features = ctx.source.context?.features ?? [];
  network = new Int32Array(features.length).fill(-1);
  const water = features.flatMap((f, i) => (watery(f) ? [i] : []));
  if (water.length) {
    const grow = (f: ContextFeature) =>
      (f.kind === 'line' && f.class === 'waterway' ? waterwayWidthM(f) / 2 : 0) + 1;
    const index = new Flatbush(water.length);
    for (const i of water) {
      const f = features[i]!;
      const [x0, y0, x1, y1] = featureBox(f);
      const g = grow(f);
      index.add(x0 - g, y0 - g, x1 + g, y1 + g);
    }
    index.finish();
    const root = water.map((_, k) => k);
    const find = (k: number): number => (root[k] === k ? k : (root[k] = find(root[k]!)));
    water.forEach((i, k) => {
      const f = features[i]!;
      const [x0, y0, x1, y1] = featureBox(f);
      const g = grow(f);
      for (const n of index.search(x0 - g, y0 - g, x1 + g, y1 + g)) {
        const [a, b] = [find(k), find(n)];
        if (a !== b) root[Math.max(a, b)] = Math.min(a, b);
      }
    });
    water.forEach((i, k) => (network![i] = water[find(k)]!));
  }
  networks.set(ctx, network);
  return network;
}
/** The areas' water made in a worker, the last two (a worker's next batch may be another
 * layer's of the same shard, or the next shard's). */
const areaPlaces = new WeakMap<LayerBuildContext, { key: string; place: TerrainPlace }[]>();

/** Makes (or keeps) the water on terrain of `area` for the tiles that follow. */
export function prepareAreaWater(
  ctx: LayerBuildContext,
  area: { minX: number; minY: number; maxX: number; maxY: number },
  marginM = WATER_MARGIN_M,
) {
  const key = `${area.minX},${area.minY},${area.maxX},${area.maxY},${marginM}`;
  let list = areaPlaces.get(ctx);
  if (!list) areaPlaces.set(ctx, (list = []));
  const at = list.findIndex((a) => a.key === key);
  if (at >= 0) {
    list.push(...list.splice(at, 1));
    return;
  }
  const box = {
    minX: area.minX - marginM,
    minY: area.minY - marginM,
    maxX: area.maxX + marginM,
    maxY: area.maxY + marginM,
  };
  const meets = (b: [number, number, number, number]) =>
    b[0] <= box.maxX && b[2] >= box.minX && b[1] <= box.maxY && b[3] >= box.minY;
  const all = ctx.source.context?.features ?? [];
  const network = waterNetworks(ctx);
  const near = all.map((f) => meets(featureBox(f)));
  const reached = new Set<number>();
  near.forEach((m, i) => m && network[i]! >= 0 && reached.add(network[i]!));
  const features = all.filter((_, i) => (network[i]! >= 0 ? reached.has(network[i]!) : near[i]));
  const roads = Object.fromEntries(
    Object.entries(ctx.source.roads ?? {}).filter(([, road]) => meets(lineBox(road.centerline))),
  );
  const walks = Object.values(ctx.source.walk?.links ?? {}).filter((link) =>
    meets(lineBox(link.line)),
  );
  list.push({ key, place: makeTerrainPlace(ctx, { roads, features, walks }) });
  if (list.length > 2) list.shift();
}

function makeTerrainPlace(
  ctx: LayerBuildContext,
  input = {
    roads: ctx.source.roads ?? {},
    features: ctx.source.context?.features ?? [],
    walks: Object.values(ctx.source.walk?.links ?? {}),
  },
): TerrainPlace {
  const water = finish(
    buildWaterSteps(input.roads, input.features, ctx.palette, input.walks, openedTerrain(ctx)),
  );
  const body = water.body.geometry;
  const falls = water.body.getObjectByName('water falls') as Mesh | undefined;
  const wet = water.surface.children[0] as Mesh | undefined;
  const rings = water.rings.map((r) => [...r]);
  const place: TerrainPlace = {
    banks: new TriangleCut(soupOf(body, ['position', 'normal', 'color'], water.wallVertices)),
    surface: new TriangleCut(soupOf(water.surface.geometry, ['position', 'flow', 'fetch'])),
    falls: falls ? new TriangleCut(soupOf(falls.geometry, ['position', 'normal', 'color'])) : null,
    wet: wet?.geometry.getAttribute('position')?.count
      ? new TriangleCut(soupOf(wet.geometry, ['position', 'normal']))
      : null,
    levels: water.levels,
    levelsNear: boxIndex(water.levels, (l) => [l.minX, l.minY, l.maxX, l.maxY]),
    rings,
    ringsNear: boxIndex(rings, lineBox),
  };
  water.body.traverse((o) => (o as Mesh).geometry?.dispose());
  return place;
}

/** The drawn water's levels on terrain (water.ts `buildWater`'s, which it gives its waterworks):
 * the whole place's, or on the global grid the area's prepared last (`prepareAreaWater`). */
export const terrainWaterLevels = (ctx: LayerBuildContext) => terrainPlace(ctx).levels;

/** The levels of the water in a square on terrain, each body's part in it: its box cut to the
 * square, at the model's level in the middle of that part (a river falls along its length; the
 * reflection's plane is the nearest box's level, reflection.ts). */
function terrainLevels(
  place: TerrainPlace,
  square: { minX: number; minY: number; maxX: number; maxY: number },
) {
  return place.levelsNear(square).map((l): LevelBox => {
    const minX = Math.max(l.minX, square.minX),
      minY = Math.max(l.minY, square.minY),
      maxX = Math.min(l.maxX, square.maxX),
      maxY = Math.min(l.maxY, square.maxY);
    const y = l.levelAt ? l.levelAt((minX + maxX) / 2, (minY + maxY) / 2) : l.y;
    return levelBox({ ...l, minX, minY, maxX, maxY, y });
  });
}

type Cut = Record<string, { array: Float32Array; itemSize: number }>;

const asMesh = (cut: Cut) => ({
  attributes: Object.fromEntries(
    Object.entries(cut).map(([name, a]) => [name, { ...a, normalized: false }]),
  ),
  index: null,
});

/** `cut`'s triangles (position first) in an order of their own: each from its least corner,
 * wound as it was, then by their corners (z, x, y, then the other attributes). The same triangles
 * cut from the whole place's water or a shard's then make the same bytes. */
function canonical(cut: Cut): Cut {
  const attributes = Object.entries(cut);
  const p = cut.position!.array;
  const count = p.length / 9;
  const vertex = (u: number, v: number) => {
    for (const k of [2, 0, 1]) {
      const d = p[3 * u + k]! - p[3 * v + k]!;
      if (d) return d;
    }
    for (const [, { array, itemSize }] of attributes)
      for (let k = 0; k < itemSize; k++) {
        const d = array[itemSize * u + k]! - array[itemSize * v + k]!;
        if (d) return d;
      }
    return 0;
  };
  const first = new Uint8Array(count);
  for (let t = 0; t < count; t++)
    for (let k = 1; k < 3; k++) if (vertex(3 * t + k, 3 * t + first[t]!) < 0) first[t] = k;
  const at = (t: number, k: number) => 3 * t + ((first[t]! + k) % 3);
  const order = Array.from({ length: count }, (_, t) => t).sort((a, b) => {
    for (let k = 0; k < 3; k++) {
      const d = vertex(at(a, k), at(b, k));
      if (d) return d;
    }
    return 0;
  });
  const out: Cut = {};
  for (const [name, { array, itemSize }] of attributes) {
    const values = new Float32Array(array.length);
    order.forEach((t, n) => {
      for (let k = 0; k < 3; k++)
        values.set(
          array.subarray(itemSize * at(t, k), itemSize * (at(t, k) + 1)),
          (3 * n + k) * itemSize,
        );
    });
    out[name] = { array: values, itemSize };
  }
  return out;
}

/** The parts of the water on terrain in a square: meshes `banks`, `surface`, `falls`, `wet`. */
function terrainMeshes(place: TerrainPlace, square: Square) {
  const meshes: NonNullable<LayerTileContent['meshes']> = {};
  for (const [name, cut] of [
    ['banks', place.banks],
    ['surface', place.surface],
    ['falls', place.falls],
    ['wet', place.wet],
  ] as const) {
    const part = cut?.cut(square);
    if (part) meshes[name] = asMesh(canonical(part));
  }
  return meshes;
}

/** Tile (i, j)'s water on terrain (`water`, near): the whole's cut to it, with its pier feet,
 * shore grid and levels as on flat ground. */
export function terrainNearTile(
  ctx: LayerBuildContext,
  i: number,
  j: number,
): LayerTileContent | null {
  const place = terrainPlace(ctx);
  const own: Focus = { ...tileBox(ctx.origin, i, j, ctx.tileM), centre: { x: 0, y: 0 } };
  own.centre = { x: (own.minX + own.maxX) / 2, y: (own.minY + own.maxY) / 2 };
  const meshes = terrainMeshes(place, {
    minX: own.minX,
    minZ: own.minY,
    maxX: own.maxX,
    maxZ: own.maxY,
  });
  if (!Object.keys(meshes).length) return null;
  const wide: Focus = { ...tileFocus(ctx.origin, i, j, ctx.tileM), own: undefined };
  const m = SHORE_MAX_M + 1;
  const widened = {
    minX: own.minX - m,
    minY: own.minY - m,
    maxX: own.maxX + m,
    maxY: own.maxY + m,
  };
  const rings = cropRings(
    place.ringsNear(widened),
    own.minX - SHORE_MAX_M,
    own.minY - SHORE_MAX_M,
    own.maxX + SHORE_MAX_M,
    own.maxY + SHORE_MAX_M,
  );
  const { instances, shore } = feetAndShore(ctx, wide, own, place.levels, rings);
  const extra: NearWaterExtra = { levels: terrainLevels(place, own), shore };
  return { meshes, instances, extra };
}

/** Square (c, r)'s water on terrain (`water-far`, ground): the whole's cut to it, without a
 * footprint (the terrain's ground has the water's hole). */
export function terrainFarTile(
  ctx: LayerBuildContext,
  c: number,
  r: number,
): LayerTileContent | null {
  const place = terrainPlace(ctx);
  const minX = ctx.origin.x + c * ctx.farM,
    minY = ctx.origin.y + r * ctx.farM;
  const square = { minX, minY, maxX: minX + ctx.farM, maxY: minY + ctx.farM };
  const meshes = terrainMeshes(place, {
    minX,
    minZ: minY,
    maxX: square.maxX,
    maxZ: square.maxY,
  });
  if (!Object.keys(meshes).length) return null;
  const extra: FarWaterExtra = { levels: terrainLevels(place, square), terrain: true };
  return { meshes, extra };
}

/** Tiled region, phase D: the water layers' builders (bench/tiles-build-layers.ts runs them). On
 * terrain both are cut from the place's water made once (`terrainPlace`, step 3). */
export const builders: LayerBuilder[] = [
  {
    name: NEAR_WATER,
    grid: 'near',
    // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
    format: 2,
    stepM: NEAR_STEP_M,
    prepare: (ctx) => void (ctx.source.terrain && !ctx.byArea && terrainPlace(ctx)),
    prepareArea: (ctx, area) => void (ctx.source.terrain && prepareAreaWater(ctx, area)),
    tile: (ctx, i, j) =>
      ctx.source.terrain ? terrainNearTile(ctx, i, j) : nearWaterTile(ctx, i, j),
  },
  {
    name: FAR_WATER,
    grid: 'ground',
    // TASK-728: stored by steps (2), half the bytes of the floats as they were (1); TASK-731 (3):
    // its normals octahedral.
    format: 3,
    stepM: FAR_STEP_M,
    prepare: (ctx) => void (ctx.source.terrain ? ctx.byArea || terrainPlace(ctx) : farPlace(ctx)),
    prepareArea: (ctx, area) => void (ctx.source.terrain && prepareAreaWater(ctx, area)),
    tile: (ctx, c, r) => (ctx.source.terrain ? terrainFarTile(ctx, c, r) : farWaterTile(ctx, c, r)),
  },
];
