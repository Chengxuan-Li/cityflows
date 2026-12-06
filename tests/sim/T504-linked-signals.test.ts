import { describe, expect, test } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { importOsm } from '../../src/importers/osm';
import { addGroupSignal, joinLinkedSignals } from '../../src/importers/osm/controls';
import { compile } from '../../src/network';
import type { City, TripRequest } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { osm } from '../importers/junction-group-osm';
import { scenario, setup } from './fixtures';

/** Two signalised crossroads whose nodes stand `spacingM` apart on a west-east street, with the
 * link between them (TASK-501's fixture): each runs its own fixed program, the far one's west
 * green 10 s after the near one's. Thirty cars drive from the west to the east. */
function twoSignals(spacingM: number) {
  const { city, node, road, place, signal } = buildCity('Two signals', 1);
  const a = node(100, 0),
    b = node(100 + spacingM, 0);
  const west = node(0, 0),
    east = node(300 + spacingM, 0);
  const [inWest, outWest] = [road(west, a), road(a, west)];
  const [link, back] = [road(a, b), road(b, a)];
  const [inEast, outEast] = [road(east, b), road(b, east)];
  const cross = (at: typeof a) =>
    [-1, 1].map((side) => {
      const end = node(at.pos.x, side * 150);
      return [road(end, at), road(at, end)] as [typeof link, typeof link];
    });
  const [aNorth, aSouth] = cross(a);
  const [bNorth, bSouth] = cross(b);
  signal(a, [[inWest, outWest], aNorth!, [back, link], aSouth!]);
  signal(b, [[link, back], bNorth!, [inEast, outEast], bSouth!]);
  b.signal!.offsetS = 10;
  place('Origin', 'gateway', west.pos, [{ road: inWest, direction: 'out', positionM: 20 }]);
  place('Destination', 'work', east.pos, [{ road: outEast, direction: 'in', positionM: 150 }]);
  const [origin, destination] = Object.values(city.places);
  const trips: TripRequest[] = Array.from({ length: 30 }, (_, i) => ({
    id: `trip:${i}`,
    personId: null,
    originPlaceId: origin!.id,
    destinationPlaceId: destination!.id,
    departS: 100 + i * 4,
    mode: 'car',
    vehicleClass: 'car',
    purpose: 'private',
    legs: [],
  }));
  return {
    city,
    trips,
    link: `${link.id}#0`,
    roads: [link.id, back.id].sort(),
    nodes: [a.id, b.id],
  };
}

/** Car-steps standing on `laneId`, and the trips completed, over 20 simulated minutes. */
function run(city: City, trips: TripRequest[], laneId: string) {
  const compiled = setup(city);
  const lane = compiled.index.lane.get(laneId)!;
  const engine = createEngine();
  engine.load({ compiled, trips, scenario: scenario(), params: { maxReplans: 0 } });
  let standing = 0;
  for (let step = 0; step < 12000; step++) {
    engine.step();
    for (const id of engine.snapshot().id) {
      const car = engine.inspect(id)!;
      if (car.lane === lane && car.speedMps < 0.1) standing++;
    }
  }
  return { standing, trips: engine.metrics().trips, lengthM: compiled.lanes[lane]!.lengthM };
}

describe('T504: signals joined by a link with no room run as one controller', () => {
  test('two signals 5 m apart: on their own programs cars stand on the link; as one group none does, and all drain', () => {
    const plain = twoSignals(14);
    const before = run(plain.city, plain.trips, plain.link);
    expect(before.lengthM).toBeGreaterThan(4);
    expect(before.lengthM).toBeLessThan(6.5);
    // Main's behaviour: a car released onto the link by the near signal waits there for the far one.
    expect(before.standing).toBeGreaterThan(0);

    const { city, trips, link, roads, nodes } = twoSignals(14);
    const { joined, absorbed, created } = joinLinkedSignals(city, setup(city));
    expect({ joined, absorbed, created }).toEqual({
      joined: true,
      absorbed: [],
      created: ['jg:0'],
    });
    const group = city.junctionGroups!['jg:0']!;
    expect(group.nodes).toEqual(nodes);
    expect(group.innerRoads).toEqual(roads);
    for (const id of nodes) expect(city.nodes[id]!.signal).toBeNull();
    addGroupSignal(city, 'jg:0', setup(city), []);
    const after = run(city, trips, link);
    expect(after.standing).toBe(0);
    expect(after.trips).toMatchObject({ completed: trips.length, failed: 0 });
  });

  test('a link with room for a waiting car leaves the two controllers apart', () => {
    const { city } = twoSignals(40);
    expect(joinLinkedSignals(city, setup(city))).toEqual({
      joined: false,
      absorbed: [],
      created: [],
    });
    expect(city.junctionGroups).toBeUndefined();
  });

  test('at import: two signalised crossroads 14 m apart become one group with the link inside', () => {
    const street = { highway: 'residential', name: 'Main' };
    const side = (x: number, name: string) => ({
      id: x === 0 ? 2 : 3,
      tags: { highway: 'residential', name },
      points: [
        [x, -200],
        [x, 0],
        [x, 200],
      ] as [number, number][],
    });
    const xml = osm(
      [
        {
          id: 1,
          tags: street,
          points: [
            [-250, 0],
            [0, 0],
            [14, 0],
            [250, 0],
          ],
        },
        side(0, 'West'),
        side(14, 'East'),
      ],
      { '0,0': { highway: 'traffic_signals' }, '14,0': { highway: 'traffic_signals' } },
    );
    const result = importOsm(xml, { importerVersion: 'test' });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const groups = Object.values(result.city.junctionGroups ?? {});
    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group!.nodes).toHaveLength(2);
    expect(group!.innerRoads).toHaveLength(2);
    expect(group!.signal?.phases.length).toBeGreaterThan(1);
    expect(group!.provenance.inferred).toContain('linkedSignals');
    for (const id of group!.nodes) expect(result.city.nodes[id]!.signal).toBeNull();
    // Allocated last: no other id moves.
    expect(Number(group!.id.slice(3))).toBe(result.city.nextId - 1);
    const compiled = compile(result.city);
    expect(compiled.ok).toBe(true);
  });
});
