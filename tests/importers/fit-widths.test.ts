import { describe, expect, it } from 'vitest';
import { importOsm } from '../../src/importers/osm';
import { osm } from './junction-group-osm';

// TASK-439: two ways mapped beside each other as separate roads leave each the room between their
// lines, so a width nobody mapped gives way to the mapped spacing.

const service = { highway: 'service' };

/** Two 120 m ways `apart` metres from each other, sharing no node; b starts at x = `from`. */
function pair(
  apart: number,
  a: Record<string, string>,
  b: Record<string, string>,
  from = -60,
  extra: { id: number; tags: Record<string, string>; points: [number, number][] }[] = [],
): { widths: number[]; offsets: number[]; inferred: string[][] }[] {
  const result = importOsm(
    osm([
      {
        id: 1,
        tags: a,
        points: [
          [-60, 0],
          [60, 0],
        ],
      },
      {
        id: 2,
        tags: b,
        points: [
          [from, apart],
          [from + 120, apart],
        ],
      },
      ...extra,
    ]),
    { importerVersion: 'test' },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  return [1, 2].map((way) => {
    const roads = Object.values(result.city.roads).filter((road) =>
      road.provenance.osmIds!.includes(way),
    );
    return {
      widths: roads.flatMap((road) => road.lanes.map((lane) => lane.widthM)),
      offsets: roads.map((road) => road.lateralOffsetM),
      inferred: roads.map((road) => road.provenance.inferred!),
    };
  });
}

const asTagged = { widths: [3, 3], offsets: [1.5, 1.5] };

describe('TASK-439 guessed widths fit the mapped spacing', () => {
  it('two untagged two-way ways share the room between their lines', () => {
    for (const street of pair(5.5, service, service)) {
      for (const width of street.widths) expect(width).toBeCloseTo(2.75, 2);
      for (const offset of street.offsets) expect(offset).toBeCloseTo(1.375, 3);
      for (const inferred of street.inferred) expect(inferred).toContain('fitted:5.50');
    }
    // 5.2 m apart: two 2.6 m lanes each; 6 m apart they fit already.
    for (const street of pair(5.2, service, service))
      for (const width of street.widths) expect(width).toBeCloseTo(2.6, 2);
    expect(pair(6.1, service, service)).toMatchObject([asTagged, asTagged]);
  });

  it('a two-way street keeps both lanes and its centre line', () => {
    // 4 m apart would leave 2 m lanes: the guesses stay rather than one shared lane
    // (Philadelphia's Commerce Street lost its centre line).
    const streets = pair(4, service, service);
    expect(streets).toMatchObject([asTagged, asTagged]);
    for (const street of streets) expect(street.inferred.flat()).not.toContain('sharedLane');
  });

  it('a tagged street keeps its width and the guessed one takes the rest', () => {
    const [tagged, guessed] = pair(5.6, { ...service, lanes: '2' }, service);
    expect(tagged).toMatchObject(asTagged);
    for (const width of guessed!.widths) expect(width).toBeCloseTo(2.6, 2);
  });

  it('leaves widths that cannot fit, a short stretch, and another layer', () => {
    // 2 m apart: one road drawn twice.
    expect(pair(2, service, service)).toMatchObject([asTagged, asTagged]);
    // A tagged 6 m street 5 m away leaves 4 m, two lanes of 2 m.
    expect(pair(5, { ...service, lanes: '2' }, service)).toMatchObject([asTagged, asTagged]);
    // Beside each other over 15 m only.
    expect(pair(5.5, service, service, 45)).toMatchObject([asTagged, asTagged]);
    expect(pair(5.5, service, { ...service, layer: '1' })).toMatchObject([asTagged, asTagged]);
  });

  it('a one-way lane narrows to 2.5 m at least', () => {
    const oneway = { ...service, oneway: 'yes' };
    expect(pair(2.6, oneway, oneway).map(({ widths }) => widths)).toEqual([[2.6], [2.6]]);
    expect(pair(2.4, oneway, oneway).map(({ widths }) => widths)).toEqual([[3], [3]]);
  });
});

describe('TASK-439 airside roads are left to the airside model', () => {
  it('at an airport a service road closed to cars keeps its width', () => {
    const closed = { ...service, access: 'no' };
    const taxiway = {
      id: 9,
      tags: { aeroway: 'taxiway' },
      points: [
        [-60, 300],
        [60, 300],
      ] as [number, number][],
    };
    expect(pair(5.5, closed, closed, -60, [taxiway])).toMatchObject([asTagged, asTagged]);
    // The same roads away from an airport, and open roads at one, fit the spacing.
    for (const street of pair(5.5, closed, closed)) expect(street.widths[0]).toBeCloseTo(2.75, 2);
    for (const street of pair(5.5, service, service, -60, [taxiway]))
      expect(street.widths[0]).toBeCloseTo(2.75, 2);
  });
});

describe('TASK-439 a fitted width belongs to its way', () => {
  it('the piece of the way past the beside-run keeps the fitted width', () => {
    // Way 1 runs on past a node (a side street) beyond the stretch way 2 runs beside it: no width
    // step where it runs on (Sindelfingen n:1028).
    const result = importOsm(
      osm([
        {
          id: 1,
          tags: service,
          points: [
            [-60, 0],
            [60, 0],
            [100, 0],
          ],
        },
        {
          id: 2,
          tags: service,
          points: [
            [-60, 5.5],
            [60, 5.5],
          ],
        },
        {
          id: 3,
          tags: service,
          points: [
            [60, 0],
            [60, -60],
          ],
        },
      ]),
      { importerVersion: 'test' },
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const widths = Object.values(result.city.roads)
      .filter((road) => road.provenance.osmIds!.includes(1))
      .flatMap((road) => road.lanes.map((lane) => lane.widthM));
    expect(widths.length).toBe(4);
    for (const width of widths) expect(width).toBeCloseTo(2.75, 2);
  });
});
