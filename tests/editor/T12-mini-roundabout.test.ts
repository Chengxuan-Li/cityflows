import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { miniRoundaboutFit, roundaboutFit } from '../../src/editor/commands/roundabout';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile, type CompiledCity } from '../../src/network';
import { openProject } from '../../src/project/open';
import { citySchema, type City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-395: mini-roundabouts in the Roundabout tool: the node flag of TASK-269 added, removed and
// converted to and from a ring, each one undoable command that survives save and load.

const nodeId = 'n:13';
const saved = (city: City) => citySchema.parse(JSON.parse(JSON.stringify(city)));
async function open(id: string): Promise<City> {
  const opened = await openProject(await readFile(`fixtures/projects/${id}.cityflows.json`));
  if (!opened.ok) throw new Error(opened.error);
  return opened.project.city;
}
function compiledNode(
  city: City,
  id: string,
): { compiled: CompiledCity; node: CompiledCity['nodes'][number] } {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const { compiled } = result;
  return { compiled, node: compiled.nodes[compiled.index.node.get(id)!]! };
}
const same = (a: City, b: City) => ({ ...a, version: b.version, nextId: b.nextId });

test('T12 a mini-roundabout replaces the signal, every entry gives way, and survives save and load', () => {
  const city = createEditor(grid5x5()).city;
  const editor = createEditor(city);
  const result = editor.apply({ kind: 'addMiniRoundabout', nodeId });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  const node = editor.city.nodes[nodeId]!;
  expect(node).toMatchObject({ control: 'yield', signal: null });
  expect(node.provenance.inferred).toContain('miniRoundabout');
  const entries = Object.values(city.roads).filter((road) => road.to === nodeId);
  expect([...node.minorRoads].sort()).toEqual(entries.map((road) => road.id).sort());
  // No road is built or moved.
  expect(editor.city.roads).toEqual(city.roads);

  const reopened = createEditor(saved(editor.city));
  const { compiled, node: mini } = compiledNode(reopened.city, nodeId);
  expect(mini.miniRoundabout).toBe(true);
  expect(new Set(mini.movements.map((i) => compiled.movements[i]!.priority))).toEqual(new Set([0]));

  expect(editor.undo()?.ok).toBe(true);
  expect({ ...editor.city, version: city.version }).toEqual(city);
  expect(editor.redo()?.ok).toBe(true);
  expect(editor.city.nodes[nodeId]).toEqual(node);
  expect(() => editor.apply({ kind: 'addMiniRoundabout', nodeId })).toThrow(/already a mini/);

  // Removal: the flag goes and the bigger road has priority (all equal on the grid: none yields).
  expect(reopened.apply({ kind: 'removeRoundabout', nodeId }).ok).toBe(true);
  const removed = reopened.city.nodes[nodeId]!;
  expect(removed).toMatchObject({ control: 'uncontrolled', minorRoads: [], signal: null });
  expect(removed.provenance.inferred).toBeUndefined();
  expect(compiledNode(reopened.city, nodeId).node.miniRoundabout).toBeUndefined();
  expect(reopened.undo()?.ok).toBe(true);
  expect(reopened.city.nodes[nodeId]).toEqual(node);
});

test('T12 removing a mini-roundabout gives priority to the bigger road, keeping turn rules', () => {
  const city = grid5x5();
  for (const id of ['r:52', 'r:53', 'r:70', 'r:71']) city.roads[id]!.roadClass = 'secondary';
  const editor = createEditor(city);
  expect(editor.apply({ kind: 'addMiniRoundabout', nodeId }).ok).toBe(true);
  const rules = editor.city.nodes[nodeId]!.turnRules;
  expect(editor.apply({ kind: 'removeRoundabout', nodeId }).ok).toBe(true);
  const junction = editor.city.nodes[nodeId]!;
  expect(junction.control).toBe('yield');
  expect([...junction.minorRoads].sort()).toEqual(['r:64', 'r:69']);
  expect(junction.turnRules).toEqual(rules);
  expect(compiledNode(editor.city, nodeId).node.miniRoundabout).toBeUndefined();
});

test('T12 a mini-roundabout converts to a ring and back, one undoable step each', () => {
  const city = grid5x5();
  const editor = createEditor(city);
  expect(editor.apply({ kind: 'addMiniRoundabout', nodeId }).ok).toBe(true);
  const mini = editor.city;
  // Mini to ring: the ring stores the mini as the junction it replaced.
  expect(editor.apply({ kind: 'addRoundabout', nodeId, radiusM: 25 }).ok).toBe(true);
  const ring = editor.city.nodes[nodeId]!;
  expect(ring.roundabout?.restore?.control).toBe('yield');
  expect(compiledNode(editor.city, nodeId).node.miniRoundabout).toBeUndefined();
  const withRing = saved(editor.city);
  expect(editor.undo()?.ok).toBe(true);
  expect(same(editor.city, mini)).toEqual(mini);
  expect(editor.redo()?.ok).toBe(true);
  // Removing the ring gives the mini back.
  const removing = createEditor(withRing);
  expect(removing.apply({ kind: 'removeRoundabout', nodeId }).ok).toBe(true);
  expect(same(removing.city, mini)).toEqual(mini);
  // Ring to mini in one command, the ring's roads restored.
  const converting = createEditor(withRing);
  expect(converting.apply({ kind: 'addMiniRoundabout', nodeId }).ok).toBe(true);
  expect(same(converting.city, mini)).toEqual(mini);
  expect(converting.undo()?.ok).toBe(true);
  expect(converting.city.nodes[nodeId]!.roundabout).toBeDefined();

  // A ring built on a plain junction becomes a mini the same way.
  const plain = createEditor(grid5x5());
  expect(plain.apply({ kind: 'addRoundabout', nodeId, radiusM: 25 }).ok).toBe(true);
  expect(plain.apply({ kind: 'addMiniRoundabout', nodeId }).ok).toBe(true);
  expect(same(plain.city, mini)).toEqual(mini);
});

test('T12 a mini-roundabout refuses fast, wide, busy-class, grouped, tracked and two-arm junctions', () => {
  const refusal = (city: City, id = nodeId) => {
    const fit = miniRoundaboutFit(city, id);
    return fit.ok ? null : fit.reason;
  };
  const city = grid5x5();
  expect(refusal(city)).toBeNull();
  expect(refusal(city, 'n:1')).toBe('a mini-roundabout has three or four arms (n:1 has 2)');
  const fast = grid5x5();
  fast.roads['r:52']!.speedLimitMps = 60 / 3.6;
  expect(refusal(fast)).toBe('r:52 is 60 km/h (50 km/h at most)');
  fast.markingTheme = 'uk';
  fast.roads['r:52']!.speedLimitMps = 40 * 0.44704;
  expect(refusal(fast)).toBe('r:52 is 40 mph (30 mph at most)');
  const wide = grid5x5();
  const lane = wide.roads['r:52']!.lanes[0]!;
  wide.roads['r:52']!.lanes = [lane, { ...lane }, { ...lane }];
  expect(refusal(wide)).toBe('r:52 has 3 lanes (2 at most)');
  const trunk = grid5x5();
  trunk.roads['r:52']!.roadClass = 'trunk';
  expect(refusal(trunk)).toBe('r:52 is a trunk');
  const tracked = grid5x5();
  tracked.rail = {
    nodes: {},
    tracks: {
      't:1': {
        id: 't:1',
        from: 'a',
        to: 'b',
        kind: 'tram',
        layer: 0,
        line: [
          { x: 200, y: 245 },
          { x: 300, y: 245 },
        ],
      },
    },
    platforms: {},
  } as unknown as NonNullable<City['rail']>;
  expect(refusal(tracked)).toBe('tram tracks 5 m away');
  const editor = createEditor(grid5x5());
  expect(editor.apply({ kind: 'joinJunctions', nodeIds: ['n:13', 'n:14'] }).ok).toBe(true);
  const group = Object.keys(editor.city.junctionGroups ?? {})[0]!;
  expect(refusal(editor.city)).toBe(`n:13 is in junction group ${group}: take it out first`);
  const before = editor.city;
  expect(() => editor.apply({ kind: 'addMiniRoundabout', nodeId })).toThrow(
    /No mini-roundabout here: n:13 is in junction group/,
  );
  expect(editor.city).toBe(before);
});

test(
  'T12 York: an imported mini-roundabout is removed, added back, and no ring fits there',
  async () => {
    const york = await open('york');
    const editor = createEditor(york);
    const imported = york.nodes['n:209']!;
    expect(compiledNode(york, 'n:209').node.miniRoundabout).toBe(true);
    expect(editor.apply({ kind: 'removeRoundabout', nodeId: 'n:209' }).ok).toBe(true);
    const junction = editor.city.nodes['n:209']!;
    // The tertiary road keeps priority; the residential arm gives way (the service arm only leaves).
    const minor = junction.minorRoads.map((id) => york.roads[id]!.roadClass);
    expect(junction.control).toBe('yield');
    expect(minor).toEqual(['residential']);
    expect(junction.provenance.inferred ?? []).not.toContain('miniRoundabout');
    expect(compiledNode(editor.city, 'n:209').node.miniRoundabout).toBeUndefined();
    expect(editor.undo()?.ok).toBe(true);
    expect(editor.city.nodes['n:209']).toEqual(imported);
    expect(editor.redo()?.ok).toBe(true);
    expect(editor.apply({ kind: 'addMiniRoundabout', nodeId: 'n:209' }).ok).toBe(true);
    expect(compiledNode(editor.city, 'n:209').node.miniRoundabout).toBe(true);
    // A ring would run into the buildings round it (TASK-389).
    expect(roundaboutFit(york, 'n:209').maxM).toBeNull();
    // Opening and compiling York took 64 s on CI on 2026-12-07 (TASK-432's lot bays): allow 180 s.
  },
  limit(180_000),
);
