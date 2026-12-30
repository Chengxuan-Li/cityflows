// Prototype (not for main): how much a summary may have of each thing (dev/globe/near-limits.ts): one of a
// megabyte that a maker would have no room for, or not come to the end of, is none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { full, west } from './globe-pack-fixture';
import { ColumnReader } from '../../dev/globe/near-columns';
import { limits } from '../../dev/globe/near-limits';
import { readSummary, summaryBytes, type Summary } from '../../dev/globe/near-summary';
import type { Vec2 } from '../../src/geo/vec2';

const { summary } = full(west);
/** The summary of the town, changed, as its bytes are read. */
function read(change: (told: Summary) => void) {
  const { terrain, ...told } = summary;
  const own = { ...structuredClone(told), terrain };
  change(own);
  return readSummary(summaryBytes(own));
}
const times = <T>(count: number, make: (i: number) => T) =>
  Array.from({ length: count }, (_, i) => make(i));
/** To and fro, each a little beside the one before. */
const across = (m: number, i = 0): [Vec2, Vec2] => [
  { x: -m / 2, y: i / 10 },
  { x: m / 2, y: i / 10 },
];
const box = (m: number): Vec2[] => [
  ...[
    { x: 0, y: 0 },
    { x: m, y: 0 },
  ],
  ...[
    { x: m, y: m },
    { x: 0, y: m },
  ],
];
function fenced(told: Summary, count: number, m: number) {
  const { layout } = told.plots[0]!;
  layout.fences = times(count, (i) => {
    const [from, to] = across(m, i);
    return { ...layout.fences[0]!, kind: 'picket', from, to };
  });
}
/** The first taxiway so many times, each so long. */
function taxiways(told: Summary, count: number, m: number, widthM = 15) {
  const airside = told.airside!;
  const taxiway = airside.edges.find(({ kind }) => kind === 'taxiway')!;
  airside.edges = times(count, (i) => ({
    ...{ ...taxiway, idx: i, id: `ae:t${i}`, line: across(m, i), lengthM: m, widthM },
    cumulative: [0, m] as unknown as Float64Array,
  }));
}
function bridges(told: Summary, count: number, m: number) {
  const { walkNodes, walkLinks } = told;
  const covered = walkLinks.find((link) => link.covered)!;
  const [nodes, links] = [walkNodes.length, walkLinks.length];
  for (let i = 0; i < count; i++) {
    const line = across(m, i);
    for (const pos of line) walkNodes.push({ pos, layer: 1, links: [links + i] });
    const { lift, spans, ...plain } = covered;
    void [lift, spans];
    walkLinks.push({
      ...{ ...plain, line, lengthM: m },
      ...{ from: nodes + 2 * i, to: nodes + 2 * i + 1 },
    });
  }
}
const land = (told: Summary, count: number, feature: object) =>
  told.land.push(...times(count, () => feature as Summary['land'][number]));

describe('a summary is none that says too much', () => {
  it.each<[string, (told: Summary) => void, RegExp]>([
    // The three that were read, and took 4 GB and more to build by.
    ['picket fences of 5 km', (told) => fenced(told, 800, 5000), /fences of 800, of 740 at most/],
    ['a few such fences', (told) => fenced(told, 20, 5000), /fences of 5000 m, of 1230 m at/],
    ['many short fences', (told) => fenced(told, 700, 100), /fences: \d+ m, of 43020 m at most/],
    ['taxiways of 100 km', (told) => taxiways(told, 1000, 1e5), /edges\[\].line of 100000 m/],
    ['too many taxiways', (told) => taxiways(told, 3000, 10), /edges of 3000, of 1720 at/],
    ['many taxiways of 5 km', (told) => taxiways(told, 200, 5000), /line: \d+ m, of 482310 m/],
    ['taxiways of a kilometre across', (told) => taxiways(told, 500, 900, 999), /too much ground/],
    ['covered footbridges of 98 km', (told) => bridges(told, 90, 98e3), /walkLinks\[\].line of 98/],
    [
      'covered footbridges of 66 km in all',
      (told) => bridges(told, 33, 2000),
      /its paths: \d+ with a roof or rails, of \d+ m$/,
    ],
    [
      'footbridges of 260 km in all',
      (told) => {
        bridges(told, 130, 2000);
        for (const link of told.walkLinks) link.covered = false;
      },
      /its paths: \d+ with a deck, of \d+ m$/,
    ],
    [
      'paths of 3 km that dip',
      (told) => {
        bridges(told, 3, 1000);
        for (const link of told.walkLinks) link.dips = link.lengthM === 1000;
      },
      /its paths: 3 that dip or climb, of 3000 m$/,
    ],
    [
      'paths that all meet at one place',
      ({ walkNodes, walkLinks }) => {
        const link = walkLinks.findIndex(({ kind }) => kind === 'footway');
        walkNodes[0]!.links = times(45, () => link);
      },
      /its paths: 45 meet at a place$/,
    ],
    // And what else is gone through pair by pair, or is a block of its own.
    [
      'more roads than a city has',
      (told) => {
        const { roads } = told;
        told.roads = times(Math.ceil(21_000 / roads.length), () => roads).flat();
      },
      /its roads of \d+, of 20164 at most/,
    ],
    [
      'its roads a hundred times over one another',
      (told) => {
        const { roads } = told;
        told.roads = times(100, () => roads).flat();
      },
      /its roads: 291 at one place$/,
    ],
    [
      'a runway that names its edge again and again',
      ({ airport }) => {
        const [edge] = Object.values(airport!.edges);
        edge!.line = across(4900);
        Object.values(airport!.runways)[0]!.edges = times(99, () => edge!.id);
      },
      /its airport$/,
    ],
    [
      'weirs that are to be joined',
      (told) => land(told, 101, { kind: 'line', class: 'weir', line: across(5) }),
      /its land\[\]: weir of more than 100$/,
    ],
    [
      'power lines of many spans',
      (told) =>
        land(told, 2, {
          ...{ kind: 'line', class: 'power_line' },
          line: times(3000, (i) => ({ x: i / 10, y: 0 })),
        }),
      /its land\[\]: corners of power_line of more than 5000$/,
    ],
    [
      'a pond of many corners',
      (told) =>
        land(told, 5, {
          ...{ kind: 'area', class: 'water' },
          rings: [times(4900, (i) => ({ x: i % 2, y: i / 100 }))],
        }),
      /its land\[\]: corners of water of more than 20000$/,
    ],
    [
      'a wood of many corners',
      (told) =>
        land(told, 20, {
          ...{ kind: 'area', class: 'green', sub: 'wood' },
          rings: [times(4900, (i) => ({ x: i % 2, y: i / 100 }))],
        }),
      /its land\[\]: corners of more than 96210$/,
    ],
    [
      'gates of a city',
      (told) => land(told, 101, { kind: 'line', class: 'city_gate', line: across(5) }),
      /its land\[\]: city_gate of more than 100$/,
    ],
    [
      'woods over one another',
      (told) => land(told, 9, { kind: 'area', class: 'green', sub: 'wood', rings: [box(3300)] }),
      /its land\[\]: square metres of more than \d+$/,
    ],
    [
      'aprons over one another',
      ({ airport }) => {
        airport!.surfaces = times(24, () => ({ ...airport!.surfaces[0]!, rings: [box(3000)] }));
      },
      /surfaces\[\].rings\[\]: \d+ m, of 208230 m at most/,
    ],
    [
      'a runway whose width is a text',
      ({ airside }) => (airside!.runways[0]!.widthM = '1e9' as unknown as number),
      /its airside$/,
    ],
    [
      'a street a kilometre wide',
      ({ roads }) => (roads[0]!.widthM = 1001),
      /its roads\[\].widthM$/,
    ],
  ])('%s', (_, change, why) => {
    const started = performance.now();
    expect(() => read(change)).toThrow(why);
    expect(() => read(change)).toThrow(/^not a summary of a near detail: its /);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it.each<[string, (edge: NonNullable<Summary['airside']>['edges'][number]) => void]>([
    ['its length', (edge) => (edge.lengthM += 1000)],
    ['no length', (edge) => (edge.lengthM = null as unknown as number)],
    ['where its corners are', (edge) => (edge.cumulative[1]! += 1000)],
    ['where fewer corners are', (edge) => (edge.cumulative = [0] as unknown as Float64Array)],
    ['no corners', (edge) => delete (edge as { cumulative?: unknown }).cumulative],
  ])('an edge of an airport goes by its line, not by %s', (_, change) => {
    const made = () => read(({ airside }) => change(airside!.edges.find(({ line }) => line)!));
    expect(made).toThrow('its airport: an edge that is not as long as its line');
  });

  it('but as much as there may be is read', () => {
    const { plots, airside, walkLinks } = read((told) => {
      fenced(told, 340, 100);
      taxiways(told, 90, 5000);
      bridges(told, 30, 2000);
    });
    expect(plots[0]!.layout.fences).toHaveLength(340);
    expect(airside!.edges).toHaveLength(90);
    expect(walkLinks.length).toBeGreaterThan(30);
  });
});

describe('each list and each line has its limit', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('by a name that is read', () => {
    const asked = new Set<string>();
    const { entries } = ColumnReader.prototype;
    vi.spyOn(ColumnReader.prototype, 'entries').mockImplementation(function (
      this: ColumnReader,
      ...of
    ) {
      asked.add(of[0]);
      return entries.apply(this, of);
    });
    read(() => undefined);
    // These the town has none of.
    expect(Object.keys(limits).filter((name) => !asked.has(name))).toEqual([
      ...['airport.boundary', 'airport.boundary[]', 'airport.runways{}.stopways[]'],
      ...['airport.jetBridges', 'airport.jetBridges[].line', 'airport.helipads{}.ring'],
    ]);
  });

  it('or none is read', () => {
    const { 'paths[].line': line } = limits;
    delete limits['paths[].line'];
    try {
      expect(() => read(() => undefined)).toThrow('no limit for paths[].line');
    } finally {
      limits['paths[].line'] = line!;
    }
  });
});
