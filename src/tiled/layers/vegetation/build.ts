import type { InstancedMesh, Object3D } from 'three';
import type { Vec2 } from '../../../geo/vec2';
import { focusAround, focusSource, tileFocus, type Box, type Focus } from '../../../render/focus';
import { landCoverOf } from '../../../render/land-cover';
import { treeContext } from '../../../render/street';
import type { CityGeometry } from '../../../render/types';
import {
  hedgeStepOf,
  placeTreesSteps,
  vegetationClearance,
  type Tree,
} from '../../../render/vegetation';
import { builtDensity, type BuiltDensity } from '../../../render3d/built-density';
import { crops } from '../../../render3d/crops';
import { groundCoverSteps, groveDensity, modelShrub } from '../../../render3d/ground-cover';
import { greenerySteps } from '../../../render3d/greenery';
import { groveTreesSteps } from '../../../render3d/groves';
import { buildRailSteps } from '../../../render3d/rail';
import { finish } from '../../../render3d/steps';
import { buildTunnelsSteps } from '../../../render3d/tunnels';
import type { ContextFeature } from '../../../schema';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { SEASON, SHRUB_SHAPES, ZONE } from './look';
import { countOf, packPlaced, packTrees, type Packed } from './pack';
import { packTufts } from './tufts';

/**
 * Tiled region, phase D: the vegetation layers' builders (bench/tiles-build-layers.ts runs them),
 * on the near grid (500 m), each tile placed with its own focus (render/focus.ts `tileFocus`, the
 * tile and 250 m round it) by the app's own placement:
 *
 * - `vegetation`: the trees (render/street.ts `placeDetailsInSteps`'s `placeTreesSteps` and the
 *   3D view's clearance with the track beds, rail cuttings and open trenches, scene.ts
 *   `detailSteps`), the model city's groves (`groveTreesSteps`) and its shrubs and flower beds
 *   (`greenerySteps`), as scene.ts `styleExtrasSteps` makes them;
 * - `ground-cover`: the model city's tufts, flowers and shrubs (`groundCoverSteps`) and the fields
 *   its crops grow on (the page grows them round the target with `cropPlantsSteps`).
 *
 * A tile keeps what stands in its own square. The plants of an area are drawn by the area's index
 * in the whole place's list and kept to the tile's square plus a margin (`placeTreesSteps`'s
 * close-up placement, `NearPlacement`), so a wood across tiles is the same on each side.
 */

/** The whole place's work, done once (`prepare`). */
interface Place {
  ctx: LayerBuildContext;
  /** Each context feature's index in the place's list. */
  index: Map<ContextFeature, number>;
  built: BuiltDensity | undefined;
  /** Where the rail cuttings and road trenches leave the ground open (scene.ts
   * `vegetationClearSteps`). */
  open: (p: Vec2) => boolean;
}
let place: Place | undefined;

function prepare(ctx: LayerBuildContext) {
  if (place?.ctx === ctx) return place;
  const t0 = performance.now();
  const features = ctx.source.context?.features ?? [];
  const index = new Map<ContextFeature, number>();
  features.forEach((f, i) => index.set(f, i));
  // The model city's built density over the whole place (scene.ts), for the groves.
  const built = builtDensity(features as ContextFeature[]);
  const t1 = performance.now();
  const rail = finish(buildRailSteps(ctx.compiled, ctx.source, ctx.heights));
  const tunnels = finish(buildTunnelsSteps(ctx.compiled, ctx.heights, rail.heights));
  const open = (p: Vec2) => rail.inCutting(p) || tunnels.open(p);
  // Only the tests are kept: the meshes go.
  for (const group of [rail.group, tunnels.group])
    group.traverse((o: Object3D) => (o as Partial<InstancedMesh>).geometry?.dispose());
  console.info(
    `vegetation: prepared in ${((performance.now() - t0) / 1000).toFixed(1)} s (rail and tunnels ${((performance.now() - t1) / 1000).toFixed(1)} s)`,
  );
  place = { ctx, index, built, open };
  return place;
}

/** A tile's focus without its own square (as the 3D view's focus: what meets it is built), its
 * own square, and its features. */
function tileOf(ctx: LayerBuildContext, i: number, j: number) {
  const { own, ...focus } = tileFocus(ctx.origin, i, j, ctx.tileM) as Focus & { own: Box };
  const focused = focusSource(ctx.source, focus);
  const features = focused.context?.features ?? [];
  const mine = (x: number, z: number) =>
    x >= own.minX && x < own.maxX && z >= own.minY && z < own.maxY;
  return { focus: focus as Focus, own, focused, features, mine };
}

/** Where plants may stand in a tile (scene.ts `vegetationClearSteps`, asked round the tile's
 * focus alone: the same answers there). */
function clearanceOf(ctx: LayerBuildContext, p: Place, focused: CityGeometry, focus: Focus) {
  const clear = vegetationClearance(ctx.compiled, focused, true, 15, focus);
  return (q: Vec2, radius: number, mapped = false) => clear(q, radius, mapped) && !p.open(q);
}

const groundOf = (ctx: LayerBuildContext) => (x: number, z: number) =>
  ctx.heights.terrain.groundAt(x, z);

/** How far beyond its square a tile's trees are placed (render/street.ts `NEAR_MARGIN_M`). */
const MARGIN_M = 100;

/** The trees placed in tile (i, j): every one standing in its square (unfiltered, for the
 * groves to keep off), and those the 3D view keeps. */
function placedTrees(ctx: LayerBuildContext, p: Place, i: number, j: number) {
  const tile = tileOf(ctx, i, j);
  const context = treeContext(tile.focused);
  const list = context.context?.features ?? [];
  // The hedges' spacing as the 3D view's focus round the tile (4 km) shares it.
  const wide = focusSource(ctx.source, focusAround(tile.focus.centre)).context?.features ?? [];
  const placed = finish(
    placeTreesSteps(ctx.painted, context, tile.focus, {
      index: list.map((f) => p.index.get(f) ?? -1),
      hedgeStep: hedgeStepOf(
        treeContext({ ...ctx.source, context: { features: wide } }).context!.features,
      ),
      within: {
        minX: tile.own.minX - MARGIN_M,
        minY: tile.own.minY - MARGIN_M,
        maxX: tile.own.maxX + MARGIN_M,
        maxY: tile.own.maxY + MARGIN_M,
      },
    }),
  );
  const clear = clearanceOf(ctx, p, tile.focused, tile.focus);
  const trees = placed.trees.filter(
    (t) =>
      tile.mine(t.pos.x, t.pos.y) &&
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
  );
  return { tile, placed: placed.trees, trees, clear };
}

/** Counts by set, the last tile's (for the tests, and logged with `TILES_LOG_COUNTS=1`). */
export const lastCounts: Record<string, number> = {};
const logCounts = (layer: string, i: number, j: number, ms: number) => {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
    ?.env;
  if (env?.TILES_LOG_COUNTS)
    console.info(`${layer} ${i}_${j} ${Math.round(ms)} ms ${JSON.stringify(lastCounts)}`);
};

function meshesOf(root: Object3D, test: (o: InstancedMesh) => boolean = () => true) {
  const out: InstancedMesh[] = [];
  root.traverse((o) => {
    if ((o as InstancedMesh).isInstancedMesh && test(o as InstancedMesh))
      out.push(o as InstancedMesh);
  });
  return out;
}

function vegetationTile(ctx: LayerBuildContext, i: number, j: number): LayerTileContent | null {
  const p = prepare(ctx);
  const t0 = performance.now();
  const { tile, placed, trees, clear } = placedTrees(ctx, p, i, j);
  const groundAt = groundOf(ctx);
  const origin = { x: tile.own.minX, z: tile.own.minY };
  const instances: Record<string, Packed> = {};
  for (const key of Object.keys(lastCounts)) delete lastCounts[key];
  if (trees.length) instances.trees = packTrees(trees, groundAt, origin);
  lastCounts.trees = trees.length;
  // The groves (scene.ts `styleExtrasSteps`): round the tile's middle, as far as its corners.
  const centre = tile.focus.centre;
  const reach = Math.SQRT1_2 * (tile.own.maxX - tile.own.minX) + 1;
  const groves = finish(
    groveTreesSteps(tile.features as ContextFeature[], centre, reach, clear, p.built?.at, placed),
  ).filter((t: Tree) => tile.mine(t.pos.x, t.pos.y));
  if (groves.length) instances.groves = packTrees(groves, groundAt, origin);
  lastCounts.groves = groves.length;
  // Shrubs and flower beds in parks and gardens, in the model city's colours, gathering where the
  // groves' noise puts thickets.
  const plants = finish(
    greenerySteps(tile.features as ContextFeature[], groundAt, centre, Infinity, SEASON, {
      clear,
      shrub: (u: number) => modelShrub(SEASON, u),
      hub: (q: Vec2) => Math.abs(groveDensity(q.x, q.y) - 0.55) < 0.1,
    }),
  );
  for (const shape of SHRUB_SHAPES) {
    const packed = packPlaced(
      meshesOf(plants.group, (m) => m.name === `shrub-${shape}`),
      origin,
      tile.mine,
    );
    if (packed) instances[`shrub-${shape}`] = packed;
    lastCounts[`shrub-${shape}`] = packed ? countOf(packed) : 0;
  }
  const beds = packPlaced(
    meshesOf(plants.group, (m) => !m.name.startsWith('shrub-')),
    origin,
    tile.mine,
  );
  if (beds) instances.beds = beds;
  lastCounts.beds = beds ? countOf(beds) : 0;
  plants.dispose();
  logCounts('vegetation', i, j, performance.now() - t0);
  return Object.keys(instances).length ? { instances } : null;
}

function coverTile(ctx: LayerBuildContext, i: number, j: number): LayerTileContent | null {
  const p = prepare(ctx);
  const t0 = performance.now();
  const tile = tileOf(ctx, i, j);
  const clear = clearanceOf(ctx, p, tile.focused, tile.focus);
  const groundAt = groundOf(ctx);
  const origin = { x: tile.own.minX, z: tile.own.minY };
  const reach = Math.SQRT1_2 * (tile.own.maxX - tile.own.minX) + 1;
  for (const key of Object.keys(lastCounts)) delete lastCounts[key];
  const cover = finish(
    groundCoverSteps(
      tile.features as ContextFeature[],
      groundAt,
      tile.focus.centre,
      reach,
      ZONE,
      SEASON,
      clear,
      Infinity,
    ),
  );
  const instances: Record<string, Packed> = {};
  const { tufts, blooms, bushes } = cover.parts;
  // The tufts as the masks of their cells (tufts.ts), the flowers as placed.
  const tuftMasks = tufts && packTufts(tufts, tile.own);
  if (tuftMasks?.count)
    instances.tufts = {
      bits: { array: tuftMasks.bits, itemSize: 1 },
      meadow: { array: tuftMasks.meadow, itemSize: 1 },
    };
  lastCounts.tufts = tuftMasks?.count ?? 0;
  const bloomSet = blooms && packPlaced([blooms], origin, tile.mine);
  lastCounts.blooms = bloomSet ? countOf(bloomSet) : 0;
  if (bloomSet) instances.blooms = bloomSet;
  for (const shape of SHRUB_SHAPES) {
    const set =
      bushes &&
      packPlaced(
        meshesOf(bushes, (m) => m.name === `shrub-${shape}`),
        origin,
        tile.mine,
      );
    lastCounts[`bush-${shape}`] = set ? countOf(set) : 0;
    if (set) instances[`bush-${shape}`] = set;
  }
  cover.dispose();
  // The fields whose middle is in the tile, for the crops: their land cover kind (its field look
  // picked, as landCoverOf picks it) and outline, to the centimetre from the tile's corner.
  const fields: { class: string; sub: string; rings: number[][] }[] = [];
  for (const f of tile.features) {
    if (f.kind !== 'area' || (f.class !== 'landuse' && f.class !== 'green') || !f.rings[0])
      continue;
    const cover = landCoverOf(f);
    if (!cover || !crops[cover.key]) continue;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const q of f.rings[0]) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
      maxY = Math.max(maxY, q.y);
    }
    if (!tile.mine((minX + maxX) / 2, (minY + maxY) / 2)) continue;
    fields.push({
      class: f.class,
      sub: cover.key,
      rings: f.rings.map((ring) =>
        ring.flatMap((q) => [
          Math.round((q.x - origin.x) * 100) / 100,
          Math.round((q.y - origin.z) * 100) / 100,
        ]),
      ),
    });
  }
  lastCounts.fields = fields.length;
  logCounts('ground-cover', i, j, performance.now() - t0);
  if (!Object.keys(instances).length && !fields.length) return null;
  return {
    instances,
    extra: { ...(tuftMasks?.count && { tufts: tuftMasks.grid }), ...(fields.length && { fields }) },
  };
}

/** Tiled region, phase D: the vegetation layers' builders (bench/tiles-build-layers.ts runs them). */
export const builders: LayerBuilder[] = [
  { name: 'vegetation', grid: 'near', prepare: (ctx) => void prepare(ctx), tile: vegetationTile },
  { name: 'ground-cover', grid: 'near', prepare: (ctx) => void prepare(ctx), tile: coverTile },
];
