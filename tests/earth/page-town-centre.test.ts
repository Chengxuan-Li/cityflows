import { describe, expect, it } from 'vitest';
import { centreAmong } from '../../src/earth/page/town-centre';

const found = { name: 'Kanazawa', lon: 136.61667, lat: 36.6, country: 'JP' };
const point = (lon: number, lat: number, ...names: string[]) => ({ names, lon, lat });

describe('the middle of a town', () => {
  it('is the map’s point of the same name, in any language', () => {
    const points = [
      point(136.62, 36.6, '金石', 'Kanaiwa'),
      point(136.656, 36.561, '金沢市', 'Kanazawa'),
    ];
    expect(centreAmong(found, points)).toEqual({ ...found, lon: 136.656, lat: 36.561 });
    const cadiz = { name: 'Cadiz', lon: -6.289, lat: 36.527 };
    expect(centreAmong(cadiz, [point(-6.297, 36.53, 'Cádiz')]).lon).toBe(-6.297);
  });

  it('stays as found when no such point is near', () => {
    expect(centreAmong(found, [])).toBe(found);
    expect(centreAmong(found, [point(137.2, 36.6, 'Kanazawa')])).toBe(found);
  });
});
