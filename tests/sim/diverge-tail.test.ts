import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { createEngine } from '../../src/sim/engine';
import { boxesOverlap } from '../../src/sim/ground-vehicles';
import type { Vec2 } from '../../src/geo/vec2';
import { scenario, setup, trips } from './fixtures';

/** A car's body with its rear where its front was 4.5 m before, as it drives its path; a straight
 * box along the front's heading swings out in a turn. */
function bodyBox(trail: Vec2[], heading: number) {
  const front = trail.at(-1)!;
  let rear = { x: front.x - 4.5 * Math.cos(heading), y: front.y - 4.5 * Math.sin(heading) };
  let driven = 0;
  for (let i = trail.length - 1; i > 0; i--) {
    const [a, b] = [trail[i]!, trail[i - 1]!];
    const step = Math.hypot(a.x - b.x, a.y - b.y);
    if (driven + step >= 4.5) {
      const t = (4.5 - driven) / step;
      rear = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      break;
    }
    driven += step;
  }
  return {
    x: (front.x + rear.x) / 2,
    y: (front.y + rear.y) / 2,
    heading: Math.atan2(front.y - rear.y, front.x - rear.x),
    lengthM: 4.3,
    widthM: 1.6,
  };
}

/** A fork at (200, 0): the first car's place, `fullM` past it at `ends[0]`, is full, so it stands
 * there; the second car goes to `ends[1]`. */
function fork(ends: [{ x: number; y: number }, { x: number; y: number }], fullM: number) {
  const { city, node, road, place } = buildCity('Diverge', 1);
  const at = node(200, 0);
  const approach = road(node(0, 0), at);
  const [first, second] = ends.map((end) => road(at, node(end.x, end.y)));
  place('Start', 'residential', { x: 0, y: 0 }, [{ road: approach, direction: 'out' }]);
  place('Full', 'work', ends[0], [{ road: first!, direction: 'in', positionM: fullM }]);
  place('Open', 'work', ends[1], [{ road: second!, direction: 'in', positionM: 150 }]);
  const [, full, open] = Object.values(city.places);
  full!.capacity = 0;
  const compiled = setup(city);
  const engine = createEngine();
  const demand = trips(city, 2, 6);
  demand[1]!.destinationPlaceId = open!.id;
  engine.load({ compiled, scenario: scenario(), trips: demand });
  const trails: Vec2[][] = [];
  let overlaps = 0;
  let waited = false;
  let tailInMouth = false;
  for (let step = 0; step < 1200; step++) {
    engine.step();
    const s = engine.snapshot();
    const boxes = Array.from({ length: s.count }, (_, i) => {
      const trail = (trails[s.id[i]!] ??= []);
      trail.push({ x: s.x[i]!, y: s.y[i]! });
      return bodyBox(trail, s.heading[i]!);
    });
    if (s.count < 2) continue;
    if (boxesOverlap(boxes[0]!, boxes[1]!)) overlaps++;
    const first = engine.inspect(1)!;
    tailInMouth ||= first.state === 'queued_destination' && first.positionM < 4.5;
    waited ||= engine.inspect(2)!.speedMps === 0 && first.state !== 'driving';
  }
  return { overlaps, waited, tailInMouth, arrived: engine.inspect(2)!.state === 'completed' };
}

// TASK-444: a car that stands just past a fork has its tail in the mouth. The next car, for the
// other branch, waits behind it instead of driving through its body.
test.each([100, -100])('a car waits for the tail in the mouth (branch to %d)', (y) => {
  const run = fork(
    [
      { x: 400, y: 0 },
      { x: 400, y },
    ],
    0.5,
  );
  expect(run).toEqual({ overlaps: 0, waited: true, tailInMouth: true, arrived: false });
});

test.each([1, -1])('a car passes a tail that is clear of its path (side %d)', (side) => {
  const run = fork(
    [
      { x: 200, y: -200 * side },
      { x: 200, y: 200 * side },
    ],
    3,
  );
  expect(run).toEqual({ overlaps: 0, waited: false, tailInMouth: true, arrived: true });
});
