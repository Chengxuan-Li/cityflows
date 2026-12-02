import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import {
  fixtureSources,
  gcRow,
  generatedSource,
  geometryReading,
  junctionCount,
  measureGeometry,
  pooledGeometry,
  type GcOptions,
  type GcRow,
  type GeometryColumn,
} from '../../bench/gc-gates';
import {
  gatedColumns,
  gcTable,
  judge,
  judgeGeometry,
  judgeRow,
  type Verdict,
  type Yardstick,
} from '../../bench/gc-table';
import { probeMorning } from '../../bench/import-probe';
import { auditGeometry, totals } from '../../bench/geometry-audit';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { City } from '../../src/schema';
import { compile } from '../../src/network';
import { limit } from '../timeouts';

// TASK-465 phase 1: the harness of the generated-city gates, on the synthetic fixtures and a stub
// generator in TASK-461's shape (`(options, seed) => OSM XML`).

const compiled = (city: City) => {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return result.compiled;
};

/** A row less its wall times. */
const repeatable = ({ time, geometry, morning, ...rest }: GcRow) => ({
  ...rest,
  time: { generateS: time.generateS === null, importS: time.importS === null },
  geometry: geometry && { ...geometry, auditS: 0 },
  morning: morning && { ...morning, morningS: 0 },
});

const noYard: Yardstick = { freiburgS: null, imports: {} };
const status = (v: Verdict) => (typeof v === 'object' ? v.pass : v);
const judged = (v: Verdict) => {
  if (typeof v !== 'object') throw new Error(`verdict ${v}`);
  return v;
};

const bars = (row: GcRow) => ({
  cities: {},
  worst: { ...row.geometry!.perRoad, forkPer1000: row.geometry!.forkPer1000 },
});

test(
  'the table adds up and repeats',
  async () => {
    const source = fixtureSources.grid5x5!;
    const row = gcRow(source, 2);
    expect(repeatable(gcRow(source, 2))).toEqual(repeatable(row));
    // The row's numbers are the parts' own: the morning of `probeMorning` at 0.15 with the demand
    // seed equal to the city seed, the audit's totals, the importer-free fixture.
    const city = grid5x5(2);
    const net = compiled(city);
    const morning = probeMorning(city, net, 0.15, { demandSeed: 2 });
    expect(row.morning).toMatchObject({
      persons: morning.persons,
      completed: morning.completed,
      failed: morning.failed,
      localArrivals: morning.localArrivals,
      stateHash: morning.stateHash,
    });
    expect(row.morning!.failed).toBe(
      Object.values(row.morning!.failedByReason).reduce((a, b) => a + b, 0),
    );
    expect(row.morning!.completed + row.morning!.failed).toBeLessThanOrEqual(row.morning!.trips);
    expect(row.geometry!.raw).toEqual(totals(auditGeometry(city, net, true)));
    // Pooled over one city, the width quantile from the binned errors is the audit's own.
    expect(pooledGeometry([row.geometry!]).raw).toEqual(row.geometry!.raw);
    expect(row.import).toMatchObject({
      errors: [],
      components: 1,
      disconnectedRoads: 0,
      roads: net.roads.length,
    });
    expect([row.xmlHash, row.time.importS, row.time.generateS]).toEqual([null, null, null]);
    expect(row.morning!.respawns).toBe(morning.respawns);
    // The table: a row a run, and each rule a verdict; a fixture has no generator (rule 6). Rule 2
    // runs in a second process, so a row made here has it 'not run' unless switched off.
    const other = gcRow(source, 3, { geometry: false, repeat: false });
    const { rows, sources } = judge([row, other], bars(row), noYard);
    expect(rows.map((v) => v.map(status))).toEqual([
      [true, 'not run', true, true, true, 'n/a'],
      [true, 'off', 'off', true, true, 'n/a'],
    ]);
    expect(sources['grid5x5']!.map(status)).toEqual([true, false, true, true, true, 'n/a']);
    expect(judge([other], bars(row), noYard).sources['grid5x5']!.map(status)).toEqual([
      true,
      'off',
      'off',
      true,
      true,
      'n/a',
    ]);
    // A bar set below a measured value fails rule 3 on that column; so does one fork-class road.
    const column = gatedColumns().find((c) => row.geometry!.perRoad[c] > 0)!;
    expect(column).toBeDefined();
    const low = bars(row);
    low.worst[column] = row.geometry!.perRoad[column] / 2;
    const rule3 = judged(judgeRow(row, low)[2]!);
    expect(rule3.pass).toBe(false);
    expect(rule3.why.join()).toContain(column);
    const forked = { ...row.geometry!, forkRoads: 1, forkPer1000: 1000 / row.geometry!.roads };
    expect(judged(judgeGeometry(forked, bars(row))).why.join()).toContain('1 fork-class roads');
    const text = gcTable([row, other], bars(row), noYard);
    // Seed 3 in the rules, import, morning and reach tables; the geometry table has seed 2 only.
    expect(text.match(/^\| grid5x5 \| 3 \|/gm)).toHaveLength(4);
    expect(text).toMatch(/^\| Measure \| Read \| Bar \(worst German\) \| grid5x5 2 \|$/m);
    expect(text).toMatch(/^\| grid5x5 \| 2 \| pass \| not run \|/m);

    // Review 2026-12-02: no vacuous passes. A morning with no completed trip or a stalled head
    // fails rule 4; a city with no places, or no stops with the bus plan on, fails rule 5; a rule
    // on but without a reading is 'not run' and fails.
    const rule = (changed: Partial<GcRow>, k: number) =>
      judged(judgeRow({ ...row, ...changed }, bars(row))[k]!).why;
    expect(rule({ morning: { ...row.morning!, completed: 0 } }, 3)).toContain('no completed trips');
    expect(rule({ morning: { ...row.morning!, stalledHeads: 2 } }, 3)).toContain('2 stalled heads');
    const reach = row.reach!;
    expect(rule({ reach: { ...reach, places: 0 } }, 4)).toContain('no places');
    expect(rule({ reach: { ...reach, busPlan: true, stops: 0 } }, 4)).toContain(
      'no bus stops with the bus plan on',
    );
    expect(reach.busPlan).toBe(false);
    expect(judgeRow({ ...row, reach: null }, bars(row))[4]).toBe('not run');
    expect(judgeRow({ ...row, reach: null, off: [5] }, bars(row))[4]).toBe('off');
  },
  limit(300_000),
);

test("rule 6 judges the default size's import alone, not the rows' parallel ones", () => {
  const row = (blocks: number, importS: number): GcRow => ({
    source: `organic@${blocks}`,
    options: { pattern: 'organic', blocks },
    seed: 1,
    xmlHash: null,
    cityHash: null,
    repeat: null,
    off: [2, 3, 4, 5],
    import: {
      errors: [],
      roadTooShort: 0,
      unsupportedTags: 0,
      components: 1,
      disconnectedRoads: 0,
      roads: 1,
      nodes: 2,
    },
    geometry: null,
    morning: null,
    reach: null,
    time: { generateS: 0.5, importS, compileS: 0, rowS: 0 },
  });
  const noBars = { cities: {}, worst: {} as never };
  const rule6 = (rows: GcRow[], yard: Yardstick) =>
    judge(rows, noBars, yard).sources[rows[0]!.source]![5]!;
  const alone = (importS: number) => ({ source: 'organic@15', seed: 1, generateS: 0.5, importS });
  // A slow parallel import does not fail; the import alone over Freiburg's does; none fails.
  expect(rule6([row(15, 20)], { freiburgS: 10, imports: { 'organic@15': alone(9) } })).toEqual({
    pass: true,
    why: [],
  });
  expect(
    judged(rule6([row(15, 5)], { freiburgS: 10, imports: { 'organic@15': alone(11) } })).why,
  ).toEqual(["import alone 1.10 of Freiburg's"]);
  expect(judged(rule6([row(15, 5)], { freiburgS: 10, imports: {} })).why).toEqual([
    'no import alone after Freiburg on this run',
  ]);
  // Below the default size only the generate time counts.
  expect(status(rule6([row(7, 5)], noYard))).toBe(true);
});

/** Two 3 by 3 grids of 150 m blocks at 54.5 N 6.5 E, 900 m apart, as one plan: on purpose, a city
 * in two pieces. `pieces: 1` writes the western one only. */
function stubStreets(options: GcOptions, seed: number): string {
  const dLat = 150 / 111_320,
    dLon = 150 / 64_630;
  const nodes: string[] = [],
    ways: string[] = [];
  let id = seed * 1000;
  for (let piece = 0; piece < (options['pieces'] as number); piece++) {
    const ids: number[][] = [];
    for (let i = 0; i < 3; i++) {
      ids.push([]);
      for (let j = 0; j < 3; j++) {
        ids[i]!.push(++id);
        const lat = (54.5 + i * dLat).toFixed(7),
          lon = (6.5 + (j + piece * 9) * dLon).toFixed(7);
        nodes.push(`<node id="${id}" lat="${lat}" lon="${lon}"/>`);
      }
    }
    const way = (refs: number[]) =>
      ways.push(
        `<way id="${++id}">${refs.map((r) => `<nd ref="${r}"/>`).join('')}<tag k="highway" v="residential"/><tag k="lanes" v="2"/><tag k="lanes:forward" v="1"/><tag k="lanes:backward" v="1"/><tag k="maxspeed" v="30"/></way>`,
      );
    for (let i = 0; i < 3; i++) {
      way(ids[i]!);
      way(ids.map((row) => row[i]!));
    }
  }
  const [s, w, n, e] = [54.5 - dLat, 6.5 - dLon, 54.5 + 3 * dLat, 6.5 + 20 * dLon];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6"><bounds minlat="${s}" minlon="${w}" maxlat="${n}" maxlon="${e}"/>\n${nodes.join('\n')}\n${ways.join('\n')}\n</osm>\n`;
}

test('a plan in two pieces on purpose fails rule 1', () => {
  const row = (pieces: number) =>
    gcRow(
      generatedSource('stub', { generate: stubStreets }, { pattern: 'stub', blocks: 3, pieces }),
      1,
      { geometry: false, morning: false, reach: false },
    );
  const [one, two] = [row(1), row(2)];
  expect(one.xmlHash).toMatch(/^[0-9a-f]{64}$/);
  expect(one.time.importS).toBeGreaterThan(0);
  expect(judgeRow(one, { cities: {}, worst: {} as never })[0]).toEqual({
    pass: true,
    why: [],
  });
  const rule1 = judged(judgeRow(two, { cities: {}, worst: {} as never })[0]!);
  expect(rule1.pass).toBe(false);
  expect(rule1.why).toContain('2 components');
  expect(two.import.disconnectedRoads).toBe(two.import.roads / 2);
});

// Freiburg as bundled, the bar city whose fork count TASK-465 cites (10 of 1,017 roads): about 10 s.
test(
  "a bundled city's audit read per road equals its totals divided",
  async () => {
    const { city } = await openBundled('freiburg');
    const net = compiled(city);
    const row = measureGeometry(city, net);
    expect(row.roads).toBe(Object.keys(city.roads).length);
    expect(row.junctions).toBe(junctionCount(net));
    expect(row.junctions).toBeGreaterThan(0);
    for (const [column, reading] of Object.entries(geometryReading)) {
      const raw = row.raw[column as GeometryColumn] ?? 0;
      const per = { road: row.roads, junction: row.junctions }[reading as 'road'] ?? 0;
      expect(row.perRoad[column as GeometryColumn], column).toBe(per ? (1000 * raw) / per : raw);
    }
    expect(row.forkPer1000).toBe((1000 * row.forkRoads) / row.roads);
  },
  limit(300_000),
);
