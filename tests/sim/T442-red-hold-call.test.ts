import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { operatingCrossing } from '../../src/fixtures/operating-crossings';
import type { TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { DETECT_M } from '../../src/sim/signals';
import { scenario, setup } from './fixtures';

/**
 * TASK-442: Munich's r:728 into n:474 (`docs/findings/2026-11-30-munich-day`, root A). A tram
 * crossing takes 5 to 55 m of the 60 m link before an actuated signal, so a car's clear zone
 * reaches past the stop line and the crossing holds it at the link's start while that line is red:
 * farther from it than `DETECT_M`. The signal starts green for the cross street.
 */
function heldBeyondTheDetector() {
  const { city, node, street, road, place, signal } = buildCity('A hold past the detector', 442);
  const start = node(0, 0),
    junction = node(60, 0);
  const west = street(node(-150, 0), start),
    link = street(start, junction),
    east = street(junction, node(210, 0));
  const north = road(node(60, -150), junction),
    south = road(junction, node(60, 150));
  for (const r of link) r.provenance = { source: 'generated', osmIds: [10] };
  signal(junction, [link, [east[1], east[0]], [north, south]]);
  junction.signal!.actuated = true;
  junction.signal!.offsetS = -30;
  const rail = operatingCrossing('tram').rail!;
  for (const [id, y] of [
    ['rn:1', -1000],
    ['rn:2', 0],
    ['rn:3', 1000],
  ] as const)
    rail.nodes[id]!.pos = { x: 30, y };
  rail.tracks['rt:1']!.line = [rail.nodes['rn:1']!.pos, rail.nodes['rn:2']!.pos];
  rail.tracks['rt:2']!.line = [rail.nodes['rn:2']!.pos, rail.nodes['rn:3']!.pos];
  city.rail = rail;
  place('West', 'gateway', { x: -150, y: 10 }, [
    { road: west[0], direction: 'out', positionM: 5 },
    { road: west[1], direction: 'in', positionM: 140 },
  ]);
  place('East', 'gateway', { x: 210, y: 10 }, [
    { road: east[1], direction: 'out', positionM: 5 },
    { road: east[0], direction: 'in', positionM: 140 },
  ]);
  const compiled = setup(city);
  const lane = compiled.lanes[compiled.index.lane.get(`${link[0].id}#0`)!]!;
  const [facility] = compiled.rail!.facilities!;
  facility!.spans = [{ segment: lane.idx, fromM: 5, toM: 55 }];
  facility!.stops = [{ lane: lane.idx, stopM: 2 }];
  expect(lane.stopM - 2).toBeGreaterThan(DETECT_M);
  const [from, to] = Object.values(city.places);
  const trip: TripRequest = {
    id: 'trip',
    personId: null,
    originPlaceId: from!.id,
    destinationPlaceId: to!.id,
    departS: 100,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  };
  return { compiled, trips: [trip], lane: lane.idx, node: compiled.index.node.get(junction.id)! };
}

test('T442 a car a crossing holds for a red line beyond the detector calls that signal', () => {
  const { compiled, trips, lane, node } = heldBeyondTheDetector();
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: { ...scenario(), endS: 1300 } });
  expect(engine.snapshot().signals!.phase[node]).toBe(2);
  let heldS = 0;
  const phasesWhileHeld = new Set<number>();
  for (let step = 0; step < 1700 && engine.inspect(1)?.state !== 'completed'; step++) {
    engine.step();
    const car = engine.inspect(1);
    if (car?.lane === lane && car.positionM < 2.1 && car.speedMps < 0.1) {
      heldS += 0.1;
      phasesWhileHeld.add(engine.snapshot().signals!.phase[node]!);
    }
  }
  // It stood at the marking with the other phase showing, and got its own without anyone's help:
  // before, the signal rested until the gridlock rule took the car after 180 s.
  expect(heldS).toBeGreaterThan(1);
  expect(phasesWhileHeld).toContain(2);
  expect(engine.inspect(1)).toMatchObject({ state: 'completed', respawns: 0 });
});

test('T442 a car still driving towards such a hold does not call', () => {
  // The path is read 600 m ahead, so `holdRed` names the car long before it has to wait.
  const { compiled, trips, lane, node } = heldBeyondTheDetector();
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: { ...scenario(), endS: 1300 } });
  while (engine.inspect(1)?.lane !== lane) {
    engine.step();
    expect(engine.snapshot().signals!.phase[node]).toBe(2);
    expect(engine.snapshot().signals!.state[node]).toBe(0);
    expect(engine.timeS).toBeLessThan(200);
  }
});

test('T442 a live edit while a car is held keeps its call', () => {
  const { compiled, trips, lane, node } = heldBeyondTheDetector();
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: { ...scenario(), endS: 1300 } });
  for (
    let g = 0;
    g < 2000 && !(engine.inspect(1)?.lane === lane && engine.inspect(1)!.speedMps < 0.1);
    g++
  )
    engine.step();
  engine.step(5);
  engine.patch({ ...compiled, version: compiled.version + 1 });
  expect(engine.snapshot().signals!.phase[node]).toBe(2);
  engine.step(600);
  expect(engine.inspect(1)).toMatchObject({ state: 'completed', respawns: 0 });
});
