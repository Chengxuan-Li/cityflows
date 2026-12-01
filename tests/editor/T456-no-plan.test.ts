import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { buildCity } from '../../src/fixtures/build-city';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import type { City, Command, DrivingSide } from '../../src/schema';

// TASK-456, a guard: the hashes are of the commit the task began at (1c5b84fe).
const pins = { right: '945070e93623acd6', left: '1f8031d305c302a9' };

function grid(side: DrivingSide): City {
  const city = grid5x5();
  city.drivingSide = side;
  if (side === 'left') for (const road of Object.values(city.roads)) road.lateralOffsetM *= -1;
  return city;
}

function motorway(side: DrivingSide): City {
  const { city, node, road } = buildCity('Ramp', 1);
  city.drivingSide = side;
  road(node(0, 0), node(400, 0), { lanes: 2 });
  road(node(0, 100), node(400, 100), { lanes: 2, roadClass: 'motorway', speedKmh: 100 });
  return city;
}

/** Commands of every file of the command layer, each on what the ones before it left. */
function script(city: City): Command[] {
  const roads = Object.values(city.roads);
  const street = roads.find((r) => r.lanes.length === 1 && r.streetGroupId !== null)!;
  const twin = roads.find((r) => r.streetGroupId === street.streetGroupId && r !== street)!;
  const wide = roads.filter((r) => r.lanes.length === 2);
  const [home, work] = Object.values(city.places);
  const at = (x: number, y: number) =>
    Object.values(city.nodes).find((n) => n.pos.x === 120 * x && n.pos.y === 120 * y)!.id;
  return [
    { kind: 'setMarkingTheme', theme: 'uk' },
    { kind: 'splitRoad', roadId: street.id, atM: 50 },
    { kind: 'setRoadLanes', roadId: wide[0]!.id, lanes: [wide[0]!.lanes[0]!] },
    { kind: 'setRoadAttributes', roadId: wide[1]!.id, speedLimitMps: 8, name: 'Wide' },
    { kind: 'setRoadAccess', roadId: wide[1]!.id, access: { bus: 'no' } },
    { kind: 'setCrossing', roadId: wide[2]!.id, end: 'end', crossing: true },
    { kind: 'setRoadParking', roadId: twin.id, side: 'left', layout: null },
    { kind: 'reverseRoad', roadId: wide[3]!.id },
    { kind: 'deleteRoad', roadId: wide[4]!.id },
    { kind: 'setStreetDirection', streetGroupId: wide[6]!.streetGroupId!, direction: wide[6]!.id },
    { kind: 'moveNode', nodeId: at(3, 3), pos: { x: 366, y: 355 } },
    { kind: 'joinJunctions', nodeIds: [at(3, 1), at(4, 1)] },
    { kind: 'leaveJunctionGroup', nodeId: at(3, 1) },
    { kind: 'addRoundabout', nodeId: at(1, 3), radiusM: 25 },
    { kind: 'removeRoundabout', nodeId: at(1, 3) },
    { kind: 'setControl', nodeId: at(3, 2), control: 'stop', minorRoads: [] },
    {
      kind: 'addRoad',
      road: {
        ...street,
        from: at(0, 4),
        to: at(1, 3),
        centerline: [city.nodes[at(0, 4)]!.pos, city.nodes[at(1, 3)]!.pos],
        streetGroupId: null,
      },
      newNodes: [],
    },
    { kind: 'updatePlace', placeId: home!.id, patch: { population: 5 } },
    {
      kind: 'batch',
      label: 'Two',
      commands: [
        { kind: 'setMarkingTheme', theme: 'de' },
        { kind: 'deletePlace', placeId: work!.id },
      ],
    },
    { kind: 'restoreCity', city: structuredClone(city) },
  ];
}

test.for(['right', 'left'] as const)(
  'without a plan every command gives the patch it gave, %s-hand',
  (side) => {
    const city = grid(side);
    const editor = createEditor(city);
    const log = script(city).map((command) => {
      const { ok, diagnostics } = editor.apply(command);
      return [command.kind, ok, diagnostics.map(({ code, refs }) => [code, refs])];
    });
    const ramp = createEditor(motorway(side));
    const [from, to] = Object.keys(ramp.city.roads);
    ramp.apply({
      kind: 'addRamp',
      from: { roadId: from!, atM: 100 },
      to: { roadId: to!, atM: 300 },
    });
    expect(log.filter(([, ok]) => !ok)).toEqual([]);
    expect(ramp.history).toHaveLength(1);
    for (const { patch, inverse } of [...editor.history, ...ramp.history])
      expect('transit' in patch || 'transit' in inverse).toBe(false);
    const all = JSON.stringify([log, editor.history, editor.city, ramp.history, ramp.city]);
    expect(createHash('sha256').update(all).digest('hex').slice(0, 16)).toBe(pins[side]);
  },
);
