import { describe, expect, test } from 'vitest';
import { createRandom } from '../../src/geo/random';
import { generate, morphologyOf } from '../../src/citygen/morphology/generate';
import {
  contains,
  dist,
  inside,
  isSimple,
  overlapArea,
  pointSegment,
  ringSegment,
  signedArea,
  type Point,
} from '../../src/citygen/morphology/geometry';
import { BUILDING_MARGIN_M, GREENERY } from '../../src/citygen/morphology/greenery';
import { JUNCTION_CLEAR_M, kerbM } from '../../src/citygen/morphology/greenery-ground';
import { PROFILES, SPECIES } from '../../src/citygen/morphology/greenery-species';
import { blocksOf, ROLES } from '../../src/citygen/morphology/network';
import { builtMorphologies } from '../../src/citygen/morphology/registry';
import {
  MORPHOLOGY_IDS,
  type Context,
  type Generated,
  type Green,
  type GreeneryForm,
  type Layout,
  type MorphologyId,
  type Network,
} from '../../src/citygen/morphology/types';
import { limit } from '../timeouts';

// TASK-561: the greenery stage's invariants, over every built morphology and many seeds, and
// over every form under every morphology's profile: areas are simple rings inside their block's
// lot (gardens inside their plot), off the buildings and the parking; trees keep their crowns off
// the buildings, the carriageways, the parking, a junction's node and one another; street trees
// stand outside the lots, every other tree inside one; the same options give the same greenery.

const TOL = 0.05;
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const SWEEP_SIZE_M = 400;
const ALL_FORMS = Object.keys(GREENERY) as GreeneryForm[];

const tag = (g: Green, key: string) => g.tags.find(([k]) => k === key)?.[1];
const crownOf = (g: Green) => Number(tag(g, 'diameter_crown')) / 2;

/** The layout a run of `generate` saw, with its parking (as the greenery stage should see it). */
function layoutOf(g: Generated): Layout {
  return {
    network: g.network,
    blocks: g.blocks,
    plots: g.plots,
    buildings: g.buildings,
    yards: g.blocks.map(() => null),
    parking: g.parking,
  };
}
function contextOf(g: Generated, profile: MorphologyId = g.options.morphology): Context {
  const root = createRandom(g.options.seed);
  return {
    options: { ...g.options, morphology: profile },
    params: g.options.params,
    sizeM: g.options.sizeM,
    random: (stage) => root.derive(stage),
  };
}

function nodesOf(network: Network): Point[] {
  const uses = new Map<number, number>();
  for (const s of network.streets)
    for (const [k, id] of s.nodes.entries())
      uses.set(id, (uses.get(id) ?? 0) + (k === 0 || k === s.nodes.length - 1 ? 1 : 2));
  const out = [...uses].filter(([, n]) => n !== 2).map(([id]) => network.points[id]!);
  for (const s of network.streets)
    out.push(network.points[s.nodes[0]!]!, network.points[s.nodes.at(-1)!]!);
  return out;
}

export function greenProblems(layout: Layout, greenery: Green[]): string[] {
  const out: string[] = [];
  const lots = new Map(layout.blocks.map((b) => [b.id, b.lot]));
  const plots = layout.plots;
  const parking = layout.parking ?? [];
  const segments = layout.network.streets.flatMap((s) =>
    s.nodes.slice(1).map((b, k) => ({
      a: layout.network.points[s.nodes[k]!]!,
      b: layout.network.points[b]!,
      kerb: kerbM(s.role),
      living: !ROLES[s.role].sidewalk,
    })),
  );
  const nodes = nodesOf(layout.network);
  for (const access of parking.flatMap((p) => (p.access ? [p.access] : [])))
    nodes.push(access.mouth, access.entry, access.end);
  const trees: { p: Point; r: number; street: boolean }[] = [];
  for (const g of greenery) {
    if (g.ring) {
      const ring = g.ring;
      const name = `${g.form} ${tag(g, 'leisure') ?? tag(g, 'landuse')} in block ${g.block}`;
      if (!isSimple(ring) || signedArea(ring) <= 0) out.push(`${name}: not a simple ring`);
      const lot = lots.get(g.block);
      if (!lot || !contains(lot, ring, TOL)) out.push(`${name}: outside its lot`);
      for (const b of layout.buildings)
        if (overlapArea(ring, b.ring) > TOL) out.push(`${name}: over building ${b.id}`);
      for (const p of parking)
        if (overlapArea(ring, p.ring) > TOL) out.push(`${name}: over a parking area`);
      if (g.form === 'garden' && tag(g, 'garden:type') === 'residential') {
        // A plot's garden lies in the plot; the block's yard (the gardens running on) in none.
        const own = plots.some((p) => contains(p.ring, ring, TOL));
        const across = plots.some((p) => overlapArea(p.ring, ring) > TOL);
        if (!own && across) out.push(`${name}: across plots`);
      }
    }
    for (const p of g.points ?? []) {
      if (tag(g, 'natural') !== 'tree') out.push(`${g.form}: a point that is no tree`);
      const r = crownOf(g);
      if (!(r > 0) || !(Number(tag(g, 'height')) > 0)) out.push(`${g.form}: a tree without size`);
      if (!['broadleaved', 'needleleaved'].includes(tag(g, 'leaf_type') ?? ''))
        out.push(`${g.form}: a tree without leaf_type`);
      trees.push({ p, r, street: g.form === 'street-trees' });
    }
  }
  for (const [i, t] of trees.entries()) {
    const at = `tree ${i} at ${t.p.x.toFixed(1)},${t.p.y.toFixed(1)}`;
    for (const b of layout.buildings)
      if (inside(t.p, b.ring) || ringSegment(b.ring, t.p, t.p) < t.r - 1e-6)
        out.push(`${at}: crown on building ${b.id}`);
    for (const s of segments)
      if (pointSegment(t.p, s.a, s.b) < s.kerb + t.r - 1e-6)
        out.push(`${at}: crown over a carriageway`);
    for (const n of nodes)
      if (dist(t.p, n) < JUNCTION_CLEAR_M + t.r - 1e-6)
        out.push(`${at}: in a junction's clearance`);
    for (const p of parking)
      if (p.kerb) {
        // A kerb band (TASK-560): the trunk in the sidewalk, the crown may overhang the bays.
        if (inside(t.p, p.ring) || ringSegment(p.ring, t.p, t.p) < 0.75 - 1e-6)
          out.push(`${at}: trunk on kerb bays`);
      } else if (inside(t.p, p.ring) || ringSegment(p.ring, t.p, t.p) < t.r - 1e-6)
        out.push(`${at}: crown over a parking area`);
    for (const p of parking)
      for (const st of p.structures ?? [])
        if (inside(t.p, st.ring) || ringSegment(st.ring, t.p, t.p) < t.r - 1e-6)
          out.push(`${at}: crown over a car park building`);
    const lot = layout.blocks.find((b) => b.lot && inside(t.p, b.lot))?.lot;
    // TASK-565: a living street's trees stand on the ground its facades leave, which may lie in
    // the lot (a superilla's calmed street keeps the 20 m street's building line); they keep off
    // the buildings, as every crown does.
    const nearest = segments.reduce((a, b) =>
      pointSegment(t.p, b.a, b.b) < pointSegment(t.p, a.a, a.b) ? b : a,
    );
    if (t.street && nearest.living) {
      for (const b of layout.buildings)
        if (ringSegment(b.ring, t.p, t.p) < t.r + BUILDING_MARGIN_M - 1e-6)
          out.push(`${at}: a living street's crown within the margin of building ${b.id}`);
    } else if (t.street) {
      if (lot) out.push(`${at}: a street tree inside a lot`);
      for (const b of layout.blocks)
        if (b.lot && ringSegment(b.lot, t.p, t.p) < t.r - 0.06)
          out.push(`${at}: street crown into a lot`);
    } else if (!lot || ringSegment(lot, t.p, t.p) < t.r - 1e-6)
      out.push(`${at}: crown outside its lot`);
    for (let j = i + 1; j < trees.length; j++)
      if (dist(t.p, trees[j]!.p) < t.r + trees[j]!.r - 1e-6) out.push(`${at}: crown on tree ${j}`);
  }
  return out;
}

test('every morphology has a profile whose species exist', () => {
  for (const id of MORPHOLOGY_IDS) {
    const p = PROFILES[id];
    for (const mix of [
      p.street.mix,
      p.gardenTrees.mix,
      p.courtyard.mix,
      p.park.mix,
      p.communal.mix,
      p.square.mix,
      p.lot.mix,
    ])
      for (const s of Object.keys(mix)) expect(SPECIES).toHaveProperty(s);
  }
});

describe.each(builtMorphologies().map((m) => m.id))('%s', (id) => {
  test(
    'its greenery is clean over many seeds',
    () => {
      for (const seed of SEEDS) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: SWEEP_SIZE_M });
        expect(greenProblems({ ...layoutOf(g), parking: [] }, g.greenery), `seed ${seed}`).toEqual(
          [],
        );
      }
    },
    limit(120_000),
  );

  test(
    'every form under every profile is clean, parking wired in',
    () => {
      for (const seed of [1, 2, 3]) {
        const g = generate({ morphology: id, seed, styleSeed: 1, sizeM: SWEEP_SIZE_M });
        for (const profile of MORPHOLOGY_IDS) {
          const layout = layoutOf(g);
          const ctx = contextOf(g, profile);
          const greens = ALL_FORMS.flatMap((form) => GREENERY[form](ctx, layout));
          expect(greenProblems(layout, greens), `seed ${seed}, ${profile}'s profile`).toEqual([]);
        }
      }
    },
    limit(240_000),
  );

  test('the same options give the same greenery', () => {
    const options = { morphology: id, seed: 5, styleSeed: 2, sizeM: morphologyOf(id).sizeM };
    expect(generate(options).greenery).toEqual(generate(options).greenery);
  });
});

test('the grid lines its streets, keeps its courtyards green and plants its parks', () => {
  const g = generate({ morphology: 'grid', seed: 1, styleSeed: 1, sizeM: 600 });
  const forms = (f: GreeneryForm) => g.greenery.filter((x) => x.form === f);
  const streetTrees = forms('street-trees').reduce((s, x) => s + x.points!.length, 0);
  expect(streetTrees).toBeGreaterThan(200);
  // One species a street: each street's row is one green with one genus.
  for (const x of forms('street-trees')) expect(tag(x, 'denotation')).toBe('avenue');
  expect(forms('courtyard').some((x) => x.ring)).toBe(true);
  expect(forms('park').some((x) => tag(x, 'leisure') === 'park')).toBe(true);
  expect(forms('park').some((x) => tag(x, 'leisure') === 'playground')).toBe(true);
});

test('sprawl gardens: front and back lawns, one to three trees a lot, a tree off every drive', () => {
  const g = generate({ morphology: 'sprawl', seed: 1, styleSeed: 1, sizeM: 800 });
  const layout = layoutOf(g);
  const ctx = contextOf(g);
  const lawns = GREENERY.garden(ctx, layout);
  expect(lawns.length).toBeGreaterThan(100);
  expect(lawns.every((x) => tag(x, 'landuse') === 'grass')).toBe(true);
  const trees = GREENERY['yard-trees'](ctx, layout);
  const count = trees.reduce((s, x) => s + x.points!.length, 0);
  const houses = new Set(g.buildings.filter((b) => b.role === 'house').map((b) => b.plot)).size;
  expect(count).toBeGreaterThan(houses);
  expect(count).toBeLessThanOrEqual(3 * houses);
  // The mall's car park is planted: TASK-560's island trees, and ours in any strip it leaves.
  const lotTrees = GREENERY['lot-trees'](ctx, layout);
  const lots = g.parking.filter((p) => p.form === 'surface-lot');
  if (lots.length)
    expect(
      lotTrees.reduce((s, x) => s + x.points!.length, 0) +
        lots.reduce((s, p) => s + (p.trees?.length ?? 0), 0),
    ).toBeGreaterThan(0);
});

/** A square of local streets round one block, `side` metres a side. */
function loop(side: number): Network {
  const h = side / 2;
  return {
    points: [
      { x: -h, y: -h },
      { x: h, y: -h },
      { x: h, y: h },
      { x: -h, y: h },
    ],
    streets: [
      { role: 'local', nodes: [0, 1], name: 'A' },
      { role: 'local', nodes: [1, 2], name: 'B' },
      { role: 'local', nodes: [2, 3], name: 'C' },
      { role: 'local', nodes: [3, 0], name: 'D' },
    ],
  };
}
const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
function contextFor(profile: MorphologyId, sizeM: number): Context {
  const root = createRandom(7);
  return {
    options: { morphology: profile, seed: 7, styleSeed: 1, sizeM },
    params: {},
    sizeM,
    random: (stage) => root.derive(stage),
  };
}

test.each(['uk-postwar', 'gated'] as const)(
  '%s: communal ground round the slabs, less the buildings and the car park, as clean rings',
  (profile) => {
    const network = loop(220);
    const blocks = blocksOf(network, 400);
    const block = blocks[0]!;
    block.use = 'open';
    const plot = {
      id: 0,
      block: block.id,
      ring: block.lot!,
      kind: 'whole' as const,
      frontage: 200,
      depth: 200,
      use: block.use,
    };
    const slab = (id: number, ring: Point[]) => ({
      id,
      plot: 0,
      ring,
      role: 'apartments' as const,
      attached: false,
      rules: [],
    });
    const layout: Layout = {
      network,
      blocks,
      plots: [plot],
      buildings: [slab(0, rect(-60, 20, 20, 34)), slab(1, rect(30, -70, 44, 10))],
      yards: [null],
      parking: [{ form: 'surface-lot', ring: rect(-70, -70, -20, -40), plot: 0, rules: [] }],
    };
    const ctx = contextFor(profile, 300);
    const greens = [...GREENERY.communal(ctx, layout), ...GREENERY['lot-trees'](ctx, layout)];
    expect(greenProblems(layout, greens)).toEqual([]);
    const grass = greens.filter((g) => g.ring && g.form === 'communal');
    // Most of the open ground is green: the plot less the slabs, their aprons and the car park.
    const open = signedArea(block.lot!) - 80 * 14 - 14 * 80 - 50 * 30;
    const green = grass
      .filter((g) => !['playground', 'swimming_pool'].includes(tag(g, 'leisure') ?? ''))
      .reduce((s, g) => s + signedArea(g.ring!), 0);
    expect(green / open).toBeGreaterThan(0.8);
    expect(grass.some((g) => tag(g, 'leisure') === 'playground')).toBe(true);
    expect(grass.some((g) => tag(g, 'leisure') === 'swimming_pool')).toBe(profile === 'gated');
    expect(greens.filter((g) => g.form === 'communal' && g.points).length).toBeGreaterThan(0);
    expect(greens.filter((g) => g.form === 'lot-trees').length).toBeGreaterThan(0);
  },
);

test('a median between two carriageways gets a row down its middle', () => {
  const network: Network = {
    points: [
      { x: -200, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 20 },
      { x: -200, y: 20 },
    ],
    streets: [
      { role: 'arterial', nodes: [0, 1], name: 'South' },
      { role: 'local', nodes: [1, 2], name: 'East' },
      { role: 'arterial', nodes: [2, 3], name: 'North' },
      { role: 'local', nodes: [3, 0], name: 'West' },
    ],
  };
  const layout: Layout = { network, blocks: [], plots: [], buildings: [], yards: [] };
  const greens = GREENERY['street-trees'](contextFor('haussmann', 600), layout);
  const median = greens.flatMap((g) => g.points!).filter((p) => p.y > 7 && p.y < 13);
  expect(median.length).toBeGreaterThan(10);
  expect(greenProblems(layout, greens)).toEqual([]);
});

test("the kerbs are the importer's carriageway edges", () => {
  // 3.5 m lanes on the classified roads, 3 m on the rest; a two-way single lane is one carriageway
  // the importer draws a lane's width each way (TASK-233), so its kerb is a lane out (TASK-565).
  expect(kerbM('arterial')).toBe(7);
  expect(kerbM('collector')).toBe(3.5);
  expect(kerbM('local')).toBe(3);
  expect(kerbM('lane')).toBe(3);
});
