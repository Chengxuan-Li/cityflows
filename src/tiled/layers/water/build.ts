import Flatbush from 'flatbush';
import type { BufferGeometry } from 'three';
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
import type { Road, WalkLink } from '../../../schema';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { TriangleCut, type SoupAttributes } from './cut';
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
 * A place with terrain has neither: the app's 3D view draws its water as the terrain's ground
 * does (scene.ts: no water bodies on terrain; `buildTerrainGround` colours the water areas, which
 * the terrain lowers to their level), so the `ground` layer has it.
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
  const instances: NonNullable<LayerTileContent['instances']> = {};
  // The bridge piers' feet, from 0.6 m under the water to the pier's base (`addPierFeet`).
  const feet: number[] = [];
  for (const pier of piersIn(ctx, wide, own)) {
    const level = waterLevelAt(water.levels, pier.x, pier.y);
    if (level === undefined || pier.base <= level) continue;
    feet.push(pier.x, pier.y, level - 0.6, pier.base);
  }
  if (feet.length) instances.feet = { spot: { array: new Float32Array(feet), itemSize: 4 } };
  // Metres to the bank over the tile's square, for the drawn styles' water (`shoreDistance` of
  // the rings cut to the square widened by `SHORE_MAX_M`, so its cut is no bank).
  const cells = Math.round((own.maxX - own.minX) / SHORE_CELL_M);
  let shore = 0;
  const grid = shoreDistance(water.rings, SHORE_CELL_M);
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
  const extra: NearWaterExtra = { levels: water.levels.map(levelBox), shore };
  return { meshes, instances, extra };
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

/** Tiled region, phase D: the water layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [
  {
    name: NEAR_WATER,
    grid: 'near',
    tile: (ctx, i, j) => (ctx.source.terrain ? null : nearWaterTile(ctx, i, j)),
  },
  {
    name: FAR_WATER,
    grid: 'ground',
    prepare: (ctx) => void (ctx.source.terrain || farPlace(ctx)),
    tile: (ctx, c, r) => (ctx.source.terrain ? null : farWaterTile(ctx, c, r)),
  },
];
