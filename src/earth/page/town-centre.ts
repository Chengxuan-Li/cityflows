/** Where a town's middle is. The place search gives a point that can lie kilometres off (Kanazawa's
 * is at its harbour); the map's own tiles hold the point its mappers gave the town. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { TILE_Z } from '../contract';
import { awayKm } from './arrival';
import { middleOf } from './footprint';

export interface NamedPoint {
  /** The town's names, in whatever languages. */
  names: string[];
  lon: number;
  lat: number;
}

/** The furthest a town's two points may be apart. */
const FURTHEST_KM = 12;
/** Tiles of this zoom hold every town and most villages. */
const ZOOM = 11;
/** The flight does not wait longer than this for a better point. */
const PATIENCE_MS = 1200;

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** The nearest point of that name near a place; the place itself when there is none. */
export function centreAmong<T extends { name: string; lon: number; lat: number }>(
  found: T,
  points: NamedPoint[],
): T {
  const name = plain(found.name);
  const [best] = points
    .filter(({ names }) => names.some((other) => plain(other) === name))
    .map((point) => ({ point, km: awayKm(found, point) }))
    .filter(({ km }) => km <= FURTHEST_KM)
    .sort((a, b) => a.km - b.km);
  return best ? { ...found, lon: best.point.lon, lat: best.point.lat } : found;
}

/** The towns and villages a tile of the map names. */
function pointsOf(data: ArrayBuffer, x: number, y: number): NamedPoint[] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers.place;
  const points: NamedPoint[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const { properties, ...feature } = layer!.feature(i).toGeoJSON(x, y, ZOOM);
    if (feature.geometry.type !== 'Point') continue;
    if (!['city', 'town', 'village'].includes(String(properties?.class))) continue;
    const [lon, lat] = feature.geometry.coordinates as [number, number];
    const names = Object.entries(properties ?? {}).flatMap(([key, value]) =>
      /^name\b|^name_/.test(key) && typeof value === 'string' ? [value] : [],
    );
    points.push({ names, lon, lat });
  }
  return points;
}

/** The found town at its middle, by the map's tiles (`url` with `{z}`, `{x}`, `{y}`); as it was
 * found when they do not say. Never rejects. */
export async function atItsCentre<T extends { name: string; lon: number; lat: number }>(
  found: T,
  url: string | undefined,
): Promise<T> {
  if (!url) return found;
  const middle = middleOf(found);
  const tile = (n: number) => n * 2 ** (ZOOM - TILE_Z);
  const [px, py] = [tile(middle.x), tile(middle.y)];
  // The four tiles round the point: it may lie across an edge from the middle.
  const tiles = [-0.5, 0.5].flatMap((dy) =>
    [-0.5, 0.5].map((dx) => [Math.floor(px + dx), Math.floor(py + dy)] as const),
  );
  try {
    const signal = AbortSignal.timeout(PATIENCE_MS);
    const points = await Promise.all(
      tiles.map(async ([x, y]) => {
        const address = url.replace('{z}', `${ZOOM}`).replace('{x}', `${x}`).replace('{y}', `${y}`);
        const answer = await fetch(address, { signal });
        return answer.ok ? pointsOf(await answer.arrayBuffer(), x, y) : [];
      }),
    );
    return centreAmong(found, points.flat());
  } catch {
    return found;
  }
}
