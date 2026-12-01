import { describe, expect, test } from 'vitest';
import { createEditor, type Editor } from '../../src/editor';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { transitTown } from '../../src/fixtures/transit-plan';
import { restoreBaseline, saveBaseline } from '../../src/project/scenarios';
import { openProject } from '../../src/project/open';
import { saveProject } from '../../src/project/save';
import {
  historyFileSchema,
  migrateCity,
  scenarioSchema,
  type City,
  type Command,
  type OperationsPlan,
  type Pattern,
  type VehicleType,
} from '../../src/schema';

const scenario = scenarioSchema.parse(defaultScenario('grid5x5'));

function applied(editor: Editor, command: Command) {
  const result = editor.apply(command);
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
  return result;
}
const bytes = (city: City) => JSON.stringify({ ...city, version: 0 });
const without = <T extends { id: string; provenance?: unknown }>(element: T) => {
  const given: Omit<T, 'id' | 'provenance'> & { id?: string; provenance?: unknown } = {
    ...element,
  };
  delete given.id;
  delete given.provenance;
  return given as Omit<T, 'id' | 'provenance'>;
};
const unnumbered = (pattern: Pattern): Omit<Pattern, 'id'> => {
  const given: Partial<Pattern> = { ...pattern };
  delete given.id;
  return given as Omit<Pattern, 'id'>;
};

/** The fixture as a project opens it, with a disruption of each element the commands delete. */
function town() {
  const { city: made, lines } = transitTown();
  made.transit.disruptions = [];
  const city = migrateCity(made) as typeof made;
  const plan = city.transit;
  const line = (name: keyof typeof lines) => plan.lines[lines[name]]!;
  const stop = line('cross').patterns[0]!.stops[1]!.stop;
  plan.disruptions = [
    { kind: 'closeStop', stop, fromS: 28800, toS: 32400 },
    { kind: 'cancelTrips', line: lines.ring, fromS: 28800, toS: 32400 },
  ];
  const road = Object.values(city.roads).find((r) => r.lanes.length === 1)!;
  return { city, plan, lines, line, stop, road, depot: Object.keys(plan.depots)[0]! };
}
type Town = ReturnType<typeof town>;

const type = (plan: OperationsPlan): VehicleType => Object.values(plan.vehicleTypes)[0]!;
const commands: Record<string, (t: Town) => Command> = {
  addStop: ({ road }) => ({
    kind: 'addStop',
    stop: {
      name: 'New Street',
      at: { kind: 'road', roadId: road.id, lane: 0, positionM: 40 },
      bay: { kind: 'lane' },
    },
  }),
  moveStop: ({ plan, stop, road }) => ({
    kind: 'moveStop',
    stopId: stop,
    at: { ...plan.stops[stop]!.at, kind: 'road', roadId: road.id, lane: 0, positionM: 30 },
  }),
  setStop: ({ stop, city }) => ({
    kind: 'setStop',
    stopId: stop,
    name: 'Renamed',
    bay: { kind: 'bulge' },
    capacity: 2,
    places: Object.keys(city.places),
    shelter: true,
  }),
  deleteStop: ({ stop }) => ({ kind: 'deleteStop', stopId: stop }),
  addLine: ({ line }) => {
    const { patterns, ...given } = without(line('ring'));
    return {
      kind: 'addLine',
      line: { ...given, name: '3', patterns: patterns.map(unnumbered) },
    };
  },
  setLine: ({ lines }) => ({
    kind: 'setLine',
    lineId: lines.cross,
    name: '1A',
    color: null,
    depot: null,
  }),
  'setPattern, replaced': ({ lines, line }) => ({
    kind: 'setPattern',
    lineId: lines.cross,
    patternId: line('cross').patterns[0]!.id,
    pattern: { ...unnumbered(line('cross').patterns[0]!), layoverS: 300 },
  }),
  'setPattern, added': ({ lines, line }) => ({
    kind: 'setPattern',
    lineId: lines.cross,
    pattern: unnumbered(line('cross').patterns[0]!),
  }),
  'setPattern, removed': ({ lines, line }) => ({
    kind: 'setPattern',
    lineId: lines.cross,
    patternId: line('cross').patterns[0]!.id,
    pattern: null,
  }),
  setService: ({ lines, line }) => ({
    kind: 'setService',
    lineId: lines.ring,
    patternId: line('ring').patterns[0]!.id,
    service: { kind: 'headway', windows: [{ fromS: 21600, toS: 86400, headwayS: 600 }] },
  }),
  deleteLine: ({ lines }) => ({ kind: 'deleteLine', lineId: lines.ring }),
  'setDepot, moved': ({ depot, road }) => ({
    kind: 'setDepot',
    depotId: depot,
    depot: { at: { roadId: road.id, lane: 0, positionM: 20 }, capacity: 6 },
  }),
  'setDepot, added': ({ city }) => ({
    kind: 'setDepot',
    depot: { at: { placeId: Object.keys(city.places)[1]! }, capacity: null },
  }),
  deleteDepot: ({ depot }) => ({ kind: 'deleteDepot', depotId: depot }),
  'setVehicleType, changed': ({ plan }) => ({
    kind: 'setVehicleType',
    vehicleTypeId: type(plan).id,
    vehicleType: { ...without(type(plan)), seats: 40 },
  }),
  'setVehicleType, added': ({ plan }) => ({
    kind: 'setVehicleType',
    vehicleType: { ...without(type(plan)), lengthM: 18 },
  }),
  'setDisruption, added': ({ lines }) => ({
    kind: 'setDisruption',
    disruption: { kind: 'speedLimit', line: lines.cross, factor: 0.5, fromS: 0, toS: 3600 },
  }),
  'setDisruption, changed': ({ lines }) => ({
    kind: 'setDisruption',
    index: 1,
    disruption: { kind: 'cancelTrips', line: lines.ring, fromS: 0, toS: 3600 },
  }),
  'setDisruption, removed': () => ({ kind: 'setDisruption', index: 0, disruption: null }),
};

describe('each command undoes to the same bytes', () => {
  test.for(Object.entries(commands))('%s', ([, command]) => {
    const t = town();
    const editor = createEditor(t.city);
    const before = bytes(editor.city);
    applied(editor, command(t));
    const after = bytes(editor.city);
    expect(after).not.toBe(before);
    expect(editor.undo()?.ok).toBe(true);
    expect(bytes(editor.city)).toBe(before);
    expect(editor.redo()?.ok).toBe(true);
    expect(bytes(editor.city)).toBe(after);
    // The history reads back as it was written.
    const file = JSON.parse(JSON.stringify({ historyVersion: 1, entries: editor.history }));
    expect(historyFileSchema.parse(file)).toEqual(file);
  });

  test('all of them in one batch', () => {
    const t = town();
    const editor = createEditor(t.city);
    const before = bytes(editor.city);
    const deletes = /delete|removed/;
    applied(editor, {
      kind: 'batch',
      label: 'Many',
      commands: Object.entries(commands)
        .filter(([name]) => !deletes.test(name))
        .map(([, command]) => command(t)),
    });
    expect(editor.history).toHaveLength(1);
    expect(editor.undo()?.ok).toBe(true);
    expect(bytes(editor.city)).toBe(before);
  });

  test('the first stop of a city makes its plan, and undo takes it away', () => {
    const editor = createEditor(grid5x5());
    const before = bytes(editor.city);
    applied(editor, commands.addStop!({ ...town(), road: Object.values(editor.city.roads)[0]! }));
    expect(editor.city.transit).toMatchObject({ source: 'authored', lines: {} });
    const after = bytes(editor.city);
    editor.undo();
    expect(bytes(editor.city)).toBe(before);
    expect('transit' in editor.city).toBe(false);
    editor.redo();
    expect(bytes(editor.city)).toBe(after);
    // And deleting it leaves none.
    const [id] = Object.keys(editor.city.transit!.stops);
    applied(editor, { kind: 'deleteStop', stopId: id! });
    expect('transit' in editor.city).toBe(false);
  });
});

describe('what the commands do', () => {
  const after = (name: string) => {
    const t = town();
    const editor = createEditor(t.city);
    const result = applied(editor, commands[name]!(t));
    return { ...t, result, next: editor.city.transit!, compiled: editor.compiled.transit! };
  };

  test('a deleted stop leaves its lines with their other stops, and no disruption of it', () => {
    const { next, stop, lines, line, compiled, result } = after('deleteStop');
    expect(next.stops[stop]).toBeUndefined();
    expect(next.lines[lines.cross]!.patterns[0]!.stops.map((s) => s.stop)).toEqual(
      line('cross')
        .patterns[0]!.stops.map((s) => s.stop)
        .filter((id) => id !== stop),
    );
    expect(next.disruptions!.map((d) => d.kind)).toEqual(['cancelTrips']);
    // The bus still drives the streets it drove.
    expect(next.lines[lines.cross]!.patterns[0]!.path).toEqual(line('cross').patterns[0]!.path);
    expect(compiled.linesOff).toBe(0);
    expect(result.diagnostics.filter((d) => d.code.startsWith('transit_'))).toEqual([]);
  });

  test("a deleted end stop shortens its lines' binding roads", () => {
    const t = town();
    const editor = createEditor(t.city);
    const pattern = t.line('cross').patterns[0]!;
    const roads = pattern.path!.kind === 'roads' ? pattern.path!.roads : [];
    applied(editor, { kind: 'deleteStop', stopId: pattern.stops.at(-1)!.stop });
    expect(editor.city.transit!.lines[t.lines.cross]!.patterns[0]!.path).toEqual({
      kind: 'roads',
      roads: roads.slice(0, 2),
    });
    expect(editor.compiled.transit!.linesOff).toBe(0);
  });

  test('a moved stop takes its line along by the fastest way', () => {
    const t = town();
    const editor = createEditor(t.city);
    const pattern = t.line('cross').patterns[0]!;
    const roads = pattern.path!.kind === 'roads' ? pattern.path!.roads : [];
    const nodes = t.city.nodes;
    // Two blocks south of the second street of the path, in the same direction.
    const second = t.city.roads[roads[1]!]!;
    const beside = Object.values(t.city.roads).find(
      (r) =>
        nodes[r.from]!.pos.x === nodes[second.from]!.pos.x &&
        nodes[r.to]!.pos.x === nodes[second.to]!.pos.x &&
        nodes[r.from]!.pos.y === nodes[second.from]!.pos.y + 120 &&
        nodes[r.to]!.pos.y === nodes[second.to]!.pos.y + 120,
    )!;
    applied(editor, {
      kind: 'moveStop',
      stopId: t.stop,
      at: { kind: 'road', roadId: beside.id, lane: 0, positionM: 60 },
    });
    const { path } = editor.city.transit!.lines[t.lines.cross]!.patterns[0]!;
    if (path?.kind !== 'roads') throw new Error('not bound');
    expect(path.roads).toContain(beside.id);
    expect([path.roads[0], path.roads.at(-1)]).toEqual([roads[0], roads.at(-1)]);
    expect(editor.compiled.transit!.linesOff).toBe(0);
  });

  test('a deleted line, depot or disruption leaves nothing that names it', () => {
    const line = after('deleteLine');
    expect(line.next.lines[line.lines.ring]).toBeUndefined();
    expect(line.next.disruptions!.map((d) => d.kind)).toEqual(['closeStop']);
    const depot = after('deleteDepot');
    expect(depot.next.depots).toEqual({});
    expect('depot' in depot.next.lines[depot.lines.cross]!).toBe(false);
    expect(depot.compiled.linesOff).toBe(0);
    expect(after('setDisruption, removed').next.disruptions).toHaveLength(1);
  });

  test('what a person adds is authored and takes the next ids', () => {
    const { next, city } = after('addLine');
    const [line] = Object.values(next.lines).filter((l) => !city.transit.lines[l.id]);
    expect(line).toMatchObject({ name: '3', provenance: { source: 'authored' } });
    expect(line!.patterns[0]!.id).toBe(`pt:${Number(line!.id.slice(3)) + 1}`);
  });

  test('unknown ids are refused, and so is a plan the schema does not take', () => {
    const t = town();
    const editor = createEditor(t.city);
    for (const command of [
      { kind: 'deleteStop', stopId: 'sp:9999' },
      { kind: 'setLine', lineId: t.lines.cross, vehicleType: 'vt:9999' },
      {
        kind: 'setService',
        lineId: t.lines.cross,
        patternId: 'pt:9999',
        service: t.line('ring').patterns[0]!.service,
      },
      { kind: 'setDisruption', index: 5, disruption: null },
    ] satisfies Command[])
      expect(() => editor.apply(command)).toThrow(/Unknown|No disruption/);
    const result = editor.apply({
      kind: 'setVehicleType',
      vehicleType: { ...without(type(t.plan)), lengthM: -1 },
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]!.code).toBe('transit_invalid');
    expect(editor.history).toHaveLength(0);
    expect(editor.city.transit).toBe(t.city.transit);
  });
});

describe('restoreCity brings the plan back', () => {
  test('edited, removed or made', async () => {
    const t = town();
    const editor = createEditor(t.city);
    const baseline = saveBaseline(editor.city, scenario);
    const plan = JSON.stringify(editor.city.transit);
    applied(editor, commands.deleteLine!(t));
    applied(editor, commands.addStop!(t));
    applied(editor, commands['setDisruption, removed']!(t));
    const edited = JSON.stringify(editor.city.transit);
    expect(restoreBaseline(editor, baseline).ok).toBe(true);
    expect(JSON.stringify(editor.city.transit)).toBe(plan);
    expect(editor.compiled.transit!.linesOff).toBe(0);
    editor.undo();
    expect(JSON.stringify(editor.city.transit)).toBe(edited);

    // A baseline without a plan takes the plan away, one with a plan gives it to a city without.
    const none = { ...structuredClone(baseline), city: structuredClone(baseline.city) };
    delete none.city.transit;
    expect(restoreBaseline(editor, none).ok).toBe(true);
    expect('transit' in editor.city).toBe(false);
    expect(editor.compiled.transit).toBeUndefined();
    const { patch } = editor.history.at(-1)!;
    expect(patch.transit).toBeNull();
    expect(restoreBaseline(editor, baseline).ok).toBe(true);
    expect(JSON.stringify(editor.city.transit)).toBe(plan);
    editor.undo();
    editor.undo();
    expect(JSON.stringify(editor.city.transit)).toBe(edited);

    const project = { city: editor.city, scenarios: [scenario], history: editor.history, baseline };
    const opened = await openProject(await saveProject(project, {}));
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.project.history).toEqual(editor.history);
    expect(opened.project.baseline!.city.transit).toEqual(baseline.city.transit);
  });
});

describe('an edited generated line is authored', () => {
  test('and so are stops, depots and vehicle types; what only follows keeps its source', () => {
    const t = town();
    t.plan.stops[t.stop]!.provenance = { source: 'osm', osmIds: [7] };
    const sources = (plan: OperationsPlan) =>
      Object.fromEntries(
        [plan.stops, plan.lines, plan.vehicleTypes, plan.depots]
          .flatMap((record) => Object.values(record))
          .map((e) => [e.id, e.provenance?.source]),
      );
    const before = sources(t.plan);
    const cases: [string, string[]][] = [
      ['setLine', [t.lines.cross]],
      ['setPattern, replaced', [t.lines.cross]],
      ['setPattern, removed', [t.lines.cross]],
      ['setService', [t.lines.ring]],
      ['setStop', [t.stop]],
      ['moveStop', [t.stop]],
      ['setDepot, moved', [t.depot]],
      ['setVehicleType, changed', [type(t.plan).id]],
      ['deleteStop', []],
      ['deleteDepot', []],
    ];
    for (const [name, edited] of cases) {
      const editor = createEditor(structuredClone(t.city));
      applied(editor, commands[name]!(t));
      const after = sources(editor.city.transit!);
      const changed = Object.keys(after).filter((id) => after[id] !== before[id]);
      expect([name, changed]).toEqual([name, edited]);
      for (const id of edited) expect(after[id]).toBe('authored');
      expect(editor.city.transit!.source).toBe('generated');
      // The elements of the map it came from stay named.
      if (name === 'setStop')
        expect(editor.city.transit!.stops[t.stop]!.provenance!.osmIds).toEqual([7]);
    }
  });
});
