import { createRandom } from '../../geo/random';
import type { PlanNode, PlanWay, Tags } from '../streets';
import { writeOsm } from '../xml';
import { minWidth, signedArea, type Point } from './geometry';
import { GREENERY } from './greenery';
import { blocksOf, streetTags } from './network';
import { subdivide } from './parcels';
import { PARKING } from './parking';
import { streetParkingTags, writeParking } from './parking-osm';
import { morphologies } from './registry';
import { styleTags } from './style';
import type {
  Context,
  Footprint,
  GenerateOptions,
  Generated,
  Layout,
  Morphology,
  MorphologyId,
  Params,
  Plot,
} from './types';
import { MIN_BUILDING_WIDTH_M } from './footprints';

/**
 * TASK-556: one run of the morphology pipeline (`types.ts`), and its OSM XML.
 *
 * Streets → blocks (the faces of the street graph and their lot lines) → plots → footprints →
 * parking → styles → greenery. Every stage draws from a random stream of its own, derived from the
 * seed and the stage's name, so the same options give the same layout; the styles draw from the
 * style seed alone. Greenery reads the styles' uses and levels, as the importer does (TASK-565),
 * so a style reroll may move a tree off an entrance.
 */

/** Faces smaller than this hold no plot (a roundabout's island, a sliver between two streets). */
const MIN_BLOCK_M2 = 400;
export const SIZE_RANGE = [300, 1200] as const;

export function morphologyOf(id: MorphologyId): Morphology {
  const m = morphologies.find((m) => m.id === id);
  if (!m) throw new RangeError(`Unknown morphology ${String(id)}`);
  return m;
}

/** The morphology's parameters: its defaults, replaced by the options' within their ranges. */
export function paramsOf(m: Morphology, given: Params | undefined): Params {
  const out: Params = { ...m.defaults };
  for (const spec of m.params) {
    const v = given?.[spec.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    out[spec.key] = spec.toggle ? (v ? 1 : 0) : Math.min(spec.max, Math.max(spec.min, v));
  }
  return out;
}

export function generate(options: GenerateOptions): Generated {
  const m = morphologyOf(options.morphology);
  if (!m.build) throw new RangeError(`${m.name} is not built yet`);
  if (!Number.isSafeInteger(options.seed) || !Number.isSafeInteger(options.styleSeed))
    throw new RangeError('The seeds must be safe integers');
  const sizeM = Math.min(SIZE_RANGE[1], Math.max(SIZE_RANGE[0], options.sizeM));
  const params = paramsOf(m, options.params);
  const root = createRandom(options.seed);
  const ctx: Context = { options, params, sizeM, random: (stage) => root.derive(stage) };

  const network = m.build.streets(ctx);
  const blocks = blocksOf(network, MIN_BLOCK_M2, params.chamfer ?? 0);
  const zoning = m.build.zone(ctx, blocks, network);
  const plots: Plot[] = [];
  const yards: (Point[] | null)[] = [];
  for (const [i, block] of blocks.entries()) {
    block.use = zoning[i]!.use;
    const parcels = subdivide(block, zoning[i]!.subdivision, root.derive(`plots:${i}`));
    yards.push(parcels.yard);
    for (const draft of parcels.plots)
      plots.push({ ...draft, id: plots.length, block: block.id, use: block.use });
  }
  const buildings: Omit<Footprint, 'tags'>[] = [];
  for (const plot of plots)
    for (const draft of m.build.footprints(ctx, plot, blocks[plot.block]!)) {
      if (minWidth(draft.ring) < MIN_BUILDING_WIDTH_M - 1e-6 || signedArea(draft.ring) <= 0)
        throw new Error(`A ${draft.role} on plot ${plot.id} is not a valid outline`);
      buildings.push({ ...draft, id: buildings.length });
    }
  const layout: Layout = { network, blocks, plots, buildings, yards };
  const parking = m.build.parking.flatMap((form) => PARKING[form](ctx, layout));
  const styled: Footprint[] = buildings.map((b) => ({
    ...b,
    tags: styleTags(b, m.styles, options.styleWeights, params, options.styleSeed),
  }));
  // TASK-565: greenery reads the styles' uses and levels, as the importer does, to keep trees
  // off the entrances it will make (`importerPlaces`).
  const planted: Layout = { ...layout, buildings: styled };
  const greenery = m.build.greenery.flatMap((form) => GREENERY[form](ctx, planted));
  const half = sizeM / 2 + 40;
  return {
    options: { ...options, sizeM, params },
    country: m.country,
    network,
    blocks,
    plots,
    buildings: styled,
    parking,
    greenery,
    bounds: { west: -half, south: -half, east: half, north: half },
  };
}

/** The layout as OSM XML (`xml.ts`), for the app's importer. */
export function generatedXml(g: Generated): string {
  const nodes: PlanNode[] = [];
  const ways: PlanWay[] = [];
  const { points, streets } = g.network;
  const ends = new Map<number, number>();
  for (const s of streets)
    for (const [k, id] of s.nodes.entries())
      if (k === 0 || k === s.nodes.length - 1) ends.set(id, (ends.get(id) ?? 0) + 1);
  const used = new Set(streets.flatMap((s) => s.nodes));
  // A cul-de-sac's dead end inside the area is its turning head (a sprawl court, a post-war close);
  // a lane, alley or passage simply stops (TASK-565).
  const turningHead = (id: number) => {
    const on = streets.filter((s) => s.nodes.includes(id));
    return ends.get(id) === 1 && on.length === 1 && on[0]!.role === 'cul-de-sac';
  };
  const ids = new Map<number, number>();
  for (const [i, p] of points.entries()) {
    if (!used.has(i)) continue;
    const id = nodes.length + 1;
    ids.set(i, id);
    const inside =
      p.x > g.bounds.west && p.x < g.bounds.east && p.y > g.bounds.south && p.y < g.bounds.north;
    nodes.push({
      id,
      x: p.x,
      y: p.y,
      tags: turningHead(i) && inside ? [['highway', 'turning_circle']] : [],
    });
  }
  const node = (p: Point, tags: Tags = []) => {
    const id = nodes.length + 1;
    nodes.push({ id, x: p.x, y: p.y, tags });
    return id;
  };
  const way = (refs: number[], tags: Tags, cls: PlanWay['class'] = 'area') =>
    ways.push({ id: ways.length + 1, class: cls, stub: false, nodes: refs, tags });
  const ring = (r: Point[]) => {
    const refs = r.map((p) => node(p));
    return [...refs, refs[0]!];
  };
  const kerbs = streetParkingTags(g);
  for (const [k, s] of streets.entries())
    way(
      s.nodes.map((i) => ids.get(i)!),
      [...streetTags(s.role, s.name, g.country), ...kerbs[k]!],
      s.role === 'arterial' || s.role === 'collector' ? s.role : 'local',
    );
  for (const wall of g.network.walls ?? [])
    way(
      wall.map((p) => node(p)),
      [['barrier', 'city_wall']],
    );
  // TASK-560: drives, aisles, lots, car park buildings and entrances (`parking-osm.ts`).
  writeParking(g, { node, way, point: (i) => ids.get(i)! });
  for (const block of g.blocks) {
    if (!block.lot) continue;
    const landuse =
      block.use === 'commercial'
        ? 'retail'
        : block.use === 'perimeter'
          ? 'residential'
          : block.use === 'church'
            ? 'religious'
            : null;
    if (landuse) way(ring(block.lot), [['landuse', landuse]]);
  }
  for (const green of g.greenery) {
    if (green.ring) way(ring(green.ring), green.tags);
    for (const p of green.points ?? []) node(p, green.tags);
  }
  if (morphologyOf(g.options.morphology).sharedNodes) {
    const at = new Map<string, number>();
    const shared = (p: Point) => {
      const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
      let id = at.get(key);
      if (id === undefined) at.set(key, (id = node(p)));
      return id;
    };
    for (const [k, ring] of partyWalls(g.buildings.map((b) => b.ring)).entries()) {
      const refs = ring.map(shared);
      way([...refs, refs[0]!], g.buildings[k]!.tags);
    }
  } else for (const b of g.buildings) way(ring(b.ring), b.tags);
  return writeOsm({ nodes, ways, bounds: g.bounds, options: { country: g.country } });
}

/**
 * TASK-566: rings that share a wall share its nodes, as OSM maps a row: a corner of one building on
 * another's side (a house stepped back from its neighbour, a deeper one beside it) becomes a node of
 * that side too, so the walls are one line wherever two buildings meet.
 */
function partyWalls(rings: Point[][]): Point[][] {
  const CELL = 8,
    EPS = 0.01;
  const grid = new Map<string, { p: Point; ring: number }[]>();
  const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  for (const [ring, r] of rings.entries())
    for (const p of r) {
      const k = key(p.x, p.y);
      grid.set(k, [...(grid.get(k) ?? []), { p, ring }]);
    }
  return rings.map((r, ring) => {
    const out: Point[] = [];
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!,
        b = r[(i + 1) % r.length]!;
      out.push(a);
      const d = { x: b.x - a.x, y: b.y - a.y };
      const l2 = d.x * d.x + d.y * d.y;
      if (l2 < EPS * EPS) continue;
      const on: { t: number; p: Point }[] = [];
      for (
        let cx = Math.floor((Math.min(a.x, b.x) - EPS) / CELL);
        cx <= Math.floor((Math.max(a.x, b.x) + EPS) / CELL);
        cx++
      )
        for (
          let cy = Math.floor((Math.min(a.y, b.y) - EPS) / CELL);
          cy <= Math.floor((Math.max(a.y, b.y) + EPS) / CELL);
          cy++
        )
          for (const v of grid.get(`${cx},${cy}`) ?? []) {
            if (v.ring === ring) continue;
            const t = ((v.p.x - a.x) * d.x + (v.p.y - a.y) * d.y) / l2;
            const off = Math.abs((v.p.x - a.x) * d.y - (v.p.y - a.y) * d.x) / Math.sqrt(l2);
            const along = t * Math.sqrt(l2);
            if (off < EPS && along > EPS && along < Math.sqrt(l2) - EPS) on.push({ t, p: v.p });
          }
      on.sort((x, y) => x.t - y.t);
      for (const v of on)
        if (!out.length || Math.abs(out.at(-1)!.x - v.p.x) + Math.abs(out.at(-1)!.y - v.p.y) > EPS)
          out.push(v.p);
    }
    return out;
  });
}
