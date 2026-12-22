import { BufferGeometry, Float32BufferAttribute, type Mesh } from 'three';
import { lonLatToLocal } from '../../../geo/projection';
import type { Vec2 } from '../../../geo/vec2';
import type { CWalkLink } from '../../../network';
import { ownsBox, tileBox, type Box } from '../../../render/focus';
import type { ContextFeature } from '../../../schema';
import { buildContextSteps, buildTerrainGround } from '../../../render3d/context';
import { buildPlaces } from '../../../render3d/geometry';
import { pitchMarkings } from '../../../render3d/pitches';
import { lotGeometry } from '../../../render3d/stalls';
import { finish } from '../../../render3d/steps';
import { stripGeometry } from '../../../render3d/strips';
import { clipGround, groundMesh } from '../../../render3d/terrain';
import { buildTunnels } from '../../../render3d/tunnels';
import { buildWalk } from '../../../render3d/walk';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { cutSquare, soup, type Soup } from './cut';

/**
 * Tiled region, phase D: the ground's layers, as the app's 3D view builds them for a place built
 * round the camera (scene.ts), built once for the place and cut into tiles (`cut.ts`).
 *
 * - `ground` (2 km, every tile in reach): the wide surroundings (scene.ts `wideGroundSteps`: the
 *   place's land use, greens, land cover, water areas and waterways, `buildContextSteps` without
 *   buildings and without the land cover's soft edges), each triangle clipped to the tiles it lies
 *   in. On a place with terrain, the terrain's ground instead (`terrainGround`, mesh `terrain`),
 *   as the app's 3D view draws it there, cut likewise: a seam's points are computed from the same
 *   triangle on both sides, so neighbouring tiles meet on the same vertices.
 * - `places` (2 km, the same): the place tints (`buildPlaces`), cut likewise; a layer of its own,
 *   as the app's 3D view hides them by default (render/types.ts layers `places: false`).
 * - `ground-near` (500 m, with the near tiles): the walk (`buildWalk`, a tile's own links: those
 *   whose box's middle lies in it), the parking lots and their stall paint (`lotGeometry`), the
 *   parking strips and their ticks (`stripGeometry`), clipped as above, and the model city's pitch
 *   markings (`pitchMarkings`, the pitches whose first corner lies in the tile).
 */

/** The meshes of the `ground-near` layer (view.ts draws each by name). */
export const NEAR_GROUND_MESHES = [
  'sidewalks',
  'footways',
  'steps',
  'lots',
  'stalls',
  'strips',
  'stripPaint',
  'pitchStripes',
  'pitchLines',
] as const;

/** The terrain ground built for one area reaches this far past it (then out to the grid's lines):
 * the cells next to its tiles are the whole build's, and so are the normals on its edges. */
const AREA_MARGIN_M = 100;

/** The context features the wide surroundings draw (scene.ts `wideGroundSteps`). */
export function wideGroundFeatures(features: readonly ContextFeature[]) {
  return features.filter(
    (f) =>
      (f.kind === 'area' && f.class !== 'building') ||
      (f.kind === 'line' && f.class === 'waterway'),
  );
}

/** The whole place's wide surroundings, as scene.ts `wideGroundSteps` builds them. */
export function wideGround(ctx: Pick<LayerBuildContext, 'source' | 'palette'>) {
  const features = wideGroundFeatures(ctx.source.context?.features ?? []);
  return finish(
    buildContextSteps(
      features,
      undefined,
      true,
      ctx.palette,
      undefined,
      Boolean(ctx.source.airport),
      undefined,
      false,
      false,
    ),
  ).ground;
}

/** The place's terrain ground as the app's 3D view makes it on terrain (scene.ts, after the
 * walk signals): the terrain's mesh (`groundMesh`, 4 cm down) over the road surfaces' box grown by
 * 250 m and the terrain grid, cut to the boundary ring of a polygon import (`clipGround`), raised
 * 1.5 cm and split by the land cover, water and other context areas in their colours
 * (`buildTerrainGround`'s opaque mesh: no tiles under it). */
export function terrainGround(
  ctx: Pick<LayerBuildContext, 'compiled' | 'source' | 'heights' | 'palette'>,
  area?: Box,
): BufferGeometry {
  const terrain = ctx.heights.terrain;
  const grid = terrain.grid;
  if (!grid) throw new Error('terrainGround: the place has no terrain');
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const road of ctx.compiled.roads)
    for (const p of road.surface) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  // scene.ts: an empty box is 100 m round the origin.
  if (minX > maxX) [minX, minY, maxX, maxY] = [-50, -50, 50, 50];
  const bounds = {
    minX: Math.min(minX - 250, grid.originM.x),
    minY: Math.min(minY - 250, grid.originM.y),
    maxX: Math.max(maxX + 250, grid.originM.x + (grid.cols - 1) * grid.cellM),
    maxY: Math.max(maxY + 250, grid.originM.y + (grid.rows - 1) * grid.cellM),
  };
  // Large regions, Stage 1: for one area (a shard's square) only, grown by a margin and out to the
  // grid's lines, so the mesh inside it is the whole one's (its cells, their normals and cuts).
  if (area) {
    // Out to even lines: the cells' diagonals alternate from the mesh's first line.
    const out = (v: number, origin: number, up: boolean) =>
      origin + (up ? Math.ceil : Math.floor)((v - origin) / (2 * grid.cellM)) * 2 * grid.cellM;
    bounds.minX = Math.max(bounds.minX, out(area.minX - AREA_MARGIN_M, grid.originM.x, false));
    bounds.minY = Math.max(bounds.minY, out(area.minY - AREA_MARGIN_M, grid.originM.y, false));
    bounds.maxX = Math.min(bounds.maxX, out(area.maxX + AREA_MARGIN_M, grid.originM.x, true));
    bounds.maxY = Math.min(bounds.maxY, out(area.maxY + AREA_MARGIN_M, grid.originM.y, true));
  }
  const geo = ctx.source.geo;
  const ring = geo?.boundary?.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  const ground = ring
    ? clipGround(groundMesh(terrain, bounds, -0.04), ring)
    : groundMesh(terrain, bounds, -0.04);
  const surface = ground.clone().translate(0, 0.015, 0);
  ground.dispose();
  const built = buildTerrainGround(surface, ctx.source.context?.features ?? [], ctx.palette);
  surface.dispose();
  built.transparent.dispose();
  const sorted = byPlace(built.opaque);
  built.opaque.dispose();
  return sorted;
}

/** `geometry`'s triangles (each wound as it was) in an order of their own: by their corners'
 * positions, then their other attributes, each from its least corner. The terrain ground built
 * for an area holds the same triangles where it overlaps the whole place's, not in the same order
 * nor from the same corner (which decides how a clipped piece is fanned); so ordered, the tiles cut
 * from either are the same bytes. (The terrain ground's triangles never overlap, so their order draws
 * nothing different.) */
function byPlace(geometry: BufferGeometry): BufferGeometry {
  const index = geometry.index?.array;
  const position = geometry.getAttribute('position');
  const count = Math.floor((index ? index.length : position.count) / 3);
  const corner = (t: number, k: number) => (index ? index[3 * t + k]! : 3 * t + k);
  const attributes = Object.entries(geometry.attributes).map(([name, a]) => ({
    name,
    array: a.array as Float32Array,
    itemSize: a.itemSize,
  }));
  // Vertices compared by position (z, x, y), then their other attributes.
  const p = position.array as Float32Array;
  const vertex = (u: number, v: number) => {
    for (const key of [2, 0, 1]) {
      const d = p[3 * u + key]! - p[3 * v + key]!;
      if (d) return d;
    }
    for (const { array, itemSize } of attributes)
      for (let s = 0; s < itemSize; s++) {
        const d = array[itemSize * u + s]! - array[itemSize * v + s]!;
        if (d) return d;
      }
    return 0;
  };
  // Each triangle from its least corner on, wound as it was; then the triangles in order.
  const first = new Uint8Array(count);
  for (let t = 0; t < count; t++) {
    let best = 0;
    for (let k = 1; k < 3; k++) if (vertex(corner(t, k), corner(t, best)) < 0) best = k;
    first[t] = best;
  }
  const at = (t: number, k: number) => corner(t, (first[t]! + k) % 3);
  const order = Array.from({ length: count }, (_, t) => t);
  order.sort((a, b) => {
    for (let k = 0; k < 3; k++) {
      const d = vertex(at(a, k), at(b, k));
      if (d) return d;
    }
    return 0;
  });
  const out = new BufferGeometry();
  for (const { name, array, itemSize } of attributes) {
    const values = new Float32Array(count * 3 * itemSize);
    order.forEach((t, n) => {
      for (let k = 0; k < 3; k++)
        values.set(
          array.subarray(itemSize * at(t, k), itemSize * (at(t, k) + 1)),
          (3 * n + k) * itemSize,
        );
    });
    out.setAttribute(name, new Float32BufferAttribute(values, itemSize));
  }
  return out;
}

/** `meshes` with their x and z on a 1/1024 m grid (in place): exact in the tile's Float32 from its
 * corner, so the low bits of each are zero and gzip takes a sixth off the positions; a point on
 * two tiles' edge stays the same point. */
function snapped(meshes: Record<string, BufferGeometry>): LayerTileContent | null {
  if (!Object.keys(meshes).length) return null;
  for (const geometry of Object.values(meshes)) {
    const p = geometry.getAttribute('position').array;
    for (let i = 0; i < p.length; i += 3) {
      p[i] = Math.round(p[i]! * 1024) / 1024;
      p[i + 2] = Math.round(p[i + 2]! * 1024) / 1024;
    }
  }
  return { meshes };
}

function cutAll(soups: [string, Soup][], minX: number, minZ: number, sizeM: number) {
  const meshes: Record<string, BufferGeometry> = {};
  for (const [name, s] of soups) {
    const cut = cutSquare(s, minX, minZ, sizeM);
    if (cut) meshes[name] = cut;
  }
  return meshes;
}

/** A layer on the `ground` grid: `make`'s meshes, built once and cut into its tiles; or, where
 * `byArea` says so and the run goes by area (`ctx.byArea`), built for each area (a shard). */
function wideLayer(
  name: string,
  make: (ctx: LayerBuildContext, area?: Box) => Record<string, BufferGeometry>,
  byArea: (ctx: LayerBuildContext) => boolean = () => false,
): LayerBuilder {
  let soups: [string, Soup][] = [];
  const build = (ctx: LayerBuildContext, area?: Box) => {
    soups = Object.entries(make(ctx, area)).map(([mesh, geometry]) => {
      const s = soup(geometry);
      geometry.dispose();
      return [mesh, s];
    });
  };
  return {
    name,
    grid: 'ground',
    prepare(ctx) {
      if (!(ctx.byArea && byArea(ctx))) build(ctx);
    },
    prepareArea(ctx, area) {
      if (ctx.byArea && byArea(ctx)) build(ctx, area);
    },
    tile(ctx, c, r): LayerTileContent | null {
      const meshes = cutAll(
        soups,
        ctx.origin.x + c * ctx.farM,
        ctx.origin.y + r * ctx.farM,
        ctx.farM,
      );
      return snapped(meshes);
    },
  };
}

/** A walk link's box. */
function linkBox(link: CWalkLink) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of link.line) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function nearGroundLayer(): LayerBuilder {
  let soups: [string, Soup][] = [];
  let trench: Vec2[][] = [];
  let links = new Map<string, CWalkLink[]>();
  let pitches = new Map<string, ContextFeature[]>();
  return {
    name: 'ground-near',
    grid: 'near',
    prepare(ctx) {
      const city = ctx.painted;
      // The open tunnel trenches the walk at grade leaves uncovered (scene.ts: `tunnels.rings`,
      // made from the road tunnels alone).
      trench = buildTunnels(city, ctx.heights, undefined).rings;
      const lots = lotGeometry(city, ctx.source, ctx.heights.terrain);
      const strips = stripGeometry(city, ctx.source, ctx.heights);
      soups = [
        ['lots', soup(lots.surface)],
        ['stalls', soup(lots.paint)],
        ['strips', soup(strips.surface)],
        ['stripPaint', soup(strips.paint)],
      ];
      for (const g of [lots.surface, lots.paint, strips.surface, strips.paint]) g.dispose();
      const key = (p: { x: number; y: number }) =>
        `${Math.floor((p.x - ctx.origin.x) / ctx.tileM)}_${Math.floor((p.y - ctx.origin.y) / ctx.tileM)}`;
      links = new Map();
      for (const link of city.walk.links) {
        const box = linkBox(link);
        const k = key({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 });
        let list = links.get(k);
        if (!list) links.set(k, (list = []));
        list.push(link);
      }
      pitches = new Map();
      for (const f of ctx.source.context?.features ?? []) {
        if (f.kind !== 'area' || f.class !== 'green' || f.sub !== 'pitch' || !f.rings[0]?.[0])
          continue;
        const k = key(f.rings[0][0]);
        let list = pitches.get(k);
        if (!list) pitches.set(k, (list = []));
        list.push(f);
      }
    },
    tile(ctx, i, j): LayerTileContent | null {
      const box = tileBox(ctx.origin, i, j, ctx.tileM);
      const meshes: Record<string, BufferGeometry> = cutAll(soups, box.minX, box.minY, ctx.tileM);
      const own = (links.get(`${i}_${j}`) ?? []).filter((l) => {
        const b = linkBox(l);
        return ownsBox(box, b.minX, b.minY, b.maxX, b.maxY);
      });
      if (own.length) {
        const walk = buildWalk(ctx.painted, ctx.source, ctx.heights, trench, own);
        for (const name of ['sidewalks', 'footways', 'steps'] as const)
          if (walk[name].getAttribute('position').count) meshes[name] = walk[name];
      }
      const here = pitches.get(`${i}_${j}`);
      if (here?.length) {
        const groundAt = (x: number, z: number) => ctx.heights.terrain.groundAt(x, z);
        const built = pitchMarkings(here, groundAt, { x: 0, y: 0 }, Infinity);
        for (const child of built.group.children) {
          const mesh = child as Mesh;
          if (mesh.name === 'pitch-stripes') meshes.pitchStripes = mesh.geometry;
          if (mesh.name === 'pitch-lines') meshes.pitchLines = mesh.geometry;
        }
      }
      return snapped(meshes);
    },
  };
}

/** Tiled region, phase D: the ground layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [
  wideLayer(
    'ground',
    (ctx, area): Record<string, BufferGeometry> =>
      ctx.source.terrain
        ? { terrain: terrainGround(ctx, area) }
        : { surroundings: wideGround(ctx) },
    // The terrain ground by shard (Stage 1): a region's whole is too large to build at once.
    (ctx) => Boolean(ctx.source.terrain),
  ),
  wideLayer('places', (ctx) => ({
    places: buildPlaces(ctx.painted, ctx.source, ctx.heights, ctx.palette),
  })),
  nearGroundLayer(),
];
