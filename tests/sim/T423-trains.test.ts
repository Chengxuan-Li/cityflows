import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { limit } from '../timeouts';
import { compare, differs, second, start } from '../../bench/train-compare';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { compileRail, type RailGraph } from '../../src/network/rail';
import {
  buildTimetable,
  trainDefaults,
  trainPositionAt,
  type TrainTimetable,
} from '../../src/network/trains';
import { railTimetable } from '../../src/network/trams';
import { openProject } from '../../src/project/open';
import type { RailNetwork, RailTrack } from '../../src/schema/rail';
import type { TrainOptions } from '../../src/sim/trains/engine';

type Nodes = Record<string, [x: number, y: number, kind?: 'switch' | 'buffer_stop']>;
type Tracks = [id: string, from: string, to: string, extra?: Partial<RailTrack>][];
function graph(nodes: Nodes, tracks: Tracks, stops: Record<string, string> = {}) {
  const { city } = buildCity('Trains', 1);
  const rail: RailNetwork = { nodes: {}, tracks: {}, platforms: {} };
  for (const [id, [x, y, kind]] of Object.entries(nodes))
    rail.nodes[`rn:${id}`] = { id: `rn:${id}`, pos: { x, y }, kind: kind ?? 'plain', layer: 0 };
  for (const [id, from, to, extra] of tracks)
    rail.tracks[`rt:${id}`] = {
      id: `rt:${id}`,
      from: `rn:${from}`,
      to: `rn:${to}`,
      line: [rail.nodes[`rn:${from}`]!.pos, rail.nodes[`rn:${to}`]!.pos],
      kind: 'rail',
      layer: 0,
      ...extra,
    };
  for (const [id, track] of Object.entries(stops)) {
    const [a, b] = rail.tracks[`rt:${track}`]!.line as [
      { x: number; y: number },
      { x: number; y: number },
    ];
    rail.platforms[`rp:${id}`] = {
      id: `rp:${id}`,
      shape: { kind: 'point', pos: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + 3 } },
      name: id,
      station: 'p:1',
      mode: 'rail',
      layer: 0,
      tracks: [`rt:${track}`],
    };
  }
  city.rail = rail;
  return compileRail(city)!;
}
/** Departures of every route each `headwayS`, the routes `offsetS` apart: more than the table would
 * admit, so that trains must wait. */
function pressed(table: TrainTimetable, headwayS: number, offsetS: number): TrainTimetable {
  return {
    ...table,
    periodS: headwayS,
    departures: table.routes.map((_, route) => ({
      route,
      timeS: (route * offsetS) % headwayS,
      requestedS: (route * offsetS) % headwayS,
    })),
  };
}

const doubleTrack = () => {
  const nodes: Nodes = {},
    tracks: Tracks = [];
  for (const row of [0, 1]) {
    for (let i = 0; i < 6; i++) nodes[`${row}${i}`] = [i * 500, row * 6];
    for (let i = 0; i < 5; i++) tracks.push([`${row}${i}`, `${row}${i}`, `${row}${i + 1}`]);
  }
  const rail = graph(nodes, tracks, { east: '12', west: '02' });
  return { rail, table: pressed(buildTimetable(rail), 120, 30) };
};
const passingLoop = () => {
  const rail = graph(
    {
      a: [0, 0],
      b: [900, 0, 'switch'],
      c: [960, 4],
      d: [1300, 4],
      e: [1360, 0, 'switch'],
      f: [2200, 0],
    },
    [
      ['ab', 'a', 'b'],
      ['bc', 'b', 'c', { preferredDirection: 'forward' }],
      ['cd', 'c', 'd', { preferredDirection: 'forward' }],
      ['de', 'd', 'e', { preferredDirection: 'forward' }],
      ['be', 'b', 'e', { preferredDirection: 'backward' }],
      ['ef', 'e', 'f'],
    ],
    { loop: 'cd' },
  );
  const table = buildTimetable(rail);
  return { rail, table: pressed(table, 180, 60) };
};
/** Two lines on a shared approach to a terminal of two platforms, both from one map edge. */
const branchingTerminal = () => {
  const nodes: Nodes = {
    a: [0, 0],
    b: [1000, 0, 'switch'],
    c: [1060, 4],
    p: [1400, 4, 'buffer_stop'],
    q: [1400, 0, 'buffer_stop'],
  };
  const tracks: Tracks = [
    ['ab', 'a', 'b'],
    ['bc', 'b', 'c'],
    ['cp', 'c', 'p'],
    ['bq', 'b', 'q'],
  ];
  const rail = graph(nodes, tracks);
  // The table sends one boundary's trains to the nearest buffer; the other platform's route comes
  // from the same graph without the first.
  const without = (gone: string[]) =>
    graph(
      Object.fromEntries(Object.entries(nodes).filter(([id]) => !gone.includes(id))),
      tracks.filter(([, from, to]) => !gone.includes(from) && !gone.includes(to)),
    );
  const alone = [without(['c', 'p']), without(['q'])];
  const routes = alone.map((other) => {
    const route = buildTimetable(other).routes[0]!;
    const node = (i: number) => rail.nodes.findIndex((n) => n.id === other.nodes[i]!.id);
    return {
      ...route,
      id: `${route.id}/${other.nodes[route.terminal!]!.id}`,
      from: node(route.from),
      to: node(route.to),
      terminal: node(route.terminal!),
      sections: route.sections.map((s) => ({
        ...s,
        track: rail.tracks.findIndex((t) => t.id === other.tracks[s.track]!.id),
      })),
    };
  });
  return { rail, table: pressed({ ...buildTimetable(rail), routes }, 260, 60) };
};

/** Runs `untilS` of traffic, then until the map is empty; fails if a train is left or overlaps. */
function drain(rail: RailGraph, table: TrainTimetable, options: Partial<TrainOptions>) {
  const watch = start(rail, table, { fromS: 0, untilS: 3600, ...options });
  const { trains } = watch;
  const limitS = 4 * 3600;
  while (trains.runs.some((r) => r.state !== 'done') && trains.timeS < limitS) {
    second(watch);
    for (const run of trains.active())
      for (const s of table.routes[run.route]!.sections) {
        // Exclusivity, seen from the body: whoever is on a block holds it.
        if (run.state !== 'running') continue;
        const half = trainDefaults[table.routes[run.route]!.kind].lengthM / 2,
          at = trains.positionM(run);
        if (at + half > s.startM + 1e-6 && at - half < s.endM - 1e-6)
          expect(trains.owner[s.track]).toBe(run.seq);
      }
  }
  expect(trains.runs.filter((r) => r.state !== 'done').map((r) => r.id)).toEqual([]);
  expect(watch.overlaps).toBe(0);
  expect(watch.shared).toBe(0);
  expect(trains.owner.every((o) => o === -1)).toBe(true);
  return watch;
}

const graphs = { doubleTrack, passingLoop, branchingTerminal };
describe.each(Object.keys(graphs) as (keyof typeof graphs)[])('T423 %s', (name) => {
  test('dense traffic keeps blocks and bodies apart and every train finishes, with and without incidents', () => {
    const { rail, table } = graphs[name]();
    expect(table.routes).toHaveLength(2);
    const plain = drain(rail, table, {});
    const jittered = drain(rail, table, { dwellJitterS: 90, seed: 3 });
    // Denser than the line takes freely: trains do wait at signals.
    expect(Math.max(plain.longestHoldS, jittered.longestHoldS)).toBeGreaterThan(20);
    drain(rail, table, {
      marginShare: 0.05,
      disruptions: [
        { kind: 'dwell', departure: 0, cycle: 4, stop: 0, extraS: 120 },
        {
          kind: 'closeTrack',
          track: table.routes[1]!.sections.at(-1)!.track,
          fromS: 1200,
          toS: 1500,
        },
      ],
    });
  });

  test('same seed, same hash; another seed, another', () => {
    const { rail, table } = graphs[name]();
    const hash = (seed: number) => {
      const { trains } = start(rail, table, { fromS: 0, untilS: 1800, dwellJitterS: 30, seed });
      trains.runTo(1500);
      return trains.hash();
    };
    expect(hash(1)).toBe(hash(1));
    // Without a stop to dwell at there is nothing to draw.
    expect(hash(2)).not.toBe(hash(1));
  });
});

test('T423 a 120 s dwell holds the next train at a signal, and the delay dies out', () => {
  const { rail, table } = doubleTrack();
  const route = table.routes.findIndex((r) => r.stops.length);
  const options = { fromS: 0, untilS: 3600 };
  const plain = start(rail, table, options);
  const late = start(rail, table, {
    ...options,
    disruptions: [{ kind: 'dwell', departure: route, cycle: 5, stop: 0, extraS: 120 }],
  });
  plain.trains.runTo(4200);
  while (late.trains.timeS < 4200) second(late);
  const delays = late.trains.runs
    .filter((r) => r.route === route)
    .map((r) => r.exitedS - plain.trains.runs[r.seq]!.exitedS);
  expect(delays[5]).toBeCloseTo(120, 1);
  expect(delays.slice(0, 5).every((d) => d === 0)).toBe(true);
  // Headway 120 s: the followers queue, each a little less late than the train ahead of it.
  expect(delays[6]).toBeGreaterThan(30);
  const follower = late.trains.runs.filter((r) => r.route === route)[6]!;
  expect(follower.holds.some((h) => h.cause === 'block')).toBe(true);
  expect(delays[6]).toBeLessThan(delays[5]!);
  expect(late.overlaps + late.shared).toBe(0);
});

test('T423 operations hold a train at its stop, and a margin is all it recovers', () => {
  const { rail, table } = doubleTrack();
  const route = table.routes.findIndex((r) => r.stops.length);
  const sparse = { ...table, periodS: 1200 };
  const { trains, layout } = start(rail, sparse, { fromS: 0, untilS: 1200, marginShare: 0.07 });
  const run = trains.runs.find((r) => r.route === route)!;
  const { motion } = layout.lines[route]!;
  while (Number.isNaN(run.leaveS)) trains.step();
  const planned = run.leaveS;
  trains.holdUntil(run.seq, planned + 10);
  while (!Number.isNaN(run.leaveS)) trains.step();
  expect(run.calls[0]!.departureS).toBeCloseTo(planned + 10, 6);
  const toEndS = (m: number) =>
    run.dueS + (motion.pieces.at(-1)!.timeS - motion.pieces.at(-1)!.dwellS) * (1 + m);
  expect(toEndS(0.07)).toBeGreaterThan(toEndS(0));
  let fastest = 0;
  while (run.state !== 'done') {
    trains.step();
    fastest = Math.max(fastest, run.body.w);
  }
  // Faster than its margin speed, never above the line's limit.
  const limit = trainDefaults.sbahn.speedMps;
  expect(Math.sqrt(fastest)).toBeGreaterThan(limit / 1.07 + 0.1);
  expect(Math.sqrt(fastest)).toBeLessThanOrEqual(limit + 1e-9);
  expect(run.delayS).toBeLessThan(10);
});

describe('T423 real cities', () => {
  const cities: Record<string, { rail: RailGraph; table: TrainTimetable }> = {};
  beforeAll(async () => {
    for (const name of ['sindelfingen', 'zurich-airport', 'freiburg']) {
      const opened = await openProject(
        readFileSync(`fixtures/projects/${name}.cityflows.json`, 'utf8'),
      );
      if (!opened.ok) throw new Error(opened.error);
      const { city } = opened.project;
      let rail = compileRail(city)!;
      if (name === 'sindelfingen') {
        const built = compile(city);
        if (!built.ok) throw new Error('compile');
        rail = built.compiled.rail!;
      }
      cities[name] = { rail, table: railTimetable(rail) };
    }
    // Opening three archives and compiling Sindelfingen ran past the 10 s hook default on CI on
    // 2026-12-09: allow 60 s.
  }, limit(60_000));

  // TASK-454 phase 5: Freiburg's rail lines, with route 1 over the second track of the Hauptbahnhof
  // (derived, bf158e53).
  test('the old timetable is as it was', () => {
    expect(cities.sindelfingen!.table.hash).toBe('b28ccd7f/7c92a9e3');
    expect(cities['zurich-airport']!.table.hash).toBe('eea34277/a37aa5d3');
    expect(cities.freiburg!.table.hash).toBe('7c8aa200/427b4cee');
  });

  test.each(['sindelfingen', 'zurich-airport'])(
    'T423 %s without a delay is the old timetable, train by train over two hours',
    (name) => {
      const { rail, table } = cities[name]!;
      const watch = start(rail, table);
      const compared = compare(watch);
      expect(compared.length).toBeGreaterThan(40);
      expect(compared.filter(differs)).toEqual([]);
      expect(Math.max(...compared.map((c) => c.positionM))).toBeLessThan(0.01);
      expect(watch.overlaps + watch.shared).toBe(0);
    },
  );

  test('T423 Freiburg at its requested times, delayed and closed, empties without an overlap', () => {
    const { rail, table } = cities.freiburg!;
    const load = new Map<number, number>();
    for (const d of table.departures)
      for (const s of table.routes[d.route]!.sections)
        load.set(s.track, (load.get(s.track) ?? 0) + 1);
    const [track] = [...load].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]!;
    const watch = drain(rail, table, {
      start: 'requested',
      dwellJitterS: 60,
      seed: 2,
      disruptions: [{ kind: 'closeTrack', track, fromS: 1200, toS: 1500 }],
    });
    expect(watch.trains.runs.length).toBeGreaterThan(100);
  });

  test('T423 a level crossing closes on the real position, as the timetable does without a delay', () => {
    const { rail, table } = cities.sindelfingen!;
    const warningS = 14;
    const { trains, layout } = start(rail, table, {
      fromS: -1440,
      untilS: 1440,
      warningsS: rail.facilities!.map(() => warningS),
    });
    const served = rail.facilities!.flatMap((f, i) =>
      f.railSpans!.some((s) =>
        table.routes.some((r) => r.sections.some((q) => q.track === s.track)),
      )
        ? [i]
        : [],
    );
    expect(served.length).toBeGreaterThan(0);
    /** The timetable's own closing, from the positions it will have. */
    const covered = (f: number, timeS: number) =>
      table.departures.some((d) => {
        const route = table.routes[d.route]!,
          half = layout.lines[d.route]!.motion.halfM;
        for (let cycle = -3; cycle < 4; cycle++) {
          const age = timeS - d.timeS - cycle * table.periodS;
          if (age < 0 || age >= route.durationS) continue;
          const at = trainPositionAt(route, age).positionM;
          for (const span of rail.facilities![f]!.railSpans!)
            for (const s of route.sections) {
              if (s.track !== span.track) continue;
              const lengthM = rail.tracks[s.track]!.lengthM;
              const a = s.startM + (s.forward ? span.fromM : lengthM - span.toM),
                b = s.startM + (s.forward ? span.toM : lengthM - span.fromM);
              if (at + half >= a && at - half <= b) return true;
            }
        }
        return false;
      });
    let closedSeconds = 0;
    trains.runTo(0);
    for (let t = 0; t < 720; t++) {
      trains.runTo(t);
      for (const f of served) {
        let soon = false;
        for (let ahead = -1.5; ahead <= warningS + 2 && !soon; ahead += 0.5)
          soon = covered(f, t + ahead);
        const now = !Number.isNaN(trains.protectedS(f));
        if (now) closedSeconds++;
        // Never open while the timetable has a train on it or due within the warning.
        if (covered(f, t) || covered(f, t + warningS - 0.5)) expect(now).toBe(true);
        // A crossing claimed with the one before it closes up to 1.6 s sooner; one left, 1 s later.
        if (!soon) expect(now).toBe(false);
      }
    }
    expect(closedSeconds).toBeGreaterThan(60);
  });
});
