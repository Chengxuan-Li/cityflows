// Prototype (not for main): the scene's frame. Units (overture.ts) become scene metres at one
// scale, that of the anchor's latitude; a tile's own metres are placed in it. Plain numbers only.
import { WORLD, lonLatToUnit, type TileFrame } from './overture';

const EARTH_M = 2 * Math.PI * 6378137;

/** Where a tile's own frame lies in the scene: its centre, and scene metres to one of its own. */
export interface Placement {
  x: number;
  z: number;
  scale: number;
}

export class SceneFrame {
  /** Units of the session's origin, and metres to a unit there. */
  private ox = 0;
  private oy = 0;
  private m0 = 1;

  /** Puts the scene's origin at a place. */
  anchor(lon: number, lat: number) {
    [this.ox, this.oy] = lonLatToUnit(lon, lat);
    this.m0 = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
  }

  /** The scene's x and z of a unit. */
  toScene(ux: number, uy: number) {
    return { x: (ux - this.ox) * this.m0, z: (uy - this.oy) * this.m0 };
  }
  toUnit(x: number, z: number): [number, number] {
    return [this.ox + x / this.m0, this.oy + z / this.m0];
  }

  /** The placement of a tile at the anchor as it is now. */
  place(frame: TileFrame): Placement {
    return { ...this.toScene(frame.cx, frame.cy), scale: this.m0 / frame.mPerUnit };
  }
}
