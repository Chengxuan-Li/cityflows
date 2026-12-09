import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { compileRail } from '../../src/network/rail';
import { buildTramTimetable, railTimetable } from '../../src/network/trams';
import { builtVariant, trainVariantFor } from '../../src/render3d/train-variants';
import { withoutRailLines } from '../../src/transit/rail-operations';

test('TASK-387: Freiburg keeps its tram service after an import shifts IDs by two', async () => {
  // The derived service: rail lines name the nodes and tracks of one import (TASK-454).
  const city = withoutRailLines((await openBundled('freiburg')).city);
  const before = buildTramTimetable(compileRail(city)!);
  const shift = (id: string) => id.replace(/\d+$/, (number) => String(Number(number) + 2));
  city.roads = Object.fromEntries(
    Object.values(city.roads).map((road) => [shift(road.id), { ...road, id: shift(road.id) }]),
  );
  expect(buildTramTimetable(compileRail(city)!).hash).toBe(before.hash);
  // Two extra roads also shift the later rail node IDs that choose departure offsets.
  city.rail!.nodes = Object.fromEntries(
    Object.values(city.rail!.nodes).map((node) => [
      shift(node.id),
      { ...node, id: shift(node.id) },
    ]),
  );
  for (const track of Object.values(city.rail!.tracks)) {
    track.from = shift(track.from);
    track.to = shift(track.to);
  }
  const after = buildTramTimetable(compileRail(city)!);
  const service = (table: typeof before) =>
    table.routes.map(({ sections }, route) => {
      // Track reservations can delay a departure when its offset changes. Compare the
      // number of departures and their requested cadence, not those conflict delays.
      const times = table.departures.filter((d) => d.route === route).map((d) => d.requestedS);
      return {
        sections,
        headways: times.map((time, i) => (times[i + 1] ?? times[0]! + table.periodS) - time),
      };
    });
  expect(before.routes).toHaveLength(8);
  expect(before.periodS).toBe(720);
  expect(after.periodS).toBe(before.periodS);
  expect(after.departures.map((d) => d.requestedS)).not.toEqual(
    before.departures.map((d) => d.requestedS),
  );
  expect(service(before).every(({ headways }) => headways.join(',') === '360,360')).toBe(true);
  expect(service(after)).toEqual(service(before));
});

// TASK-332: the variant each bundled city's routes are drawn with. London City's Elizabeth Line
// runs as `mainline` (it calls nowhere in the extract). TASK-333 draws both stopping and through
// rail services in left-hand-traffic cities as Elizabeth-line trains. Heathrow's timetable has
// no Link Line route, only the Piccadilly line.
test.for([
  ['london-city-airport', { dlr: 4, elizabeth: 2 }],
  ['heathrow', { tube: 1 }],
  ['munich', { sbahn: 2, intercity: 18, tram: 4 }],
  ['freiburg', { sbahn: 5, tram: 8 }],
  ['philadelphia', { nyc: 4, sbahn: 3, tram: 1 }],
  ['york', { elizabeth: 4 }],
  ['luebeck', { intercity: 3 }],
] as const)(
  '%s routes take their variants',
  // Compiling Heathrow takes 50-70 s on CI since TASK-432's extra lot bays: allow 180 s.
  { timeout: 180_000 },
  async ([id, expected]) => {
    const { city } = await openBundled(id);
    const result = compile(city);
    if (!result.ok) throw Error(id);
    const rail = result.compiled.rail!;
    const table = railTimetable(rail);
    const counts: Record<string, number> = {};
    const subwayLines = new Set<string>();
    for (const route of table.routes) {
      const variant = trainVariantFor(route, rail, city.drivingSide);
      counts[variant] = (counts[variant] ?? 0) + 1;
      // Philadelphia's Broad Street and Market-Frankford lines are its subway routes.
      if (variant === 'nyc')
        expect(
          route.sections.some((s) =>
            /Broad Street|Market-Frankford/.test(rail.tracks[s.track]!.name ?? ''),
          ),
        ).toBe(true);
      if (variant === 'tube' || variant === 'nyc') {
        for (const { track } of route.sections) {
          const { kind, name } = rail.tracks[track]!;
          if (kind === 'subway' && name) subwayLines.add(name);
        }
      }
      expect(builtVariant(variant).id).toBe(variant);
    }
    expect(counts).toEqual(expected);
    if (id === 'heathrow')
      expect(subwayLines).toEqual(
        new Set(['Piccadilly Line (Heathrow Branch)', 'Piccadilly Line (Heathrow T4 Loop)']),
      );
    if (id === 'philadelphia') {
      expect(subwayLines).toEqual(new Set(['Broad Street Line', 'Market-Frankford Line']));
      // PATCO is mapped but has no scheduled route in this extract. Classify its real track
      // in isolation so the presentation rule is tested without changing the timetable.
      const patco = rail.tracks.find((track) => track.name === 'PATCO High Speed Line')!;
      const route = {
        ...table.routes[0]!,
        sections: [{ track: patco.idx, forward: true, startM: 0, endM: patco.lengthM }],
      };
      expect(builtVariant(trainVariantFor(route, rail, city.drivingSide)).id).toBe('nyc');
    }
  },
);
