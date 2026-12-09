import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { arcEdge, arcOf, routeAirside } from '../../src/routing/airside';
import { aircraftCodes } from '../../src/schema/aircraft';
import type { City } from '../../src/schema';
import { createAircraftFleet, type AircraftPoseSnapshot } from '../../src/sim/aircraft';
import { airportFixture } from './airside-fixture';
import { setup } from './fixtures';

// TASK-506: a landing turns off the runway into a rapid exit only in the direction it was built
// for (owner item 7); a route does not run two sides of a fillet triangle at a T (item 9).

function landingTrack(edit?: (city: City) => void) {
  const { city, stands } = airportFixture({ vee: true });
  edit?.(city);
  const graph = setup(city).airside!;
  const fleet = createAircraftFleet(graph, 1);
  // A20N: 300 m aiming point and a 930 m roll; the vee's 09 leg (x = -250) comes too early, its
  // 27 leg (x = 100) is the first node it can turn off at, the square exit at x = 300 the next.
  const arrival = fleet.requestArrival({ typeId: 'A20N', runwayEnd: '09', stand: stands.E1 });
  if (!arrival.ok) throw new Error(arrival.reason);
  const track: AircraftPoseSnapshot[] = [];
  for (let step = 0; step < 9000 && !fleet.idle(arrival.id); step++) {
    fleet.step(step / 10);
    track.push(...fleet.snapshot().filter((p) => p.id === arrival.id));
  }
  expect(track.at(-1)!.state).toBe('parked');
  return track;
}

test('a landing does not turn back into the reverse leg of a two-way rapid exit', () => {
  const track = landingTrack();
  const off = track.find((p) => !p.onRunway && p.state === 'taxi')!;
  // On main it took the vee's 27 leg, turning 150 degrees off the runway at x = 100.
  expect(off.x).toBeCloseTo(300, -1);
});

test('where no other exit leads to the stand, the reverse leg is taken at taxi-turn speed', () => {
  const track = landingTrack((city) => {
    // Without the square exit at x = 300.
    const airport = city.airport!;
    const at300 = (id: string) => airport.nodes[id]!.pos.x === 300;
    for (const [id, edge] of Object.entries(airport.edges))
      if (edge.kind === 'taxiway' && at300(edge.from) && at300(edge.to)) delete airport.edges[id];
    for (const [id, hold] of Object.entries(airport.holdingPositions))
      if (at300(hold.node)) delete airport.holdingPositions[id];
  });
  const handover = track.find((p) => p.state === 'taxi')!;
  expect(handover.speedMps).toBeLessThanOrEqual(5 + 1e-6);
  const off = track.find((p) => !p.onRunway && p.state === 'taxi')!;
  expect(off.x).toBeLessThan(100);
  expect(off.x).toBeGreaterThan(-75);
});

test('a route takes the bar of a T, not two sides of its fillet triangle', () => {
  // A bar W-P-Q-E along y = 1000 and a stem from S up to R; R joins P and Q by 21 m fillet sides,
  // a 90-degree turn at R between them. Code E (28 m radius) needs a 28 m tangent there.
  const { city } = airportFixture();
  const airport = city.airport!;
  const node = (id: string, pos: Vec2) =>
    (airport.nodes[id] = { id, pos, layer: 0, provenance: { source: 'generated' } });
  const edge = (id: string, from: string, to: string) =>
    (airport.edges[id] = {
      id,
      from,
      to,
      line: [airport.nodes[from]!.pos, airport.nodes[to]!.pos],
      kind: 'taxiway',
      layer: 0,
      widthM: 23,
      maxCode: 'E',
      provenance: { source: 'generated' },
    });
  node('an:t-w', { x: 0, y: 1000 });
  node('an:t-p', { x: 105, y: 1000 });
  node('an:t-q', { x: 135, y: 1000 });
  node('an:t-e', { x: 300, y: 1000 });
  node('an:t-r', { x: 120, y: 1015 });
  node('an:t-s', { x: 120, y: 1150 });
  edge('ae:t-wp', 'an:t-w', 'an:t-p');
  edge('ae:t-pq', 'an:t-p', 'an:t-q');
  edge('ae:t-qe', 'an:t-q', 'an:t-e');
  edge('ae:t-pr', 'an:t-p', 'an:t-r');
  edge('ae:t-rq', 'an:t-r', 'an:t-q');
  edge('ae:t-rs', 'an:t-r', 'an:t-s');
  const graph = setup(city).airside!;
  const e = (id: string) => graph.index.edge.get(id)!;
  const query = {
    code: aircraftCodes.indexOf('E'),
    turnRadiusM: 28,
    from: { arc: arcOf(e('ae:t-wp'), true) },
    goal: (arc: number) => arcEdge(arc) === e('ae:t-qe'),
    // The bar between P and Q held the other way (an opposite lock costs three times its length
    // in the fleet; ten here), so the fillet sides are the cheaper way.
    factor: (arc: number) => (arcEdge(arc) === e('ae:t-pq') ? 10 : 1),
  };
  const route = routeAirside(graph, query)!;
  // On main: P-R, R-Q, Q-E.
  expect(route.arcs.map((a) => graph.edges[arcEdge(a)]!.id)).toEqual(['ae:t-pq', 'ae:t-qe']);
  // A code C aircraft (16 m radius, 16 m tangent) fits the turn at R within the fillet's sides.
  const small = routeAirside(graph, {
    ...query,
    code: aircraftCodes.indexOf('C'),
    turnRadiusM: 16,
  })!;
  expect(small.arcs.map((a) => graph.edges[arcEdge(a)]!.id)).toContain('ae:t-pr');
  // Turning off the stem either way is open to code E.
  const stem = { ...query, from: { arc: arcOf(e('ae:t-rs'), false) } };
  expect(routeAirside(graph, stem)!.arcs.map((a) => graph.edges[arcEdge(a)]!.id)).toEqual([
    'ae:t-rq',
    'ae:t-qe',
  ]);
});
