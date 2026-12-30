// Prototype (not for main): how much a summary may have of each thing (dev/globe/near-limits.ts): one of a
// megabyte that a maker would have no room for, or not come to the end of, is none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { full, west } from './globe-pack-fixture';
import { ColumnReader } from '../../dev/globe/near-columns';
import { landLimits, limits } from '../../dev/globe/near-limits';
import {
  readOwnSummary,
  readSummary,
  summaryBytes,
  type Summary,
} from '../../dev/globe/near-summary';
import { MOST_TREES } from '../../dev/globe/near-work';
import { readSummaryFile, summaryFile } from '../../dev/globe/pack-file';
import type { Vec2 } from '../../src/geo/vec2';
import { treeCap } from '../../src/render/vegetation';
import { allotmentLayouts, type AllotmentLayout } from '../../src/render/allotments';

const { summary } = full(west);
/** The bytes of the summary of the town, changed. */
function bytesWith(change: (told: Summary) => void) {
  const { terrain, ...told } = summary;
  const own = { ...structuredClone(told), terrain };
  change(own);
  return summaryBytes(own);
}
const read = (change: (told: Summary) => void) => readSummary(bytesWith(change));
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
    [
      'picket fences of 5 km',
      (told) => fenced(told, 5500, 5000),
      /fences of 5500, of 5470 at most/,
    ],
    ['a few such fences', (told) => fenced(told, 20, 6500), /fences of 6500 m, of 6125 m at/],
    ['many short fences', (told) => fenced(told, 980, 100), /fences: \d+ m, of 97230 m at most/],
    ['taxiways of 100 km', (told) => taxiways(told, 1000, 1e5), /edges\[\].line of 100000 m/],
    ['too many taxiways', (told) => taxiways(told, 3000, 10), /edges of 3000, of 1720 at/],
    ['many taxiways of 5 km', (told) => taxiways(told, 200, 5000), /line: \d+ m, of 482310 m/],
    [
      'taxiways of a kilometre across',
      (told) => taxiways(told, 500, 900, 999),
      /ground of edges: \d+ m2, of \d+ m2 at/,
    ],
    ['covered footbridges of 98 km', (told) => bridges(told, 90, 98e3), /walkLinks\[\].line of 98/],
    [
      'covered footbridges of 66 km in all',
      (told) => bridges(told, 33, 2000),
      /its paths with a roof or rails: \d+ m, of 64040 m at/,
    ],
    [
      'footbridges of 260 km in all',
      (told) => {
        bridges(told, 130, 2000);
        for (const link of told.walkLinks) link.covered = false;
      },
      /its paths with a deck: \d+ m, of 255810 m at/,
    ],
    [
      'paths of 3 km that dip',
      (told) => {
        bridges(told, 3, 1000);
        for (const link of told.walkLinks) link.dips = link.lengthM === 1000;
      },
      /its paths that dip or climb: 3000 m, of 2000 m at/,
    ],
    [
      'paths that all meet at one place',
      ({ walkNodes, walkLinks }) => {
        const link = walkLinks.findIndex(({ kind }) => kind === 'footway');
        walkNodes[0]!.links = times(45, () => link);
      },
      /its paths that meet at one place: 45, of 44 at/,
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
      /its roads at one place: \d+, of 290 at/,
    ],
    [
      'a runway that names its edge again and again',
      ({ airport }) => {
        const [edge] = Object.values(airport!.edges);
        edge!.line = across(4900);
        Object.values(airport!.runways)[0]!.edges = times(99, () => edge!.id);
      },
      /its airport, edges of runways: \d+ m, of 482310 m at/,
    ],
    [
      'weirs that are to be joined',
      (told) => land(told, 101, { kind: 'line', class: 'weir', line: across(5) }),
      /its land\[\], weir: 101, of 100 at/,
    ],
    [
      'power lines of many spans',
      (told) =>
        land(told, 2, {
          ...{ kind: 'line', class: 'power_line' },
          line: times(3000, (i) => ({ x: i / 10, y: 0 })),
        }),
      /its land\[\], corners of power_line: \d+, of 5000 at/,
    ],
    [
      'a pond of many corners',
      (told) =>
        land(told, 5, {
          ...{ kind: 'area', class: 'water' },
          rings: [times(4900, (i) => ({ x: i % 2, y: i / 100 }))],
        }),
      /its land\[\], corners of water: \d+, of 20000 at/,
    ],
    [
      'fields of many corners',
      (told) =>
        land(told, 16, {
          ...{ kind: 'area', class: 'green', sub: 'grass' },
          rings: [times(4900, (i) => ({ x: i % 2, y: i / 100 }))],
        }),
      /its land\[\], corners of green: \d+, of 75000 at/,
    ],
    [
      'land of many corners, of more than one class',
      (told) => {
        const rings = [times(4900, (i) => ({ x: i % 2, y: i / 100 }))];
        for (const name of ['green', 'landuse'])
          land(told, 11, { kind: 'area', class: name, rings });
      },
      /its land\[\], corners: \d+, of 96210 at/,
    ],
    [
      // Each tree that is tried is held against all corners: this one took 78 s.
      'one wood of many corners',
      (told) =>
        land(told, 1, {
          ...{ kind: 'area', class: 'green', sub: 'wood' },
          rings: [
            times(4900, (i) => {
              const angle = (i / 4900) * 2 * Math.PI;
              return { x: 1050 * Math.cos(angle), y: 1050 * Math.sin(angle) };
            }),
          ],
        }),
      /its trees, corners that they are held against: \d+, of 4000000000 at/,
    ],
    [
      // Each of its trees is held against all corners of a road whose box it lies in.
      'a wood among roads of many corners',
      (told) => {
        land(told, 1, {
          ...{ kind: 'area', class: 'green', sub: 'wood', rings: [[...box(1600), box(1600)[0]!]] },
        });
        const surface = times(4900, (i) => {
          const angle = (i / 4900) * 2 * Math.PI;
          return { x: 800 + 800 * Math.cos(angle), y: 800 + 800 * Math.sin(angle) };
        });
        told.roads.push(...times(5, () => ({ ...told.roads[0]!, surface })));
      },
      /its trees, corners that they are held against: \d+, of 4000000000 at/,
    ],
    [
      'paths that many corners are cut out of',
      (told) => {
        const line = across(5);
        const link = told.walkLinks.find((one) => one.kind === 'footway' && !one.layer)!;
        told.walkLinks.push(...times(5000, () => ({ ...link, line, lengthM: 5 })));
        const surface = times(4900, (i) => ({ x: i % 2 ? 4 : -4, y: i / 4900 }));
        told.roads.push(...times(6, () => ({ ...told.roads[0]!, surface })));
      },
      /its paths, corners that are cut out of them: \d+, of 120000000 at/,
    ],
    [
      'weirs of many corners',
      (told) =>
        land(told, 98, {
          ...{ kind: 'line', class: 'weir' },
          line: times(900, (i) => ({ x: i * 0.44, y: i % 2 })),
        }),
      /its land\[\], corners of weir: \d+, of 1000 at/,
    ],
    [
      'a weir of kilometres',
      (told) => land(told, 1, { kind: 'line', class: 'dam', line: across(5_100) }),
      /its land\[\], metres of dam: 5100, of 5000 at/,
    ],
    [
      'weirs, dams and locks together',
      (told) => {
        for (const name of ['weir', 'dam', 'lock_gate'])
          land(told, 60, { kind: 'line', class: name, line: across(5) });
      },
      /its land\[\], barriers: \d+, of 150 at/,
    ],
    [
      'lattice towers all over',
      (told) =>
        land(told, 1001, {
          ...{ kind: 'point', class: 'structure', sub: 'tower::guyed_lattice' },
          ...{ pos: { x: 0, y: 0 }, heightM: 300 },
        }),
      /its land\[\], structure \(points\): 1001, of 1000 at/,
    ],
    [
      'piers all over',
      (told) => land(told, 501, { kind: 'area', class: 'landuse', sub: 'pier', rings: [box(5)] }),
      /its land\[\], piers: 501, of 500 at/,
    ],
    [
      'cliffs without end',
      (told) =>
        land(told, 41, { kind: 'line', class: 'landform', sub: 'cliff', line: across(9_900) }),
      /its land\[\], metres of (cliffs|landform): \d+, of 400000 at/,
    ],
    [
      'streams all over',
      (told) => land(told, 751, { kind: 'line', class: 'waterway', line: across(10) }),
      /its land\[\], corners of waterway: 15\d\d, of 1500 at/,
    ],
    [
      'a river that goes to and fro',
      (told) => land(told, 5, { kind: 'line', class: 'waterway', line: across(9_000) }),
      /its land\[\], metres of waterway: \d+, of 40000 at/,
    ],
    [
      'gates of a city',
      (told) => land(told, 101, { kind: 'line', class: 'city_gate', line: across(5) }),
      /its land\[\], city_gate: 101, of 100 at/,
    ],
    [
      'woods over one another',
      (told) => land(told, 9, { kind: 'area', class: 'green', sub: 'grass', rings: [box(3300)] }),
      /its land\[\], square metres of green: \d+, of 89000000 at/,
    ],
    [
      'aprons over one another',
      ({ airport }) => {
        airport!.surfaces = times(24, () => ({ ...airport!.surfaces[0]!, rings: [box(3000)] }));
      },
      /surfaces\[\].rings\[\]: \d+ m, of 208230 m at most/,
    ],
    [
      'a runway a kilometre wide',
      ({ airside }) => (airside!.runways[0]!.widthM = 1001),
      /its airside.runways\[\].widthM of 1001 m, of 1000 m at/,
    ],
    [
      'a wall a kilometre wide',
      (told) => land(told, 1, { kind: 'line', class: 'city_wall', line: across(5), widthM: 1001 }),
      /its land\[\].widthM of 1001 m, of 1000 m at/,
    ],
    [
      'a wall a kilometre high',
      (told) => land(told, 1, { kind: 'line', class: 'city_wall', line: across(5), heightM: 1001 }),
      /its land\[\].heightM of 1001 m, of 1000 m at/,
    ],
    [
      'a wall on the hundredth level',
      (told) => land(told, 1, { kind: 'line', class: 'city_wall', line: across(5), layer: -100 }),
      /its land\[\].layer of 100, of 20 at/,
    ],
    [
      'a runway that ends far away',
      ({ airside }) => (airside!.runways[0]!.stationsM[0] = 1e6),
      /its airside.runways\[\].stationsM\[\] of 1000000 m, of 100000 m at/,
    ],
    [
      'a tower of many arms',
      (told) =>
        land(told, 1, {
          ...{ kind: 'point', class: 'power_tower', pos: { x: 0, y: 0 } },
          sub: 'donau;'.repeat(6),
        }),
      /its land\[\].sub of 7 parts, of 6 parts at/,
    ],
    [
      'towers of a design each',
      (told) => land(told, 1001, { kind: 'point', class: 'power_tower', pos: { x: 0, y: 0 } }),
      /its land\[\], power_tower \(points\): 1001, of 1000 at/,
    ],
    [
      'a kind of land that is a novel',
      (told) =>
        land(told, 1, {
          ...{ kind: 'point', class: 'power_tower', pos: { x: 0, y: 0 } },
          sub: 'x'.repeat(256),
        }),
      /its land\[\].sub of 256 letters, of 255 letters at/,
    ],
    [
      'an airport of megabytes',
      ({ airport }) => (airport!.name = 'x'.repeat(2.1e6)),
      /its airport of \d+ bytes, of 2000000 bytes at/,
    ],
    [
      'names of megabytes',
      ({ land }) => (land[0]!.ref = 'x'.repeat(1.1e6)),
      /its header of \d+ bytes, of 1048576 bytes at/,
    ],
    [
      'a ground of a million nodes',
      ({ ground }) => {
        const side = 1025;
        Object.assign(ground, { cols: side, rows: side, raw: new Int16Array(side ** 2) });
        ground.graded = { at: new Uint32Array(), heights: new Float64Array() };
      },
      /its ground, nodes: 1050625, of 1048576 at/,
    ],
    [
      // As in Longyearbyen, where a tile is a fifth as wide as at the equator.
      'a ground of small cells',
      ({ ground }) => (ground.cellM = 3.12),
      /its ground, cells to a kilometre: 321, of 200 at/,
    ],
    [
      'a street a kilometre wide',
      ({ roads }) => (roads[0]!.widthM = 1001),
      /its roads\[\].widthM of 1001 m, of 1000 m at/,
    ],
  ])('%s', (_, change, why) => {
    const bytes = bytesWith(change);
    const started = performance.now();
    expect(() => readSummary(bytes)).toThrow(why);
    expect(() => readSummary(bytes)).toThrow(/^not a summary of a near detail: its .* at most$/);
    expect(performance.now() - started).toBeLessThan(3000);
    // The job that made it reads all of it, and is told of the same limit.
    const { summary: own, past } = readOwnSummary(bytes);
    expect(past).toContainEqual(expect.stringMatching(why));
    expect(Buffer.compare(summaryBytes(own), bytes)).toBe(0);
  });

  it('nor what has more lines or things in all, though the job that made it reads it', () => {
    const lines = bytesWith((told) =>
      land(told, 101, { kind: 'line', class: 'city_wall', line: across(99e3) }),
    );
    expect(() => readSummary(lines)).toThrow('its land[].rings[] of 99000 m, of 76710 m at most');
    expect(readOwnSummary(lines).past).toContainEqual(
      expect.stringMatching(/^its lines: \d+ m, of 10000000 m at most$/),
    );
    const things = bytesWith(
      ({ airport }) => ((airport as { more?: unknown }).more = new Array(2 ** 22).fill(0)),
    );
    expect(() => readSummary(things)).toThrow('its airport of ');
    expect(readOwnSummary(things).past).toContainEqual(
      expect.stringMatching(/^its things: \d+, of 4194304 at most$/),
    );
  });

  it('and one within all limits has nothing to say of them', () => {
    const { summary: own, past } = readOwnSummary(bytesWith(() => undefined));
    expect(past).toEqual([]);
    expect(summaryBytes(own)).toEqual(summaryBytes(summary));
  });

  it('each limit is told once, by the most there is', () => {
    const { past } = readOwnSummary(
      bytesWith((told) => {
        told.roads[0]!.widthM = 2000;
        told.roads[1]!.widthM = 3000;
        land(told, 150, { kind: 'line', class: 'weir', line: across(5) });
      }),
    );
    expect(past).toEqual([
      'its roads[].widthM of 3000 m, of 1000 m at most',
      'its land[], weir: 150, of 100 at most',
    ]);
  });

  it.each<[string, (edge: NonNullable<Summary['airside']>['edges'][number]) => void]>([
    ['its length', (edge) => (edge.lengthM += 1000)],
    ['where its corners are', (edge) => (edge.cumulative[1]! += 1000)],
    ['where fewer corners are', (edge) => (edge.cumulative = [0] as unknown as Float64Array)],
  ])('an edge of an airport goes by its line, not by %s', (_, change) => {
    const bytes = bytesWith(({ airside }) => change(airside!.edges.find(({ line }) => line)!));
    for (const read of [readSummary, readOwnSummary])
      expect(() => read(bytes)).toThrow('its airside.edges[].line');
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

describe('allotments', () => {
  /** One site, as the app lays it out on open ground. */
  const siteOf = (told: Summary, ring: Vec2[]) => {
    const site = { kind: 'area', class: 'green', sub: 'allotments', rings: [ring] } as const;
    const features = [site] as unknown as Summary['land'];
    const [layout] = allotmentLayouts({ context: { features } }).values();
    // What the ground alone draws stays behind (near-live.ts).
    const kept = JSON.stringify(layout, (name, value: unknown) =>
      ['paths', 'beds', 'crops', 'terraces'].includes(name) ? undefined : value,
    );
    told.plots = [{ site: told.land.length, layout: JSON.parse(kept) as AllotmentLayout }];
    told.land.push(...features);
  };

  it.each<[string, Vec2[]]>([
    ['in a square', box(1000)],
    [
      'in a strip',
      [
        ...[
          { x: 0, y: 0 },
          { x: 2450, y: 0 },
        ],
        ...[
          { x: 2450, y: 408 },
          { x: 0, y: 408 },
        ],
      ],
    ],
  ])('of 100 ha are read, %s, and as a file', async (_, ring) => {
    const bytes = bytesWith((told) => siteOf(told, [...ring, ring[0]!]));
    const [{ layout }] = readSummary(bytes).plots as [Summary['plots'][number]];
    expect(layout.plots.length).toBeGreaterThan(2500);
    expect(readOwnSummary(bytes).past).toEqual([]);
    const file = await summaryFile(readSummary(bytes));
    expect((await readSummaryFile(file)).plots[0]!.layout).toEqual(layout);
  });

  it('but no three such in a tile', () => {
    const bytes = bytesWith((told) => {
      siteOf(told, [...box(1000), box(1000)[0]!]);
      told.plots.push(told.plots[0]!, told.plots[0]!);
    });
    expect(() => readSummary(bytes)).toThrow(
      /its plots\[\].layout of \d+ bytes, of 18000000 bytes/,
    );
    expect(readOwnSummary(bytes).past).toContain(
      `its plots[].layout.plots: ${3 * 3443}, of 8610 at most`,
    );
  });
});

describe('each class of the land has its limits', () => {
  const { area, line, point } = landLimits;
  const shapeOf = {
    area: (of: string) => ({ kind: 'area', class: of, rings: [[...box(1), box(1)[0]!]] }),
    line: (of: string) => ({ kind: 'line', class: of, line: across(1) }),
    point: (of: string) => ({ kind: 'point', class: of, pos: { x: 0, y: 0 } }),
  };
  it.each(
    Object.entries({ area, line, point }).flatMap(([kind, classes]) =>
      Object.entries(classes).map(
        ([of, most]) => [kind as keyof typeof shapeOf, of, most] as const,
      ),
    ),
  )('%s %s', (kind, of, most) => {
    const all = Object.entries(most as unknown as Record<string, number>);
    const has = { area: 4, line: 3, point: 1 };
    expect(all.map(([name]) => name)).toEqual(
      ['count', 'corners', 'metres', 'm2'].slice(0, has[kind]),
    );
    for (const [, n] of all) expect(n).toSatisfy(Number.isSafeInteger);
    const { land: now } = summary;
    const had = now.filter((one) => one.kind === kind && one.class === of).length;
    // Up to the limit in number, and one more, if they are not of too many corners before that.
    const bytes = (n: number) => bytesWith((told) => land(told, n - had, shapeOf[kind](of)));
    const past = (n: number) => readOwnSummary(bytes(n)).past.join();
    const name = `its land[], ${of}${kind === 'point' ? ' (points)' : ''}:`;
    if (most.count <= 5000) expect(past(most.count + 1)).toContain(name);
    expect(past(Math.min(5000, most.count))).not.toContain(name);
  });

  it('and trees are tried in a wood as often as the app does', () => {
    expect(MOST_TREES).toBe(treeCap);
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
      ...['airport.hangars[].rings', 'airport.hangars[].rings[]'],
      ...['airport', 'airside'].flatMap((where) =>
        [
          ...(where === 'airside' ? ['airside.stands[].roadBandsM[]'] : []),
          ...['configurations', 'configurations[].arrivalEnds'],
          ...['configurations[].departureEnds', 'concepts'],
        ].map((name) => (name.startsWith('airside.') ? name : `${where}.runwayOperations.${name}`)),
      ),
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
