import { createRandom } from '../../geo/random';
import type { PlanNode, PlanWay, Tags } from '../streets';
import { writeOsm } from '../xml';
import { minWidth, signedArea, type Point } from './geometry';
import { GREENERY } from './greenery';
import { blocksOf, streetTags } from './network';
import { subdivide } from './parcels';
import { PARKING } from './parking';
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
 * parking → greenery → styles. Every stage draws from a random stream of its own, derived from the
 * seed and the stage's name, so the same options give the same layout; the styles draw from the
 * style seed alone.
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
  const greenery = m.build.greenery.flatMap((form) => GREENERY[form](ctx, layout));
  const styled: Footprint[] = buildings.map((b) => ({
    ...b,
    tags: styleTags(b, m.styles, options.styleWeights, params, options.styleSeed),
  }));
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
  // A dead end of one street, inside the area, is a turning circle.
  const deadEnd = (id: number) =>
    ends.get(id) === 1 && streets.filter((s) => s.nodes.includes(id)).length === 1;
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
      tags: deadEnd(i) && inside ? [['highway', 'turning_circle']] : [],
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
  for (const s of streets)
    way(
      s.nodes.map((i) => ids.get(i)!),
      streetTags(s.role, s.name, g.country),
      s.role === 'arterial' || s.role === 'collector' ? s.role : 'local',
    );
  for (const wall of g.network.walls ?? [])
    way(
      wall.map((p) => node(p)),
      [['barrier', 'city_wall']],
    );
  for (const lot of g.parking) {
    if (lot.access) {
      const mouth = g.network.points.findIndex((p) => p === lot.access!.mouth);
      const entry = node(lot.access.entry);
      way(
        [ids.get(mouth)!, entry],
        [
          ['highway', 'service'],
          ['lanes', '2'],
          ['lanes:forward', '1'],
          ['lanes:backward', '1'],
          ['oneway', 'no'],
          ['maxspeed', g.country === 'de' ? '20' : '10 mph'],
          ['sidewalk', 'no'],
        ],
        'aisle',
      );
      way(
        [entry, node(lot.access.end)],
        [
          ['highway', 'service'],
          ['service', 'parking_aisle'],
          ['lanes', '2'],
          ['lanes:forward', '1'],
          ['lanes:backward', '1'],
          ['oneway', 'no'],
        ],
        'aisle',
      );
    }
    way(ring(lot.ring), [
      ['amenity', 'parking'],
      ['parking', 'surface'],
      ['access', 'customers'],
    ]);
  }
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
    for (const b of g.buildings) {
      const refs = b.ring.map(shared);
      way([...refs, refs[0]!], b.tags);
    }
  } else for (const b of g.buildings) way(ring(b.ring), b.tags);
  return writeOsm({ nodes, ways, bounds: g.bounds, options: { country: g.country } });
}
