import { beforeAll, describe, expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compare, differs, incident, start } from '../../bench/train-compare';
import { createEditor } from '../../src/editor';
import { applyPatch } from '../../src/editor/patch';
import { compile } from '../../src/network';
import { compileRail, type RailGraph } from '../../src/network/rail';
import type { TrainTimetable } from '../../src/network/trains';
import { railTimetable } from '../../src/network/trams';
import { operationsPlanSchema } from '../../src/schema/transit.schema';
import type { City, Line, OperationsPlan, Pattern } from '../../src/schema';
import { generateRailLines, withoutRailLines } from '../../src/transit/rail-operations';
import { limit } from '../timeouts';

/** The bundled cities with rail and their derived timetables; of Freiburg, whose Hauptbahnhof gets a
 * second track, the timetable of the lines too. */
const cities: Record<string, [derived: string, lines?: string]> = {
  'boston-logan': ['ddf677be/b115a377'],
  freiburg: ['bf158e53/427b4cee', '7c8aa200/427b4cee'],
  heathrow: ['f4ec4b66/786bcc6d'],
  // Car exits found with the city's own gateways: London City's import allocates four ids more, so its rail ids and the generated trains' offsets move.
  'london-city-airport': ['f53679e6/f1b07dee'],
  luebeck: ['f45221d6/6e6d25f8'],
  munich: ['0d505d0f/6f7324ad'],
  philadelphia: ['f49a8097/390ffd98'],
  sindelfingen: ['b28ccd7f/7c92a9e3'],
  york: ['d91f0be2/92de3c5e'],
  'zurich-airport': ['eea34277/a37aa5d3'],
};

const derived = async (id: string) => withoutRailLines((await openBundled(id)).city);
function withLines(city: City) {
  const { transit, nextId, moved } = generateRailLines(city);
  return { city: applyPatch(city, { set: {}, remove: {}, transit, nextId }), moved };
}
const tableOf = (city: City) => railTimetable(compileRail(city)!);
const trainsOnly = ({ routes, departures }: TrainTimetable, left: number[]) => ({
  routes: routes.filter((_, i) => !left.includes(i)),
  departures: departures.filter(({ route }) => !left.includes(route)),
});

describe.each(Object.entries(cities))('T454 %s', (id, [hash, lines = hash]) => {
  test(
    'lines written from routes give the same timetable hash',
    { timeout: limit(180_000) },
    async () => {
      const city = await derived(id);
      const before = tableOf(city);
      expect(before.hash).toBe(hash);
      const { city: next, moved } = withLines(city);
      const after = tableOf(next);
      expect(after.hash).toBe(lines);
      if (lines === hash) {
        expect(moved).toEqual([]);
        expect(after).toEqual(before);
      }

      const plan = next.transit!;
      expect(operationsPlanSchema.parse(plan)).toEqual(plan);
      const result = compile(next);
      if (!result.ok) throw new Error('compile');
      const { compiled, diagnostics } = result;
      expect(compiled.transit!.linesOff).toBe(0);
      expect(diagnostics.filter(({ code }) => code.startsWith('transit_'))).toEqual([]);
      expect(compiled.rail!.lines).toHaveLength(before.routes.length);
      // Plain data: it crosses to the worker.
      expect(structuredClone(compiled.rail!.lines)).toEqual(compiled.rail!.lines);
      // Written once.
      expect(generateRailLines(next).transit).toEqual({ set: {}, remove: {} });
    },
  );
});

describe('T454 Freiburg Hauptbahnhof', () => {
  let rail: RailGraph, was: RailGraph;
  let before: TrainTimetable, after: TrainTimetable;
  let moved: ReturnType<typeof withLines>['moved'];
  beforeAll(async () => {
    const city = await derived('freiburg');
    const next = withLines(city);
    ({ moved } = next);
    was = compileRail(city)!;
    rail = compileRail(next.city)!;
    before = railTimetable(was);
    after = railTimetable(rail);
  }, limit(120_000));

  test('two opposite routes have a platform track each, and nothing else moves', () => {
    expect(moved).toHaveLength(1);
    const [{ id, opposite, from, to }] = moved as [(typeof moved)[0]];
    expect([id, opposite]).toEqual(['train:rn:12150>rn:12827', 'train:rn:12827>rn:12160']);
    expect(from).toContain('rt:12705');
    expect(to).toContain('rt:12460');
    const pair = [id, opposite].map((r) => after.routes.findIndex((route) => route.id === r));
    const [one, other] = pair.map((i) => after.routes[i]!);
    expect(other).toEqual(before.routes[pair[1]!]);
    expect(one!.stops.map((s) => s.platform)).toEqual(
      before.routes[pair[0]!]!.stops.map((s) => s.platform),
    );
    const shared = one!.sections.filter((s) => other!.sections.some((q) => q.track === s.track));
    expect(shared.reduce((m, s) => m + rail.tracks[s.track]!.lengthM, 0)).toBeLessThan(210);
    const platform = rail.platforms.find((p) => p.id === one!.stops[0]!.platform)!;
    expect(shared.filter((s) => platform.tracks.includes(rail.tracks[s.track]!.id))).toEqual([]);
    // No other route has another track or departure, and the two run as often.
    expect(trainsOnly(after, pair)).toEqual(trainsOnly(before, pair));
    expect(after.periodS).toBe(before.periodS);
    for (const i of pair)
      expect(after.departures.filter((d) => d.route === i)).toHaveLength(
        before.departures.filter((d) => d.route === i).length,
      );
  });

  test(
    'stateful: every train keeps the table, and a late one hits no more than one other',
    { timeout: limit(180_000) },
    () => {
      const watch = start(rail, after);
      const trains = compare(watch).filter((c) => after.routes[c.run.route]!.kind !== 'tram');
      expect(trains.length).toBeGreaterThan(150);
      expect(trains.filter(differs)).toEqual([]);
      expect(watch.overlaps + watch.shared).toBe(0);
      for (const { id, opposite } of moved)
        for (const route of [id, opposite].map((r) => after.routes.findIndex((q) => q.id === r))) {
          const run = watch.trains.runs.find((r) => r.route === route && r.dueS >= 1800)!;
          const call = watch.layout.lines[route]!.motion.stops[0]!;
          const { departure, cycle, dueS } = run;
          const result = incident(
            'dwell',
            rail,
            after,
            {
              disruptions: [{ kind: 'dwell', departure, cycle, stop: call.stop, extraS: 120 }],
            },
            dueS + call.arrivalS + call.dwellS + 120,
          );
          expect(result.hit).toBeLessThanOrEqual(2);
          expect(result.recoverS).toBeLessThan(240);
          expect(result.overlaps + result.shared).toBe(0);
        }
    },
  );
});

describe('T454 a rail line of the plan', () => {
  let city: City, plan: OperationsPlan, line: Line;
  beforeAll(async () => {
    ({ city } = withLines(await derived('luebeck')));
    plan = city.transit!;
    line = Object.values(plan.lines).find(({ mode }) => mode !== 'bus')!;
  }, limit(120_000));
  const edited = (pattern: (given: Pattern) => Pattern): City => ({
    ...city,
    transit: {
      ...plan,
      lines: { ...plan.lines, [line.id]: { ...line, patterns: line.patterns.map(pattern) } },
    },
  });
  const over = (pattern: Pattern, tracks: (given: string[]) => string[]): Pattern => {
    if (pattern.path?.kind !== 'rail') throw new Error('not on rails');
    const { from, tracks: given } = pattern.path.over!;
    return { ...pattern, path: { kind: 'rail', over: { from, tracks: tracks(given) } } };
  };

  test('deleted by a person, its trains do not run', { timeout: limit(60_000) }, async () => {
    const before = await derived('luebeck');
    const editor = createEditor(before);
    const { transit, nextId } = generateRailLines(before);
    expect(editor.apply({ kind: 'setTransit', transit, nextId }).ok).toBe(true);
    expect(editor.city.transit).toEqual(plan);
    expect(editor.apply({ kind: 'deleteLine', lineId: line.id }).ok).toBe(true);
    expect(railTimetable(editor.compiled.rail!).routes).toEqual(tableOf(city).routes.slice(1));
  });

  test('it runs at its own headway', () => {
    const service = {
      kind: 'headway' as const,
      windows: [{ fromS: 10, toS: 108_000, headwayS: 720 }],
    };
    const table = tableOf(edited((pattern) => ({ ...pattern, service })));
    expect(table.departures.filter(({ route }) => route === 0).map((d) => d.requestedS)).toEqual([
      10,
    ]);
  });

  test.each<[string, (pattern: Pattern) => Pattern]>([
    ['transit_missing_ref', (pattern) => over(pattern, (tracks) => [...tracks, 'rt:1'])],
    ['transit_path_broken', (pattern) => over(pattern, (tracks) => tracks.slice(1))],
    ['transit_path_broken', (pattern) => over(pattern, (tracks) => tracks.slice(0, -1))],
    [
      'transit_rail_service',
      (pattern) => ({ ...pattern, service: { kind: 'trips', departS: [3600] } }),
    ],
  ])('%s turns it off, and no other', { timeout: limit(60_000) }, (code, spoil) => {
    const bad = edited(spoil);
    const result = compile(bad);
    if (!result.ok) throw new Error('compile');
    const { transit, rail } = result.compiled;
    expect(transit!.lines.filter(({ off }) => off.length).map(({ id }) => id)).toEqual([line.id]);
    expect(transit!.lines[transit!.index.line.get(line.id)!]!.off).toEqual([code]);
    expect(
      result.diagnostics.filter((d) => d.code === code && d.refs.includes(line.id)),
    ).toHaveLength(1);
    expect(railTimetable(rail!).routes).toEqual(tableOf(city).routes.slice(1));
  });
});
