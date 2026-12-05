import { expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { PLACEMENT_TRANSITION } from '../../src/network/lanes';

// TASK-437 phase 3: a two-way street parts into two carriageways at a junction (Freiburg n:652).
// The carriageway leaving it is mapped as the transition (`placement=transition`): its line runs
// from the street's centre line to its own middle, while its lanes run straight on from the
// street's direction. Its lane block eases between the two placements; centred on the diagonal it
// left the junction a lane width off and swung back (the kerb lobe at n:651).

function divide(transition: boolean, length = 40, streetX = 0) {
  const { city, node, road } = buildCity('Divide', 1);
  const opts = { roadClass: 'primary', speedKmh: 50, lanes: 2 } as const;
  const top = node(streetX, -80),
    at = node(0, 0);
  road(top, at, { ...opts, streetGroupId: 's' });
  road(at, top, { ...opts, streetGroupId: 's' });
  // Travelling south (+y), the street's southbound lanes lie to the west (right of travel).
  const west = node(-3.5, length),
    east = node(3.5, length);
  const link = road(at, west, opts);
  if (transition) link.provenance = { source: 'osm', inferred: [PLACEMENT_TRANSITION] };
  road(west, node(-3.5, 140), opts);
  road(node(3.5, 140), east, opts);
  road(east, at, opts);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  const lanes = net.roads[net.index.road.get(link.id)!]!.lanes.map((i) => net.lanes[i]!);
  const shift = net.roads[net.index.road.get(link.id)!]!.startShift;
  return { net, lanes, shift, node: net.nodes[net.index.node.get(at.id)!]! };
}

test('a transition carriageway eases its block from the street it continues', () => {
  const { lanes, node } = divide(true);
  expect(node.outline.length).toBeGreaterThan(0);
  // The street's southbound lanes lie at x = -1.75 and -5.25; the carriageway beyond at the same.
  // The lanes start at the cut where the street's lanes lie. Between the cut and the carriageway
  // they ease smoothly; at the far, plain end they meet the carriageway along the joint's eased
  // line (TASK-082), so a half-metre bow stays mid-link.
  for (const [k, lane] of lanes.entries()) {
    const x = [-1.75, -5.25][k]!;
    expect(Math.abs(lane.polyline[0]!.x - x)).toBeLessThan(0.05);
    for (const p of lane.polyline) expect(Math.abs(p.x - x)).toBeLessThan(0.6);
  }

  // Without the tag the block stays centred on the diagonal: it starts up to 2 m off the lanes.
  const plain = divide(false);
  const off = Math.max(
    ...plain.lanes.map((lane, k) => Math.abs(lane.polyline[0]!.x - [-1.75, -5.25][k]!)),
  );
  expect(off).toBeGreaterThan(1);
});

test('a transition whose ease would turn tighter than a car turns keeps its line', () => {
  // The street comes in 20 degrees off the carriageways and the link is 12 m long: run on from the
  // street's lanes, the block would turn on a radius under 5 m.
  expect(divide(true, 12, 30).shift.length).toBe(0);
  expect(divide(true).shift.length).toBeGreaterThan(0);
});

test('a transition split into two ways keeps its lines', () => {
  // Eased at the first way's cut only, the lanes bent at the plain joint to the second way.
  const { city, node, road } = buildCity('Divide', 1);
  const opts = { roadClass: 'primary', speedKmh: 50, lanes: 2 } as const;
  const top = node(0, -80),
    at = node(0, 0);
  road(top, at, { ...opts, streetGroupId: 's' });
  road(at, top, { ...opts, streetGroupId: 's' });
  const mid = node(-1.75, 20),
    west = node(-3.5, 40),
    east = node(3.5, 40);
  const first = road(at, mid, opts);
  const second = road(mid, west, opts);
  for (const link of [first, second])
    link.provenance = { source: 'osm', inferred: [PLACEMENT_TRANSITION] };
  road(west, node(-3.5, 140), opts);
  road(node(3.5, 140), east, opts);
  road(east, at, opts);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const net = result.compiled;
  for (const link of [first, second])
    expect(net.roads[net.index.road.get(link.id)!]!.startShift.length).toBe(0);
});
