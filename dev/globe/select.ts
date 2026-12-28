// Prototype (not for main): which tiles are wanted round the camera's target, and at which level
// of detail. A pure rule over a small description of the view.
import { EXTENT, WORLD, tileFrame, tileKey, tileOfUnit, type TileId } from './overture';

/** `N`: the near detail (detail.ts). `L1`: a zoom-14 tile in full. `L1-plain`: the same, drawn
 * plain. `L2` to `L5`: coarser tiles, for farther off. */
export type Level = 'N' | 'L1' | 'L1-plain' | 'L2' | 'L3' | 'L4' | 'L5';

const zooms: Record<Level, number> = {
  N: 14,
  L1: 14,
  'L1-plain': 14,
  L2: 12,
  L3: 10,
  L4: 8,
  L5: 6,
};
/** The zoom of the tiles a level is made of. */
export const zoomOf = (level: Level): number => zooms[level];

export interface Wanted {
  tile: TileId;
  level: Level;
}

export interface ViewTarget {
  /** Units of the camera's target. */
  ux: number;
  uy: number;
  /** Tiles each way round the target's tile drawn in full, and drawn at all. */
  near: number;
  far: number;
  /** How many of the tiles nearest the target get the near detail. */
  detail: number;
  /** Tiles drawn in full already, in the order they are held. They are never taken back to
   * plain, so they can have the near detail wherever they are. */
  full?: readonly TileId[];
}

/** Tiles, or what holds one, by the distance of the tile's centre from a point in units. */
export function byDistance<T extends { tile: TileId }>(
  items: readonly T[],
  ux: number,
  uy: number,
) {
  const apart = ({ tile }: T) => {
    const span = WORLD / 2 ** tile.z;
    return Math.hypot((tile.x + 0.5) * span - ux, (tile.y + 0.5) * span - uy);
  };
  return [...items].sort((a, b) => apart(a) - apart(b));
}

/** The tiles wanted: the rings round the target's tile, the innermost first, then the tiles that
 * get the near detail, the nearest first. Those are in the list twice, since the near detail is
 * drawn over a tile's own view. */
export function select(view: ViewTarget): Wanted[] {
  const { ux, uy, near, far, detail, full = [] } = view;
  const centre = { x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
  const wanted: Wanted[] = [];
  for (let dy = -far; dy <= far; dy++)
    for (let dx = -far; dx <= far; dx++) {
      const tile = { z: 14, x: centre.x + dx, y: centre.y + dy };
      if (tile.y < 0 || tile.y >= 2 ** 14) continue;
      tile.x = ((tile.x % 2 ** 14) + 2 ** 14) % 2 ** 14;
      const level = Math.max(Math.abs(dx), Math.abs(dy)) <= near ? 'L1' : 'L1-plain';
      wanted.push({ tile, level });
    }
  const apart = ({ tile }: Wanted) =>
    Math.max(Math.abs(tile.x - centre.x), Math.abs(tile.y - centre.y));
  // The tile under the camera first: the requests of a view share one connection.
  wanted.sort((a, b) => apart(a) - apart(b));

  const held = new Set(full.map(tileKey));
  const candidates = [
    ...full.map((tile) => ({ tile })),
    ...wanted.filter(({ tile, level }) => level === 'L1' && !held.has(tileKey(tile))),
  ];
  for (const { tile } of byDistance(candidates, ux, uy).slice(0, detail))
    wanted.push({ tile, level: 'N' });
  return wanted;
}

// ---------------------------------------------------------------------------------------------
// The levels by their error on screen. Learnt from Frankfurt's large regions, src/tiled/lod.ts and
// src/tiled/coarse-view.ts on origin/claude/a2-round2.

/** How far what a level draws may stray from the finest, metres. Frankfurt's figures: the error
 * doubles with each zoom, so it is four times as large a level, and it is a texel of the coarse
 * levels' ground picture (256 pixels over a tile's side: 25 m at L2 in Germany). L1 has 5 m, its
 * plain walls and simple trees; no finer tile takes its place, so it only ends the near detail. */
export const errorOf: Readonly<Record<'L1' | 'L2' | 'L3' | 'L4' | 'L5', number>> = {
  L1: 5,
  L2: 25,
  L3: 100,
  L4: 400,
  L5: 1600,
};
/** The error on screen past which a tile gives way to its children, pixels. */
export const THRESHOLD_PX = 2;
/** They give way to it again under this share of the threshold. */
export const RETURN = 0.7;

/** The quadtree's levels, the coarsest first: two zooms apart, so 16 children to a parent. */
const ladder = ['L5', 'L4', 'L3', 'L2', 'L1'] as const;
const EARTH_R = 6_371_000;
/** The least height the horizon is seen from, metres: that of the eye. */
const EYE_M = 2;
/** The hills that show over that horizon, metres: tiles count as flat, but what stands on them can
 * rise this far. */
const RELIEF_M = 1000;
/** How far off the ground's horizon is from a height. */
const horizonFrom = (heightM: number) => Math.sqrt(2 * EARTH_R * heightM);

/** A point of the view: units, and metres over the ground at the target. */
export interface ViewPoint {
  ux: number;
  uy: number;
  heightM: number;
}

/** A perspective view of the ground, which counts as flat at the height it has at the target. */
export interface LevelView {
  camera: ViewPoint;
  target: ViewPoint;
  /** The vertical field of view, degrees. */
  fovDeg: number;
  /** The viewport's width over its height, and its height in pixels. */
  aspect: number;
  heightPx: number;
  /** The camera's far plane, metres: no tile past it is wanted. */
  farM: number;
  /** 1 to 8: what the load multiplies the threshold by (budget.ts). */
  budget: number;
  /** How many of the L1 tiles nearest the target get the near detail. */
  detail: number;
}

const wrap = (x: number, n: number) => ((x % n) + n) % n;
const parentOf = ({ z, x, y }: TileId): TileId => ({ z: z - 2, x: x >> 2, y: y >> 2 });
/** The 16 tiles of the next finer level in a tile, row by row. */
const childrenOf = ({ z, x, y }: TileId): TileId[] =>
  Array.from({ length: 16 }, (_, i) => ({ z: z + 2, x: 4 * x + (i % 4), y: 4 * y + (i >> 2) }));

/** Whether a square of the ground, by its centre from the camera (metres east and south) and half
 * its side, reaches into the view. It may say so of one that only comes close. */
export function frustum(
  { camera, target, fovDeg, aspect }: LevelView,
  east: number,
  south: number,
) {
  const down = camera.heightM - target.heightM;
  const flat = Math.hypot(east, south);
  const far = Math.hypot(flat, down) || 1;
  const [hx, hy] = flat ? [east / flat, south / flat] : [0, -1];
  const cos = flat / far,
    sin = down / far;
  const forward = [hx * cos, hy * cos, -sin] as const;
  const up = [hx * sin, hy * sin, cos] as const;
  const right = [-hy, hx, 0] as const;
  const v = Math.tan((fovDeg * Math.PI) / 360),
    h = v * aspect;
  // Each plane's normal, into the view: the sides, the top and bottom, and the camera's own plane.
  const planes = (
    [
      [h, right, 1],
      [h, right, -1],
      [v, up, 1],
      [v, up, -1],
      [1, right, 0],
    ] as const
  ).map(([k, side, sign]) => forward.map((f, i) => f * k + side[i]! * sign));
  return (x: number, y: number, half: number) =>
    planes.every(
      ([nx, ny, nz]) =>
        nx! * x + ny! * y - nz! * camera.heightM + (Math.abs(nx!) + Math.abs(ny!)) * half >= 0,
    );
}

/**
 * The tiles wanted, by their error on screen: a tile gives way to its children while its error is
 * over the threshold, and they to it once it is under `RETURN` of that. `previous` is the last
 * result, which says what had given way. No two tiles overlap, and they cover the ground in view
 * with a margin of one tile. The nearest to the target comes first; then, as in `select`, the `N`
 * entries: the L1 tiles nearest the target, while the error of L1 itself shows. Load does not
 * raise their threshold, since their number is bounded already: they go only where L1 itself does.
 */
export function selectLevels(view: LevelView, previous: readonly Wanted[] = []): Wanted[] {
  const { camera, target } = view;
  const opened = new Set<string>();
  const detailed = new Set<string>();
  for (const { tile, level } of previous) {
    if (level === 'N') detailed.add(tileKey(tile));
    else
      for (let t = tile; t.z > zoomOf('L5');) {
        t = parentOf(t);
        opened.add(tileKey(t));
      }
  }

  const { mPerUnit } = tileFrame(tileOfUnit(target.ux, target.uy));
  // The target as it lies nearest the camera, round the Earth either way.
  const cameraX = wrap(camera.ux, WORLD);
  const targetX = cameraX + wrap(target.ux - cameraX + WORLD / 2, WORLD) - WORLD / 2;
  const inView = frustum(view, (targetX - cameraX) * mPerUnit, (target.uy - camera.uy) * mPerUnit);
  const focalPx = view.heightPx / (2 * Math.tan((view.fovDeg * Math.PI) / 360));
  const limitPx = THRESHOLD_PX * Math.min(8, Math.max(1, view.budget));
  const horizonM = horizonFrom(Math.max(EYE_M, camera.heightM)) + horizonFrom(RELIEF_M);

  /** Whether an error shows from a distance, given whether it did the last time. */
  const shows = (errorM: number, m: number, overPx: number, did: boolean) =>
    (errorM * focalPx) / Math.max(1, m) > overPx * (did ? RETURN : 1);

  const found: (Wanted & { distance: number; apart: number })[] = [];
  /** `x` counts on past the antimeridian, so that distances hold across it. */
  const visit = (depth: number, x: number, y: number) => {
    const level = ladder[depth]!,
      z = zoomOf(level);
    const span = WORLD / 2 ** z;
    const cx = (x + 0.5) * span,
      cy = (y + 0.5) * span;
    const half = (span / 2) * mPerUnit;
    const east = (cx - cameraX) * mPerUnit,
      south = (cy - camera.uy) * mPerUnit;
    const flat = Math.hypot(
      Math.max(0, Math.abs(east) - half),
      Math.max(0, Math.abs(south) - half),
    );
    const distance = Math.hypot(flat, camera.heightM);
    // The margin of one tile: the square is grown by its side each way.
    if (distance > view.farM || !inView(east, south, 3 * half)) return;
    const tile = { z, x: wrap(x, 2 ** z), y };
    const was = opened.has(tileKey(tile));
    if (
      level !== 'L1' &&
      flat <= horizonM / (was ? RETURN : 1) &&
      shows(errorOf[level], distance, limitPx, was)
    ) {
      for (const child of childrenOf({ z, x, y })) visit(depth + 1, child.x, child.y);
      return;
    }
    found.push({ tile, level, distance, apart: Math.hypot(cx - targetX, cy - target.uy) });
  };
  const side = WORLD / 2 ** zoomOf('L5'),
    count = 2 ** zoomOf('L5');
  const reach = Math.min(WORLD / 2, view.farM / mPerUnit);
  const from = (u: number) => Math.floor((u - reach) / side);
  const to = (u: number) => Math.floor((u + reach) / side);
  for (let y = Math.max(0, from(camera.uy)); y <= Math.min(count - 1, to(camera.uy)); y++)
    for (let x = from(cameraX); x <= Math.min(to(cameraX), from(cameraX) + count - 1); x++)
      visit(0, x, y);

  found.sort((a, b) => a.apart - b.apart);
  const near = found
    .filter(
      ({ tile, level, distance }) =>
        level === 'L1' && shows(errorOf.L1, distance, THRESHOLD_PX, detailed.has(tileKey(tile))),
    )
    .slice(0, view.detail);
  return [
    ...found.map(({ tile, level }) => ({ tile, level })),
    ...near.map(({ tile }): Wanted => ({ tile, level: 'N' })),
  ];
}

/** How many levels down `drawSet` looks for tiles to stand in for a coarser one. */
const STAND_IN_LEVELS = 2;

/** A tile as it is drawn. */
export interface Drawn extends Wanted {
  /** The cells the tile leaves out, since finer tiles are drawn there; absent when it is drawn
   * whole. A cell is one of its 16 children: bit `4 * row + column`, rows from the north and
   * columns from the west, so bit 0 (value 1) is the north-west child, bit 3 the north-east, bit 12
   * the south-west and bit 15 the south-east. From 1 to 0xfffe. */
  mask?: number;
}
/** The bit of a tile in its parent's mask. */
const bitOf = ({ x, y }: TileId) => 1 << (4 * (y & 3) + (x & 3));

/**
 * What to draw of what is wanted, given what is ready. A wanted tile that is not ready is stood in
 * for by the finer tiles in it if they cover it whole (the camera pulled back), else by the nearest
 * tile over it that is ready (the camera came closer). That one leaves out, by its mask, those of
 * its children where all that is wanted is drawn without it. A mask reaches one level down: where
 * a child is not ready itself and something wanted in it is missing, the tile over it draws the
 * child's whole cell, and nothing finer is drawn there. Where nothing over a tile is ready, the
 * finer tiles there are. So no ground is drawn twice, and it is left bare only where nothing that
 * is ready covers it. Near detail is drawn over its own tile, when both are ready.
 */
export function drawSet(
  wanted: readonly Wanted[],
  ready: (tile: TileId, level: Level) => boolean,
): Drawn[] {
  const leaves = new Map<string, Wanted>();
  /** The tiles over the wanted ones, each with those of its children that lead to one. */
  const over = new Map<string, Map<string, TileId>>();
  const roots = new Map<string, TileId>();
  for (const item of wanted) {
    if (item.level === 'N') continue;
    leaves.set(tileKey(item.tile), item);
    let tile = item.tile;
    while (tile.z > zoomOf('L5')) {
      const parent = parentOf(tile),
        key = tileKey(parent);
      const children = over.get(key) ?? new Map<string, TileId>();
      over.set(key, children.set(tileKey(tile), tile));
      tile = parent;
    }
    roots.set(tileKey(tile), tile);
  }

  interface Cover {
    tiles: Drawn[];
    /** Whether they cover all that is wanted of the tile. */
    whole: boolean;
  }
  const join = (covers: Cover[]): Cover => ({
    tiles: covers.flatMap((cover) => cover.tiles),
    whole: covers.every((cover) => cover.whole),
  });
  const levelAt = (z: number) => ladder[(z - zoomOf('L5')) / 2]!;
  /** What is ready in a tile, `down` levels deep at most. */
  const within = (tile: TileId, down: number): Cover =>
    down === 0 || tile.z >= zoomOf('L1')
      ? { tiles: [], whole: false }
      : join(
          childrenOf(tile).map((child) => {
            const level = levelAt(child.z);
            return ready(child, level)
              ? { tiles: [{ tile: child, level }], whole: true }
              : within(child, down - 1);
          }),
        );
  const resolve = (tile: TileId): Cover => {
    const key = tileKey(tile);
    const leaf = leaves.get(key);
    if (leaf)
      return ready(tile, leaf.level)
        ? { tiles: [leaf], whole: true }
        : within(tile, STAND_IN_LEVELS);
    const covers = [...over.get(key)!.values()].map((child) => ({ child, ...resolve(child) }));
    const level = levelAt(tile.z);
    const cover = join(covers);
    if (cover.whole || !ready(tile, level)) return cover;
    const kept = covers.filter(({ whole }) => whole);
    const mask = kept.reduce((bits, { child }) => bits | bitOf(child), 0);
    return {
      tiles: [{ tile, level, ...(mask ? { mask } : {}) }, ...join(kept).tiles],
      whole: true,
    };
  };

  const { tiles } = join([...roots.values()].map(resolve));
  const drawn = new Set(tiles.map(({ tile }) => tileKey(tile)));
  const near = wanted.filter(
    ({ tile, level }) => level === 'N' && drawn.has(tileKey(tile)) && ready(tile, level),
  );
  return [...tiles, ...near];
}
