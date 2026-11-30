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
    for (const street of pair(4, service, service)) {
      for (const width of street.widths) expect(width).toBeCloseTo(2, 2);
      for (const offset of street.offsets) expect(offset).toBeCloseTo(1, 2);
      // Under two 2.5 m lanes: one carriageway both directions share.
      for (const inferred of street.inferred)
        expect(inferred).toEqual(expect.arrayContaining(['sharedLane', 'fitted:4.00']));
    }
    // 5.5 m apart both keep two lanes; 6 m apart they fit already.
    for (const street of pair(5.5, service, service)) {
      for (const width of street.widths) expect(width).toBeCloseTo(2.75, 2);
      expect(street.inferred.flat()).not.toContain('sharedLane');
    }
    expect(pair(6.1, service, service)).toMatchObject([asTagged, asTagged]);
  });

  it('a tagged street keeps its width and the guessed one takes the rest', () => {
    const [tagged, guessed] = pair(5, { ...service, lanes: '2' }, service);
    expect(tagged).toMatchObject(asTagged);
    for (const width of guessed!.widths) expect(width).toBeCloseTo(2, 2);
  });

  it('leaves widths that cannot fit, a short stretch, and another layer', () => {
    // 2 m apart: less than the narrowest pair (3 m each), one road drawn twice.
    expect(pair(2, service, service)).toMatchObject([asTagged, asTagged]);
    // A tagged 6 m street 4 m away leaves 2 m.
    expect(pair(4, { ...service, lanes: '2' }, service)).toMatchObject([asTagged, asTagged]);
    // Beside each other over 15 m only.
    expect(pair(4, service, service, 45)).toMatchObject([asTagged, asTagged]);
    expect(pair(4, service, { ...service, layer: '1' })).toMatchObject([asTagged, asTagged]);
  });

  it('a one-way lane narrows to 2.5 m at least', () => {
    const oneway = { ...service, oneway: 'yes' };
    expect(pair(2.6, oneway, oneway).map(({ widths }) => widths)).toEqual([[2.6], [2.6]]);
    expect(pair(2.4, oneway, oneway).map(({ widths }) => widths)).toEqual([[3], [3]]);
  });
});
