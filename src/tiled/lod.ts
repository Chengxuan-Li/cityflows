/**
 * Large regions: the tiled 3D view's levels of detail by screen-space error. Each level a tile can
 * show at has a geometric error, metres: how far what it draws may stray from the finest level's
 * (the coarse levels' ground picture's texels and kept buildings, the far tier's plain buildings
 * and missing trees). Seen from the camera that error is `errorM * focalPx / distance` pixels; a
 * tile gives way to its finer tiles while that is over `LOD_TAU_PX`, and comes back only once it
 * is under `LOD_TAU_PX * UNREFINE`, so a tile at the threshold does not flicker between levels.
 * Zooming out, the error of every tile shrinks on screen and the coarser levels take over; close
 * to the camera the finest show. The view keeps a tile until its finer tiles are in (they are
 * fetched while it shows), so a refinement never leaves a hole.
 */

/** The error on screen past which a tile gives way to its finer tiles, px. */
export const LOD_TAU_PX = 2;
/** A refined tile is merged again once its error is under this share of `LOD_TAU_PX`. */
export const UNREFINE = 0.7;

/** Each level's geometric error, metres, by its zoom on the global grid (grid.ts): the coarse
 * levels' (a release may give its own, `ReleaseManifest.coarseLevels`) and the far tier's (z14:
 * its plain buildings without roofs' shapes, no trees). The near tier (z15 blocks, z16 tiles) is
 * the finest: none. */
export const LEVEL_ERROR_M: Readonly<Record<number, number>> = {
  8: 400,
  9: 200,
  10: 100,
  11: 50,
  12: 25,
  13: 12,
  14: 5,
};

/** The camera as the levels see it: its place (x east, y up, z south), its focal length in px of
 * the canvas (the canvas's height over twice the tangent of half its vertical field of view), and
 * the ground's height round its target. */
export interface LodCamera {
  x: number;
  y: number;
  z: number;
  focalPx: number;
  groundY: number;
}

/** A square on the ground, world metres (x east, z south). */
export interface LodSquare {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** The focal length, px, of a camera with vertical field of view `fovDeg` over `heightPx`. */
export const focalPx = (heightPx: number, fovDeg: number) =>
  heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));

/** From the camera to the nearest point of a square at the ground's height, metres. */
export function distanceTo(camera: LodCamera, s: LodSquare) {
  const dx = Math.max(s.minX - camera.x, 0, camera.x - s.maxX);
  const dz = Math.max(s.minZ - camera.z, 0, camera.z - s.maxZ);
  return Math.hypot(dx, dz, camera.y - camera.groundY);
}

/** A tile's error on screen, px. */
export const screenErrorPx = (camera: LodCamera, s: LodSquare, errorM: number) =>
  (errorM * camera.focalPx) / Math.max(1, distanceTo(camera, s));

/**
 * The levels' decisions frame to frame: whether a tile is refined (gives way to its finer tiles),
 * with hysteresis. `tau` scales with the view's load (`LodBudget`).
 */
export class LodState {
  private refined = new Set<string>();
  private next = new Set<string>();

  /** Whether tile `key`, of error `errorPx` on screen, is refined this frame. */
  refine(key: string, errorPx: number, tauPx: number) {
    const on = errorPx > (this.refined.has(key) ? tauPx * UNREFINE : tauPx);
    if (on) this.next.add(key);
    return on;
  }

  /** Ends a frame's decisions: the tiles not asked about are no longer refined. */
  commit() {
    [this.refined, this.next] = [this.next, this.refined];
    this.next.clear();
  }

  get size() {
    return this.refined.size;
  }
}

/**
 * The threshold under the view's budget: where the tiles a view wants come to more bytes than its
 * budget, the threshold grows (coarser levels everywhere, the far parts first since their error is
 * the smallest on screen) instead of the farthest tiles being dropped and leaving holes; it
 * shrinks back to `LOD_TAU_PX` as the load falls.
 */
export class LodBudget {
  scale = 1;

  /** After a frame's selection: the bytes it wants against the budget. Whether the scale moved. */
  update(wantedBytes: number, budgetBytes: number) {
    const before = this.scale;
    if (wantedBytes > budgetBytes) this.scale = Math.min(8, this.scale * 1.15);
    else if (wantedBytes < budgetBytes * 0.75) this.scale = Math.max(1, this.scale / 1.05);
    return this.scale !== before;
  }

  get tauPx() {
    return LOD_TAU_PX * this.scale;
  }
}
