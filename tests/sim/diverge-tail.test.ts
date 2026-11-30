import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { createEngine } from '../../src/sim/engine';
import { boxesOverlap } from '../../src/sim/ground-vehicles';
import { scenario, setup, trips } from './fixtures';

// TASK-434: a car that stands just past a diverge has its tail in the mouth. The next car, for the
// other branch, waits behind it instead of driving through its body.
test.each(['right', 'left'] as const)('a car waits for the tail in the mouth (%s)', (branch) => {
  const { city, node, road, place } = buildCity('Diverge', 1);
  const fork = node(200, 0);
  const approach = road(node(0, 0), fork);
  const ahead = road(fork, node(400, 0));
  const turn = road(fork, node(400, branch === 'right' ? 100 : -100));
  place('Start', 'residential', { x: 0, y: 0 }, [{ road: approach, direction: 'out' }]);
  place('Full', 'work', { x: 400, y: 0 }, [{ road: ahead, direction: 'in', positionM: 0.5 }]);
  place('Open', 'work', { x: 400, y: 80 }, [{ road: turn, direction: 'in', positionM: 150 }]);
  const [, full, open] = Object.values(city.places);
  full!.capacity = 0;
  const compiled = setup(city);
  const engine = createEngine();
  const demand = trips(city, 2, 6);
  demand[1]!.destinationPlaceId = open!.id;
  engine.load({ compiled, scenario: scenario(), trips: demand });
  let waited = false;
  for (let step = 0; step < 1200; step++) {
    engine.step();
    const s = engine.snapshot();
    const boxes = Array.from({ length: s.count }, (_, i) => ({
      x: s.x[i]! - Math.cos(s.heading[i]!) * 2.25,
      y: s.y[i]! - Math.sin(s.heading[i]!) * 2.25,
      heading: s.heading[i]!,
      lengthM: 4.3,
      widthM: 1.6,
    }));
    if (s.count < 2) continue;
    expect(boxesOverlap(boxes[0]!, boxes[1]!), `step ${step}`).toBe(false);
    waited ||= engine.inspect(2)!.speedMps === 0 && engine.inspect(1)!.state !== 'driving';
  }
  expect(engine.inspect(1)!.state).toBe('queued_destination');
  expect(waited).toBe(true);
});
