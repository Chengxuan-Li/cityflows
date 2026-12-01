import { describe, expect, it } from 'vitest';
import { createEditor } from '../../editor';
import { busTown } from '../../fixtures/bus-town';
import { transitTown } from '../../fixtures/transit-plan';
import { crossingSpan } from '../../network/crossings';
import type { City, Command, DrivingSide } from '../../schema';
import {
  changedStops,
  clockOf,
  drawnLine,
  legLine,
  legsOf,
  lineProblem,
  placedDepot,
  returnStops,
  secondsOf,
  snapToRoad,
  usableStop,
  withNewWindow,
  withStop,
  withWindow,
} from './transit-plan';

const ids = (city: City, ...names: [name: string, nth: number][]) =>
  names.map(
    ([name, nth]) =>
      Object.values(city.transit!.stops).filter((stop) => stop.name === name)[nth]!.id,
  );
/** The first bus line there and back of `transitTown`. */
const outward = (city: City) =>
  ids(city, ['West Street', 0], ['Middle Street', 0], ['East Street', 0]);
const homeward = (city: City) =>
  ids(city, ['East Street', 1], ['Middle Street', 1], ['West Street', 1]);

function apply(editor: ReturnType<typeof createEditor>, command: Command) {
  const result = editor.apply(command);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

describe('a drawn line', () => {
  it('goes there and back over the stops across the street, on the ways shown', () => {
    const editor = createEditor(transitTown().city);
    const { city, compiled } = editor;
    const before = JSON.stringify(city.transit);
    expect(returnStops(city, compiled, outward(city))).toEqual(homeward(city));
    const shown = legsOf(compiled, outward(city), 50 / 3.6);
    const drawn = drawnLine(city, compiled, outward(city), true);
    if (typeof drawn === 'string') throw new Error(drawn);
    expect(drawn.command.kind).toBe('addLine');
    const { compiled: after } = apply(editor, drawn.command);
    const line = after.transit!.lines[after.transit!.index.line.get(drawn.lineId)!]!;
    expect(line.off).toEqual([]);
    expect(line.name).toBe('3');
    const patterns = line.patterns.map((idx) => after.transit!.patterns[idx]!);
    expect(patterns).toHaveLength(2);
    expect(patterns[0]!.legs).toEqual(shown);
    expect(patterns.map(({ turn }) => turn?.kind)).toEqual(['loop', 'loop']);
    editor.undo();
    expect(JSON.stringify(editor.city.transit)).toBe(before);
  });

  it('brings a bus where the plan has none, and is one-way if asked', () => {
    const editor = createEditor(busTown());
    const { city, compiled } = editor;
    const [first, ...others] = Object.keys(city.transit!.stops);
    const next = others.find((id) => legsOf(compiled, [first!, id], 14)[0])!;
    const drawn = drawnLine(city, compiled, [first!, next], false);
    if (typeof drawn === 'string') throw new Error(drawn);
    const { city: after, compiled: now } = apply(editor, drawn.command);
    const line = after.transit!.lines[drawn.lineId]!;
    expect(line.patterns).toHaveLength(1);
    expect(after.transit!.vehicleTypes[line.vehicleType]).toMatchObject({ mode: 'bus' });
    expect(now.transit!.linesOff).toBe(0);
  });

  it('closes a ring at its first stop', () => {
    const editor = createEditor(transitTown().city);
    const { city, compiled } = editor;
    const ring = ids(
      city,
      ['North Street', 0],
      ['Cross Street', 0],
      ['Park Street', 0],
      ['North Street', 0],
    );
    const drawn = drawnLine(city, compiled, ring, true);
    if (typeof drawn === 'string') throw new Error(drawn);
    const { city: after } = apply(editor, drawn.command);
    expect(after.transit!.lines[drawn.lineId]!.patterns).toMatchObject([
      { turn: { kind: 'sameStop' } },
    ]);
  });

  it('is refused where a bus has no way, with the stops named', () => {
    const { city, compiled } = createEditor(transitTown().city);
    const [a, b] = outward(city);
    expect(drawnLine(city, compiled, [a!], true)).toBe('A line needs two stops.');
    expect(lineProblem(city, [a!, b!], [null])).toBe(
      'No way for a bus from West Street to Middle Street.',
    );
  });

  it('is drawn from its first stop to its last', () => {
    const { city, compiled } = createEditor(transitTown().city);
    const [a, , c] = outward(city).map((id) => usableStop(compiled, id)!);
    const [leg] = legsOf(compiled, [a!.id, c!.id], 14);
    const line = legLine(compiled, leg!, a!, c!);
    expect(line[0]).toEqual(a!.pos);
    expect(line.at(-1)!.x).toBeCloseTo(c!.pos!.x, 6);
    expect(line.at(-1)!.y).toBeCloseTo(c!.pos!.y, 6);
  });
});

describe('the stops of a line', () => {
  it('come last while it is drawn, and where they fit while it is changed', () => {
    const { city, compiled } = createEditor(transitTown().city);
    const [a, b, c] = outward(city) as [string, string, string];
    expect(withStop(compiled, [a, c], b, true)).toEqual([a, c, b]);
    expect(withStop(compiled, [a, c], c, true)).toEqual([a, c]);
    expect(withStop(compiled, [a, c], b, false)).toEqual([a, b, c]);
    expect(withStop(compiled, [a, b], c, false)).toEqual([a, b, c]);
    expect(withStop(compiled, [a, b, c], b, false)).toEqual([a, c]);
  });

  it('keep the binding way where they stay, and the way round follows an end', () => {
    const town = transitTown();
    const editor = createEditor(town.city);
    const { cross } = town.lines;
    const line = () => editor.city.transit!.lines[cross]!;
    const isOn = () => {
      const { transit } = editor.compiled;
      return transit!.lines[transit!.index.line.get(cross)!]!.off.length === 0;
    };
    const [a, b, c] = outward(editor.city) as [string, string, string];
    const there = line().patterns[0]!;
    const change = (stops: string[]) =>
      changedStops(editor.city, editor.compiled, cross, there.id, stops);

    apply(editor, change([a, c]) as Command);
    expect(line().patterns[0]!.path).toEqual(there.path);
    expect(line().patterns[0]!.turn).toEqual(there.turn);
    expect(isOn()).toBe(true);

    apply(editor, change([a, b]) as Command);
    expect(line().patterns[0]!.stops[0]).toEqual(there.stops[0]);
    expect(line().patterns[0]!.turn).toEqual({ kind: 'loop' });
    expect(isOn()).toBe(true);
    expect(line().provenance?.source).toBe('authored');
    expect(change([a])).toBe('A line needs two stops.');
  });
});

describe('a stop by its kerb', () => {
  it.each<DrivingSide>(['right', 'left'])('stands clear of the ends, %s-hand', (side) => {
    const { city, compiled } = createEditor(busTown(side));
    const road = compiled.roads.find(
      ({ lanes, lengthM }) =>
        lanes.length > 1 &&
        lengthM > 60 &&
        lanes.every((lane) => crossingSpan(compiled, compiled.lanes[lane]!, true, city)),
    )!;
    const kerb = compiled.lanes[side === 'right' ? road.lanes.at(-1)! : road.lanes[0]!]!;
    for (const point of [kerb.polyline[0]!, kerb.polyline.at(-1)!]) {
      const snap = snapToRoad(city, compiled, point, 0);
      if (typeof snap === 'string') throw new Error(snap);
      expect(snap.at).toMatchObject({ kind: 'road', lane: kerb.lane });
      const span = (atEnd: boolean) => crossingSpan(compiled, kerb, atEnd, city);
      const end = span(true)!;
      const start = span(false);
      expect(snap.at.positionM).toBeLessThanOrEqual(Math.min(end.nearM, end.farM));
      expect(snap.at.positionM - 12).toBeGreaterThanOrEqual(
        start ? Math.max(start.nearM, start.farM) : 0,
      );
    }
  });

  it('is refused away from roads, and a depot takes a point of the lane', () => {
    const { city, compiled } = createEditor(busTown());
    expect(snapToRoad(city, compiled, { x: -5000, y: -5000 }, 8)).toBe('no_road');
    const lane = compiled.lanes[0]!;
    const snap = snapToRoad(city, compiled, lane.polyline[0]!, 0, false);
    expect(typeof snap).toBe('object');
  });
});

it('a depot placed for a line is its depot', () => {
  const town = transitTown();
  const editor = createEditor(town.city);
  const [place] = Object.keys(editor.city.places);
  apply(editor, placedDepot(editor.city, { placeId: place! }, town.lines.ring));
  const { depot } = editor.city.transit!.lines[town.lines.ring]!;
  expect(editor.city.transit!.depots[depot!]!.at).toEqual({ placeId: place });
});

describe('service windows', () => {
  const h = 3600;
  const windows = [
    { fromS: 6 * h, toS: 9 * h, headwayS: 600 },
    { fromS: 9 * h, toS: 20 * h, headwayS: 900 },
  ];

  it('stay in the day, in order and a quarter of an hour long', () => {
    expect(withWindow(windows, 0, { toS: 12 * h })[0]!.toS).toBe(9 * h);
    expect(withWindow(windows, 1, { fromS: 2 * h })[1]!.fromS).toBe(9 * h);
    expect(withWindow(windows, 1, { toS: 40 * h })[1]!.toS).toBe(30 * h);
    expect(withWindow(windows, 0, { fromS: 11 * h })[0]!.fromS).toBe(9 * h - 900);
    expect(withWindow(windows, 0, { headwayS: 300 })[0]).toEqual({ ...windows[0], headwayS: 300 });
  });

  it('are added in the longest gap, with the headway before it', () => {
    expect(withNewWindow(windows)).toEqual([
      ...windows,
      { fromS: 20 * h, toS: 30 * h, headwayS: 900 },
    ]);
    expect(withNewWindow([])).toEqual([{ fromS: 0, toS: 30 * h, headwayS: 900 }]);
    expect(withNewWindow([{ fromS: 0, toS: 30 * h, headwayS: 60 }])).toBeNull();
  });

  it('run past midnight', () => {
    expect(clockOf(25.5 * h)).toBe('25:30');
    expect(secondsOf('25:30')).toBe(25.5 * h);
    expect(secondsOf('30:01')).toBeNull();
    expect(secondsOf('six')).toBeNull();
  });
});
