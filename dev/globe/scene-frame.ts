// Prototype (not for main): the scene's frame. Units (overture.ts) become scene metres at one
// scale, that of the anchor's latitude; a tile's own metres are placed in it. The anchor follows
// the camera. Plain numbers only.
//
// Heights are true metres everywhere (a tile's group is scaled in x and z alone), so that the
// ground of two tiles meets at their edge. Across the ground a scene metre is a true one at the
// anchor's latitude only. Elsewhere a tile is `Placement.scale` times its size, so its heights look
// too low (scale above 1) or too high by that factor: 0.4 % at 20 km north or south, at 50 degrees.
import { WORLD, lonLatToUnit, unitToLonLat, type TileFrame } from './overture';

const EARTH_M = 2 * Math.PI * 6378137;

/** How far the camera's target may go from the anchor before the anchor follows, metres. */
export const ANCHOR_RANGE_M = 20_000;

/** True metres to a unit at a latitude. */
export const metresPerUnit = (lat: number) => (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);

/** Where a tile's own frame lies in the scene: its centre, and scene metres to one of its own. */
export interface Placement {
  x: number;
  z: number;
  scale: number;
}

/** What a move of the anchor does to the scene: where the new origin was, and new scene metres to
 * an old one. A point at `p` is at `(p - shift) * scale` from then on (`shiftPoint`). */
export interface Shift {
  x: number;
  z: number;
  scale: number;
}

/** The same number the nearest to zero, on a circle `round` long. */
const wrap = (d: number, round: number) => d - Math.round(d / round) * round;

interface Point {
  x: number;
  y: number;
  z: number;
}

export const shiftPoint = (by: Shift, p: { x: number; z: number }) => ({
  x: (p.x - by.x) * by.scale,
  z: (p.z - by.z) * by.scale,
});

/** The camera and its target after a move of the anchor. The target keeps its height, which is the
 * ground's; the camera's offset from it is scaled in all three axes, so the view's direction stays
 * and the ground at the target's height is drawn where it was. */
export function shiftCamera(by: Shift, target: Point, camera: Point) {
  const at = { ...shiftPoint(by, target), y: target.y };
  return {
    target: at,
    camera: { ...shiftPoint(by, camera), y: at.y + (camera.y - target.y) * by.scale },
  };
}

/** The size of the square, in metres, that the origin of the ground's patterns is kept in. The noise
 * has no period (a hash of whole cells), so the patterns change once when the origin wraps, every
 * 65 km of travel. A larger square would cost the shader's 32-bit floats their centimetres. */
export const PATTERN_WRAP_M = 65_536;

/** The patterns' origin (style-pass.ts `setPatternOrigin`) after a move of the anchor: the pattern
 * at the camera's target stays as it is. Further off it slides by the change of scale alone, a few
 * metres at a kilometre. */
export function shiftPattern(by: Shift, origin: { x: number; z: number }) {
  const wrap = (d: number) => d - Math.round(d / PATTERN_WRAP_M) * PATTERN_WRAP_M;
  return { x: wrap(origin.x + by.x), z: wrap(origin.z + by.z) };
}

/** What turns scene metres into units and back: a `SceneFrame`, or the tiles that hold one. */
type Frame = Pick<SceneFrame, 'toScene' | 'toUnit'>;

/** A point of the scene over the Earth, and a distance there in true metres. */
export function geoOf(frame: Frame, x: number, z: number, distance: number) {
  const [ux, uy] = frame.toUnit(x, z);
  const { lon, lat } = unitToLonLat(ux, uy);
  return {
    lon: wrap(lon, 360),
    lat,
    distance: (frame.toUnit(x + distance, z)[0] - ux) * metresPerUnit(lat),
  };
}

/** The reverse of `geoOf`. */
export function sceneOf(frame: Frame, geo: { lon: number; lat: number; distance: number }) {
  const [ux, uy] = lonLatToUnit(geo.lon, geo.lat);
  const { x, z } = frame.toScene(ux, uy);
  return { x, z, distance: frame.toScene(ux + geo.distance / metresPerUnit(geo.lat), uy).x - x };
}

/** What the camera sees to from a distance to its target: its near and far planes, and how many
 * times further than in a street view the air reaches (the visibility and height of the fog). */
export const sightOf = (distance: number) => ({
  near: Math.max(4, distance * 0.004),
  far: Math.max(90_000, distance * 10),
  air: Math.max(1, distance / 1600),
});

export class SceneFrame {
  /** Units of the scene's origin, and metres to a unit there. */
  private ox = 0;
  private oy = 0;
  private m0 = 1;

  /** Puts the scene's origin at a place. */
  anchor(lon: number, lat: number) {
    [this.ox, this.oy] = lonLatToUnit(lon, lat);
    this.m0 = metresPerUnit(lat);
  }

  /** Moves the anchor to the camera's target once that is more than 20 km from it. The caller then
   * places every tile again (`place`) and shifts what it holds in scene coordinates, all before the
   * next picture. Undefined: the anchor stayed. */
  follow(x: number, z: number): Shift | undefined {
    if (Math.hypot(x, z) <= ANCHOR_RANGE_M) return undefined;
    const was = this.m0;
    const [ux, uy] = this.toUnit(x, z);
    // Tiles are numbered from the antimeridian: past it the numbers begin again.
    this.ox = ((ux % WORLD) + WORLD) % WORLD;
    this.oy = uy;
    this.m0 = metresPerUnit(unitToLonLat(this.ox, this.oy).lat);
    return { x, z, scale: this.m0 / was };
  }

  /** The scene's x and z of a unit: of its copy nearest the anchor, round the Earth either way. */
  toScene(ux: number, uy: number) {
    return { x: wrap(ux - this.ox, WORLD) * this.m0, z: (uy - this.oy) * this.m0 };
  }
  toUnit(x: number, z: number): [number, number] {
    return [this.ox + x / this.m0, this.oy + z / this.m0];
  }

  /** The placement of a tile at the anchor as it is now. */
  place(frame: TileFrame): Placement {
    return { ...this.toScene(frame.cx, frame.cy), scale: this.m0 / frame.mPerUnit };
  }
}
