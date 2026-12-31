import type { TiledArray } from '../format';
import type { MeshSource, PlainMesh } from '../geometry3d';

/**
 * Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the 3D view's other kinds
 * (ground, water, trees, furniture, rail, roofs, labels) as layers. A layer is built offline into
 * tiles of its own and drawn by a tiled 3D view from them; the two halves meet only in the tile
 * files, so a page never imports a builder. This is the tile's contract, shared by the apps
 * (docs/decisions/2026-12-28-shared-basis.md, cut 5); each app keeps its own build contract (what
 * a builder is given) and view contract (what a layer's view is given, a frame's clock, its look).
 *
 * Grids (all on the 3D grid's corner, `3d-manifest.json` `origin`):
 * - `near`: near tiles (z15 blocks of the global grid in a release), keys `<i>_<j>`, wanted and
 *   shown as the near 3D tiles are;
 * - `far`: far tiles (z14), keys `<c>-<r>`, wanted and shown as the far layer's tiles are (out to
 *   the horizon, hidden where every near tile under them is shown);
 * - `ground`: far-sized tiles (z14), keys `<c>-<r>`, every one within reach wanted and shown, near
 *   tiles or not (the ground under everything).
 */
export type LayerGrid = 'near' | 'far' | 'ground';

/** What a layer's tile holds: meshes (welded and quantised as the 3D tiles' are, positions from
 * the tile's corner; a three BufferGeometry is one by its fields), instance arrays (as given:
 * Float32 or smaller, the layer's own layout) and a JSON value of its own (labels' text, a lamp's
 * kind, ...). */
export interface LayerTileContent {
  meshes?: Record<string, MeshSource>;
  instances?: Record<string, Record<string, { array: TiledArray; itemSize: number }>>;
  extra?: unknown;
  /** TASK-733: what it draws besides its meshes, world metres, y up (the raster ground's grid
   * over its square), joined to their box: the page reads a tile's box to tell whether it is in
   * view. */
  box?: { min: [number, number, number]; max: [number, number, number] };
}

/** A layer's name in a build cache's key: with its tiles' format when it declares one, so a new
 * format is built again rather than taken from the cache under the same builder version. */
export const layerCacheName = (builder: { name: string; format?: number }) =>
  builder.format ? `${builder.name}@${builder.format}` : builder.name;

/** A layer tile as the page decodes it. */
export interface LayerTile {
  layer: string;
  /** `<i>_<j>` (near) or `<c>-<r>` (far, ground). */
  key: string;
  /** Its corner, world x and z: add it to its meshes' positions (place the meshes there). */
  origin: { x: number; z: number };
  /** Its side, metres, from its layer's manifest (set by the page; the global grid's L0 block or
   * L1 side in a release, grid.ts). */
  tileM?: number;
  meshes: Record<string, PlainMesh>;
  instances: Record<string, Record<string, { array: TiledArray; itemSize: number }>>;
  extra: unknown;
  /** The box of its meshes and its content's `box`, world metres, y up (absent without either). */
  box?: { min: [number, number, number]; max: [number, number, number] };
  /** The tile's file as fetched (gzip), set by a page that keeps it to make what it drew anew
   * (Frankfurt's raster ground). */
  gz?: Uint8Array;
}
