import { expect, test } from 'vitest';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData, OsmTags } from '../../src/importers/osm/parse';
import type { Vec2 } from '../../src/geo/vec2';
import type { ContextFeature } from '../../src/schema';

// Weirs, dams and lock gates (query version 17): ways as mapped, nodes across their waterway,
// the gates a lock implies, dams mapped as areas.

const positions = new Map<number, Vec2>([
  // A river area 40 m wide (y -20 to 20) from x -50 to 50; the river's line along y = 0.
  [1, { x: -50, y: -20 }],
  [2, { x: 50, y: -20 }],
  [3, { x: 50, y: 20 }],
  [4, { x: -50, y: 20 }],
  [10, { x: -60, y: 0 }],
  [11, { x: 0, y: 0 }],
  [12, { x: 60, y: 0 }],
  // A stream along y = 100.
  [20, { x: -60, y: 100 }],
  [21, { x: 0, y: 100 }],
  [22, { x: 60, y: 100 }],
  // A weir way across the river.
  [30, { x: 10, y: -21 }],
  [31, { x: 10, y: 21 }],
  // A node on no waterway.
  [40, { x: -30, y: 60 }],
]);
const bounds = { min: { x: -100, y: -100 }, max: { x: 100, y: 150 } };
const river = { id: 1, nd: [1, 2, 3, 4, 1], tag: { natural: 'water', water: 'river' } };
const riverLine = { id: 2, nd: [10, 11, 12], tag: { waterway: 'river' } };
const streamLine = { id: 3, nd: [20, 21, 22], tag: { waterway: 'stream' } };
const run = (way: OsmData['way'], node: OsmData['node'] = []) =>
  importContext({ node, way, relation: [] }, positions, bounds);
const lines = (features: ContextFeature[], kind: string) =>
  features.filter(
    (f): f is Extract<ContextFeature, { kind: 'line' }> => f.kind === 'line' && f.class === kind,
  );
const node = (id: number, tag: OsmTags) => ({ id, lat: 0, lon: 0, tag });

test('a weir way is a weir line with its height and width; a ruined one is left out', () => {
  const [weir, ...rest] = lines(
    run([{ id: 9, nd: [30, 31], tag: { waterway: 'weir', height: '2.5', width: '3' } }]),
    'weir',
  );
  expect(rest).toEqual([]);
  expect(weir).toMatchObject({ heightM: 2.5, widthM: 3 });
  expect(weir!.sub).toBeUndefined();
  expect(run([{ id: 9, nd: [30, 31], tag: { waterway: 'weir', ruins: 'yes' } }])).toEqual([]);
  expect(run([{ id: 9, nd: [30, 31], tag: { waterway: 'lock_gate' } }])).toMatchObject([
    { kind: 'line', class: 'lock_gate' },
  ]);
});

test('a weir node on a river inside its area spans the area, square to the river', () => {
  const [weir] = lines(run([river, riverLine], [node(11, { waterway: 'weir' })]), 'weir');
  expect(weir!.line).toHaveLength(2);
  const xs = weir!.line.map((p) => p.x),
    ys = weir!.line.map((p) => p.y).sort((a, b) => a - b);
  expect(xs).toEqual([0, 0]);
  expect(ys[0]).toBeCloseTo(-20.5, 1);
  expect(ys[1]).toBeCloseTo(20.5, 1);
});

test('a weir node on a stream without an area spans its width; a node on no waterway is dropped', () => {
  const [weir] = lines(run([streamLine], [node(21, { waterway: 'weir', height: '1' })]), 'weir');
  expect(weir).toMatchObject({ heightM: 1 });
  const ys = weir!.line.map((p) => p.y).sort((a, b) => a - b);
  expect(ys[0]).toBeCloseTo(98.5, 1);
  expect(ys[1]).toBeCloseTo(101.5, 1);
  expect(lines(run([streamLine], [node(40, { waterway: 'weir' })]), 'weir')).toEqual([]);
  // A node of a weir way is that way's, not a second weir.
  const both = run(
    [streamLine, { id: 9, nd: [20, 21], tag: { waterway: 'weir' } }],
    [node(21, { waterway: 'weir' })],
  );
  expect(lines(both, 'weir')).toHaveLength(1);
});

test('a dam on a closed way is a dam area; area=no keeps it a line; material sets its kind', () => {
  expect(run([{ ...river, tag: { waterway: 'dam', height: '4' } }])).toMatchObject([
    { kind: 'area', class: 'landuse', sub: 'dam', heightM: 4 },
  ]);
  // A dam tag on a building or a water area does not make it a dam.
  const [house] = run([{ ...river, tag: { waterway: 'dam', building: 'yes', height: '9' } }]);
  expect(house).toMatchObject({ class: 'building', heightM: 9 });
  expect(house!.sub).not.toBe('dam');
  expect(run([{ ...river, tag: { waterway: 'dam', area: 'no' } }])).toMatchObject([
    { kind: 'line', class: 'dam' },
  ]);
  const [wood] = lines(
    run([{ id: 9, nd: [30, 31], tag: { waterway: 'dam', material: 'wood' } }]),
    'dam',
  );
  expect(wood!.sub).toBe('wood');
  const [wall] = lines(
    run([{ id: 9, nd: [30, 31], tag: { waterway: 'dam', material: 'concrete' } }]),
    'dam',
  );
  expect(wall!.sub).toBe('concrete');
  const [earth] = lines(run([{ id: 9, nd: [30, 31], tag: { waterway: 'dam' } }]), 'dam');
  expect(earth!.sub).toBeUndefined();
});

test('a lock without gates has one at each end; one with a gate mapped at an end is as mapped', () => {
  const lock = { id: 5, nd: [10, 11, 12], tag: { waterway: 'canal', lock: 'yes' } };
  const gates = lines(run([lock]), 'lock_gate');
  expect(gates).toHaveLength(2);
  expect(gates.map((g) => g.line[0]!.x).sort((a, b) => a - b)).toEqual([-60, 60]);
  // A canal's default width: 8 m, and half a metre into each bank.
  const ys = gates[0]!.line.map((p) => p.y).sort((a, b) => a - b);
  expect(ys).toEqual([-4.5, 4.5]);
  const one = lines(run([lock], [node(12, { waterway: 'lock_gate' })]), 'lock_gate');
  expect(one).toHaveLength(1);
  expect(one[0]!.line[0]!.x).toBe(60);
  // The lock's waterway is still a waterway.
  expect(lines(run([lock]), 'waterway')).toHaveLength(1);
});

test('water tagged lock=yes without a water=* kind is a lock', () => {
  expect(run([{ ...river, tag: { natural: 'water', lock: 'yes' } }])).toMatchObject([
    { kind: 'area', class: 'water', sub: 'lock' },
  ]);
  expect(run([{ ...river, tag: { natural: 'water', water: 'river', lock: 'yes' } }])).toMatchObject(
    [{ kind: 'area', class: 'water', sub: 'river' }],
  );
});
