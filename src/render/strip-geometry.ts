import type { CompiledCity, CStrip } from '../network';
import type { Vec2 } from '../geo/vec2';
import type { CityGeometry } from './types';

const stripsByRoad = new WeakMap<CompiledCity, Map<string, CStrip[]>>();
/** TASK-523: a road's parking strips on one side, in the city's order: indexed once per city
 * rather than filtered from every strip per road. Callers never change the list. */
export function stripsOn(city: CompiledCity, road: number, side: 'left' | 'right'): CStrip[] {
  let byRoad = stripsByRoad.get(city);
  if (!byRoad) {
    byRoad = new Map();
    for (const strip of city.strips ?? []) {
      const key = `${strip.road}:${strip.side}`;
      if (!byRoad.has(key)) byRoad.set(key, []);
      byRoad.get(key)!.push(strip);
    }
    stripsByRoad.set(city, byRoad);
  }
  return byRoad.get(`${road}:${side}`) ?? [];
}

/** Only mapped strips receive painted slot separators; inferred stock stays unmarked. */
export function stripTicks(
  city: CompiledCity,
  source?: CityGeometry,
): { road: number; points: Vec2[] }[] {
  // The first facility with each id, as a `find` per strip would give.
  const byId = new Map<string, (typeof city.parking)[number]>();
  for (const p of city.parking) if (!byId.has(p.id)) byId.set(p.id, p);
  return (city.strips ?? []).flatMap((strip) => {
    const facility = source?.parking?.[strip.id] ?? byId.get(strip.id)?.source;
    if (facility?.provenance.inferred?.includes('strip')) return [];
    return strip.slots.map((index) => {
      const space = city.parkingSpaces![index]!;
      const c = Math.cos(space.heading),
        s = Math.sin(space.heading);
      const dx = (c * space.lengthM) / 2,
        dy = (s * space.lengthM) / 2;
      const wx = (-s * space.widthM) / 2,
        wy = (c * space.widthM) / 2;
      return {
        road: strip.road,
        points: [
          { x: space.position.x + dx + wx, y: space.position.y + dy + wy },
          strip.layout === 'parallel'
            ? { x: space.position.x + dx - wx, y: space.position.y + dy - wy }
            : { x: space.position.x - dx + wx, y: space.position.y - dy + wy },
        ],
      };
    });
  });
}
