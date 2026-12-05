import { expect, test } from 'vitest';
import { runOnce, type CapacityCase } from '../../bench/capacity/harness';
import { createEditor } from '../../src/editor';
import { newRoadNode } from '../../src/editor/commands/topology';
import { sixArms } from '../../src/fixtures/junctions';
import { pointAtDistance } from '../../src/geo/polyline';
import { allocateId, type City, type LaneId, type Road } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { boxesOverlap, type PlanBox } from '../../src/sim/ground-vehicles';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import type { VehicleSnapshot } from '../../src/sim/types';
import { limit } from '../timeouts';
import { scenario, trips } from './fixtures';
import { opposing } from './zone-fixtures';

// TASK-471: the stop line of an approach whose waiting car stood in another road's lane moves
// back (`populateStops`); a yield or stop gap is measured over the rest of the lane.

const { lengthM, widthM } = DEFAULT_SIM_PARAMS.vehicleClasses.car;
const box = (s: VehicleSnapshot, i: number): PlanBox => ({
  x: s.x[i]! - (Math.cos(s.heading[i]!) * lengthM) / 2,
  y: s.y[i]! - (Math.sin(s.heading[i]!) * lengthM) / 2,
  heading: s.heading[i]!,
  lengthM: lengthM - 0.2,
  widthM: widthM - 0.2,
});

/** The six-arm node, its acute approach r:7 giving way, fed saturated towards the 100 degree
 * street; the 0 degree street and the opposite one carry a stream past it. Counts the steps in
 * which a car standing at r:7's waiting place overlaps another body. `today` puts r:7's line back
 * at the lane's end. */
function sixArmsCase(today: boolean, touched: number[]): CapacityCase {
  return {
    id: 'six arms',
    element: 'acute approach',
    published: [],
    build: () => {
      const city = sixArms({ reach: 300 });
      city.nodes['n:1']!.control = 'yield';
      city.nodes['n:1']!.minorRoads = ['r:7'];
      return {
        city,
        feeds: [
          { name: 'acute', road: 'r:7', to: 'r:9', fromM: 5, toM: 200, entries: 8 },
          {
            name: 'beside',
            road: 'r:4',
            to: 'r:12',
            fromM: 5,
            toM: 200,
            entries: 8,
            ratePerH: 900,
          },
          { name: 'other', road: 'r:13', to: 'r:3', fromM: 5, toM: 200, entries: 8, ratePerH: 900 },
        ],
        gates: {
          bottleneck: { road: 'r:7', atM: 'exit', feed: 'acute' },
          downstream: { road: 'r:9', atM: 100, feed: 'acute' },
          beside: { road: 'r:4', atM: 'exit', feed: 'beside' },
        },
        queue: [],
        free: [],
      };
    },
    probe: (compiled) => {
      const lane = compiled.lanes[compiled.index.lane.get('r:7#0')!]!;
      expect(lane.stopMoved).toBe(true);
      if (today) lane.stopM = lane.lengthM;
      const wait = pointAtDistance(lane.polyline, lane.cumulative, lane.stopM - 2);
      return {
        step(s: VehicleSnapshot) {
          for (let i = 0; i < s.count; i++) {
            if (s.lane[i] !== lane.idx || s.speed[i]! > 0.1) continue;
            if (Math.hypot(s.x[i]! - wait.x, s.y[i]! - wait.y) > 0.5) continue;
            const head = box(s, i);
            for (let j = 0; j < s.count; j++)
              if (j !== i && boxesOverlap(head, box(s, j))) touched.push(s.timeS);
          }
        },
      };
    },
  };
}

test(
  'cars pass a waiting head without touching it',
  () => {
    const touched: number[] = [];
    const run = runOnce(sixArmsCase(false, touched), 1, { warmupS: 120, windowS: 900 });
    // TASK-447 C: r:7's path into r:9 comes within a body's width of the 0 degree street's
    // stream, so the acute approach gives way to it there too (about 250 an hour, was over 400).
    expect(run.flow.bottleneck).toBeGreaterThan(200);
    expect(run.flow.beside).toBeGreaterThan(800);
    expect(run.respawns).toBe(0);
    expect(touched).toEqual([]);
    // With the line at the lane's end the head stands in the 0 degree street's outbound lane, and
    // the cars leaving on it touch the head.
    const before: number[] = [];
    runOnce(sixArmsCase(true, before), 1, { warmupS: 120, windowS: 900 });
    expect(before.length).toBeGreaterThan(0);
  },
  limit(120_000),
);

test('the gap to a car behind a moved line is measured to the zone', () => {
  const { compiled, left, through, vehicles, request, intersections } = opposing();
  compiled.nodes[left.node]!.control = 'yield';
  left.priority = 1;
  through.priority = 32;
  vehicles.stopped[0] = 1;
  const lane = compiled.lanes[through.fromLane]!;
  const start = through.conflictZones[through.conflicts.indexOf(left.idx)]![0];
  const { gapS } = DEFAULT_SIM_PARAMS.intersection;
  lane.stopM = lane.lengthM - 10;
  lane.stopMoved = true;
  // Behind the moved line, gapS from its zone refuses; 0.2 m farther grants (measured to the
  // line, both would refuse).
  vehicles.speed[1] = (start + 12) / gapS + 1;
  vehicles.position[1] = lane.lengthM + start - vehicles.speed[1] * gapS + 0.1;
  expect(vehicles.position[1]).toBeLessThan(lane.stopM);
  request(0);
  expect(intersections.grants[0]).toBe(-1);
  vehicles.position[1] -= 0.2;
  request(0);
  expect(intersections.grants[0]).toBe(left.idx);
});

/** The six-arm node with a home on the 0 degree street and work beyond the node. */
function withPlaces(): City {
  const city = sixArms();
  const place = (
    name: string,
    kind: 'residential' | 'work',
    road: Road,
    direction: 'in' | 'out',
  ) => {
    const id = allocateId(city, 'p');
    const end = road.centerline.at(-1)!;
    city.places[id] = {
      id,
      name,
      kind,
      shape: { kind: 'point', pos: { x: end.x + 10, y: end.y + 10 } },
      population: kind === 'residential' ? 500 : 0,
      jobs: kind === 'work' ? 500 : 0,
      attraction: 1,
      capacity: null,
      profile: null,
      events: [],
      provenance: { source: 'generated' },
      connectors: [
        {
          id: allocateId(city, 'c'),
          roadId: road.id,
          lane: 0,
          positionM: 5,
          direction,
          throughputPerMin: 30,
        },
      ],
    };
  };
  place('Home', 'residential', city.roads['r:4']!, 'out');
  place('Work', 'work', city.roads['r:12']!, 'in');
  return city;
}

const LANE = 'r:4#0' as LaneId;

test(
  'an edit that moves a line keeps every car, and a repeat has the same hash',
  () => {
    const run = () => {
      const editor = createEditor(withPlaces());
      const engine = createEngine();
      engine.load({
        compiled: editor.compiled,
        trips: trips(editor.city, 60, 4),
        scenario: scenario(),
      });
      engine.step(900);
      const moved = (id: LaneId) => editor.compiled.lanes[editor.compiled.index.lane.get(id)!]!;
      expect(moved(LANE).stopMoved).toBeUndefined();
      expect([...engine.snapshot().lane]).toContain(moved(LANE).idx);
      // A one-way road 8 degrees off the 0 degree street, on the side of its inbound lane r:4#0:
      // a car waiting at that lane's end stands in it, so the line moves back, though the patch
      // does not call r:4 changed.
      const pos = { x: 120 * Math.cos(-0.14), y: 120 * Math.sin(-0.14) };
      const result = editor.apply({
        kind: 'addRoad',
        newNodes: [newRoadNode(pos)],
        road: {
          ...editor.city.roads['r:3']!,
          from: 'n:1',
          to: `n:${editor.city.nextId}`,
          centerline: [editor.city.nodes['n:1']!.pos, pos],
          streetGroupId: null,
          lateralOffsetM: 0,
        },
      });
      expect(result.ok).toBe(true);
      expect(moved(LANE).stopMoved).toBe(true);
      const patch = engine.patch(editor.compiled);
      expect(patch).toMatchObject({ stranded: 0 });
      engine.step(1800);
      const trips_ = engine.metrics().trips;
      expect(Object.values(trips_).reduce((a, b) => a + b)).toBe(60);
      return engine.stateHash();
    };
    expect(run()).toBe(run());
  },
  limit(120_000),
);
