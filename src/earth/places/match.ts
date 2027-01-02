/** Finds the building an entry is about among those of a tile: by its map id, then by where it stands.
 * What is found in no sure way is told, and the entry is not drawn on another building. */
import { FillRule, areaPaths, intersect, type Paths64 } from 'clipper2-ts';
import { pointInPolygon } from '../../geo/polyline';
import { createGeoReference, lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { ContextAreaFeature } from '../../schema/city';
import type { TileFrame } from '../contract';
import type { BuildingMark, LonLat } from './types';

/** An outline in a tile's frame. */
export function inFrame(frame: TileFrame, outline: readonly LonLat[]): Vec2[] {
  const geo = createGeoReference(frame);
  return outline.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
}

const paths = (ring: readonly Vec2[]): Paths64 => [
  // Centimetres, as whole numbers.
  ring.map(({ x, y }) => ({ x: Math.round(x * 100), y: Math.round(y * 100) })),
];
const size = (of: Paths64) => Math.abs(areaPaths(of));
/** One lies wholly beside the other: nearly all pairs of a town, told without the dear intersection. */
function apart(a: readonly Vec2[], b: readonly Vec2[]) {
  const [first] = a;
  if (!first) return true;
  let { x: minX, y: minY } = first,
    [maxX, maxY] = [minX, minY];
  for (const { x, y } of a) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return (
    b.every(({ x }) => x < minX) ||
    b.every(({ x }) => x > maxX) ||
    b.every(({ y }) => y < minY) ||
    b.every(({ y }) => y > maxY)
  );
}
/** The ground two outlines share, as a part of what they cover together: 1 where they are the same. */
export function overlap(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (apart(a, b)) return 0;
  const [pa, pb] = [paths(a), paths(b)];
  const shared = size(intersect(pa, pb, FillRule.NonZero));
  const whole = size(pa) + size(pb) - shared;
  return whole ? shared / whole : 0;
}

/** From here on two outlines are taken for the same building. */
const SAME = 0.6;
/** And from here on another one is too like it to be sure. */
const RIVAL = 0.3;
/** Under this a building with the right id was drawn anew. */
const REDRAWN = 0.8;

export type Match =
  | {
      found: ContextAreaFeature;
      by: 'ref' | 'osm' | 'overlap' | 'point';
      /** To be told. */
      note?: string;
    }
  | { found?: undefined; note: string };

/** `outline` and `at`: the mark's own, in the tile's frame; one of them is there. */
export function matchBuilding(
  mark: Pick<BuildingMark, 'ref' | 'osm'>,
  { outline, at }: { outline?: readonly Vec2[]; at?: Vec2 | undefined },
  buildings: readonly ContextAreaFeature[],
): Match {
  const holds = (ring: readonly Vec2[]) => !!at && pointInPolygon(at, [...ring, ring[0]!]);
  const shared = ({ rings }: ContextAreaFeature) => {
    const ring = rings[0] ?? [];
    return outline ? overlap(outline, ring) : Number(ring.length > 2 && holds(ring));
  };
  const percent = (part: number) => `${Math.round(part * 100)}%`;
  const ids = [
    ['ref', (b: ContextAreaFeature) => !!mark.ref && b.ref === mark.ref],
    ['osm', (b: ContextAreaFeature) => !!mark.osm && b.sources?.rings?.source === mark.osm],
  ] as const;
  for (const [by, has] of ids) {
    const named = buildings.filter(has);
    if (named.length !== 1) continue;
    const [found] = named as [ContextAreaFeature];
    const part = shared(found);
    // An id that the map gave to something elsewhere, or that was written down wrong.
    if (part === 0) return { note: `its id is of a building elsewhere (${found.ref})` };
    const notes = [
      ...(by === 'osm' && mark.ref
        ? [`found by its OpenStreetMap id; it is now ${found.ref}`]
        : []),
      ...(part < REDRAWN ? [`its outline was changed: ${percent(part)} is the same`] : []),
    ];
    return { found, by, ...(notes.length && { note: notes.join('; ') }) };
  }
  const near = buildings
    .map((building) => ({ building, part: shared(building) }))
    .filter(({ part }) => part >= RIVAL)
    .sort((a, b) => b.part - a.part);
  const [best, next] = near;
  if (!best) return { note: 'no building stands there' };
  if (best.part < SAME || next)
    return {
      note: `no building is surely the same: ${near.map((n) => `${n.building.ref} (${percent(n.part)})`).join(', ')}`,
    };
  const lost = mark.ref || mark.osm ? 'its ids are of no building here; ' : '';
  return outline
    ? {
        ...{ found: best.building, by: 'overlap' },
        note: `found by its outline alone (${percent(best.part)} the same); it is now ${best.building.ref}`,
      }
    : {
        ...{ found: best.building, by: 'point' },
        ...(lost && { note: `${lost}found by its point alone: ${best.building.ref}` }),
      };
}
