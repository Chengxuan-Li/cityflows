import type { BufferGeometry, Mesh } from 'three';
import { lonLatToLocal } from '../../../geo/projection';
import type { Vec2 } from '../../../geo/vec2';
import type { CWalkLink } from '../../../network';
import { ownsBox, tileBox, TILE_M } from '../../../render/focus';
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
  return built.opaque;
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

/** A layer on the `ground` grid: `make`'s meshes, built once and cut into its tiles. */
function wideLayer(
  name: string,
  make: (ctx: LayerBuildContext) => Record<string, BufferGeometry>,
): LayerBuilder {
  let soups: [string, Soup][] = [];
  return {
    name,
    grid: 'ground',
    prepare(ctx) {
      soups = Object.entries(make(ctx)).map(([mesh, geometry]) => {
        const s = soup(geometry);
        geometry.dispose();
        return [mesh, s];
      });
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
        `${Math.floor((p.x - ctx.origin.x) / TILE_M)}_${Math.floor((p.y - ctx.origin.y) / TILE_M)}`;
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
      const box = tileBox(ctx.origin, i, j);
      const meshes: Record<string, BufferGeometry> = cutAll(soups, box.minX, box.minY, TILE_M);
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
  wideLayer('ground', (ctx): Record<string, BufferGeometry> =>
    ctx.source.terrain ? { terrain: terrainGround(ctx) } : { surroundings: wideGround(ctx) },
  ),
  wideLayer('places', (ctx) => ({
    places: buildPlaces(ctx.painted, ctx.source, ctx.heights, ctx.palette),
  })),
  nearGroundLayer(),
];
