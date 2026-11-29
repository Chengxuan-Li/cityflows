import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { importedRings, roundaboutLayout } from '../../src/editor/commands/roundabout';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { openProject } from '../../src/project/open';
import { citySchema, type City } from '../../src/schema';

// TASK-389 phase 2: imported OSM rings are recognised by shape, edited and removed; the first
// edit adopts a ring (a new center node with a record and no stored junction).

async function open(id: string): Promise<City> {
  const opened = await openProject(await readFile(`fixtures/projects/${id}.cityflows.json`));
  if (!opened.ok) throw new Error(opened.error);
  return opened.project.city;
}
const saved = (city: City) => citySchema.parse(JSON.parse(JSON.stringify(city)));
const sindelfingen = open('sindelfingen');

test('T12 imported rings are found by shape: four in Sindelfingen, one in York, none on the grid', async () => {
  const city = await sindelfingen;
  // Sindelfingen's seven `junction=roundabout` ways make four rings.
  expect(importedRings(city).map((ring) => ring[0]!.id)).toEqual([
    'r:120',
    'r:191',
    'r:212',
    'r:1068',
  ]);
  const york = importedRings(await open('york'));
  expect(york.map((ring) => ring.map((road) => road.id).sort())).toEqual([
    ['r:218', 'r:220', 'r:221'],
  ]);
  expect(importedRings(grid5x5())).toEqual([]);
  // Reading a ring adopts nothing.
  const before = JSON.stringify(city);
  const layout = roundaboutLayout(city, { ringRoadId: 'r:193' });
  expect(layout).toMatchObject({ radiusM: 11.6, ringLanes: 1 });
  expect(layout.arms.map((arm) => [arm.entry, arm.exit])).toEqual([
    ['r:503', 'r:502'],
    ['r:163', 'r:162'],
    ['r:1045', 'r:1046'],
    ['r:590', 'r:591'],
  ]);
  expect(JSON.stringify(city)).toBe(before);
});

test('T12 the first edit adopts an imported ring; undo, save and load keep it exact', async () => {
  const city = await sindelfingen;
  const editor = createEditor(city);
  const ringRoadId = 'r:191';
  const result = editor.apply({
    kind: 'editRoundabout',
    ringRoadId,
    arm: { roadId: 'r:503', crossing: false },
  });
  expect(result.ok).toBe(true);
  const centerId = `n:${city.nextId}`;
  const center = editor.city.nodes[centerId]!;
  expect(center.roundabout).toEqual({
    radiusM: 11.6,
    ringRoads: ['r:191', 'r:193', 'r:195', 'r:196'],
  });
  expect(
    Object.values(editor.city.roads).some((r) => r.from === centerId || r.to === centerId),
  ).toBe(false);
  expect(editor.city.roads['r:503']!.crossings).toEqual({ end: false });
  // A crossing edit keeps the ring's mapped turn rules and controls.
  for (const id of ['n:189', 'n:160', 'n:192', 'n:194'])
    expect(editor.city.nodes[id]).toEqual(city.nodes[id]);
  // Later edits address the same roundabout by the ring road or the new center.
  expect(editor.apply({ kind: 'editRoundabout', ringRoadId, ringLanes: 2 }).ok).toBe(true);
  expect(editor.city.nodes[`n:${city.nextId + 1}`]).toBeUndefined();
  for (const id of center.roundabout!.ringRoads)
    expect(editor.city.roads[id]!.lanes).toHaveLength(2);
  const reopened = createEditor(saved(editor.city));
  expect(roundaboutLayout(reopened.city, { nodeId: centerId })).toEqual(
    roundaboutLayout(editor.city, { ringRoadId }),
  );
  expect(editor.undo()?.ok).toBe(true);
  expect(editor.undo()?.ok).toBe(true);
  expect({ ...editor.city, version: city.version }).toEqual(city);
  expect(editor.redo()?.ok).toBe(true);
  expect(editor.city.nodes[centerId]!.roundabout!.restore).toBeUndefined();
});

test('T12 edits that would distort an imported ring are refused with the reason', async () => {
  const city = await sindelfingen;
  const editor = createEditor(city);
  const apply = (command: Parameters<typeof editor.apply>[0]) => () => editor.apply(command);
  expect(apply({ kind: 'editRoundabout', ringRoadId: 'r:212', ringLanes: 2 })).toThrow(
    'Two ring lanes need a radius of at least 10 m (this ring has 6.7 m)',
  );
  expect(apply({ kind: 'editRoundabout', ringRoadId: 'r:212', radiusM: 25 })).toThrow(
    /too little road for the approach legs: r:\d+ is \d+ m, a 25 m ring needs more than 65 m/,
  );
  expect(apply({ kind: 'editRoundabout', ringRoadId: 'r:191', radiusM: 25 })).toThrow(
    'A 25 m ring would run into a building 23 m north-east of its centre',
  );
  expect(apply({ kind: 'editRoundabout', ringRoadId: 'r:1068', pos: { x: -650, y: 0 } })).toThrow(
    'Moving rebuilds the ring at least 20 m in radius (this one is 11.6 m): set a radius first',
  );
  expect(
    apply({
      kind: 'editRoundabout',
      ringRoadId: 'r:1068',
      arm: { roadId: 'r:878', entryLanes: 3 },
    }),
  ).toThrow('Entry lanes must be 1 to 2');
  expect(apply({ kind: 'editRoundabout', ringRoadId: 'r:162', ringLanes: 2 })).toThrow(
    'Road r:162 is not part of a roundabout ring',
  );
  // A ring with a motorway ramp arm takes no crossing there.
  const ramp = structuredClone(city);
  ramp.roads['r:502']!.roadClass = 'ramp';
  expect(() =>
    createEditor(ramp).apply({
      kind: 'editRoundabout',
      ringRoadId: 'r:191',
      arm: { roadId: 'r:502', crossing: true },
    }),
  ).toThrow('No walk crossing on r:502: a ramp has none');
  expect(editor.canUndo).toBe(false);
});

test('T12 removing an imported ring gives priority to the bigger road, or a signal', async () => {
  const city = await sindelfingen;
  const editor = createEditor(city);
  expect(editor.apply({ kind: 'removeRoundabout', ringRoadId: 'r:120' }).ok).toBe(true);
  const junction = editor.city.nodes[`n:${city.nextId}`]!;
  expect(junction).toMatchObject({ control: 'yield', signal: null });
  // The residential arms keep priority over the service arms.
  for (const id of junction.minorRoads) expect(editor.city.roads[id]!.roadClass).toBe('service');
  for (const id of ['r:120', 'r:122', 'r:124', 'r:1235'])
    expect(editor.city.roads[id]).toBeUndefined();
  expect(editor.undo()?.ok).toBe(true);
  expect({ ...editor.city, version: city.version }).toEqual(city);

  // A signalised entry on the ring leaves a signalised junction.
  const signalled = structuredClone(city);
  const entry = signalled.nodes['n:160']!;
  signalled.nodes['n:160'] = {
    ...entry,
    control: 'signal',
    minorRoads: [],
    signal: {
      offsetS: 0,
      amberS: 3,
      allRedS: 1,
      phases: [
        { durationS: 20, groups: [{ from: 'r:163', to: 'r:193' }] },
        { durationS: 20, groups: [{ from: 'r:191', to: 'r:193' }] },
      ],
    },
  };
  const withSignal = createEditor(signalled);
  expect(withSignal.apply({ kind: 'removeRoundabout', ringRoadId: 'r:191' }).ok).toBe(true);
  const removed = withSignal.city.nodes[`n:${city.nextId}`]!;
  expect(removed.control).toBe('signal');
  expect(removed.signal!.phases.length).toBeGreaterThan(1);
});

test('T12 a York mini-roundabout is not a ring: the tool refuses to build one over the buildings round it', async () => {
  const york = await open('york');
  expect(york.nodes['n:209']!.provenance.inferred).toContain('miniRoundabout');
  expect(() =>
    createEditor(york).apply({ kind: 'addRoundabout', nodeId: 'n:209', radiusM: 20 }),
  ).toThrow('A 20 m ring would run into a building 14 m north of its centre');
});

test('T12 a rebuilt imported ring keeps its access, class and speed', async () => {
  const city = structuredClone(await sindelfingen);
  // Without the buildings north-east of it, ring r:191 has room for 25 m.
  city.context = { features: (city.context?.features ?? []).filter((f) => f.class !== 'building') };
  const editor = createEditor(city);
  expect(editor.apply({ kind: 'editRoundabout', ringRoadId: 'r:191', radiusM: 25 }).ok).toBe(true);
  const center = editor.city.nodes[`n:${city.nextId}`]!;
  expect(center.roundabout!.radiusM).toBe(25);
  for (const id of center.roundabout!.ringRoads)
    expect(editor.city.roads[id]).toMatchObject({
      access: { all: 'private' },
      roadClass: 'residential',
      speedLimitMps: city.roads['r:191']!.speedLimitMps,
    });
});

test('T12 a ring with two lanes on part of it keeps them until its lanes are set', async () => {
  const city = structuredClone(await sindelfingen);
  const road = city.roads['r:193']!;
  road.lanes = [road.lanes[0]!, { ...road.lanes[0]! }];
  const editor = createEditor(city);
  expect(roundaboutLayout(city, { ringRoadId: 'r:191' }).ringLanes).toBe(2);
  const crossing = {
    kind: 'editRoundabout',
    ringRoadId: 'r:191',
    arm: { roadId: 'r:503', crossing: false },
  } as const;
  expect(editor.apply(crossing).ok).toBe(true);
  expect(editor.city.roads['r:191']!.lanes).toHaveLength(1);
  expect(editor.city.roads['r:193']!.lanes).toHaveLength(2);
  expect(editor.apply({ kind: 'editRoundabout', ringRoadId: 'r:191', ringLanes: 1 }).ok).toBe(true);
  for (const id of ['r:191', 'r:193', 'r:195', 'r:196'])
    expect(editor.city.roads[id]!.lanes).toHaveLength(1);
});
