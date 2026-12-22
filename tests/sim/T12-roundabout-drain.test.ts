import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { City, Connector, Place, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { scenario } from './fixtures';

// TASK-389: the grid with a central roundabout drains cross traffic without gridlocks. Four
// places at the middle of the grid's edges exchange trips over half an hour; the straight-on
// ones pass the centre, the turning ones may also go round a block.
const centre = { x: 240, y: 240 };
const ends = [
  { x: 240, y: 0 },
  { x: 480, y: 240 },
  { x: 240, y: 480 },
  { x: 0, y: 240 },
];
const spreadS = 1800;

function crossTraffic(city: City, perPair: number) {
  const draft = structuredClone(city);
  const at = (p: { x: number; y: number }) =>
    Object.values(draft.nodes).find((n) => n.pos.x === p.x && n.pos.y === p.y)!.id;
  const toCentre = (id: string) =>
    Math.hypot(draft.nodes[id]!.pos.x - centre.x, draft.nodes[id]!.pos.y - centre.y);
  let next = draft.nextId;
  const places: Place[] = ends.map((pos, i) => {
    const edge = at(pos);
    const inward = Object.values(draft.roads).find(
      (r) => r.from === edge && toCentre(r.to) === 120,
    )!;
    const outward = Object.values(draft.roads).find((r) => r.from === inward.to && r.to === edge)!;
    const connector = (roadId: string, direction: Connector['direction'], positionM: number) => ({
      id: `c:${next++}`,
      roadId,
      lane: draft.roads[roadId]!.lanes.length - 1,
      positionM,
      direction,
      throughputPerMin: 60,
    });
    return {
      id: `p:${next++}`,
      kind: 'other',
      name: `End ${i}`,
      shape: { kind: 'point', pos: { x: pos.x + 10, y: pos.y + 10 } },
      population: 0,
      jobs: 0,
      attraction: 1,
      capacity: null,
      connectors: [connector(inward.id, 'out', 5), connector(outward.id, 'in', 95)],
      profile: null,
      events: [],
      provenance: { source: 'authored' },
    };
  });
  draft.places = Object.fromEntries(places.map((p) => [p.id, p]));
  draft.parking = {};
  draft.nextId = next;
  const requests: TripRequest[] = [];
  for (let k = 0; k < perPair; k++)
    for (const [a, origin] of places.entries())
      for (const [b, destination] of places.entries()) {
        if (a === b) continue;
        requests.push({
          id: `trip:${requests.length}`,
          personId: null,
          originPlaceId: origin.id,
          destinationPlaceId: destination.id,
          departS: 100 + ((k * 12 + a * 3 + b) / (perPair * 12)) * spreadS,
          mode: 'car',
          vehicleClass: 'car',
          purpose: 'private',
          legs: [],
        });
      }
  return { city: draft, requests };
}

/** Runs the cross traffic until every trip ends; the ring lanes each roundabout route used, as
 * lane indices per ring road (`000` = three ring roads on lane 0), counted by pattern. */
function drain(city: City, perPair: number) {
  const { city: loaded, requests } = crossTraffic(city, perPair);
  const editor = createEditor(loaded);
  const engine = createEngine();
  engine.load({
    compiled: editor.compiled,
    scenario: { ...scenario(), endS: 100 + spreadS + 3600 },
    trips: requests,
  });
  let steps = 0;
  const ended = () => engine.metrics().trips.completed + engine.metrics().trips.failed;
  while (ended() < requests.length && steps < (spreadS + 3600) * 10) {
    engine.step(600);
    steps += 600;
  }
  const { compiled } = editor;
  const ring = new Set(editor.city.nodes['n:13']!.roundabout?.ringRoads ?? []);
  const ringLanes: Record<string, number> = {};
  let missed = 0;
  for (let id = 1; id <= requests.length; id++) {
    const detail = engine.inspect(id)!;
    if (detail.routeReason === 'missed_turn') missed++;
    // One pattern per pass round the ring (a rerouted car can pass twice).
    const passes = detail
      .route!.movements.map((m) => compiled.lanes[compiled.movements[m]!.toLane]!)
      .map((lane) => (ring.has(compiled.roads[lane.road]!.id) ? lane.lane : ' '))
      .join('')
      .split(' ')
      .filter(Boolean);
    for (const lanes of passes) ringLanes[lanes] = (ringLanes[lanes] ?? 0) + 1;
  }
  const metrics = engine.metrics();
  return {
    trips: requests.length,
    ...metrics.trips,
    metrics,
    clearS: steps / 10,
    ringLanes,
    missed,
  };
}

test('T12 the grid drains cross traffic round a one-lane and a two-lane central roundabout', () => {
  const plain = grid5x5();
  const editor = createEditor(plain);
  expect(editor.apply({ kind: 'addRoundabout', nodeId: 'n:13', radiusM: 25 }).ok).toBe(true);
  const one = editor.city;
  expect(editor.apply({ kind: 'editRoundabout', nodeId: 'n:13', ringLanes: 2 }).ok).toBe(true);
  const two = editor.city;
  const delays: Record<string, number> = {};
  // TASK-523: 320 trips a pair saturate the one-lane ring; 240 did until anticipation (on by
  // default) let it flow. Mean delay (s), anticipation off -> on:
  //   per pair   signal        one lane        two lanes
  //   40         32.3 -> 32.3  15.2 -> 14.0    15.5 -> 14.0
  //   240        50.2 -> 50.6  60.9 -> 25.2    27.8 -> 25.4
  //   320        52.0 -> 55.0  283.8 -> 124.6  29.8 -> 25.1
  for (const perPair of [40, 320])
    for (const [name, city] of [
      ['plain', plain],
      ['one', one],
      ['two', two],
    ] as const) {
      const run = drain(city, perPair);
      expect(run.completed, `${name} at ${perPair}`).toBe(run.trips);
      expect(run.metrics.failedByReason.gridlocked).toBe(0);
      delays[`${name}${perPair}`] = run.metrics.meanDelayS;
      if (name !== 'two') continue;
      // Right-hand traffic: lane 1 is the outer lane. The first exit is taken from the outer lane;
      // later exits keep the inner lane and move out at the ring node before the exit.
      for (const pattern of Object.keys(run.ringLanes)) expect(pattern).toMatch(/^0*1$/);
      expect(run.ringLanes['1']).toBeGreaterThan(0);
      expect(run.ringLanes['001']).toBeGreaterThan(0);
    }
  // At low demand the roundabout beats the signal; when saturated, its second lane carries more.
  expect(delays.one40).toBeLessThan(delays.plain40!);
  expect(delays.two320).toBeLessThan(delays.one320!);
});
