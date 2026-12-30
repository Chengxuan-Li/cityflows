/** Where a chosen place is shown from, and how the camera gets there. */
import { TILE_Z } from '../contract';
import type { View } from './address';
import { middleOf } from './footprint';
import { LEVELS } from './tile-levels';

/** A town, seen from over its roofs. */
export const arrivalAt = ({ lon, lat }: { lon: number; lat: number }): View => ({
  lon,
  lat,
  zoom: 15.7,
  bearing: -20,
  pitch: 60,
});

const RAD = Math.PI / 180;

/** Kilometres between two places over the ground. */
export function awayKm(a: { lon: number; lat: number }, b: { lon: number; lat: number }) {
  const h =
    Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Further than this from where a place was chosen, a view is of another one, km. */
export const AWAY_KM = 15;

/** How long the way takes, ms: longer the more the picture changes. */
export function flightMs(from: Pick<View, 'lon' | 'lat' | 'zoom'>, to: View) {
  const climb = Math.max(0, Math.log2(Math.max(1, awayKm(from, to))) - 1) * 180;
  return Math.round(Math.min(6500, 1200 + Math.abs(to.zoom - from.zoom) * 260 + climb));
}

/** The parts of the way in which the camera gathers speed, and slows down. */
const [GATHER, SLOW] = [0.12, 0.25];

/** How far the camera is on its way after a part of the time. It keeps an even speed in the middle:
 * maplibre's own easing rushes through the country and the region before their tiles are there. */
export function flightEase(t: number) {
  const speed = 1 / (1 - (GATHER + SLOW) / 2);
  if (t < GATHER) return (speed * t * t) / (2 * GATHER);
  if (t > 1 - SLOW) return 1 - (speed * (1 - t) ** 2) / (2 * SLOW);
  return speed * (t - GATHER / 2);
}

/** At this zoom the first buildings are seen, a little under the map's tile below it. */
const LANDING_Z = 12;

interface MapTile {
  z: number;
  x: number;
  y: number;
}

/** The map's tiles the way down goes through, in the order they are needed on a slow link: those
 * under the first buildings, those round them, and those of the levels on the way
 * (tile-levels.ts), coarse to fine: the four round the place of each. */
export function tilesOnTheWay(to: { lon: number; lat: number }, from: number) {
  const { x, y } = middleOf(to);
  const under: MapTile[] = [];
  const round: MapTile[] = [];
  const above: MapTile[] = [];
  const levels = [...LEVELS.map(({ level }) => level), 12, 13, TILE_Z];
  for (const z of levels.filter((level) => level > from)) {
    const side = 2 ** z;
    const at = (n: number) => (n * side) / 2 ** TILE_Z;
    for (const dy of [-1, 0])
      for (const dx of [-1, 0]) {
        const column = Math.round(at(x)) + dx;
        const row = Math.round(at(y)) + dy;
        if (row < 0 || row >= side) continue;
        const its = column === Math.floor(at(x)) && row === Math.floor(at(y));
        const list = z < LANDING_Z ? above : its ? under : round;
        list.push({ z, x: (column + side) % side, y: row });
      }
  }
  return { under, round, above };
}

/** A town on the map: a place of the map's tiles and where it is on the screen. */
export interface TownAt {
  name: string;
  lon: number;
  lat: number;
  /** The map's own order: 1 is the most important. */
  rank: number;
  x: number;
  y: number;
}

/** The town a click means: from far out a finger covers a whole region, so the nearest one within
 * its reach, a large one before a small one as near. */
export function townNear(towns: TownAt[], x: number, y: number, reachPx = 45): TownAt | undefined {
  const far = (town: TownAt) => Math.hypot(town.x - x, town.y - y);
  return towns
    .filter((town) => far(town) <= reachPx)
    .sort((a, b) => far(a) + a.rank * 1.5 - (far(b) + b.rank * 1.5))[0];
}
