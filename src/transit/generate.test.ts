import { describe, expect, test } from 'vitest';
import { createEditor, type Editor } from '../editor';
import { busTown } from '../fixtures/bus-town';
import { compile, type CompiledCity } from '../network';
import {
  operationsPlanSchema,
  type City,
  type Command,
  type Line,
  type OperationsPlan,
  type Pattern,
} from '../schema';
import { generate, type GeneratedLines } from './generate';

const bytes = (city: City) => JSON.stringify({ ...city, version: 0 });
const command = ({ transit, nextId }: GeneratedLines): Command => ({
  kind: 'setTransit',
  transit,
  nextId,
});
function apply(editor: Editor, given: Command) {
  const result = editor.apply(given);
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
  return result;
}
const transitWarnings = (city: City) =>
  compile(city).diagnostics.filter(({ code }) => code.startsWith('transit_'));
const roadsOf = ({ path }: Pattern) => (path?.kind === 'roads' ? path.roads : []);

const lines = (editor: Editor, seed: number) =>
  generate(editor.city, seed, { compiled: editor.compiled });

const first = createEditor(busTown());
apply(first, command(lines(first, 1)));
/** A town with the lines of seed 1. */
function served() {
  const editor = createEditor(first.city, compile(first.city));
  return { editor, plan: () => editor.city.transit! };
}
const linesOf = (plan: OperationsPlan) => Object.values(plan.lines);

test('same seed, same plan bytes', () => {
  const city = busTown();
  const before = bytes(city);
  const made = generate(city, 1);
  expect(JSON.stringify(generate(busTown(), 1))).toBe(JSON.stringify(made));
  expect(bytes(city)).toBe(before);
  expect(JSON.stringify(generate(city, 1, { compiled: compiled(city) }))).toBe(
    JSON.stringify(made),
  );
  const seeds = [2, 3, 4].map((seed) => JSON.stringify(generate(city, seed).transit));
  expect(seeds.some((other) => other !== JSON.stringify(made.transit))).toBe(true);
});

test('the lines are canonical and marked generated', () => {
  const { editor, plan } = served();
  const { vehicleTypes, source } = plan();
  expect(linesOf(plan()).length).toBeGreaterThan(1);
  expect(source).toBe('imported');
  expect(Object.values(vehicleTypes)).toMatchObject([
    { mode: 'bus', lengthM: 12, provenance: { source: 'generated' } },
  ]);
  // Nothing the plan's schema does not know.
  expect(operationsPlanSchema.parse(plan())).toEqual(plan());
  for (const line of linesOf(plan())) {
    expect(line).toMatchObject({ mode: 'bus', provenance: { source: 'generated' } });
    expect(vehicleTypes).toHaveProperty([line.vehicleType]);
    for (const pattern of line.patterns) {
      expect(pattern.layoverS).toBe(180);
      expect(roadsOf(pattern).every((id) => editor.city.roads[id])).toBe(true);
      expect(pattern.service.kind).toBe('headway');
      expect(pattern.turn).toBeDefined();
      if (pattern.turn?.kind === 'loop') expect(pattern.turn.roads!.length).toBeGreaterThan(0);
    }
  }
});

describe('a second generation', () => {
  test('with the same seed changes nothing, after a reopening too', () => {
    const { editor } = served();
    expect(lines(editor, 1)).toMatchObject({
      transit: { set: {}, remove: {} },
      nextId: editor.city.nextId,
    });
    const shuffled = JSON.parse(
      JSON.stringify(editor.city, (_, value: unknown) =>
        typeof value === 'object' && value && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).reverse())
          : value,
      ),
    ) as City;
    expect(generate(shuffled, 1).transit.remove).toEqual({});
  });

  test('an authored line survives a second generation', () => {
    const { editor, plan } = served();
    const [own, other] = linesOf(plan());
    apply(editor, {
      kind: 'setService',
      lineId: own!.id,
      patternId: own!.patterns[0]!.id,
      service: { kind: 'trips', departS: [28800] },
    });
    for (const line of [own!, other!])
      apply(editor, {
        kind: 'setDisruption',
        disruption: { kind: 'cancelTrips', line: line.id, fromS: 28800, toS: 32400 },
      });
    // Without a stop of its own the other line comes out another one.
    const calls = (line: Line) => line.patterns.flatMap((p) => p.stops.map(({ stop }) => stop));
    const gone = calls(other!).find((stop) => !calls(own!).includes(stop))!;
    apply(editor, { kind: 'deleteStop', stopId: gone });
    const before = bytes(editor.city);
    const authored = JSON.stringify(plan().lines[own!.id]);
    const stops = JSON.stringify(plan().stops);
    const next = lines(editor, 1);
    expect(next.transit.remove.lines).toContain(other!.id);
    apply(editor, command(next));
    expect(JSON.stringify(plan().lines[own!.id])).toBe(authored);
    expect(JSON.stringify(plan().stops)).toBe(stops);
    const left = linesOf(plan());
    expect(left.filter((l) => l.provenance?.source === 'generated').length).toBeGreaterThan(0);
    expect(new Set(left.map((l) => l.name)).size).toBe(left.length);
    expect(Object.keys(plan().vehicleTypes)).toHaveLength(1);
    expect(plan().disruptions).toMatchObject([{ line: own!.id }]);
    expect(transitWarnings(editor.city)).toEqual([]);
    const after = bytes(editor.city);
    editor.undo();
    expect(bytes(editor.city)).toBe(before);
    editor.redo();
    expect(bytes(editor.city)).toBe(after);
  });

  test('makes no second line over the streets of an authored one', () => {
    const { editor, plan } = served();
    for (const line of linesOf(plan()))
      apply(editor, { kind: 'setLine', lineId: line.id, color: '#000000' });
    expect(lines(editor, 1)).toMatchObject({ transit: { set: {}, remove: {} } });
  });

  test('takes lines of a tram, though generated, for no bus lines', () => {
    const { editor, plan } = served();
    const [line] = linesOf(plan());
    const tram: Line = { ...line!, id: 'ln:900000', mode: 'tram' };
    const city = { ...editor.city, transit: { ...plan(), lines: { [tram.id]: tram } } };
    expect(generate(city, 1).transit.remove).toEqual({});
  });
});

test.for(['right', 'left'] as const)(
  'every generated pattern compiles without a warning, %s-hand',
  (side) => {
    const editor = createEditor(busTown(side));
    apply(editor, command(lines(editor, 1)));
    expect(transitWarnings(editor.city)).toEqual([]);
    const { transit, roads } = editor.compiled;
    expect(transit!.lines.length).toBeGreaterThan(1);
    expect(transit!.linesOff).toBe(0);
    for (const line of linesOf(editor.city.transit!))
      for (const pattern of line.patterns) {
        const { legs } = transit!.patterns[transit!.index.pattern.get(pattern.id)!]!;
        expect(legs).toHaveLength(pattern.stops.length - 1);
        const driven = legs.flatMap((leg, i) => leg.roads.slice(i ? 1 : 0));
        expect(driven.map((road) => roads[road]!.id)).toEqual(roadsOf(pattern));
      }
  },
);

test('no usable stops: an empty plan and a reason', () => {
  const none: City = busTown();
  delete none.transit;
  const off = busTown();
  for (const stop of Object.values(off.transit.stops))
    stop.at = { kind: 'unused', pos: { x: 0, y: 0 }, reason: 'cut_off' };
  for (const city of [none, off]) {
    const editor = createEditor(city);
    const made = lines(editor, 1);
    expect(made).toMatchObject({
      transit: { set: {}, remove: {} },
      reason: 'no_usable_stops',
      hubs: [],
    });
    apply(editor, command(made));
    expect(editor.city.transit).toEqual(city.transit);
  }
  // And the lines of before go, with the vehicle type only they had.
  const { editor, plan } = served();
  const lost = structuredClone(editor.city);
  for (const stop of Object.values(lost.transit!.stops))
    stop.at = { kind: 'unused', pos: { x: 0, y: 0 }, reason: 'cut_off' };
  const { transit } = generate(lost, 1);
  expect(transit.remove).toEqual({
    lines: Object.keys(plan().lines),
    vehicleTypes: Object.keys(plan().vehicleTypes),
  });
  // One place is no line.
  const single = busTown();
  const [first] = Object.entries(single.transit.stops);
  single.transit.stops = Object.fromEntries([first!]);
  expect(generate(single, 1).reason).toBe('no_line_possible');
});

test('a hub has a line or a reason', () => {
  const check = (made: GeneratedLines) => {
    expect(made.hubs.length).toBeGreaterThan(0);
    for (const hub of made.hubs) expect(hub.lines.length > 0).toBe(hub.reason === null);
  };
  const made = generate(busTown(), 1);
  check(made);
  expect(made.hubs.some((hub) => hub.lines.length)).toBe(true);
  // No bus gets out of the place by its station.
  const city = busTown();
  const { at, name } = Object.values(city.transit.stops)[0]!;
  if (at.kind !== 'road') throw new Error('not on a road');
  const home = Object.values(city.places).find((place) => place.kind === 'residential')!;
  const { pos } = city.nodes[city.roads[at.roadId]!.from]!;
  city.places['p:900000'] = {
    ...home,
    id: 'p:900000',
    name: 'Central',
    kind: 'station',
    shape: { kind: 'point', pos },
    population: 0,
    connectors: [],
  };
  const street = city.roads[at.roadId]!;
  const beside = Object.values(city.roads).find(
    (r) => r.from === street.to && r.to === street.from,
  )!;
  for (const { at } of Object.values(city.transit.stops))
    if (at.kind === 'road' && at.roadId === beside.id)
      for (const road of Object.values(city.roads))
        if ([street.to, street.from].includes(road.to) && road !== street)
          road.lanes = road.lanes.map((lane) => ({ ...lane, allowed: ['car'] }));
  const cut = generate(city, 1);
  check(cut);
  expect(cut.hubs.find((hub) => hub.station === 'Central')).toMatchObject({
    name,
    lines: [],
    reason: 'no_way_in',
  });
});

test('every hub has a line, though a person has made as many as there may be', () => {
  const city = busTown();
  const own = Array.from({ length: 20 }, (_, i): Line => ({
    id: `ln:${900000 + i}`,
    name: `Mine ${i}`,
    mode: 'bus',
    patterns: [],
    vehicleType: 'vt:1',
    provenance: { source: 'authored' },
  }));
  city.transit.lines = Object.fromEntries(own.map((line) => [line.id, line]));
  const { hubs, transit } = generate(city, 1);
  expect(hubs.length).toBeGreaterThan(1);
  expect(hubs.filter((hub) => !hub.lines.length)).toEqual([]);
  // Nor more than the hubs need.
  for (const { name } of Object.values(transit.set.lines!))
    expect(hubs.some((hub) => hub.lines.length === 1 && hub.lines[0] === name)).toBe(true);
});

test.for(['right', 'left'] as const)(
  'a line keeps off private roads but for those of its stops, %s-hand',
  (side) => {
    // The northern arterial and its stops are private: one zone, open to `routing` for every trip
    // that starts or ends at one of them.
    const city = busTown(side);
    const isPrivate = ({ from, to }: City['roads'][string]) =>
      city.nodes[from]!.pos.y === 400 && city.nodes[to]!.pos.y === 400;
    const closed = new Set<string>();
    for (const road of Object.values(city.roads))
      if (isPrivate(road)) {
        road.access = { all: 'private' };
        closed.add(road.id);
      }
    const stopRoad = (id: string) => {
      const { at } = city.transit.stops[id]!;
      if (at.kind !== 'road') throw new Error('not on a road');
      return at.roadId;
    };
    const editor = createEditor(city);
    apply(editor, command(lines(editor, 1)));
    const plan = linesOf(editor.city.transit!);
    expect(plan.length).toBeGreaterThan(1);
    const { transit, roads } = editor.compiled;
    expect(transit!.linesOff).toBe(0);
    const atStops = new Set<string>();
    for (const line of plan)
      line.patterns.forEach((pattern, i) => {
        const onward = line.patterns[(i + 1) % 2]!;
        const own = pattern.stops.map(({ stop }) => stopRoad(stop));
        for (const road of roadsOf(pattern))
          if (closed.has(road)) {
            expect(own).toContain(road);
            atStops.add(road);
          }
        const ends = [own.at(-1)!, stopRoad(onward.stops[0]!.stop)];
        const compiled = transit!.patterns[transit!.index.pattern.get(pattern.id)!]!;
        for (const { roads: way } of compiled.turn!.legs)
          for (const road of way.map((idx) => roads[idx]!.id))
            if (closed.has(road)) expect(ends).toContain(road);
      });
    // A stop on a private road is served all the same.
    expect(atStops.size).toBeGreaterThan(0);
  },
);

test('setTransit refuses what is not generated, or made of another city', () => {
  const { editor, plan } = served();
  const [line, other] = linesOf(plan());
  const made = lines(editor, 2);
  apply(editor, { kind: 'setLine', lineId: line!.id, name: 'Mine' });
  const { nextId } = editor.city;
  for (const transit of [
    { set: {}, remove: { lines: [line!.id] } },
    { set: { lines: { [line!.id]: line! } }, remove: {} },
  ])
    expect(() => editor.apply({ kind: 'setTransit', transit, nextId })).toThrow(/not generated/);
  expect(() =>
    editor.apply({ kind: 'setTransit', transit: { set: {}, remove: { lines: ['ln:1'] } }, nextId }),
  ).toThrow(/Unknown/);
  const stray = {
    ...other!,
    id: `ln:${nextId}`,
    patterns: [{ ...other!.patterns[0]!, path: { kind: 'roads' as const, roads: ['r:900000'] } }],
  };
  expect(() =>
    editor.apply({
      kind: 'setTransit',
      transit: { set: { lines: { [stray.id]: stray } }, remove: {} },
      nextId: nextId + 1,
    }),
  ).toThrow(/Unknown/);
  const taken = { ...stray, id: 'ln:5' };
  expect(() =>
    editor.apply({
      kind: 'setTransit',
      transit: { set: { lines: { [taken.id]: taken } }, remove: {} },
      nextId,
    }),
  ).toThrow(/not generated/);
  // The city has gone on: the ids the generator took are taken.
  expect(Object.keys(made.transit.set.lines ?? {}).length).toBeGreaterThan(0);
  apply(editor, {
    kind: 'setDepot',
    depot: { at: { placeId: Object.keys(editor.city.places)[0]! }, capacity: null },
  });
  expect(() => editor.apply(command(made))).toThrow(/not generated/);
  expect(() =>
    editor.apply({ kind: 'setTransit', transit: { set: {}, remove: {} }, nextId: 5 }),
  ).toThrow(/next id/);
});

function compiled(city: City): CompiledCity {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled;
}
