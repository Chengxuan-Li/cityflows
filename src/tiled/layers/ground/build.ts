import Flatbush from 'flatbush';
import { BufferGeometry, Float32BufferAttribute, type Mesh } from 'three';
import { lonLatToLocal } from '../../../geo/projection';
import type { Vec2 } from '../../../geo/vec2';
import type { CWalkLink } from '../../../network';
import { withAllotmentAreas } from '../../../render/allotments';
import { ownsBox, tileBox, type Box } from '../../../render/focus';
import type { ContextFeature } from '../../../schema';
import { buildContextSteps, buildTerrainGround } from '../../../render3d/context';
import { buildPlaces } from '../../../render3d/geometry';
import { pitchMarkings } from '../../../render3d/pitches';
import { lotGeometry } from '../../../render3d/stalls';
import { finish } from '../../../render3d/steps';
import { stripGeometry } from '../../../render3d/strips';
import {
  clipGround,
  gridCrossings,
  groundMesh,
  openGround,
  type Terrain,
} from '../../../render3d/terrain';
import { buildTunnels } from '../../../render3d/tunnels';
import { buildWalk } from '../../../render3d/walk';
import { railOf } from '../transit/prepare';
import { GROUND_STEP_M, NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { cutSquare, soup, type Soup } from './cut';

/**
 * Tiled region, phase D: the ground's layers, as the app's 3D view builds them for a place built
 * round the camera (scene.ts), built once for the place and cut into tiles (`cut.ts`).
 *
 * - `ground` (2 km, every tile in reach): the wide surroundings (scene.ts `wideGroundSteps`: the
 *   place's land use, greens, land cover, water areas and waterways, `buildContextSteps` without
 *   buildings and without the land cover's soft edges), each triangle clipped to the tiles it lies
 *   in. On a place with terrain, the terrain's ground instead (mesh `terrain`), as the app's 3D
 *   view draws it there (`terrainGround`) but made a tile at a time (`terrainGroundTile`): the
 *   terrain's mesh round the tile (the rail cuttings opened, `openedTerrain`), cut to it, split and
 *   blended by the ground areas within `BLEND_MARGIN_M` of it; and the rail's earthwork slopes in
 *   the tile (mesh `earthworks`), painted by the same areas as scene.ts `paintEarthworks` does.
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

export type GroundContext = Pick<LayerBuildContext, 'compiled' | 'source' | 'heights' | 'palette'>;

/**
 * The margin round a tile whose ground areas its land cover's blending reads (render3d/
 * cover-edges.ts): an area's band reaches 8 m out from its edge (`RURAL`), and an edge is banded in
 * pieces of up to 25 m whose neighbour is looked for 1.5 m from the piece's middle (`PIECE_M`,
 * `NEAR_M`). So every area that cuts or bands a tile's ground, and every neighbour that decides
 * a band, lies within 8 + 12.5 + 1.5 m of the tile; each is given whole, as the app gives it.
 */
export const BLEND_MARGIN_M = 22;

/** The terrain's mesh is made over its tile grown by this many grid cells, then cut to the tile:
 * the normals of the vertices in the tile see the triangles round them across its edge, as in
 * the whole place's mesh. */
const GROW_CELLS = 2;

const opened = new WeakMap<GroundContext, Terrain>();
/** The place's terrain with the rail cuttings opened, as scene.ts opens it once after building
 * the rail (`openGround(terrain, rail.openedGround)`) for the ground made after it. A copy: the
 * other layers of a run read the terrain as the app's builds before that point do, whichever
 * layer a worker prepares first. */
export function openedTerrain(ctx: GroundContext): Terrain {
  let terrain = opened.get(ctx);
  if (!terrain) {
    const base = ctx.heights.terrain;
    terrain = { ...base, patches: [...base.patches] };
    if (base.grid && ctx.compiled.rail)
      openGround(terrain, railOf(ctx as LayerBuildContext).openedGround);
    opened.set(ctx, terrain);
  }
  return terrain;
}

const featureIndex = new WeakMap<
  GroundContext,
  { features: readonly ContextFeature[]; index: Flatbush | null }
>();
/** The ground areas the terrain's ground is split and blended by (scene.ts: the place's features
 * with its allotments' plots and beds, `withAllotmentAreas`) whose box comes within `marginM` of
 * `box`, whole and in their order. */
export function groundFeaturesNear(
  ctx: GroundContext,
  box: { minX: number; minY: number; maxX: number; maxY: number },
  marginM = BLEND_MARGIN_M,
): ContextFeature[] {
  let found = featureIndex.get(ctx);
  if (!found) {
    const features = withAllotmentAreas(ctx.source.context?.features ?? [], ctx.source);
    let index: Flatbush | null = null;
    if (features.length) {
      index = new Flatbush(features.length);
      for (const f of features) {
        const points = f.kind === 'area' ? f.rings[0]! : f.kind === 'line' ? f.line : [f.pos];
        let minX = Infinity,
          minY = Infinity,
          maxX = -Infinity,
          maxY = -Infinity;
        for (const p of points) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        index.add(minX, minY, maxX, maxY);
      }
      index.finish();
    }
    featureIndex.set(ctx, (found = { features, index }));
  }
  const { features, index } = found;
  if (!index) return [];
  return index
    .search(box.minX - marginM, box.minY - marginM, box.maxX + marginM, box.maxY + marginM)
    .sort((a, b) => a - b)
    .map((i) => features[i]!);
}

/** The terrain ground's box (scene.ts): the road surfaces' box grown by 250 m, and the grid. */
export function terrainGroundBounds(ctx: GroundContext) {
  const grid = ctx.heights.terrain.grid;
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
  return {
    minX: Math.min(minX - 250, grid.originM.x),
    minY: Math.min(minY - 250, grid.originM.y),
    maxX: Math.max(maxX + 250, grid.originM.x + (grid.cols - 1) * grid.cellM),
    maxY: Math.max(maxY + 250, grid.originM.y + (grid.rows - 1) * grid.cellM),
  };
}
type GroundBounds = ReturnType<typeof terrainGroundBounds>;

/** The terrain's mesh (`groundMesh`, 4 cm down) over `bounds`, cut to the boundary ring of a
 * polygon import (`clipGround`) and raised 1.5 cm: the ground scene.ts splits. */
function terrainSurface(ctx: GroundContext, terrain: Terrain, bounds: GroundBounds) {
  const geo = ctx.source.geo;
  const ring = geo?.boundary?.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  const ground = ring
    ? clipGround(groundMesh(terrain, bounds, -0.04), ring)
    : groundMesh(terrain, bounds, -0.04);
  const surface = ground.clone().translate(0, 0.015, 0);
  ground.dispose();
  return surface;
}

/** The place's terrain ground whole, as the app's 3D view makes it on terrain (scene.ts, after the
 * walk signals): the terrain's mesh over the road surfaces' box grown by 250 m and the terrain
 * grid, the rail cuttings open, split by the land cover, water and other context areas in their
 * colours (`buildTerrainGround`'s opaque mesh: no tiles under it). What the tiles reproduce. */
export function terrainGround(ctx: GroundContext): BufferGeometry {
  const surface = terrainSurface(ctx, openedTerrain(ctx), terrainGroundBounds(ctx));
  const features = withAllotmentAreas(ctx.source.context?.features ?? [], ctx.source);
  const built = buildTerrainGround(surface, features, ctx.palette);
  surface.dispose();
  built.transparent.dispose();
  return built.opaque;
}

/** `terrainGround` in the square from (`minX`, `minY`), `sizeM` a side, made from the tile alone:
 * the terrain's mesh over the square grown to the grid's lines and `GROW_CELLS` cells more (within
 * the whole's box), cut to the square (`cutSquare`), then split and blended by the ground areas
 * within `BLEND_MARGIN_M` of it. Null outside the whole's box. */
export function terrainGroundTile(
  ctx: GroundContext,
  minX: number,
  minY: number,
  sizeM: number,
): BufferGeometry | null {
  const terrain = openedTerrain(ctx);
  const grid = terrain.grid!;
  const whole = terrainGroundBounds(ctx);
  const maxX = minX + sizeM,
    maxY = minY + sizeM;
  if (minX >= whole.maxX || maxX <= whole.minX || minY >= whole.maxY || maxY <= whole.minY)
    return null;
  // On grid lines (or past the grid, or the whole's own edge), so the mesh is the grid's own
  // triangles cut by the patches, as the whole's is, not draped to partial cells; even ones (the
  // cells' diagonals alternate from the mesh's first line, Stage 1's terrain ground by area).
  const line = (v: number, origin: number, up: boolean) => {
    const n = up
      ? Math.ceil((v - origin) / grid.cellM) + GROW_CELLS
      : Math.floor((v - origin) / grid.cellM) - GROW_CELLS;
    return origin + (up ? Math.ceil(n / 2) : Math.floor(n / 2)) * 2 * grid.cellM;
  };
  const bounds = {
    minX: Math.max(whole.minX, line(minX, grid.originM.x, false)),
    minY: Math.max(whole.minY, line(minY, grid.originM.y, false)),
    maxX: Math.min(whole.maxX, line(maxX, grid.originM.x, true)),
    maxY: Math.min(whole.maxY, line(maxY, grid.originM.y, true)),
  };
  const surface = terrainSurface(ctx, terrain, bounds);
  surface.deleteAttribute('uv');
  const cut = cutSquare(soup(surface), minX, minY, sizeM);
  surface.dispose();
  if (!cut) return null;
  const ground = edgeNormals(
    splitEdges(cut, terrain, minX, minY, sizeM),
    terrain,
    minX,
    minY,
    sizeM,
  );
  const features = groundFeaturesNear(ctx, { minX, minY, maxX, maxY });
  const built = buildTerrainGround(ground, features, ctx.palette);
  ground.dispose();
  built.transparent.dispose();
  return built.opaque;
}

/** The terrain's normal at grid node (`i`, `j`), unnormalised: the sum of the six grid
 * triangles' round it (`groundMesh`'s cells split from (i + 1, j) to (i, j + 1), as `surfaceAt`
 * splits them), each `(-sx, 1, -sy)` for its slopes: equal in plan, so area-weighted as
 * `computeVertexNormals` weights them in a mesh of the grid's own triangles. */
function nodeNormal(terrain: Terrain, i: number, j: number): [number, number, number] {
  const grid = terrain.grid!;
  const h = (c: number, r: number) =>
    terrain.surfaceAt(grid.originM.x + c * grid.cellM, grid.originM.y + r * grid.cellM);
  const n: [number, number, number] = [0, 0, 0];
  const add = (sx: number, sy: number) => {
    n[0] -= sx / grid.cellM;
    n[1] += 1;
    n[2] -= sy / grid.cellM;
  };
  const cell = (c: number, r: number) =>
    c >= 0 && r >= 0 && c <= grid.cols - 2 && r <= grid.rows - 2;
  const lower = (c: number, r: number) =>
    cell(c, r) && add(h(c + 1, r) - h(c, r), h(c, r + 1) - h(c, r));
  const upper = (c: number, r: number) =>
    cell(c, r) && add(h(c + 1, r + 1) - h(c, r + 1), h(c + 1, r + 1) - h(c + 1, r));
  lower(i, j);
  lower(i - 1, j);
  upper(i - 1, j);
  lower(i, j - 1);
  upper(i, j - 1);
  upper(i - 1, j - 1);
  return n;
}

/** `ground` (`cutSquare`'s: not indexed, plain attributes) with each triangle that has an edge on
 * the square's edges fanned from its third corner at the points where that edge crosses the
 * grid's lines and folds (`gridCrossings`): every tile has a point there, whatever its triangles
 * (a flat stretch's merged ones run long), so the two tiles of a seam give it the same points. */
function splitEdges(
  ground: BufferGeometry,
  terrain: Terrain,
  minX: number,
  minY: number,
  sizeM: number,
): BufferGeometry {
  const grid = terrain.grid!;
  const maxX = minX + sizeM,
    maxY = minY + sizeM;
  const attributes = Object.entries(ground.attributes).map(([name, a]) => ({
    name,
    array: a.array as Float32Array,
    itemSize: a.itemSize,
    out: [] as number[],
  }));
  const p = ground.getAttribute('position');
  const onEdge = (u: number, v: number) => {
    const ux = p.getX(u),
      uy = p.getZ(u),
      vx = p.getX(v),
      vy = p.getZ(v);
    return (
      (ux === vx && (ux === minX || ux === maxX)) || (uy === vy && (uy === minY || uy === maxY))
    );
  };
  /** A point `t` of the way from corner `u` to `v`, all its attributes. */
  const put = (u: number, v: number, t: number) => {
    for (const { array, itemSize, out } of attributes)
      for (let k = 0; k < itemSize; k++) {
        const a = array[u * itemSize + k]!,
          b = array[v * itemSize + k]!;
        out.push(t === 0 ? a : t === 1 ? b : a + (b - a) * t);
      }
  };
  for (let i = 0; i < p.count; i += 3) {
    const side = [0, 1, 2].find((k) => onEdge(i + k, i + ((k + 1) % 3)));
    if (side === undefined) {
      for (let k = 0; k < 3; k++) put(i + k, i + k, 0);
      continue;
    }
    // The edge u-v, and w the third corner, in the triangle's winding.
    const u = i + side,
      v = i + ((side + 1) % 3),
      w = i + ((side + 2) % 3);
    const cuts = gridCrossings(
      { x: p.getX(u), y: p.getZ(u) },
      { x: p.getX(v), y: p.getZ(v) },
      grid,
    );
    for (let k = 1; k < cuts.length; k++) {
      put(u, v, cuts[k - 1]!);
      put(u, v, cuts[k]!);
      put(w, w, 0);
    }
  }
  const out = new BufferGeometry();
  for (const { name, itemSize, out: values } of attributes)
    out.setAttribute(name, new Float32BufferAttribute(values, itemSize));
  ground.dispose();
  return out;
}

/**
 * The normals of `ground`'s vertices on the square's edges that lie on the terrain's surface (not
 * a patch's floor or bank), set to the terrain's own there: its grid nodes' normals (`nodeNormal`)
 * interpolated in the grid triangle holding the point, as a mesh of the grid's triangles has
 * them. A mesh's vertex normals depend on how its flat stretches are merged into triangles
 * (terrain.ts `mergeGroundPlanes`), which differs from tile to tile; so both tiles of a seam give
 * its points the same normal, and the light does not step there.
 */
function edgeNormals(
  ground: BufferGeometry,
  terrain: Terrain,
  minX: number,
  minY: number,
  sizeM: number,
) {
  const grid = terrain.grid!;
  const p = ground.getAttribute('position'),
    n = ground.getAttribute('normal');
  const maxX = minX + sizeM,
    maxY = minY + sizeM;
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v),
      y = p.getZ(v);
    if (x !== minX && x !== maxX && y !== minY && y !== maxY) continue;
    // The ground mesh is 4 cm down, then raised 1.5 cm.
    if (Math.abs(p.getY(v) + 0.025 - terrain.surfaceAt(x, y)) > 1e-3) continue;
    const fx = (x - grid.originM.x) / grid.cellM,
      fy = (y - grid.originM.y) / grid.cellM;
    if (fx < 0 || fy < 0 || fx > grid.cols - 1 || fy > grid.rows - 1) continue;
    const c = Math.min(grid.cols - 2, Math.floor(fx)),
      r = Math.min(grid.rows - 2, Math.floor(fy));
    const dx = fx - c,
      dy = fy - r;
    const corners: [number, number, number][] =
      dx + dy <= 1
        ? [
            [c, r, 1 - dx - dy],
            [c + 1, r, dx],
            [c, r + 1, dy],
          ]
        : [
            [c + 1, r + 1, dx + dy - 1],
            [c, r + 1, 1 - dx],
            [c + 1, r, 1 - dy],
          ];
    const sum = [0, 0, 0];
    for (const [i, j, w] of corners) {
      const m = nodeNormal(terrain, i, j);
      const l = Math.hypot(...m);
      for (let k = 0; k < 3; k++) sum[k]! += (w * m[k]!) / l;
    }
    const l = Math.hypot(...sum);
    n.setXYZ(v, sum[0]! / l, sum[1]! / l, sum[2]! / l);
  }
  return ground;
}

const earthSoups = new WeakMap<GroundContext, Soup | null>();
/** The rail's earthwork slopes (rail.ts `earthworks`) in the square, painted as scene.ts
 * `paintEarthworks` paints them: in the colour and grain of the land cover they lie in, no steep
 * banks (`buildTerrainGround`'s opaque mesh), by the areas within `BLEND_MARGIN_M`. */
export function earthworksTile(
  ctx: GroundContext,
  minX: number,
  minY: number,
  sizeM: number,
): BufferGeometry | null {
  let slopes = earthSoups.get(ctx);
  if (slopes === undefined) {
    const earthworks =
      ctx.heights.terrain.grid && ctx.compiled.rail
        ? railOf(ctx as LayerBuildContext).earthworks
        : undefined;
    earthSoups.set(ctx, (slopes = earthworks ? soup(earthworks) : null));
  }
  if (!slopes) return null;
  const cut = cutSquare(slopes, minX, minY, sizeM);
  if (!cut) return null;
  const box = { minX, minY, maxX: minX + sizeM, maxY: minY + sizeM };
  const painted = buildTerrainGround(cut, groundFeaturesNear(ctx, box), ctx.palette, false);
  cut.dispose();
  painted.transparent.dispose();
  return painted.opaque;
}

/** `meshes` with their x and z on a 1/1024 m grid (in place): exact in the tile's Float32 from its
 * corner, so the low bits of each are zero and gzip takes a sixth off the positions; a point on
 * two tiles' edge stays the same point. */
export function snapped(meshes: Record<string, BufferGeometry>): LayerTileContent | null {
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

/** The `ground` layer: on flat ground the wide surroundings, built once and cut; on terrain the
 * terrain's ground and the earthworks, made a tile at a time. */
function groundLayer(): LayerBuilder {
  const flat = wideLayer('ground', (ctx) => ({ surroundings: wideGround(ctx) }));
  return {
    name: 'ground',
    grid: 'ground',
    // TASK-728: stored by steps (2), a third less than the floats as they were (1); TASK-731 (3):
    // its normals octahedral.
    format: 3,
    stepM: GROUND_STEP_M,
    prepare(ctx) {
      if (!ctx.source.terrain) return flat.prepare!(ctx);
    },
    tile(ctx, c, r): LayerTileContent | null {
      if (!ctx.source.terrain) return flat.tile(ctx, c, r);
      const minX = ctx.origin.x + c * ctx.farM,
        minY = ctx.origin.y + r * ctx.farM;
      const meshes: Record<string, BufferGeometry> = {};
      const terrain = terrainGroundTile(ctx, minX, minY, ctx.farM);
      if (terrain) meshes.terrain = terrain;
      const earthworks = earthworksTile(ctx, minX, minY, ctx.farM);
      if (earthworks) meshes.earthworks = earthworks;
      return snapped(meshes);
    },
  };
}

function nearGroundLayer(): LayerBuilder {
  let soups: [string, Soup][] = [];
  let trench: Vec2[][] = [];
  let links = new Map<string, CWalkLink[]>();
  let pitches = new Map<string, ContextFeature[]>();
  return {
    name: 'ground-near',
    grid: 'near',
    // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
    format: 2,
    stepM: NEAR_STEP_M,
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
  groundLayer(),
  wideLayer('places', (ctx) => ({
    places: buildPlaces(ctx.painted, ctx.source, ctx.heights, ctx.palette),
  })),
  nearGroundLayer(),
];
