import pool from '../../../fixtures/lab/real-footprints.json';
import { cleanOutline, type Outline } from './footprints';
import { realGroups, type RealPick } from './settings';

// TASK-547: real building outlines from the bundled OSM extracts (© OpenStreetMap contributors,
// ODbL; dev/lab/real-footprints.ts samples them into fixtures/lab/real-footprints.json).

export interface RealFootprint {
  city: string;
  id: string;
  building: string;
  areaM2: number;
  levels?: number;
  heightM?: number;
  roofShape?: string;
  /** Decimetres about the outline's middle: [x0, y0, x1, y1, ...] per ring, the outer first. */
  rings: number[][];
}

export const realCities: Record<string, string> = pool.cities;
export const realFootprints = pool.footprints as RealFootprint[];
/** How many footprints a draw shows. */
export const drawSize = 12;

const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  return h >>> 0;
};

/** The footprints that meet the pick's city, group and area band. */
export function realMatches(pick: Omit<RealPick, 'draw' | 'index' | 'mapped'>) {
  const values: readonly string[] = realGroups[pick.group].values;
  const lo = Math.min(pick.minM2, pick.maxM2),
    hi = Math.max(pick.minM2, pick.maxM2);
  return realFootprints.filter(
    (f) =>
      (pick.city === 'all' || f.city === pick.city) &&
      (pick.group === 'all' || values.includes(f.building)) &&
      f.areaM2 >= lo &&
      f.areaM2 <= hi,
  );
}

/** A draw of up to `n` footprints: the matches ordered by a hash of their id and the draw. */
export function drawReal(pick: Omit<RealPick, 'index' | 'mapped'>, n = drawSize) {
  return realMatches(pick)
    .map((f) => ({ f, h: hash(`${pick.draw}:${f.city}:${f.id}`) }))
    .sort((a, b) => a.h - b.h || (a.f.id < b.f.id ? -1 : 1))
    .slice(0, n)
    .map(({ f }) => f);
}

export const realOutline = (f: RealFootprint): Outline =>
  cleanOutline(
    f.rings.map((r) =>
      Array.from({ length: r.length / 2 }, (_, i) => ({
        x: r[2 * i]! / 10,
        y: r[2 * i + 1]! / 10,
      })),
    ),
  );

export const realLabel = (f: RealFootprint) => `${realCities[f.city] ?? f.city} ${f.id}`;
