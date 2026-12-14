import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';

/** Land use that is built up (OSM `landuse=*`). */
const builtLanduse = new Set(['residential', 'commercial', 'industrial', 'retail']);
/** Buildings that do not make a place built up: outbuildings and allotment huts. */
const outbuildings = new Set([
  'shed',
  'garage',
  'garages',
  'carport',
  'greenhouse',
  'roof',
  'hut',
  'barn',
  'allotment_house',
]);
const CELL_M = 50;
/** Buildings within the 150 m square round a point that make it built up. */
const NEAR_BUILDINGS = 4;

/** TASK-523: whether a point lies in a built-up area: inside residential, commercial, industrial
 * or retail land use, or among a few buildings (outbuildings apart). Roads outside built-up areas
 * are mostly unlit in Germany, so lamps the map does not have are generated only inside them. */
export function builtUpTest(features: readonly ContextFeature[]): (p: Vec2) => boolean {
  const key = (x: number, y: number) => x * 131072 + y;
  const buildings = new Map<number, number>();
  const built = new Set<number>();
  for (const f of features) {
    if (f.kind !== 'area' || !f.rings[0]?.length) continue;
    const ring = f.rings[0];
    if (f.class === 'building') {
      if (outbuildings.has(f.sub ?? '')) continue;
      let x = 0,
        y = 0;
      for (const p of ring) {
        x += p.x;
        y += p.y;
      }
      const k = key(Math.floor(x / ring.length / CELL_M), Math.floor(y / ring.length / CELL_M));
      buildings.set(k, (buildings.get(k) ?? 0) + 1);
    } else if (f.class === 'landuse' && builtLanduse.has(f.sub ?? '')) {
      // The cells whose middles the land use's outline holds.
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const p of ring) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++)
        for (let cy = Math.floor(minY / CELL_M); cy <= Math.floor(maxY / CELL_M); cy++)
          if (inside({ x: (cx + 0.5) * CELL_M, y: (cy + 0.5) * CELL_M }, f.rings))
            built.add(key(cx, cy));
    }
  }
  return (p) => {
    const cx = Math.floor(p.x / CELL_M),
      cy = Math.floor(p.y / CELL_M);
    if (built.has(key(cx, cy))) return true;
    let near = 0;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) near += buildings.get(key(cx + dx, cy + dy)) ?? 0;
    return near >= NEAR_BUILDINGS;
  };
}

/** Even-odd: inside the outer ring and outside its holes. */
function inside(p: Vec2, rings: readonly (readonly Vec2[])[]) {
  let odd = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!,
        b = ring[j]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
        odd = !odd;
    }
  return odd;
}
