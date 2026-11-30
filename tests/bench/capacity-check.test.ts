import { expect, test } from 'vitest';
import { cases } from '../../bench/capacity/lane';
import {
  inWindow,
  runCase,
  runOnce,
  selectCases,
  type CapacityCase,
} from '../../bench/capacity/harness';

const short = { warmupS: 120, windowS: 120 };
const fed = selectCases(cases, 'L50@fed')[0]!;

test('a case repeats with the same seed and differs with another', () => {
  const run = runOnce(fed, 1, short);
  expect(runOnce(fed, 1, short)).toEqual(run);
  expect(runOnce(fed, 2, short).hash).not.toBe(run.hash);
});

/** Fifteen cars a minute on an empty 800 m road, counted by hand against the gates. */
const counted: CapacityCase = {
  id: 'count',
  element: 'counting',
  build({ city, node, road }) {
    const middle = node(400, 0);
    const a = road(node(0, 0), middle);
    const b = road(middle, node(800, 0));
    const ends = { road: a.id, to: b.id, fromM: 5, toM: 105, entries: 4 };
    return {
      city,
      feeds: [
        { ...ends, name: 'one', ratePerH: 300 },
        { ...ends, name: 'two', ratePerH: 600 },
      ],
      gates: {
        bottleneck: { road: a.id, atM: 200 },
        downstream: { road: b.id, atM: 300 },
        end: { road: a.id, atM: 'exit' },
        one: { road: a.id, atM: 200, feed: 'one' },
        two: { road: a.id, atM: 200, feed: 'two' },
      },
      conflict: 'two',
      queue: [],
      free: [],
    };
  },
};

test('each car is counted once at every gate it passes, with its feed', () => {
  const run = runOnce(counted, 1, { warmupS: 600, windowS: 600 });
  const trips = (gate: string) => run.crossings[gate]!.map((c) => c.trip);
  for (const gate of Object.keys(run.crossings))
    expect(new Set(trips(gate)).size).toBe(trips(gate).length);
  expect([...trips('one'), ...trips('two')].sort((a, b) => a - b)).toEqual(
    trips('bottleneck').sort((a, b) => a - b),
  );
  for (const trip of trips('downstream')) expect(trips('end')).toContain(trip);
  expect(run.problems).toEqual([]);
  expect(run.flow.bottleneck).toBe(inWindow(run, run.crossings.bottleneck!).length * 6);
  expect(run.flow.one! + run.flow.two!).toBe(run.flow.bottleneck);
  expect(run.completedPerH).toBeGreaterThan(0);
});

test('a row without demand above capacity is invalid, not a capacity', () => {
  const row = runCase(
    {
      ...counted,
      build(b) {
        const network = counted.build(b);
        const { road } = network.gates.bottleneck;
        return { ...network, queue: [{ road, fromM: 150, toM: 190 }] };
      },
    },
    { ...short, seeds: [1] },
  );
  expect(row.status).toBe('invalid');
  expect(row.reasons).toContain('queue emptied');
  expect(row.hashRepeats).toBe(true);
  expect(row.doubledChange).toBe(0);
});

test('a respawn in the window makes the row starved, without a capacity', () => {
  // A saturated major road leaves the minor one no gap, so its head stands 180 s.
  const row = runCase(
    {
      id: 'starved',
      element: 'starved',
      build({ city, node, road }) {
        const junction = node(0, 0);
        const minor = road(node(0, -300), junction);
        const major = road(node(-400, 0), junction, { roadClass: 'primary' });
        const out = road(junction, node(600, 0), { roadClass: 'primary' });
        junction.control = 'yield';
        junction.minorRoads = [minor.id];
        return {
          city,
          feeds: [
            { name: 'minor', road: minor.id, to: out.id, fromM: 5, toM: 105, entries: 3 },
            { name: 'major', road: major.id, to: out.id, fromM: 5, toM: 205, entries: 6 },
          ],
          gates: {
            bottleneck: { road: minor.id, atM: 'exit', feed: 'minor' },
            downstream: { road: out.id, atM: 200, feed: 'minor' },
            major: { road: major.id, atM: 'exit' },
          },
          conflict: 'major',
          queue: [],
          free: [],
        };
      },
    },
    { warmupS: 120, windowS: 300, seeds: [1] },
  );
  expect(row.runs[0]!.respawns).toBeGreaterThan(0);
  expect(row.status).toBe('starved');
  expect(row.capacity).toBeNull();
});
