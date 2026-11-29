import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { createEditor } from '../../src/editor';
import { roundaboutLayout, type RoundaboutLayout } from '../../src/editor/commands/roundabout';
import { citySchema } from '../../src/schema';
import { openProject } from '../../src/project/open';
import { createEngine } from '../../src/sim/engine';
import { scenario, trips } from '../sim/fixtures';

test.each(['right', 'left'] as const)(
  'T12 roundabout circulates under %s-hand driving, persists and restores',
  (side) => {
    const city = createEditor(grid5x5()).city;
    city.drivingSide = side;
    Object.assign(Object.values(city.places)[0]!.connectors[0]!, { roadId: 'r:64', positionM: 10 });
    const editor = createEditor(city);
    const result = editor.apply({ kind: 'addRoundabout', nodeId: 'n:13', radiusM: 25 });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const record = editor.city.nodes['n:13']!.roundabout!;
    expect(record.ringRoads).toHaveLength(8);
    for (const id of record.ringRoads) {
      const road = editor.city.roads[id]!;
      expect(road.lanes).toHaveLength(1);
      expect(road.lanes[0]!.allowed).toContain('van');
      expect(road.speedLimitMps).toBeCloseTo(30 / 3.6);
    }
    const entries = Object.values(editor.city.nodes).filter((n) => n.control === 'yield');
    expect(entries).toHaveLength(4);
    for (const node of entries) expect(node.minorRoads).toHaveLength(1);
    const original = JSON.stringify(city);
    expect(editor.undo()?.ok).toBe(true);
    expect({ ...editor.city, version: city.version }).toEqual(city);
    expect(editor.redo()?.ok).toBe(true);
    const reopened = createEditor(citySchema.parse(JSON.parse(JSON.stringify(editor.city))));
    expect(reopened.apply({ kind: 'removeRoundabout', nodeId: 'n:13' }).ok).toBe(true);
    expect({ ...reopened.city, version: city.version, nextId: city.nextId }).toEqual(city);
    expect(JSON.stringify(city)).toBe(original);

    // Force a crossing and a U-turn through the ring rather than the outer grid.
    const homes = Object.values(editor.city.places)[0]!;
    const work = Object.values(editor.city.places)[1]!;
    const approaches = Object.values(editor.city.roads).filter((r) => r.to === entries[0]!.id);
    const entry = approaches.find((r) => !record.ringRoads.includes(r.id))!;
    const ring = new Set(record.ringRoads);
    const exit = Object.values(editor.city.roads).find(
      (r) =>
        !ring.has(r.id) &&
        record.ringRoads.some((id) => editor.city.roads[id]!.to === r.from) &&
        r.to === entry.from,
    )!;
    const testCity = structuredClone(editor.city);
    testCity.places[homes.id]!.connectors = [
      { ...homes.connectors[0]!, roadId: entry.id, lane: 0, positionM: 3, direction: 'out' },
    ];
    testCity.places[work.id]!.connectors = [
      {
        ...work.connectors[0]!,
        roadId: exit.id,
        lane: 0,
        positionM: Math.min(
          15,
          editor.compiled.lanes[editor.compiled.index.lane.get(`${exit.id}#0`)!]!.lengthM - 1,
        ),
        direction: 'in',
      },
    ];
    const testEditor = createEditor(testCity);
    const engine = createEngine();
    engine.load({
      compiled: testEditor.compiled,
      scenario: scenario(),
      trips: trips(testCity, 5, 4),
    });
    engine.step(1);
    const route = engine.inspect(1)!.route!;
    expect(
      route.roads.filter((i) => ring.has(testEditor.compiled.roads[i]!.id)).length,
    ).toBeGreaterThanOrEqual(6);
    engine.step(2500);
    expect(engine.metrics().trips.completed).toBe(5);
    expect(engine.metrics().trips.failed).toBe(0);
  },
);

const nodeId = 'n:13';
const add = { kind: 'addRoundabout', nodeId, radiusM: 25 } as const;
const remove = { kind: 'removeRoundabout', nodeId } as const;

test('T12 removes the current approaches and undoes and redoes the removal exactly', () => {
  const city = createEditor(grid5x5()).city;
  const editor = createEditor(city);
  expect(editor.apply(add).ok).toBe(true);
  expect(editor.apply({ kind: 'setRoadAttributes', roadId: 'r:64', speedLimitMps: 5 }).ok).toBe(
    true,
  );
  const built = editor.city;
  expect(editor.apply(remove).ok).toBe(true);
  const restored = editor.city;
  expect(restored.roads).toEqual({
    ...city.roads,
    'r:64': { ...city.roads['r:64'], speedLimitMps: 5 },
  });
  expect(restored.nodes).toEqual(city.nodes);
  expect(restored.nextId).toBe(built.nextId);
  expect(editor.undo()?.ok).toBe(true);
  expect(editor.city).toEqual({ ...built, version: editor.city.version });
  expect(editor.redo()?.ok).toBe(true);
  expect(editor.city).toEqual({ ...restored, version: editor.city.version });
});

test('T12 rebuilds at the ring centroid after the center marker moves', () => {
  const city = createEditor(grid5x5()).city;
  const editor = createEditor(city);
  expect(editor.apply(add).ok).toBe(true);
  expect(editor.apply({ kind: 'moveNode', nodeId, pos: { x: 245, y: 250 } }).ok).toBe(true);
  expect(editor.apply(remove).ok).toBe(true);
  expect(editor.city.nodes[nodeId]!.pos.x).toBeCloseTo(city.nodes[nodeId]!.pos.x, 8);
  expect(editor.city.nodes[nodeId]!.pos.y).toBeCloseTo(city.nodes[nodeId]!.pos.y, 8);
});

test('T12 keeps a split inbound approach in the restored signal program', () => {
  const editor = createEditor(grid5x5());
  expect(editor.apply(add).ok).toBe(true);
  expect(editor.apply({ kind: 'splitRoad', roadId: 'r:64', atM: 30 }).ok).toBe(true);
  const splitNode = editor.city.roads['r:64']!.to;
  const approach = Object.values(editor.city.roads).find(
    (road) => road.from === splitNode && road.to !== editor.city.roads['r:64']!.from,
  )!;
  expect(editor.apply(remove).ok).toBe(true);
  expect(editor.city.roads[approach.id]!.to).toBe(nodeId);
  const signal = editor.city.nodes[nodeId]!.signal!;
  expect(
    signal.phases.some((phase) => phase.groups.some((group) => group.from === approach.id)),
  ).toBe(true);
});

test('T12 restores the original signal program after building a roundabout', () => {
  const city = createEditor(grid5x5()).city;
  const editor = createEditor(city);
  expect(editor.apply(add).ok).toBe(true);
  expect(editor.city.nodes[nodeId]!.control).toBe('uncontrolled');
  expect(editor.apply(remove).ok).toBe(true);
  expect(editor.city.nodes[nodeId]).toEqual(city.nodes[nodeId]);
});

test('T12 opens and removes a v1 roundabout saved by main, including baseline and history', async () => {
  const fixture = new URL('./main-v1-roundabout.cityflows', import.meta.url);
  const opened = await openProject(await readFile(fixture));
  expect(opened).toMatchObject({ ok: true });
  if (!opened.ok) throw new Error(opened.error);
  const { city, baseline, history } = opened.project;
  expect(city.schemaVersion).toBe(3);
  const record = city.nodes[nodeId]!.roundabout!;
  expect(Object.keys(record).sort()).toEqual(['radiusM', 'restore', 'ringRoads']);
  expect(baseline?.city).toEqual(city);
  expect(history?.[0]?.patch.set.nodes?.[nodeId]?.roundabout).toEqual(record);
  const editor = createEditor(city);
  expect(editor.apply(remove).ok).toBe(true);
  expect(editor.city.nodes[nodeId]).toEqual(grid5x5().nodes[nodeId]);
  expect(record.ringRoads.every((id) => !editor.city.roads[id])).toBe(true);
});

test('T12 invalid radii and broken rings reject atomically', () => {
  const editor = createEditor(grid5x5());
  expect(() => editor.apply({ ...add, radiusM: 100 })).toThrow(/does not fit here/);
  expect(editor.canUndo).toBe(false);
  expect(editor.apply(add).ok).toBe(true);
  const id = editor.city.nodes[nodeId]!.roundabout!.ringRoads[0]!;
  expect(editor.apply({ kind: 'deleteRoad', roadId: id }).ok).toBe(true);
  const before = editor.city;
  expect(() => editor.apply(remove)).toThrow(id);
  expect(editor.city).toBe(before);
});

// TASK-389: editing after creation.
const layout = (city: Parameters<typeof roundaboutLayout>[0]) => roundaboutLayout(city, { nodeId });
const saved = (city: unknown) => citySchema.parse(JSON.parse(JSON.stringify(city)));

test('T12 each roundabout edit is one undoable command that survives save and load', () => {
  const city = createEditor(grid5x5()).city;
  const editor = createEditor(city);
  expect(editor.apply(add).ok).toBe(true);
  const built = layout(editor.city);
  expect(built).toMatchObject({ radiusM: 25, ringLanes: 1 });
  expect(built.arms).toHaveLength(4);
  for (const arm of built.arms)
    expect(arm).toMatchObject({ entryLanes: 2, exitLanes: 2, maxEntryLanes: 2, crossing: true });
  const west = built.arms.find((arm) => Math.abs(Math.abs(arm.bearing) - Math.PI) < 1e-6)!;
  const edits = [
    { kind: 'editRoundabout', nodeId, ringLanes: 2 },
    { kind: 'editRoundabout', nodeId, arm: { roadId: west.entry!, entryLanes: 1 } },
    { kind: 'editRoundabout', nodeId, arm: { roadId: west.exit!, exitLanes: 1, crossing: false } },
    { kind: 'editRoundabout', nodeId, radiusM: 35 },
    { kind: 'editRoundabout', nodeId, pos: { x: 250, y: 236 } },
  ] as const;
  const expected = [
    (l: RoundaboutLayout) => expect(l.ringLanes).toBe(2),
    (l: RoundaboutLayout) => expect(l.arms[0]).toMatchObject({ entryLanes: 1, exitLanes: 2 }),
    (l: RoundaboutLayout) =>
      expect(l.arms[0]).toMatchObject({ entryLanes: 1, exitLanes: 1, crossing: false }),
    // A rebuild keeps the ring's lanes and each arm's settings.
    (l: RoundaboutLayout) =>
      expect(l).toMatchObject({
        radiusM: 35,
        ringLanes: 2,
        arms: [{ entryLanes: 1, exitLanes: 1, crossing: false }, {}, {}, {}],
      }),
    (l: RoundaboutLayout) =>
      expect(l.arms.map((a) => [a.entryLanes, a.exitLanes, a.crossing])).toEqual([
        [1, 1, false],
        [2, 2, true],
        [2, 2, true],
        [2, 2, true],
      ]),
  ];
  for (const [i, command] of edits.entries()) {
    const before = editor.city;
    const result = editor.apply(command);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const after = editor.city;
    expected[i]!(layout(after));
    expect(editor.history).toHaveLength(i + 2);
    expect(editor.undo()?.ok).toBe(true);
    expect({ ...editor.city, version: before.version }).toEqual(before);
    expect(editor.redo()?.ok).toBe(true);
    expect({ ...editor.city, version: after.version }).toEqual(after);
    expect(layout(saved(after))).toEqual(layout(after));
  }
  expect(editor.city.nodes[nodeId]!.pos).toEqual({ x: 250, y: 236 });
  const reopened = createEditor(saved(editor.city));
  const record = reopened.city.nodes[nodeId]!.roundabout!;
  for (const id of record.ringRoads) expect(reopened.city.roads[id]!.lanes).toHaveLength(2);
  expect(reopened.apply(remove).ok).toBe(true);
  const { pos, ...junction } = reopened.city.nodes[nodeId]!;
  expect({ ...junction, pos: city.nodes[nodeId]!.pos }).toEqual(city.nodes[nodeId]);
  expect(pos.x).toBeCloseTo(250, 3);
  expect(pos.y).toBeCloseTo(236, 3);
});

test('T12 a two-lane ring takes every exit from the outer lane and moves out before it', () => {
  const editor = createEditor(grid5x5());
  expect(editor.apply(add).ok).toBe(true);
  expect(editor.apply({ kind: 'editRoundabout', nodeId, ringLanes: 2 }).ok).toBe(true);
  const { compiled, city } = editor;
  const ring = new Set(city.nodes[nodeId]!.roundabout!.ringRoads);
  const onRing = (lane: number) => ring.has(compiled.roads[compiled.lanes[lane]!.road]!.id);
  const kinds = new Set<string>();
  for (const movement of compiled.movements) {
    const from = onRing(movement.fromLane),
      to = onRing(movement.toLane);
    if (!from && !to) continue;
    const a = compiled.lanes[movement.fromLane]!.lane,
      b = compiled.lanes[movement.toLane]!.lane;
    kinds.add(from && to ? `ring ${a}>${b}` : from ? `exit from ${a}` : `entry to ${b}`);
  }
  expect([...kinds].sort()).toEqual([
    'entry to 0',
    'entry to 1',
    'exit from 1',
    'ring 0>0',
    'ring 0>1',
    'ring 1>1',
  ]);
});

test('T12 removal without a stored junction gives priority to the bigger road', () => {
  const city = createEditor(grid5x5()).city;
  for (const id of ['r:52', 'r:53', 'r:70', 'r:71']) city.roads[id]!.roadClass = 'secondary';
  const editor = createEditor(city);
  expect(editor.apply(add).ok).toBe(true);
  // An imported ring adopted later stores no original junction (TASK-389 phase 2).
  const adopted = structuredClone(editor.city);
  delete adopted.nodes[nodeId]!.roundabout!.restore;
  const reopened = createEditor(saved(adopted));
  expect(reopened.apply(remove).ok).toBe(true);
  const junction = reopened.city.nodes[nodeId]!;
  expect(junction.control).toBe('yield');
  expect(junction.signal).toBeNull();
  expect([...junction.minorRoads].sort()).toEqual(['r:64', 'r:69']);
  expect(
    reopened.apply({ kind: 'setControl', nodeId, control: 'stop', minorRoads: ['r:64'] }).ok,
  ).toBe(true);
});

test('T12 a v1 roundabout saved by main takes edits and still restores its signal', async () => {
  const fixture = new URL('./main-v1-roundabout.cityflows', import.meta.url);
  const opened = await openProject(await readFile(fixture));
  if (!opened.ok) throw new Error(opened.error);
  const editor = createEditor(opened.project.city);
  expect(layout(editor.city)).toMatchObject({ ringLanes: 1 });
  expect(editor.apply({ kind: 'editRoundabout', nodeId, ringLanes: 2 }).ok).toBe(true);
  expect(editor.apply({ kind: 'editRoundabout', nodeId, radiusM: 30 }).ok).toBe(true);
  expect(layout(editor.city)).toMatchObject({ radiusM: 30, ringLanes: 2 });
  expect(editor.apply(remove).ok).toBe(true);
  expect(editor.city.nodes[nodeId]).toEqual(grid5x5().nodes[nodeId]);
});

test('T12 roundabout edits reject lanes the approach lacks and radii without room', () => {
  const editor = createEditor(grid5x5());
  expect(editor.apply(add).ok).toBe(true);
  const arm = layout(editor.city).arms[0]!;
  const before = editor.city;
  expect(() =>
    editor.apply({ kind: 'editRoundabout', nodeId, arm: { roadId: arm.entry!, entryLanes: 3 } }),
  ).toThrow(/Entry lanes must be 1 to 2/);
  expect(() => editor.apply({ kind: 'editRoundabout', nodeId, ringLanes: 3 })).toThrow(/1 or 2/);
  expect(() => editor.apply({ kind: 'editRoundabout', nodeId, radiusM: 60 })).toThrow(
    /does not fit here: arm r:\d+ is \d+ m to a junction of 4 arms \(n:\d+\); the largest that fits is 52 m/,
  );
  expect(() =>
    editor.apply({ kind: 'editRoundabout', nodeId, arm: { roadId: 'r:1', crossing: false } }),
  ).toThrow(/not a leg/);
  expect(editor.city).toBe(before);
});
