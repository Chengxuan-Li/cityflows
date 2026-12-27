import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat } from 'three';
import { FAR_LAMP_STRIDE } from '../render3d/far-lights';

/**
 * TASK-595 (docs/decisions/2026-12-27-after-weather.md): the street lamps round the camera as a
 * map the wet paving looks its reflections up in (weather.ts `cfxLampsAlong`): each lamp a small
 * spot (a Gaussian of a texel) at its foot, mipmapped, so a puddle reads a lamp sharp and wet
 * asphalt reads it blurred, along the mirror direction. The street layer's tiles add their lamps
 * as they come and take them away as they go (`wetLamps.add`); the map is drawn again round the
 * camera's target when they change or the target moves on, only while something is wet after dark.
 */

/** Texels a side and metres a texel: 1.5 km round the target. */
export const LAMP_MAP_SIZE = 1024;
export const LAMP_MAP_CELL_M = 1.5;
/** The map is drawn again once the target is this far from its centre, m, or the lamps changed,
 * at most every `REDRAW_MS`. */
const RECENTRE_M = 250;
const REDRAW_MS = 1000;

interface LampSet {
  /** x, ground, z and height a lamp (`FAR_LAMP_STRIDE`), from the tile's corner. */
  points: Float32Array;
  x: number;
  z: number;
}

/** The lamps of the tiles shown, and the map drawn from them. */
export function createLampMap(size = LAMP_MAP_SIZE, cellM = LAMP_MAP_CELL_M) {
  const sets = new Set<LampSet>();
  let version = 0;
  let drawn: { version: number; x: number; z: number; ms: number } | null = null;
  const data = new Uint8Array(size * size);
  const texture = new DataTexture(data, size, size, RedFormat);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  /** x and z of the map's corner, one over its width (m), its texels a side; z 0 before a draw. */
  const rect: [number, number, number, number] = [0, 0, 0, size];
  // A spot's weights: a Gaussian of one texel, 5 by 5.
  const spot = Array.from({ length: 25 }, (_, i) => {
    const dx = (i % 5) - 2,
      dz = Math.floor(i / 5) - 2;
    return Math.round(255 * Math.exp(-(dx * dx + dz * dz) / 2));
  });

  /** Draws the lamps round (x, z): returns how many fell in. */
  function draw(cx: number, cz: number) {
    data.fill(0);
    const half = (size * cellM) / 2;
    const x0 = cx - half,
      z0 = cz - half;
    let n = 0;
    for (const s of sets)
      for (let k = 0; k < s.points.length; k += FAR_LAMP_STRIDE) {
        const i = Math.round((s.x + s.points[k]! - x0) / cellM - 0.5),
          j = Math.round((s.z + s.points[k + 2]! - z0) / cellM - 0.5);
        // None within the spot's reach of the edge: the map's border stays dark.
        if (i < 3 || j < 3 || i >= size - 3 || j >= size - 3) continue;
        n++;
        for (let t = 0; t < 25; t++) {
          const at = (j + Math.floor(t / 5) - 2) * size + i + (t % 5) - 2;
          if (spot[t]! > data[at]!) data[at] = spot[t]!;
        }
      }
    texture.needsUpdate = true;
    rect[0] = x0;
    rect[1] = z0;
    rect[2] = 1 / (size * cellM);
    return n;
  }

  return {
    texture,
    rect,
    /** A tile's lamps (`FAR_LAMP_STRIDE` floats each, from its corner at x, z); returns what
     * takes them away again. */
    add(points: Float32Array, x: number, z: number) {
      const set = { points, x, z };
      sets.add(set);
      version++;
      return () => {
        if (sets.delete(set)) version++;
      };
    },
    /** Each frame the map is wanted (something wet after dark): drawn again round the target when
     * the lamps changed or it moved on. Returns whether it was drawn. */
    update(x: number, z: number, nowMs: number) {
      if (drawn && nowMs - drawn.ms < REDRAW_MS) return false;
      if (
        drawn &&
        drawn.version === version &&
        Math.max(Math.abs(x - drawn.x), Math.abs(z - drawn.z)) < RECENTRE_M
      )
        return false;
      draw(x, z);
      drawn = { version, x, z, ms: nowMs };
      return true;
    },
    /** For tests: the lamps held. */
    get lamps() {
      let n = 0;
      for (const s of sets) n += s.points.length / FAR_LAMP_STRIDE;
      return n;
    },
    dispose() {
      texture.dispose();
    },
  };
}

export type LampMap = ReturnType<typeof createLampMap>;

/** The tiled view's lamps' map, shared by the street layer (which adds its tiles' lamps) and the
 * weather (which draws it and hands it to the wet surfaces). */
export const wetLamps = createLampMap();
