import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { roundaboutFit } from '../../src/editor/commands/roundabout';
import { COMPACT_RADIUS_M } from '../../src/editor/commands/roundabout-fit';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { openProject } from '../../src/project/open';
import { newRoadNode } from '../../src/editor/commands/topology';

// TASK-389 phase 3: adding roundabouts at real junctions.

const nodeId = 'n:13';

test('T12 the fit names the largest radius and what stops a larger one', () => {
  const fit = roundaboutFit(grid5x5(), nodeId);
  // 120 m arms leave 52 m (2r + 15 < 120); the far junctions have four arms, so none is absorbed.
  expect(fit).toEqual({
    minM: COMPACT_RADIUS_M,
    maxM: 52,
    limit: 'arm r:52 is 120 m to a junction of 4 arms (n:8)',
  });
  // A building 30 m north-east of the centre caps the ring at 30 - 1.75 - 1.5.
  const city = grid5x5();
  const square = (x: number, y: number) => [
    { x, y },
    { x: x + 60, y },
    { x: x + 60, y: y - 60 },
    { x, y: y - 60 },
  ];
  city.context = { features: [{ kind: 'area', class: 'building', rings: [square(261.3, 218.8)] }] };
  const capped = roundaboutFit(city, nodeId);
  expect(capped.maxM).toBe(26.5);
  expect(capped.limit).toBe('building 30 m north-east');
  const editor = createEditor(city);
  expect(() => editor.apply({ kind: 'addRoundabout', nodeId, radiusM: 30 })).toThrow(
    'A 30 m ring does not fit here: building 30 m north-east; the largest that fits is 26.5 m',
  );
  expect(editor.apply({ kind: 'addRoundabout', nodeId, radiusM: 26.5 }).ok).toBe(true);
});

test('T12 compact rings go down to 13 m outer radius, one lane, never on a trunk road', () => {
  const editor = createEditor(grid5x5());
  expect(() => editor.apply({ kind: 'addRoundabout', nodeId, radiusM: 11 })).toThrow(
    'Roundabout radius must be at least 11.25 m (a compact ring, 13 m to its outer edge)',
  );
  expect(editor.apply({ kind: 'addRoundabout', nodeId, radiusM: COMPACT_RADIUS_M }).ok).toBe(true);
  const record = editor.city.nodes[nodeId]!.roundabout!;
  // Compact legs are 15 m: the seams stand 26.25 m from the centre.
  const ringNodes = new Set(record.ringRoads.map((id) => editor.city.roads[id]!.from));
  const leg = Object.values(editor.city.roads).find(
    (r) => ringNodes.has(r.to) && !record.ringRoads.includes(r.id),
  )!;
  const seam = editor.city.nodes[leg.from]!.pos;
  expect(Math.hypot(seam.x - 240, seam.y - 240)).toBeCloseTo(26.25, 1);
  expect(() => editor.apply({ kind: 'editRoundabout', nodeId, ringLanes: 2 })).toThrow(
    'A compact roundabout (under 20 m) has one lane',
  );
  const trunk = grid5x5();
  for (const id of ['r:52', 'r:53']) trunk.roads[id]!.roadClass = 'trunk';
  expect(roundaboutFit(trunk, nodeId).minM).toBe(20);
  expect(() => createEditor(trunk).apply({ kind: 'addRoundabout', nodeId, radiusM: 15 })).toThrow(
    'Roundabout radius must be at least 20 m (r:52 is a trunk road)',
  );
});

test('T12 a short arm to a simple junction is absorbed into the ring; a signalised one refuses', () => {
  const city = grid5x5();
  // Split the north arm 15 m from the centre and hang a one-way side street (from the north-west)
  // off the split: a T.
  const editor = createEditor(city);
  expect(editor.apply({ kind: 'splitRoad', roadId: 'r:52', atM: 105 }).ok).toBe(true);
  const tee = Object.values(editor.city.nodes).find(
    (n) => n.pos.x === 240 && Math.abs(n.pos.y - 225) < 1e-6,
  )!.id;
  const start = { x: 180, y: 165 };
  const added = editor.apply({
    kind: 'addRoad',
    newNodes: [newRoadNode(start)],
    road: {
      ...editor.city.roads['r:64']!,
      from: `n:${editor.city.nextId}`,
      to: tee,
      centerline: [start, editor.city.nodes[tee]!.pos],
      streetGroupId: null,
      lateralOffsetM: 0,
    },
  });
  expect(added.ok).toBe(true);
  const base = editor.city;
  const fit = roundaboutFit(base, nodeId);
  expect(fit.maxM).not.toBeNull();
  const radius = fit.maxM!;
  const built = createEditor(base);
  expect(built.apply({ kind: 'addRoundabout', nodeId, radiusM: radius }).ok).toBe(true);
  // The T is gone: its roads are arms of the roundabout and the short road went with it.
  expect(built.city.nodes[tee]).toBeUndefined();
  const record = built.city.nodes[nodeId]!.roundabout!;
  const legs = Object.values(built.city.roads).filter(
    (r) =>
      !record.ringRoads.includes(r.id) &&
      record.ringRoads.some((id) => [r.from, r.to].includes(built.city.roads[id]!.from)),
  );
  expect(legs.length).toBeGreaterThan(8);
  // A signal at the T keeps it out of the ring: refused with the reason.
  const signalled = structuredClone(base);
  signalled.nodes[tee] = {
    ...signalled.nodes[tee]!,
    control: 'signal',
    signal: structuredClone(grid5x5().nodes[nodeId]!.signal!),
  };
  signalled.nodes[tee]!.signal!.phases = [{ durationS: 30, groups: [] }];
  expect(roundaboutFit(signalled, nodeId).limit).toMatch(/to a signalised junction \(n:\d+\)/);
});

test('T12 real junctions: Munich n:504 fits compact, Luebeck n:1286 absorbs n:16', async () => {
  const open = async (id: string) => {
    const opened = await openProject(await readFile(`fixtures/projects/${id}.cityflows.json`));
    if (!opened.ok) throw new Error(opened.error);
    return opened.project.city;
  };
  expect(roundaboutFit(await open('munich'), 'n:504')).toMatchObject({ maxM: 12.5 });
  const luebeck = await open('luebeck');
  expect(roundaboutFit(luebeck, 'n:1286')).toMatchObject({ maxM: 12.5 });
  const editor = createEditor(luebeck);
  expect(editor.apply({ kind: 'addRoundabout', nodeId: 'n:1286', radiusM: 12.5 }).ok).toBe(true);
  expect(editor.city.nodes['n:16']).toBeUndefined();
  expect(editor.undo()?.ok).toBe(true);
  expect({ ...editor.city, version: luebeck.version }).toEqual(luebeck);
  // York n:688 (George Street) fitted with 10 m compact legs; with 15 m ones, n:694 lies outside.
  expect(roundaboutFit(await open('york'), 'n:688').maxM).toBeNull();
});

test('T12 a ring never cuts rail or tram tracks at its grade', () => {
  const city = grid5x5();
  const line = [
    { x: 200, y: 300 },
    { x: 300, y: 200 },
  ];
  city.rail = {
    nodes: {},
    tracks: { 't:1': { id: 't:1', from: 'a', to: 'b', line, kind: 'tram', layer: 0 } },
    platforms: {},
  } as unknown as NonNullable<typeof city.rail>;
  // The track passes the centre 14 m away: a 9.5 m ring (and its kerb) would still cut it.
  const fit = roundaboutFit(city, nodeId);
  expect(fit.maxM).toBeNull();
  expect(fit.limit).toBe('tram tracks 14 m south-east');
});
