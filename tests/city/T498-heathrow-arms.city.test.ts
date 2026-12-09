import { beforeAll, expect, test } from 'vitest';
import { booleanOpD, ClipType, FillRule, areaD } from 'clipper2-ts';
import { openBundled } from '../../bench/bundled-cities';
import { cumulativeLengths, nearestOnPolyline, pointAtDistance } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import type { City } from '../../src/schema';
import { compile, type CompiledCity } from '../../src/network';
import { limit } from '../timeouts';

// TASK-498 (geometry sprint): the Heathrow regressions of TASK-449 rule 2, the fork rule and
// TASK-437 phase 4 rule B.

let city: City;
let net: CompiledCity;
beforeAll(async () => {
  city = (await openBundled('heathrow')).city;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  net = result.compiled;
}, limit(240_000));

const road = (id: string) => net.roads[net.index.road.get(id)!]!;

/** The sharpest bend of the road's lanes, degrees between successive 2 m chords. */
function sharpestBend(id: string) {
  let worst = 0;
  for (const lane of road(id).lanes) {
    const points = net.lanes[lane]!.polyline;
    const lengths = cumulativeLengths(points);
    for (let s = 0; s + 4 <= lengths.at(-1)!; s++) {
      const [p, q, r] = [0, 2, 4].map((d) => pointAtDistance(points, lengths, s + d)) as [
        Vec2,
        Vec2,
        Vec2,
      ];
      const turn = Math.atan2(r.y - q.y, r.x - q.x) - Math.atan2(q.y - p.y, q.x - p.x);
      worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))));
    }
  }
  return (worst * 180) / Math.PI;
}

test('T498.1: a side-by-side block whose ease folds a branch into a kerb step is not laid', () => {
  // Heathrow n:3615 and n:3790: rule 2 held Southern Perimeter Road and Airport Way beside the
  // curving gyratory link; their ease bent the lanes 53 and 44 degrees in 2 m. The mean line's
  // block keeps them under 20.
  for (const id of ['r:3616', 'r:3792']) expect(sharpestBend(id)).toBeLessThan(30);
});

test('T498.2: a fork does not hold the other branch on a two-way direction it parts from', () => {
  // Heathrow n:3859: held on Swindon Road's direction r:3863, the one-way branch r:9510 swung 5.2 m
  // off its line in an S; on its own it stays within 1.5 m (its lane's half width).
  const line = city.roads['r:9510']!.centerline;
  for (const lane of road('r:9510').lanes)
    for (const p of net.lanes[lane]!.polyline)
      expect(nearestOnPolyline(line, p).away).toBeLessThan(2);
});

test('T498.3: a branch that parts by the cut is an arm, and the others keep their block', () => {
  // Heathrow n:2731: Inner Ring West parts from Camberley Road by the cut, so the block of all
  // three is not laid (TASK-437 phase 4); Chester Road and Camberley Road, 8.8 degrees apart,
  // then lay on each other over 122 m2. Held side by side without Inner Ring West, 31 m2 are
  // left where Chester Road bends in near Camberley Road's start.
  const ring = (id: string) => road(id).surface.map(({ x, y }) => ({ x, y }));
  const overlap = booleanOpD(
    ClipType.Intersection,
    [ring('r:2732')],
    [ring('r:2792')],
    FillRule.NonZero,
    3,
  ).reduce((sum, r) => sum + Math.abs(areaD(r)), 0);
  expect(overlap).toBeLessThan(40);
  // Inner Ring West runs on its own line, as with no block.
  const line = city.roads['r:3681']!.centerline;
  for (const lane of road('r:3681').lanes)
    for (const p of net.lanes[lane]!.polyline)
      expect(nearestOnPolyline(line, p).away).toBeLessThan(0.5);
});
