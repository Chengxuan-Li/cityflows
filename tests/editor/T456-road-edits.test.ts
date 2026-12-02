import { describe, expect, test, vi } from 'vitest';
import { createEditor, type Editor } from '../../src/editor';
import { dispatch } from '../../src/editor/commands';
import { compile } from '../../src/network';
import { transitTown } from '../../src/fixtures/transit-plan';
import type { Lane, Command, DrivingSide, RoadId, TransitStopId } from '../../src/schema';

const hands = ['right', 'left'] as const;

// TASK-480: counts the compiles an edit makes to carry the plan.
vi.mock('../../src/network', async (original) => {
  const network = await original<typeof import('../../src/network')>();
  return { ...network, compile: vi.fn(network.compile) };
});

function town(side: DrivingSide) {
  const { city, lines } = transitTown(side);
  const editor = createEditor(city);
  const nodeAt = (x: number, y: number) =>
    Object.values(city.nodes).find((n) => n.pos.x === 120 * x && n.pos.y === 120 * y)!.id;
  /** The road between two grid corners. */
  const road = (ax: number, ay: number, bx: number, by: number) =>
    Object.values(city.roads).find((r) => r.from === nodeAt(ax, ay) && r.to === nodeAt(bx, by))!.id;
  const east = [0, 1, 2, 3].map((x) => road(x, 3, x + 1, 3));
  const stopOf = (line: keyof typeof lines, i: number, pattern = 0) =>
    city.transit.lines[lines[line]]!.patterns[pattern]!.stops[i]!.stop;
  return { city, editor, lines, road, nodeAt, east, stopOf };
}
type Town = ReturnType<typeof town>;

/** Applies the command, and checks that undo and redo give the plan back to the byte. */
function applied(editor: Editor, command: Command) {
  const plan = () => JSON.stringify(editor.city.transit);
  const before = editor.city;
  const was = plan();
  const result = editor.apply(command);
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
  const now = plan();
  editor.undo();
  expect(plan()).toBe(was);
  expect(editor.city.roads).toEqual(before.roads);
  expect(editor.city.nodes).toEqual(before.nodes);
  editor.redo();
  expect(plan()).toBe(now);
  const warnings = result.diagnostics.filter((d) => d.code.startsWith('transit_'));
  expect(warnings.every((d) => d.severity === 'warning')).toBe(true);
  return { codes: warnings.map((d) => d.code), warnings };
}
const stop = (editor: Editor, id: TransitStopId) => {
  const transit = editor.compiled.transit!;
  return transit.stops[transit.index.stop.get(id)!]!;
};
const path = ({ editor, lines }: Town, pattern = 0): RoadId[] => {
  const { path } = editor.city.transit!.lines[lines.cross]!.patterns[pattern]!;
  if (path?.kind !== 'roads') throw new Error('not bound');
  return path.roads;
};
const off = (editor: Editor) =>
  editor.compiled.transit!.lines.filter((line) => line.off.length).map((line) => line.name);
/** Right of travel positive: where the kerb is of the stop. */
const kerbSide = (editor: Editor, id: TransitStopId) => {
  const { pos, kerb, heading } = stop(editor, id);
  return -Math.sin(heading!) * (kerb!.x - pos!.x) + Math.cos(heading!) * (kerb!.y - pos!.y);
};

describe.for(hands)('a split keeps the stop where it stood, %s-hand', (side) => {
  test.for([
    [30, 'after'],
    [90, 'before'],
  ] as const)('split at %s m: the stop is %s it', ([atM, where]) => {
    const t = town(side);
    const { editor, east, stopOf } = t;
    const ids = [0, 1, 2].map((i) => stopOf('cross', i));
    const before = ids.map((id) => stop(editor, id));
    const known = new Set(Object.keys(editor.city.roads));
    for (const i of [0, 1, 3]) {
      // The bus stops at x = 60 of each street; the opposite one splits with it.
      const { codes } = applied(editor, { kind: 'splitRoad', roadId: east[i]!, atM });
      expect(codes).toEqual([]);
    }
    const half = (road: RoadId) =>
      Object.values(editor.city.roads).find(
        (r) =>
          !known.has(r.id) &&
          r.from === editor.city.roads[road]!.to &&
          r.to !== editor.city.roads[road]!.from &&
          r.centerline[0]!.y === r.centerline.at(-1)!.y,
      )!.id;
    const now = ids.map((id) => stop(editor, id));
    now.forEach((s, i) => {
      expect(s.pos!.x).toBeCloseTo(before[i]!.pos!.x, 6);
      expect(s.pos!.y).toBeCloseTo(before[i]!.pos!.y, 6);
      const at = editor.city.transit!.stops[s.id]!.at;
      const road = east[[0, 1, 3][i]!]!;
      expect(at).toMatchObject({ kind: 'road', roadId: where === 'after' ? half(road) : road });
      expect(kerbSide(editor, s.id) > 0).toBe(side === 'right');
    });
    // The ends of the binding path are the roads of the end stops; the middle has both halves.
    const halves = east.map((id, i) => (i === 2 ? [id] : [id, half(id)]));
    const expected =
      where === 'after'
        ? [halves[0]![1]!, ...halves[1]!, ...halves[2]!, ...halves[3]!]
        : [...halves[0]!, ...halves[1]!, ...halves[2]!, halves[3]![0]!];
    expect(path(t)).toEqual(expected);
    expect(off(editor)).toEqual([]);

    // Merged again, it is the plan it was.
    for (const i of [0, 1, 3])
      expect(
        applied(editor, { kind: 'mergeRoads', roadId: east[i]!, otherRoadId: half(east[i]!) })
          .codes,
      ).toEqual([]);
    expect(path(t)).toEqual(east);
    ids.forEach((id, i) => {
      expect(stop(editor, id).pos!.x).toBeCloseTo(before[i]!.pos!.x, 6);
      expect(editor.city.transit!.stops[id]!.at).toMatchObject({ roadId: east[[0, 1, 3][i]!] });
    });
  });

  test('a moved junction leaves the stops on their streets', () => {
    const t = town(side);
    const { editor, nodeAt, east, stopOf } = t;
    const id = stopOf('cross', 0);
    const was = stop(editor, id).pos!;
    const { codes } = applied(editor, {
      kind: 'moveNode',
      nodeId: nodeAt(1, 3),
      pos: { x: 120, y: 380 },
    });
    expect(new Set(codes)).toEqual(new Set(['transit_stop_moved']));
    expect(off(editor)).toEqual([]);
    expect(path(t)).toEqual(east);
    expect(stop(editor, id).pos!.x).toBeCloseTo(was.x, -1);
    expect(stop(editor, id).pos!.y).toBeGreaterThan(365);
    expect(editor.city.transit!.stops[id]!.provenance).toEqual({ source: 'generated' });
  });

  test('a roundabout on its street: the line drives round it', () => {
    const t = town(side);
    const { editor, nodeAt } = t;
    applied(editor, { kind: 'addRoundabout', nodeId: nodeAt(3, 3), radiusM: 20 });
    expect(off(editor)).toEqual([]);
    const ring = editor.city.nodes[nodeAt(3, 3)]!.roundabout!.ringRoads;
    expect(path(t).some((id) => ring.includes(id))).toBe(true);
    applied(editor, { kind: 'removeRoundabout', nodeId: nodeAt(3, 3) });
    expect(off(editor)).toEqual([]);
  });
});

describe.for(hands)(
  'a deleted road re-routes its lines or turns them off with a warning, %s-hand',
  (side) => {
    test('a street a line only drives: another way, and the rest of its way stays', () => {
      const t = town(side);
      const { editor, east, lines } = t;
      const { codes, warnings } = applied(editor, { kind: 'deleteRoad', roadId: east[2]! });
      expect(codes).toEqual(['transit_path_rerouted']);
      expect(warnings[0]!.refs[0]).toBe(lines.cross);
      expect(off(editor)).toEqual([]);
      const now = path(t);
      expect(now).not.toContain(east[2]);
      expect(now.slice(0, 2)).toEqual(east.slice(0, 2));
      expect(now.at(-1)).toBe(east[3]);
      expect(now.length).toBeGreaterThan(4);
      // The line is as it was made, and its other direction untouched.
      expect(editor.city.transit!.lines[lines.cross]!.provenance).toEqual({ source: 'generated' });
      expect(editor.city.transit!.lines[lines.cross]!.patterns[1]).toBe(
        t.city.transit.lines[lines.cross]!.patterns[1],
      );
    });

    test('a street a line is routed over: it says so as well', () => {
      const { editor, east, lines, city } = town(side);
      const { id, stops, service } = city.transit.lines[lines.cross]!.patterns[0]!;
      applied(editor, {
        kind: 'setPattern',
        lineId: lines.cross,
        patternId: id,
        pattern: { stops, service, turn: { kind: 'loop' } },
      });
      const { codes, warnings } = applied(editor, { kind: 'deleteRoad', roadId: east[2]! });
      expect(codes).toEqual(['transit_path_rerouted']);
      expect(warnings[0]!.refs).toEqual([lines.cross, id]);
      expect(editor.city.transit!.lines[lines.cross]!.patterns[0]!.path).toBeUndefined();
      expect(off(editor)).toEqual([]);
    });

    test('a street with a stop: the stop goes, the line calls at its others', () => {
      const t = town(side);
      const { editor, east, stopOf, lines } = t;
      const gone = stopOf('cross', 1);
      applied(editor, {
        kind: 'setDisruption',
        disruption: { kind: 'closeStop', stop: gone, fromS: 0, toS: 3600 },
      });
      const { codes, warnings } = applied(editor, { kind: 'deleteRoad', roadId: east[1]! });
      expect(codes.sort()).toEqual(['transit_path_rerouted', 'transit_stop_removed']);
      expect(warnings.find((d) => d.code === 'transit_stop_removed')!.refs).toEqual([
        gone,
        east[1],
        lines.cross,
      ]);
      const plan = editor.city.transit!;
      expect(plan.stops[gone]).toBeUndefined();
      expect(plan.disruptions).toBeUndefined();
      expect(plan.lines[lines.cross]!.patterns[0]!.stops).toHaveLength(2);
      expect(off(editor)).toEqual([]);
      expect(path(t)[0]).toBe(east[0]);
      expect(path(t).at(-1)).toBe(east[3]);
    });

    test('no way is left: the line is off with a warning, and stays in the plan', () => {
      const t = town(side);
      const { editor, east, lines, road } = t;
      // Every other way into the last street of the line.
      const into = [road(3, 2, 3, 3), road(3, 4, 3, 3), east[2]!];
      const { warnings } = applied(editor, {
        kind: 'batch',
        label: 'Delete streets',
        commands: into.map((roadId): Command => ({ kind: 'deleteRoad', roadId })),
      });
      // Coming back from the far end, a bus has only a U-turn, which a line does not make.
      expect(off(editor)).toEqual(['1']);
      expect(
        warnings.some((d) => d.code === 'transit_path_broken' && d.refs[0] === lines.cross),
      ).toBe(true);
      const line = editor.city.transit!.lines[lines.cross]!;
      expect(line.patterns[0]!.path).toBeUndefined();
      expect(line.patterns.map((p) => p.stops.length)).toEqual([3, 3]);
      // It comes back with a way.
      const old = t.city.roads[into[2]!]!;
      editor.apply({ kind: 'addRoad', road: old, newNodes: [] });
      expect(off(editor)).toEqual([]);
    });

    test('a street closed to buses, and one direction of a street taken away', () => {
      const t = town(side);
      const { editor, east } = t;
      expect(
        applied(editor, { kind: 'setRoadAccess', roadId: east[2]!, access: { bus: 'no' } }).codes,
      ).toEqual(['transit_path_rerouted']);
      expect(path(t)).not.toContain(east[2]);
      expect(off(editor)).toEqual([]);
      const u = town(side);
      const street = u.city.roads[u.east[1]!]!;
      const back = Object.values(u.city.roads).find(
        (r) => r.streetGroupId === street.streetGroupId && r.id !== street.id,
      )!;
      const gone = u.stopOf('cross', 1);
      const { codes } = applied(u.editor, {
        kind: 'setStreetDirection',
        streetGroupId: street.streetGroupId!,
        direction: back.id,
      });
      expect(codes).toContain('transit_stop_removed');
      expect(u.editor.city.transit!.stops[gone]).toBeUndefined();
      expect(off(u.editor)).toEqual([]);
    });

    test('a depot goes with its road, stays on its half of a split', () => {
      const { editor, road, lines, city } = town(side);
      const [depot] = Object.keys(city.transit.depots);
      const at = road(2, 4, 3, 4);
      applied(editor, {
        kind: 'setDepot',
        depotId: depot!,
        depot: { at: { roadId: at, lane: 0, positionM: 80 }, capacity: null },
      });
      applied(editor, { kind: 'splitRoad', roadId: at, atM: 40 });
      const now = editor.city.transit!.depots[depot!]!.at as { roadId: RoadId; positionM: number };
      expect(now.roadId).not.toBe(at);
      expect(now.positionM).toBeGreaterThan(30);
      expect(now.positionM).toBeLessThan(50);
      expect(off(editor)).toEqual([]);
      expect(applied(editor, { kind: 'deleteRoad', roadId: now.roadId }).codes).toContain(
        'transit_depot_removed',
      );
      expect(editor.city.transit!.depots).toEqual({});
      expect(editor.city.transit!.lines[lines.cross]!.depot).toBeUndefined();
      expect(off(editor)).toEqual([]);
    });
  },
);

test.for(hands)('the roads of a turn follow as the path does, %s-hand', (side) => {
  const t = town(side);
  const { editor, city, lines } = t;
  const transit = editor.compiled.transit!;
  const line = city.transit.lines[lines.cross]!;
  const { id, ...pattern } = line.patterns[0]!;
  const loop = transit.patterns[transit.index.pattern.get(id)!]!.turn!.legs[0]!;
  const roads = loop.roads.map((idx) => editor.compiled.roads[idx]!.id);
  expect(roads.length).toBeGreaterThan(3);
  applied(editor, {
    kind: 'setPattern',
    lineId: lines.cross,
    patternId: id,
    pattern: { ...pattern, turn: { kind: 'loop', roads } },
  });
  const turn = () => {
    const { turn } = editor.city.transit!.lines[lines.cross]!.patterns[0]!;
    return turn?.kind === 'loop' ? turn.roads! : [];
  };
  // The bus leaves the first road behind its stop: of its halves only the second is in the turn.
  const known = new Set(Object.keys(editor.city.roads));
  for (const roadId of [roads[0]!, roads[1]!])
    expect(applied(editor, { kind: 'splitRoad', roadId, atM: 30 }).codes).toEqual([]);
  expect(off(editor)).toEqual([]);
  expect(turn()).toHaveLength(roads.length + 1);
  expect(turn()).not.toContain(roads[0]);
  expect(turn().slice(-2)).toEqual(roads.slice(-2));
  expect(turn().filter((road) => !known.has(road))).toHaveLength(2);
  const { codes } = applied(editor, { kind: 'deleteRoad', roadId: roads[1]! });
  expect(codes).toEqual(['transit_path_rerouted']);
  expect(turn()).not.toContain(roads[1]);
  expect(off(editor)).toEqual([]);
});

describe.for(hands)('a reversed road, %s-hand', (side) => {
  test('its stop is off with a warning, and so is the line that calls there', () => {
    const { editor, east, stopOf, lines } = town(side);
    const id = stopOf('cross', 1);
    const before = stop(editor, id);
    const { codes, warnings } = applied(editor, { kind: 'reverseRoad', roadId: east[1]! });
    expect(codes).toContain('transit_stop_off');
    expect(warnings.find((d) => d.code === 'transit_stop_off')!.refs).toEqual([
      id,
      east[1],
      lines.cross,
    ]);
    expect(editor.city.transit!.stops[id]!.at).toEqual({
      kind: 'unused',
      pos: before.pos,
      reason: 'wrong_side',
    });
    expect(off(editor)).toEqual(['1']);
    expect(codes).not.toContain('transit_path_rerouted');
    // Moved to a street that runs its way, it is on again, over streets there are.
    const beside = Object.values(editor.city.roads).find(
      (r) =>
        r.centerline[0]!.x === 120 &&
        r.centerline.at(-1)!.x === 240 &&
        r.centerline[0]!.y === 480 &&
        r.centerline.at(-1)!.y === 480,
    )!;
    applied(editor, {
      kind: 'moveStop',
      stopId: id,
      at: { kind: 'road', roadId: beside.id, lane: 0, positionM: 60 },
    });
    expect(off(editor)).toEqual([]);
  });

  test('a line that only drives it takes another way', () => {
    const t = town(side);
    const { editor, east } = t;
    expect(applied(editor, { kind: 'reverseRoad', roadId: east[2]! }).codes).toEqual([
      'transit_path_rerouted',
    ]);
    expect(path(t)).not.toContain(east[2]);
    expect(off(editor)).toEqual([]);
  });
});

describe.for(hands)('changed lanes, %s-hand', (side) => {
  const lane = (allowed: Lane['allowed'] = ['car', 'van', 'truck', 'bus']): Lane => ({
    widthM: 3,
    allowed,
  });
  const kerb = (n: number) => (side === 'right' ? n - 1 : 0);
  const at = (editor: Editor, id: TransitStopId) => {
    const { at } = editor.city.transit!.stops[id]!;
    return at.kind === 'road' ? at : null;
  };

  test('the stop goes to the kerb lane a bus may use', () => {
    const { editor, east, stopOf } = town(side);
    const id = stopOf('cross', 0);
    const set = (lanes: Lane[]) =>
      applied(editor, { kind: 'setRoadLanes', roadId: east[0]!, lanes }).codes;
    set([lane(), lane(), lane()]);
    expect(at(editor, id)!.lane).toBe(kerb(3));
    expect(off(editor)).toEqual([]);
    // The kerb lane closes to buses: the next one in.
    const closed = [lane(), lane(), lane()];
    closed[kerb(3)] = lane(['car']);
    set(closed);
    expect(at(editor, id)!.lane).toBe(1);
    expect(off(editor)).toEqual([]);
    set([lane()]);
    expect(at(editor, id)!.lane).toBe(0);
    expect(at(editor, id)!.positionM).toBeCloseTo(60, 0);
    // No lane for buses: the stop stays at the kerb and its line is off until there is one.
    expect(set([lane(['car']), lane(['car'])])).toContain('transit_no_bus_lane');
    expect(at(editor, id)!.lane).toBe(kerb(2));
    expect(off(editor)).toEqual(['1']);
    set([lane(), lane()]);
    expect(at(editor, id)!.lane).toBe(kerb(2));
    expect(off(editor)).toEqual([]);
  });

  test('a stop the plan has in another lane stays in it while it can', () => {
    const { editor, road, stopOf } = town(side);
    // Line 2's third stop, on a street of two lanes.
    const id = stopOf('ring', 2);
    const street = road(1, 1, 1, 0);
    applied(editor, { kind: 'setRoadLanes', roadId: street, lanes: [lane(), lane()] });
    const inner = 1 - kerb(2);
    applied(editor, {
      kind: 'moveStop',
      stopId: id,
      at: { kind: 'road', roadId: street, lane: inner, positionM: 60 },
    });
    applied(editor, { kind: 'setRoadLanes', roadId: street, lanes: [lane(), lane(), lane()] });
    expect(at(editor, id)!.lane).toBe(inner);
    applied(editor, {
      kind: 'setRoadLanes',
      roadId: street,
      lanes: [0, 1, 2].map((i) => lane(i === inner ? ['car'] : undefined)),
    });
    expect(at(editor, id)!.lane).toBe(kerb(3));
  });

  test('a left-hand kerb stop follows the kerb', () => {
    const { editor, east, stopOf } = town(side);
    const id = stopOf('cross', 0);
    const edge = () => stop(editor, id).kerb!;
    const start = edge();
    applied(editor, { kind: 'setRoadLanes', roadId: east[0]!, lanes: [lane(), lane(), lane()] });
    // The carriageway is one lane wider on each side or two at the kerb; either way the stop is in
    // the outermost lane, its kerb the outer edge, on the side of travel.
    expect(kerbSide(editor, id)).toBeCloseTo(side === 'right' ? 1.5 : -1.5, 6);
    const compiled = stop(editor, id);
    const lanes = editor.compiled.lanes[compiled.lane]!;
    expect(lanes.lane).toBe(kerb(3));
    expect(Math.abs(edge().x - start.x)).toBeLessThan(0.5);
    const half = applied(editor, { kind: 'splitRoad', roadId: east[0]!, atM: 30 });
    expect(half.codes).toEqual([]);
    expect(at(editor, id)!.lane).toBe(kerb(3));
    expect(kerbSide(editor, id)).toBeCloseTo(side === 'right' ? 1.5 : -1.5, 6);
  });
});

describe.for(hands)('junction groups, %s-hand', (side) => {
  test('joining a junction group turns a stop on its inner road off', () => {
    const { editor, east, nodeAt, stopOf, lines } = town(side);
    const id = stopOf('cross', 1);
    const opposite = stopOf('cross', 1, 1);
    const { warnings } = applied(editor, {
      kind: 'joinJunctions',
      nodeIds: [nodeAt(1, 3), nodeAt(2, 3)],
    });
    const named = warnings.filter((d) => d.code === 'transit_stop_off');
    expect(named.map((d) => d.refs)).toEqual([
      [id, east[1], lines.cross],
      [opposite, expect.any(String), lines.cross],
    ]);
    for (const s of [id, opposite])
      expect(editor.city.transit!.stops[s]!.at).toMatchObject({
        kind: 'unused',
        reason: 'junction_group',
      });
    expect(off(editor)).toEqual(['1']);
    // Leaving it turns no other stop off, and does not guess where this one stood.
    expect(
      applied(editor, { kind: 'leaveJunctionGroup', nodeId: nodeAt(1, 3) }).codes,
    ).not.toContain('transit_stop_off');
    expect(editor.city.transit!.stops[id]!.at.kind).toBe('unused');
  });
});

test('an edit of a road that carries nothing of the plan compiles no city for it', () => {
  const { city, road, east } = town('right');
  const quiet = road(0, 0, 1, 0);
  expect(JSON.stringify(city.transit)).not.toContain(`"${quiet}"`);
  const edits = (roadId: RoadId): Command[] => [
    { kind: 'setCrossing', roadId, end: 'start', crossing: true },
    { kind: 'setRoadAccess', roadId, access: { bus: 'no' } },
    { kind: 'setRoadLanes', roadId, lanes: [city.roads[roadId]!.lanes[0]!] },
    { kind: 'reverseRoad', roadId },
  ];
  vi.mocked(compile).mockClear();
  for (const command of edits(quiet)) dispatch(city, command);
  expect(compile).not.toHaveBeenCalled();
  // A road of a line's binding path: before and after.
  dispatch(city, edits(east[2]!)[0]!);
  expect(compile).toHaveBeenCalledTimes(2);
});

test('TASK-480 a deleted place takes its depot, and the lines go on without one', () => {
  const { editor, city, lines } = town('right');
  const [depot] = Object.values(city.transit.depots);
  if (!depot || !('placeId' in depot.at)) throw new Error('the town has a depot at a place');
  expect(off(editor)).toEqual([]);
  const { codes, warnings } = applied(editor, { kind: 'deletePlace', placeId: depot.at.placeId });
  expect(codes).toEqual(['transit_depot_removed']);
  expect(warnings[0]!.refs).toEqual([depot.id, depot.at.placeId]);
  expect(editor.city.transit!.depots).toEqual({});
  expect(editor.city.transit!.lines[lines.cross]!.depot).toBeUndefined();
  expect(off(editor)).toEqual([]);
});
