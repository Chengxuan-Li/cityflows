import type { StyleRole } from '../types';

/**
 * Tiled region, phase D, transit: how a tile carries the parts of the app's own objects (the rail
 * paint and structures, tunnels, catenary, level crossings, the airside paving and the apron),
 * built whole in node and cut by tile (parts-build.ts), made again in the page (parts-view.ts).
 *
 * A part is one of the app's meshes, line sets or instanced meshes: its geometry is the tile's
 * mesh `key` (positions from the tile's corner); an instanced part's base geometry is the instance
 * set `<key>~g` (its index `<key>~i`) and its instances the set `<key>` (`m`: the matrix's three
 * axis columns, then its translation from the tile's corner, Float32; `c`: the colour, Uint8).
 * Its material is described by the values the app gave it, and the app's own shader hooks by name.
 */

export type Hook =
  /** The rail paint's fade near the camera, where the track detail stands (track-detail.ts). */
  | 'paint-fade'
  /** Pushed back by the airside's ground tier (ground-depth.ts). */
  | 'tier-apron'
  | 'tier-taxiway'
  | 'tier-runway'
  /** The tram paving's asphalt grain (rail.ts). */
  | 'asphalt'
  /** Thin paint lines kept a pixel and a half wide (markings.ts `thinPaint`). */
  | 'thin-paint';

export interface MaterialDesc {
  type: 'basic' | 'lambert' | 'line';
  color: number;
  emissive?: number;
  emissiveIntensity?: number;
  vertexColors?: boolean;
  side?: number;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  depthTest?: boolean;
  colorWrite?: boolean;
  /** Write, ref, func, z pass, fail, z fail, write mask, func mask. */
  stencil?: [boolean, number, number, number, number, number, number, number];
  /** Factor, units. */
  polygonOffset?: [number, number];
  blending?: number;
  /** Unlit and kept lit after dark (no light tint). */
  lit?: boolean;
  hook?: Hook;
}

export interface PartDesc {
  key: string;
  kind: 'mesh' | 'lines' | 'instanced';
  name: string;
  material: MaterialDesc;
  role: StyleRole;
  order?: number;
  cast?: boolean;
  receive?: boolean;
  /** False where the app draws it without frustum culling. */
  culled?: boolean;
}

/** A 100 m chunk of the close-up track (track-detail.ts): its mesh `d<n>`, its sleepers the set
 * `s<n>` (`p`: x, y, z in 2 cm steps from the tile's middle, Int16; `a`: the yaw in 1/10,000 rad,
 * Int16; `k`: the sleeper's look, an index into `sleepers`), and its box (world metres). */
export interface ChunkDesc {
  n: number;
  min: [number, number, number];
  max: [number, number, number];
  sleepers: number;
}
/** A sleeper look: its size (x, y, z: width, depth, length) and colour. */
export type SleeperLook = [number, number, number, number];

/** What a transit tile's `extra` holds. */
export interface TransitExtra {
  parts?: PartDesc[];
  chunks?: ChunkDesc[];
  sleepers?: SleeperLook[];
  /** Station furniture (render/station-furniture.ts), the boards' static text by platform. */
  stations?: {
    furniture: import('../../../render/station-furniture').StationFurniture;
    boards: Record<string, import('../../../render/station-furniture').DepartureDisplay>;
  };
  tramStops?: import('../../../render/tram-stops').TramStopPlacement[];
  /** The airfield's lights: the instance set `halos` (`cs`: x, y, z from the tile's corner and
   * size, Float32; `t`: tint, Uint8) and the stands' floodlight pools (world metres). */
  pools?: { x: number; y: number; z: number; radiusM: number; color: number }[];
}
