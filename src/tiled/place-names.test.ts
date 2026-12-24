import { describe, expect, it } from 'vitest';
import { placeNameCandidates, placeNamesOf } from './place-names';

// Large regions: the region's place names. Settlements and high summits inside the box, bigger
// places first; each kind labelled over its band of map scales, a lower summit from nearer.

const node = (lon: number, lat: number, tag: Record<string, string>) => ({ lon, lat, tag });
const box = { minX: -50, minY: -50, maxX: 50, maxY: 50 };

describe('tiled region: place names', () => {
  it('keeps the named places and high summits in the box, in order', () => {
    const names = placeNamesOf(
      [
        node(1, 1, { place: 'village', name: 'Dorf' }),
        node(2, 2, { place: 'city', name: 'Stadt', population: '700000' }),
        node(3, 3, { place: 'town', name: 'Klein', population: '9000' }),
        node(4, 4, { place: 'town', name: 'Gross', population: '90000' }),
        node(5, 5, { natural: 'peak', name: 'Berg', ele: '878' }),
        node(6, 6, { natural: 'peak', name: 'Hügel', ele: '180' }),
        node(7, 7, { place: 'locality', name: 'Flur' }),
        node(8, 8, { place: 'village' }),
        node(99, 99, { place: 'city', name: 'Fern' }),
      ],
      (lon, lat) => ({ x: lon, y: -lat }),
      box,
    );
    expect(names.map((n) => n.name)).toEqual(['Stadt', 'Gross', 'Klein', 'Dorf', 'Berg']);
    expect(names[0]).toEqual({ name: 'Stadt', kind: 'city', pos: [2, -2], size: 700000 });
  });

  it('labels each kind over its band, before every other label', () => {
    const [city, peak, low] = placeNameCandidates([
      { name: 'Stadt', kind: 'city', pos: [0, 0], size: 1e6 },
      { name: 'Berg', kind: 'peak', pos: [0, 0], size: 800 },
      { name: 'Kopf', kind: 'peak', pos: [0, 0], size: 500 },
    ]);
    expect(city!.kind).toBe('place');
    expect(city!.rank).toBeLessThan(0);
    expect(city!.rank).toBeLessThan(peak!.rank);
    expect(city!.minZoom).toBeLessThan(peak!.minZoom);
    expect(peak!.kind).toBe('landform');
    expect(low!.minZoom).toBeCloseTo(peak!.minZoom * 8);
    expect(city!.emPx).toBeGreaterThan(peak!.emPx!);
  });
});
