import type { InstancedMesh, Object3D } from 'three';
import type { Vec2 } from '../../../geo/vec2';
import { focusAround, focusSource, tileFocus, type Box, type Focus } from '../../../render/focus';
import { coverAxis, landCoverOf, landCoverTypes } from '../../../render/land-cover';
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
import { groveTreesSteps, type GroveOrigin } from '../../../render3d/groves';
import { buildRailSteps } from '../../../render3d/rail';
import { finish } from '../../../render3d/steps';
import { createTerrain } from '../../../render3d/terrain';
import { buildTunnelsSteps } from '../../../render3d/tunnels';
import type { ContextFeature } from '../../../schema';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { SEASON, SHRUB_SHAPES, ZONE } from './look';
import {
  coverSpacing,
  forestCells,
  forestCover,
  forestTrees,
  groveCellsOf,
  groveTrees,
  type Forest,
  type ForestArea,
} from './forest';
import { countOf, groundByte, packPlaced, packTrees, packTreesLite, type Packed } from './pack';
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
function placedTrees(
  ctx: LayerBuildContext,
  p: Place,
  i: number,
  j: number,
  covers?: Map<Tree, number>,
) {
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
      covers,
    }),
  );
  const clear = clearanceOf(ctx, p, tile.focused, tile.focus);
  const trees = placed.trees.filter(
    (t) =>
      tile.mine(t.pos.x, t.pos.y) &&
      clear(t.pos, t.crownM / 2, t.source === 'osm' || t.source === 'row'),
  );
  return { tile, placed: placed.trees, trees, clear, list };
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

/** The terrain's own heights (the `terrain-heights` layer's, which the page samples), not graded
 * for the roads: render3d/terrain.ts `createTerrain` over the place's grid. */
const rawGround = new WeakMap<LayerBuildContext, (x: number, z: number) => number>();
function rawGroundOf(ctx: LayerBuildContext) {
  let at = rawGround.get(ctx);
  if (!at) {
    const terrain = createTerrain(ctx.source.terrain);
    rawGround.set(ctx, (at = (x, z) => terrain.groundAt(x, z)));
  }
  return at;
}

/** The last `vegetation-lite` tile's trees: its records and its forests' (for the tests), and its
 * forests: each area's cover, the plants the placement put there, the forest's before thinning
 * and its cells (for the benches). */
export let lastTrees: Tree[] = [];
export let lastGroves: Tree[] = [];
export let lastAreas: { cover: string; wanted: number; nominal: number; cells: number }[] = [];

/** The records the forests keep off, up to this far (a sparse cover's spacing is wider). */
const RECORD_REACH_M = 12;

/**
 * A tile's forests (forest.ts): the areas whose covers placed trees in the tile (`covers`: by the
 * area's index in `list`), in the order the placement planted them, each over the cells whose
 * middle lies inside it, a mean crown's radius in from its edges and clear of what the placement
 * keeps its plants off (`clear`) and of the other trees placed round the tile, the first area a
 * cell's; each keeping the share of its plants that leaves the tile with as many as the placement
 * put there.
 */
function forestOf(
  tile: ReturnType<typeof tileOf>,
  trees: readonly Tree[],
  placed: readonly Tree[],
  covers: Map<Tree, number>,
  list: readonly ContextFeature[],
  clear: (q: Vec2, radius: number, mapped?: boolean) => boolean,
): Forest | null {
  const origin = { x: tile.own.minX, z: tile.own.minY };
  const tileM = tile.own.maxX - tile.own.minX;
  const n = forestCells(tileM),
    c = tileM / n;
  const order: number[] = [];
  const counts = new Map<number, number>();
  for (const t of trees) {
    const a = covers.get(t);
    if (a === undefined) continue;
    if (!counts.has(a)) order.push(a);
    counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  if (!order.length) return null;
  // Two areas a cell where a later one of another cover overlaps an earlier (scrub in a wood: the
  // placement plants both), each a byte; one when there are too many areas for a byte.
  const two = order.length < 256;
  const cells = new Uint16Array(n * n);
  const firstOf = (v: number) => (two ? v & 255 : v),
    secondOf = (v: number) => (two ? v >> 8 : 0);
  const areas: ForestArea[] = [];
  const mask = new Uint8Array(n * n);
  // The plants each area's share is set to: its own, and those of a later area of the same cover
  // over its cells (overlapping woods: the placement fills one's gaps with the other's plants).
  const wanted = order.map((index) => counts.get(index)!);
  const rowOf = (z: number) => (z - origin.z) / c - 0.5,
    colOf = (x: number) => (x - origin.x) / c - 0.5;
  for (const [k, index] of order.entries()) {
    const feature = list[index] as Extract<ContextFeature, { kind: 'area' }>;
    const key = landCoverOf(feature)!.key;
    const cover = landCoverTypes[key]!.cover!;
    const area: ForestArea = { cover: key, keep: 255 };
    if (cover.kind === 'rows') {
      const outer = feature.rings[0]!;
      const angle = coverAxis(outer);
      const ux = Math.cos(angle),
        uy = Math.sin(angle);
      area.rows = {
        angle,
        u0: Math.min(...outer.map((q) => q.x * ux + q.y * uy)),
        v0: Math.min(...outer.map((q) => -q.x * uy + q.y * ux)),
      };
    }
    areas.push(area);
    // The cells whose middle is inside (even-odd over its rings), row by row.
    const rows = new Map<number, [Vec2, Vec2][]>();
    let r0 = n,
      r1 = -1,
      q0 = n,
      q1 = -1;
    for (const ring of feature.rings)
      for (let e = 0; e < ring.length; e++) {
        const a = ring[e]!,
          b = ring[(e + 1) % ring.length]!;
        const lo = Math.max(0, Math.ceil(rowOf(Math.min(a.y, b.y)))),
          hi = Math.min(n - 1, Math.floor(rowOf(Math.max(a.y, b.y))));
        for (let r = lo; r <= hi; r++) {
          let edges = rows.get(r);
          if (!edges) rows.set(r, (edges = []));
          edges.push([a, b]);
        }
      }
    // The cells inside it, and those of them an earlier area has, by area.
    let inside = 0;
    const taken = new Map<number, number>();
    for (const [r, edges] of rows) {
      const z = origin.z + (r + 0.5) * c;
      const xs: number[] = [];
      for (const [a, b] of edges)
        if (a.y > z !== b.y > z) xs.push(a.x + ((z - a.y) * (b.x - a.x)) / (b.y - a.y));
      xs.sort((u, v) => u - v);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const from = Math.max(0, Math.ceil(colOf(xs[s]!))),
          to = Math.min(n - 1, Math.floor(colOf(xs[s + 1]!)));
        for (let q = from; q <= to; q++) {
          inside++;
          const v = cells[r * n + q]!;
          const same = [firstOf(v), secondOf(v)].find((a) => a && areas[a - 1]!.cover === key);
          if (same) taken.set(same - 1, (taken.get(same - 1) ?? 0) + 1);
          else if (!v || (two && !secondOf(v))) {
            mask[r * n + q] = 1;
            r0 = Math.min(r0, r);
            r1 = Math.max(r1, r);
            q0 = Math.min(q0, q);
            q1 = Math.max(q1, q);
          }
        }
      }
    }
    for (const [j, shared] of taken) {
      const moved = (counts.get(index)! * shared) / inside;
      wanted[j]! += moved;
      wanted[k]! -= moved;
    }
    if (r1 < 0) continue;
    // A mean crown's radius in from the area's edges, as the placement keeps each crown inside it.
    const radius = (cover.plant.crownM[0] + cover.plant.crownM[1]) / 4;
    for (const ring of feature.rings)
      for (let e = 0; e < ring.length; e++) {
        const a = ring[e]!,
          b = ring[(e + 1) % ring.length]!;
        const ra = Math.max(r0, Math.ceil(rowOf(Math.min(a.y, b.y) - radius))),
          rb = Math.min(r1, Math.floor(rowOf(Math.max(a.y, b.y) + radius)));
        const qa = Math.max(q0, Math.ceil(colOf(Math.min(a.x, b.x) - radius))),
          qb = Math.min(q1, Math.floor(colOf(Math.max(a.x, b.x) + radius)));
        const dx = b.x - a.x,
          dy = b.y - a.y,
          l2 = dx * dx + dy * dy;
        for (let r = ra; r <= rb; r++)
          for (let q = qa; q <= qb; q++) {
            if (!mask[r * n + q]) continue;
            const px = origin.x + (q + 0.5) * c - a.x,
              py = origin.z + (r + 0.5) * c - a.y;
            const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
            if ((px - t * dx) ** 2 + (py - t * dy) ** 2 < radius * radius) mask[r * n + q] = 0;
          }
      }
    for (let r = r0; r <= r1; r++)
      for (let q = q0; q <= q1; q++) {
        if (!mask[r * n + q]) continue;
        mask[r * n + q] = 0;
        const centre = { x: origin.x + (q + 0.5) * c, y: origin.z + (r + 0.5) * c };
        if (clear(centre, radius, false))
          cells[r * n + q]! |= (k + 1) << (cells[r * n + q]! ? 8 : 0);
      }
  }
  // Off the trees the placement plants before the covers round the tile (mapped, street, rows,
  // hedges, allotments' trees), by the spacing of the cover a cell grows; not off the shrubs it
  // plants after them (a wood's edge) or in an allotment's plots.
  const spacings = areas.map((a) => Math.min(RECORD_REACH_M, coverSpacing(forestCover(a))));
  for (const t of placed) {
    if (covers.has(t) || t.source === 'shrub') continue;
    const { x, y } = t.pos;
    if (
      x < tile.own.minX - RECORD_REACH_M ||
      x > tile.own.maxX + RECORD_REACH_M ||
      y < tile.own.minY - RECORD_REACH_M ||
      y > tile.own.maxY + RECORD_REACH_M
    )
      continue;
    const ra = Math.max(0, Math.ceil(rowOf(y - RECORD_REACH_M))),
      rb = Math.min(n - 1, Math.floor(rowOf(y + RECORD_REACH_M)));
    const qa = Math.max(0, Math.ceil(colOf(x - RECORD_REACH_M))),
      qb = Math.min(n - 1, Math.floor(colOf(x + RECORD_REACH_M)));
    for (let r = ra; r <= rb; r++)
      for (let q = qa; q <= qb; q++) {
        const v = cells[r * n + q]!;
        if (!v) continue;
        const d = Math.hypot(origin.x + (q + 0.5) * c - x, origin.z + (r + 0.5) * c - y);
        const kept = [firstOf(v), secondOf(v)].filter((a) => a && d >= spacings[a - 1]!);
        cells[r * n + q] = (kept[0] ?? 0) | ((kept[1] ?? 0) << 8);
      }
  }
  // A byte a cell where one area each will do.
  const overlaid = two && cells.some((v) => v > 255);
  const forest: Forest = {
    n,
    cells: overlaid || !two ? cells : Uint8Array.from(cells),
    areas,
    ...(overlaid && { layers: 2 as const }),
  };
  const all = forestTrees(forest, origin, tileM, true).areaOf;
  const nominal = areas.map(() => 0);
  for (const k of all) nominal[k]!++;
  let short = 0;
  const own = areas.map(() => 0);
  for (const v of cells) for (const a of [firstOf(v), secondOf(v)]) if (a) own[a - 1]!++;
  lastAreas = areas.map((a, k) => ({
    cover: a.cover,
    wanted: Math.round(wanted[k]!),
    nominal: nominal[k]!,
    cells: own[k]!,
  }));
  areas.forEach((area, k) => {
    const want = Math.round(wanted[k]!);
    area.keep = nominal[k] ? Math.min(255, Math.round((255 * want) / nominal[k]!)) : 0;
    short += Math.max(0, want - nominal[k]!);
  });
  lastCounts.short = short;
  return forest;
}

/** Tile (i, j) of `vegetation`, or with `lite` of `vegetation-lite`: the same plants, its trees as
 * compact records (pack.ts `packTreesLite`) but those its areas' covers placed, which it carries as
 * forests (forest.ts) for the page to place. */
function vegetationTile(
  ctx: LayerBuildContext,
  i: number,
  j: number,
  lite = false,
): LayerTileContent | null {
  const p = prepare(ctx);
  const t0 = performance.now();
  const covers = lite ? new Map<Tree, number>() : undefined;
  const { tile, placed, trees, clear, list } = placedTrees(ctx, p, i, j, covers);
  const groundAt = groundOf(ctx);
  const origin = { x: tile.own.minX, z: tile.own.minY };
  const instances: Record<string, Packed> = {};
  for (const key of Object.keys(lastCounts)) delete lastCounts[key];
  let extra: { forest: Omit<Forest, 'cells'> } | undefined;
  if (!lite) {
    if (trees.length) instances.trees = packTrees(trees, groundAt, origin);
    lastCounts.trees = trees.length;
  } else {
    const terrainAt = rawGroundOf(ctx);
    const graded = (t: Tree) => groundAt(t.pos.x, t.pos.y);
    const records = trees.filter((t) => !covers!.has(t));
    const forest = forestOf(tile, trees, placed, covers!, list, clear);
    const tileM = tile.own.maxX - tile.own.minX;
    const grown = forest && forestTrees(forest, origin, tileM).trees;
    if (records.length) instances.trees = packTreesLite(records, graded, terrainAt, origin);
    if (forest && grown!.length) {
      instances.forest = { cells: { array: forest.cells, itemSize: 1 } };
      instances['forest-ground'] = {
        g: {
          array: Int8Array.from(grown!, (t) => groundByte(graded(t), terrainAt(t.pos.x, t.pos.y))),
          itemSize: 1,
        },
      };
      const { n, areas, layers } = forest;
      extra = { forest: { n, areas, ...(layers && { layers }) } };
    }
    lastTrees = [...records, ...(grown ?? [])];
    lastCounts.trees = records.length;
    lastCounts.forest = grown?.length ?? 0;
    lastCounts.covered = trees.length - records.length;
  }
  // The groves (scene.ts `styleExtrasSteps`): round the tile's middle, as far as its corners.
  const centre = tile.focus.centre;
  const reach = Math.SQRT1_2 * (tile.own.maxX - tile.own.minX) + 1;
  const origins = lite ? new Map<Tree, GroveOrigin>() : undefined;
  const groves = finish(
    groveTreesSteps(
      tile.features as ContextFeature[],
      centre,
      reach,
      clear,
      p.built?.at,
      placed,
      undefined,
      origins,
    ),
  ).filter((t: Tree) => tile.mine(t.pos.x, t.pos.y));
  if (groves.length && !lite) instances.groves = packTrees(groves, groundAt, origin);
  else if (groves.length) {
    // The groves as the cells of their grid that hold them (forest.ts `groveTrees`), and the
    // ground under each tree the page grows from them, in its order.
    const { c, f } = groveCellsOf(groves, origins!, origin);
    const grown = groveTrees(c, f, origin);
    const terrainAt = rawGroundOf(ctx);
    instances['grove-cells'] = { c: { array: c, itemSize: 2 }, f: { array: f, itemSize: 1 } };
    instances['grove-ground'] = {
      g: {
        array: Int8Array.from(grown, (t) =>
          groundByte(groundAt(t.pos.x, t.pos.y), terrainAt(t.pos.x, t.pos.y)),
        ),
        itemSize: 1,
      },
    };
    lastGroves = groves;
  }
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
      lite ? rawGroundOf(ctx) : undefined,
    );
    if (packed) instances[`shrub-${shape}`] = packed;
    lastCounts[`shrub-${shape}`] = packed ? countOf(packed) : 0;
  }
  const beds = packPlaced(
    meshesOf(plants.group, (m) => !m.name.startsWith('shrub-')),
    origin,
    tile.mine,
    lite ? rawGroundOf(ctx) : undefined,
  );
  if (beds) instances.beds = beds;
  lastCounts.beds = beds ? countOf(beds) : 0;
  plants.dispose();
  logCounts(lite ? 'vegetation-lite' : 'vegetation', i, j, performance.now() - t0);
  return Object.keys(instances).length ? { instances, ...(extra && { extra }) } : null;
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
  {
    name: 'vegetation-lite',
    grid: 'near',
    optional: true,
    prepare: (ctx) => void prepare(ctx),
    tile: (ctx, i, j) => vegetationTile(ctx, i, j, true),
  },
  { name: 'ground-cover', grid: 'near', prepare: (ctx) => void prepare(ctx), tile: coverTile },
];
