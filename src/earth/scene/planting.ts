/** The groves, the trees of the yards and the shrubs under them, as the app plants a drawn city's
 * (render3d/groves.ts), for a tile of the plain town. They are laid out in one frame for the whole
 * region, so that the full piece has the same ones when it comes over the tile. No DOM: it runs in a
 * worker (plain.ts). */
import {
  createGeoReference,
  localToLonLat,
  lonLatToLocal,
  type GeoReference,
} from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { OsmData } from '../../importers/osm/parse';
import type { CompiledCity } from '../../network';
import { vegetationClearance, type Tree } from '../../render/vegetation';
import { grovesIn, type PlantFrame } from '../../render3d/groves';
import { finish } from '../../render3d/steps';
import type { ContextFeature } from '../../schema/city';

/** Metres from where the equator meets the first meridian, true to scale at the nearest whole degree of
 * latitude: within a hundredth so at the place itself, and the same for all places round it. */
export function plantFrame(geo: GeoReference): PlantFrame {
  const region = createGeoReference({ lon: 0, lat: Math.round(geo.origin.lat) });
  // Both are the same map, scaled: every point need not go through the globe.
  const between = (from: GeoReference, to: GeoReference) => {
    const { x, y } = lonLatToLocal(to, localToLonLat(from, { x: 0, y: 0 }));
    const scale = to.scale / from.scale;
    return (p: Vec2) => ({ x: x + p.x * scale, y: y + p.y * scale });
  };
  return { to: between(geo, region), from: between(region, geo) };
}

/** What is asked of a network by what plants the app's trees; here there is none. */
export const nowhere = {
  roads: [],
  nodes: [],
  lanes: [],
  connectors: [],
  parking: [],
  movements: [],
} as unknown as CompiledCity;

/** Round a junction the app has no tree, metres. */
const JUNCTION_M = 15;
/** So many to a tile at most, those nearest its middle: as the app has round its camera. */
const GROVE_TREES = 6000;

/** Whether the app would plant at a place, as far as the map's areas say: not in water, nor in a house. */
export function openIn(features: ContextFeature[]) {
  const open = vegetationClearance(nowhere, { nodes: {}, places: {}, context: { features } }, true);
  return (p: Vec2, radius: number) => open(p, radius, false);
}

export function grovesOf(
  features: ContextFeature[],
  place: { geo: GeoReference; half: number },
  /** `clear`: of the streets and of what `openIn` says. */
  street: { clear: (p: Vec2, radius: number) => boolean; junctions: readonly Vec2[] },
  built: ((x: number, y: number) => number) | undefined,
  existing: readonly Tree[],
): Tree[] {
  const { geo, half } = place;
  const near = new Map<string, Vec2[]>();
  const cell = (n: number) => Math.floor(n / JUNCTION_M);
  for (const p of street.junctions)
    for (const dx of [-1, 0, 1])
      for (const dy of [-1, 0, 1]) {
        const key = `${cell(p.x) + dx},${cell(p.y) + dy}`;
        near.set(key, [...(near.get(key) ?? []), p]);
      }
  const clear = (p: Vec2, radius: number) =>
    // Over the tile's edge they are the next one's.
    Math.abs(p.x) <= half &&
    Math.abs(p.y) <= half &&
    !near
      .get(`${cell(p.x)},${cell(p.y)}`)
      ?.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < JUNCTION_M) &&
    street.clear(p, radius);
  return finish(
    grovesIn(
      plantFrame(geo),
      features,
      { x: 0, y: 0 },
      half * Math.SQRT2,
      clear,
      built,
      existing,
      GROVE_TREES,
    ),
  );
}

/** Where streets meet: the corners with more than two arms. */
export function junctionsOf(
  ways: OsmData['way'],
  positions: ReadonlyMap<number, Vec2>,
  isStreet: (way: OsmData['way'][number]) => boolean,
): Vec2[] {
  const uses = new Map<number, number>();
  for (const way of ways)
    if (isStreet(way))
      way.nd.forEach((id, i) => {
        // The end of a street that only goes on is no junction.
        const arms = i === 0 || i === way.nd.length - 1 ? 1 : 2;
        uses.set(id, (uses.get(id) ?? 0) + arms);
      });
  return [...uses].flatMap(([id, arms]) => (arms > 2 ? (positions.get(id) ?? []) : []));
}
