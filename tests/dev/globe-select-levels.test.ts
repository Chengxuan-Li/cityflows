// Prototype (not for main): the choice of levels by their error on screen, and what is drawn while
// tiles load (dev/globe/select.ts).
import { describe, expect, it } from 'vitest';
import {
  WORLD,
  lonLatToUnit,
  tileFrame,
  tileKey,
  tileOfUnit,
  type TileId,
} from '../../dev/globe/overture';
import {
  drawSet,
  errorOf,
  selectLevels,
  zoomOf,
  type Level,
  type LevelView,
  type Wanted,
} from '../../dev/globe/select';

const freiburg = lonLatToUnit(7.8522, 47.9959);
const coarseToFine: Level[] = ['L5', 'L4', 'L3', 'L2', 'L1'];

/** A view by its target, distance, pitch and bearing, as `View.look` sets the camera. */
function look(
  [ux, uy]: [number, number],
  distance: number,
  pitchDeg: number,
  bearingDeg = 0,
  more: Partial<LevelView> = {},
): LevelView {
  const pitch = (pitchDeg * Math.PI) / 180,
    bearing = (bearingDeg * Math.PI) / 180;
  const back = (Math.cos(pitch) * distance) / tileFrame(tileOfUnit(ux, uy)).mPerUnit;
  return {
    camera: {
      ux: ux + Math.sin(bearing) * back,
      uy: uy + Math.cos(bearing) * back,
      heightM: Math.sin(pitch) * distance,
    },
    target: { ux, uy, heightM: 0 },
    fovDeg: 42,
    aspect: 1.6,
    heightPx: 1000,
    farM: Math.max(90_000, distance * 10),
    budget: 1,
    detail: 4,
    ...more,
  };
}

/** Mulberry32: a seeded generator. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

const own = <T extends Wanted>(wanted: T[]) => wanted.filter((w) => w.level !== 'N');
const levels = (wanted: Wanted[]) => new Set(wanted.map((w) => w.level));
const keys = (wanted: Wanted[]) => wanted.map((w) => `${w.level} ${tileKey(w.tile)}`).sort();
const at = <T extends Wanted>(wanted: T[], level: Level) => wanted.filter((w) => w.level === level);

const inside = (a: TileId, b: TileId) =>
  a.z >= b.z && a.x >> (a.z - b.z) === b.x && a.y >> (a.z - b.z) === b.y;
/** The tiles of a set that hold a point. */
const holding = (wanted: Wanted[], ux: number, uy: number) =>
  own(wanted).filter(({ tile }) => {
    const span = WORLD / 2 ** tile.z;
    return tile.x === Math.floor(ux / span) && tile.y === Math.floor(uy / span);
  });
/** From a point's place on the ground to the nearest point of a tile, metres. */
function apart(view: LevelView, { ux, uy }: { ux: number; uy: number }, tile: TileId) {
  const span = WORLD / 2 ** tile.z;
  const dx = Math.max(tile.x * span - ux, 0, ux - (tile.x + 1) * span);
  const dy = Math.max(tile.y * span - uy, 0, uy - (tile.y + 1) * span);
  const { mPerUnit } = tileFrame(tileOfUnit(view.target.ux, view.target.uy));
  return Math.hypot(dx, dy) * mPerUnit;
}
/** The point of the ground under a point of the screen (-1 to 1 each way), if there is one. */
function ground(view: LevelView, sx: number, sy: number): [number, number] | undefined {
  const { camera, target } = view;
  const { mPerUnit } = tileFrame(tileOfUnit(target.ux, target.uy));
  const dx = (target.ux - camera.ux) * mPerUnit,
    dy = (target.uy - camera.uy) * mPerUnit,
    flat = Math.hypot(dx, dy);
  const pitch = Math.atan2(camera.heightM - target.heightM, flat);
  const [hx, hy] = [dx / flat, dy / flat];
  const v = Math.tan((view.fovDeg * Math.PI) / 360) * sy,
    h = Math.tan((view.fovDeg * Math.PI) / 360) * view.aspect * sx;
  const ahead = Math.cos(pitch) + v * Math.sin(pitch),
    up = -Math.sin(pitch) + v * Math.cos(pitch);
  if (up >= 0) return undefined;
  const t = camera.heightM / -up;
  if (t * Math.hypot(ahead, up, h) > view.farM) return undefined;
  return [
    camera.ux + ((hx * ahead - hy * h) * t) / mPerUnit,
    camera.uy + ((hy * ahead + hx * h) * t) / mPerUnit,
  ];
}

describe('selectLevels', () => {
  const street = look(freiburg, 300, 8, 20);

  it('wants near detail and L1 at the street and coarser levels towards the horizon', () => {
    const wanted = selectLevels(street);
    expect(levels(wanted)).toEqual(new Set(['N', 'L1', 'L2', 'L3']));
    const nearest = (['L1', 'L2', 'L3'] as const).map((level) =>
      Math.min(...at(wanted, level).map((w) => apart(street, street.camera, w.tile))),
    );
    expect(nearest[0]).toBe(0);
    expect(nearest).toEqual([...nearest].sort((a, b) => a - b));
  });

  it('gives every wanted tile the zoom of its level', () => {
    for (const { tile, level } of selectLevels(street)) expect(tile.z).toBe(zoomOf(level));
  });

  it('covers every point of the ground in view with one tile', () => {
    const views = [
      street,
      look(freiburg, 900, 38, 20),
      look(freiburg, 5_000, 38, 200),
      look(freiburg, 20_000, 20, 75),
      look(freiburg, 80_000, 60, 310),
      look(freiburg, 150_000, 45, 130),
    ];
    for (const view of views)
      for (const budget of [1, 3, 8]) {
        const wanted = selectLevels({ ...view, budget });
        let points = 0;
        for (let sx = -1; sx <= 1; sx += 0.1)
          for (let sy = -1; sy <= 1; sy += 0.05) {
            const point = ground(view, sx, sy);
            if (!point) continue;
            points++;
            expect(holding(wanted, ...point)).toHaveLength(1);
          }
        expect(points).toBeGreaterThan(100);
      }
  });

  it('covers it also from what the view before was given', () => {
    const next = random(17);
    let previous: Wanted[] = [],
      points = 0,
      kept = 0;
    for (let step = 0; step < 120; step++) {
      // From 100 m to 400 km: a few steps in one neighbourhood, then elsewhere.
      const distance = 100 * 4000 ** (step % 6 ? next() : 0.3);
      const at: [number, number] = [
        freiburg[0] + (next() - 0.5) * 60_000,
        freiburg[1] + (next() - 0.5) * 60_000,
      ];
      const view = look(at, distance, 5 + next() * 80, next() * 360, {
        budget: 1 + next() * 7,
        detail: Math.floor(next() * 5),
      });
      const wanted = selectLevels(view, previous);
      if (String(keys(wanted)) !== String(keys(selectLevels(view)))) kept++;
      expect(new Set(keys(wanted)).size).toBe(wanted.length);
      for (let i = 0; i < 150; i++) {
        const point = ground(view, next() * 2 - 1, next() * 2 - 1);
        if (!point) continue;
        points++;
        expect(holding(wanted, ...point), `step ${step}`).toHaveLength(1);
      }
      previous = wanted;
    }
    expect(points).toBeGreaterThan(5000);
    // The one before made a difference, or this would be the test above.
    expect(kept).toBeGreaterThan(20);
  });

  it('wants a margin of one tile round the view', () => {
    const view = look(freiburg, 900, 38, 20);
    const wanted = selectLevels(view);
    let points = 0;
    for (let sx = -1; sx <= 1; sx += 0.1)
      for (let sy = -1; sy <= 1; sy += 0.1) {
        const [ux, uy] = ground(view, sx, sy)!;
        if (holding(wanted, ux, uy)[0]!.level !== 'L1') continue;
        points++;
        for (const dx of [-1, 0, 1])
          for (const dy of [-1, 0, 1])
            expect(holding(wanted, ux + dx * 4096, uy + dy * 4096)).toHaveLength(1);
      }
    expect(points).toBeGreaterThan(100);
  });

  it('drops the levels from the finest as the camera pulls back', () => {
    const sets = [900, 5_000, 20_000, 80_000, 150_000].map((d) =>
      selectLevels(look(freiburg, d, 60)),
    );
    const finest = sets.map((set) =>
      (['N', 'L1', 'L2', 'L3', 'L4', 'L5'] as const).find((level) => levels(set).has(level)),
    );
    expect(finest).toEqual(['N', 'L1', 'L2', 'L3', 'L3']);
    const under = sets.map((set) => holding(set, ...freiburg)[0]!.level);
    expect(under).toEqual(['L1', 'L1', 'L2', 'L3', 'L3']);
  });

  it('comes to L4 and L5 as the error of the finer levels falls under the threshold', () => {
    const level = (distance: number, budget: number) =>
      holding(selectLevels(look(freiburg, distance, 80, 0, { budget })), ...freiburg)[0]!.level;
    expect(level(150_000, 2)).toBe('L4');
    expect(level(150_000, 8)).toBe('L5');
  });

  describe('at the threshold of 2 px', () => {
    const focal = 1000 / (2 * Math.tan((21 * Math.PI) / 180));
    /** The height at which an L2 tile under the camera is wrong by 2 px. */
    const limit = (errorOf.L2 * focal) / 2;
    const above = (height: number) => look(freiburg, height, 90);
    const under = (wanted: Wanted[]) => holding(wanted, ...freiburg)[0]!.level;

    it('refines a tile while its error is over 2 px', () => {
      expect(under(selectLevels(above(limit * 0.99)))).toBe('L1');
      expect(under(selectLevels(above(limit * 1.01)))).toBe('L2');
    });

    it('returns to the parent only under 70 % of it', () => {
      const fine = selectLevels(above(limit * 0.99));
      expect(under(selectLevels(above((limit / 0.7) * 0.99), fine))).toBe('L1');
      expect(under(selectLevels(above((limit / 0.7) * 1.01), fine))).toBe('L2');
    });

    it('does not flip the set as the camera oscillates', () => {
      const heights = Array.from({ length: 12 }, (_, i) => limit * (i % 2 ? 1.002 : 0.998));
      const free = heights.map((h) => keys(selectLevels(above(h))));
      expect(free[0]).not.toEqual(free[1]);
      let previous: Wanted[] = [];
      const held = heights.map((h) => keys((previous = selectLevels(above(h), previous))));
      for (const set of held) expect(set).toEqual(held[0]);
    });

    it('does not flip the near detail either', () => {
      const edge = (errorOf.L1 * focal) / 2;
      let previous: Wanted[] = [];
      const counts = [0.99, 1.01, 0.99, 1.01, 1.5].map(
        (k) => at((previous = selectLevels(above(edge * k), previous)), 'N').length,
      );
      expect(at(selectLevels(above(edge * 1.01)), 'N')).toEqual([]);
      expect(counts[0]).toBeGreaterThan(0);
      expect(counts.slice(1, 4)).toEqual([counts[0], counts[0], counts[0]]);
      expect(counts[4]).toBe(0);
    });
  });

  it('wants strictly fewer tiles under load', () => {
    for (const [distance, pitch] of [
      [300, 8],
      [5_000, 38],
      [20_000, 38],
      [80_000, 60],
      [150_000, 45],
    ] as const) {
      const count = (budget: number) =>
        selectLevels(look(freiburg, distance, pitch, 20, { budget })).length;
      expect(count(8)).toBeLessThan(count(1));
      // The factor is held between 1 and 8.
      expect(count(20)).toBe(count(8));
      expect(count(0)).toBe(count(1));
    }
  });

  it('gives the near detail to the L1 tiles nearest the target, at most `detail` of them', () => {
    const view = look(freiburg, 900, 38, 20);
    expect(at(selectLevels({ ...view, detail: 0 }), 'N')).toEqual([]);
    const wanted = selectLevels({ ...view, detail: 3 });
    const near = at(wanted, 'N').map((w) => tileKey(w.tile));
    expect(near).toHaveLength(3);
    expect(near[0]).toBe(tileKey(tileOfUnit(...freiburg)));
    const far = (tile: TileId) =>
      Math.hypot((tile.x + 0.5) * 4096 - freiburg[0], (tile.y + 0.5) * 4096 - freiburg[1]);
    const full = at(wanted, 'L1').sort((a, b) => far(a.tile) - far(b.tile));
    expect(near).toEqual(full.slice(0, 3).map((w) => tileKey(w.tile)));
    // Load does not take it from the street.
    expect(at(selectLevels({ ...view, detail: 3, budget: 8 }), 'N')).toHaveLength(3);
  });

  it('leaves out what is behind the camera or past the far plane', () => {
    const wanted = own(selectLevels(street));
    const { mPerUnit } = tileFrame(tileOfUnit(...freiburg));
    const [hx, hy] = [street.target.ux - street.camera.ux, street.target.uy - street.camera.uy].map(
      (v) => (v * mPerUnit) / (300 * Math.cos((8 * Math.PI) / 180)),
    ) as [number, number];
    for (const { tile } of wanted) {
      const frame = tileFrame(tile);
      const ahead =
        ((frame.cx - street.camera.ux) * hx + (frame.cy - street.camera.uy) * hy) * mPerUnit;
      // One and a half sides from its centre, corner on: the margin of one tile.
      expect(ahead).toBeGreaterThan(-1.5 * Math.SQRT2 * (WORLD / 2 ** tile.z) * mPerUnit);
      expect(apart(street, street.camera, tile)).toBeLessThanOrEqual(street.farM);
    }
    const short = own(selectLevels({ ...street, farM: 10_000 }));
    expect(short.length).toBeLessThan(wanted.length);
  });

  describe('from 10 m up', () => {
    const low = look(freiburg, 100, (Math.asin(0.1) * 180) / Math.PI, 0, { farM: 400_000 });
    const sees = (heightM: number) => Math.sqrt(2 * 6_371_000 * heightM);

    it('does not refine a tile behind the horizon of 1000 m hills', () => {
      const horizon = sees(10) + sees(1000);
      const wanted = own(selectLevels(low));
      const past = wanted.filter((w) => apart(low, low.camera, w.tile) > horizon);
      expect(past.length).toBeGreaterThan(0);
      for (const { tile } of past) {
        if (tile.z === 6) continue;
        const parent = { z: tile.z - 2, x: tile.x >> 2, y: tile.y >> 2 };
        expect(apart(low, low.camera, parent)).toBeLessThan(horizon * 1.01);
      }
    });

    it('refines the hills that stand above the horizon of the ground by their error', () => {
      const wanted = selectLevels(low);
      const { mPerUnit } = tileFrame(tileOfUnit(...freiburg));
      const level = (km: number) =>
        holding(wanted, freiburg[0], freiburg[1] - (km * 1000) / mPerUnit)[0]!.level;
      expect(sees(10)).toBeLessThan(12_000);
      expect([14, 40, 85].map(level)).toEqual(['L1', 'L2', 'L3']);
    });
  });

  it('goes round the antimeridian', () => {
    // The same view beside an edge of zoom-6 tiles, there and moved to the antimeridian.
    const side = WORLD / 64;
    const here: [number, number] = [33 * side + 300, freiburg[1]];
    const moved = (by: number, distance: number, pitch: number) => {
      const view = look(here, distance, pitch, 40);
      return selectLevels({
        ...view,
        camera: { ...view.camera, ux: view.camera.ux + by },
        target: { ...view.target, ux: view.target.ux + by },
      });
    };
    for (const [distance, pitch] of [
      [300, 8],
      [80_000, 30],
    ] as const) {
      const shifted = moved(0, distance, pitch).map(({ tile, level }) => {
        const n = 2 ** tile.z;
        return { level, tile: { ...tile, x: (tile.x - (33 * n) / 64 + n) % n } };
      });
      const across = moved(-33 * side, distance, pitch);
      expect(across).toEqual(shifted);
      expect(new Set(keys(across)).size).toBe(across.length);
      expect(across.some((w) => w.tile.x === 0)).toBe(true);
      expect(across.some((w) => w.tile.x === 2 ** w.tile.z - 1)).toBe(true);
      // The camera on one side of the line and the target on the other, each in the world's units.
      expect(moved(WORLD - 33 * side, distance, pitch)).toEqual(across);
    }
    const view = look([100, freiburg[1]], 900, 38, 270);
    const wrapped = { ...view.camera, ux: view.camera.ux + WORLD };
    expect(keys(selectLevels({ ...view, camera: wrapped }))).toEqual(keys(selectLevels(view)));
  });

  it('stops at the poles', () => {
    const wanted = selectLevels(look([WORLD / 2, 2000], 900, 20));
    expect(wanted.length).toBeGreaterThan(0);
    for (const { tile } of wanted) {
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeLessThan(2 ** tile.z);
    }
  });
});

describe('drawSet', () => {
  const parent: Wanted = { tile: { z: 12, x: 2137, y: 1423 }, level: 'L2' };
  const children: Wanted[] = Array.from({ length: 16 }, (_, i) => ({
    tile: { z: 14, x: 2137 * 4 + (i % 4), y: 1423 * 4 + (i >> 2) },
    level: 'L1',
  }));
  const readyOf = (held: Wanted[]) => {
    const set = new Set(keys(held));
    return (tile: TileId, level: Level) => set.has(`${level} ${tileKey(tile)}`);
  };

  it('draws what is wanted when all of it is ready', () => {
    const wanted = selectLevels(look(freiburg, 300, 8, 20));
    expect(keys(drawSet(wanted, () => true))).toEqual(keys(wanted));
    expect(drawSet(wanted, () => false)).toEqual([]);
  });

  it('draws the parent only where a wanted child is not ready', () => {
    // Panning: one tile comes into the margin while the other 15 are drawn. It is the third from
    // the west in the second row from the north: bit 6.
    const missing = children[6]!;
    expect([missing.tile.x % 4, missing.tile.y % 4]).toEqual([2, 1]);
    const held = children.filter((child) => child !== missing);
    const drawn = drawSet(children, readyOf([parent, ...held]));
    expect(keys(drawn)).toEqual(keys([parent, ...held]));
    expect(at(drawn, 'L2')).toEqual([{ ...parent, mask: 0xffff & ~(1 << 6) }]);
    expect(at(drawn, 'L1').every((w) => !('mask' in w))).toBe(true);
    // The parent also shows where nothing is wanted; it goes once all that is wanted is ready.
    const few = children.slice(0, 6);
    expect(at(drawSet(few, readyOf([parent, ...few.slice(1)])), 'L2')).toEqual([
      { ...parent, mask: 0b111110 },
    ]);
    expect(keys(drawSet(few, readyOf([parent, ...few])))).toEqual(keys(few));
    // Nothing in it is ready: the parent whole. No parent: what there is.
    expect(drawSet(few, readyOf([parent]))).toEqual([parent]);
    expect(keys(drawSet(few, readyOf(few.slice(1))))).toEqual(keys(few.slice(1)));
  });

  describe('over two levels', () => {
    // The parent is the second from the west in the last row of its own parent: bit 13.
    const grandparent: Wanted = { tile: { z: 10, x: 534, y: 355 }, level: 'L3' };
    const uncles: Wanted[] = Array.from({ length: 16 }, (_, i) => ({
      tile: { z: 12, x: 534 * 4 + (i % 4), y: 355 * 4 + (i >> 2) },
      level: 'L2' as const,
    })).filter(({ tile }) => tileKey(tile) !== tileKey(parent.tile));
    const wanted = [...uncles, ...children];

    it('masks a parent in a masked parent', () => {
      const held = [grandparent, parent, ...uncles.slice(1), ...children.slice(1)];
      const drawn = drawSet(wanted, readyOf(held));
      expect(keys(drawn)).toEqual(keys(held));
      expect(at(drawn, 'L3')).toEqual([{ ...grandparent, mask: 0xfffe }]);
      expect(drawn.filter((w) => 'mask' in w && w.level === 'L2')).toEqual([
        { ...parent, mask: 0xfffe },
      ]);
    });

    it('goes up the tree where the parent is not ready either', () => {
      // The one mask cannot leave out a grandchild, so the children there are not drawn.
      const held = [grandparent, ...uncles, ...children.slice(1)];
      const drawn = drawSet(wanted, readyOf(held));
      expect(keys(drawn)).toEqual(keys([grandparent, ...uncles]));
      expect(at(drawn, 'L3')).toEqual([{ ...grandparent, mask: 0xffff & ~(1 << 13) }]);
    });
  });

  it('keeps the children until a parent wanted instead of them is ready', () => {
    expect(keys(drawSet([parent], readyOf(children)))).toEqual(keys(children));
    expect(drawSet([parent], readyOf([parent, ...children]))).toEqual([parent]);
    // The camera went from L1 past L2.
    const grandparent: Wanted = { tile: { z: 10, x: 534, y: 355 }, level: 'L3' };
    expect(keys(drawSet([grandparent], readyOf(children)))).toEqual(keys(children));
  });

  it('draws the near detail over its own tile only', () => {
    const near: Wanted = { ...children[0]!, level: 'N' };
    const wanted = [...children, near];
    expect(keys(drawSet(wanted, readyOf(wanted)))).toEqual(keys(wanted));
    expect(keys(drawSet(wanted, readyOf(children)))).toEqual(keys(children));
    const without = [parent, ...children.slice(1)];
    expect(keys(drawSet(wanted, readyOf([near, ...without])))).toEqual(keys(without));
    expect(drawSet([children[0]!, near], readyOf([near]))).toEqual([]);
  });

  it('never has a hole or a double, whatever is ready', () => {
    const views = [
      look(freiburg, 300, 8, 20),
      look(freiburg, 5_000, 38, 200),
      look(freiburg, 20_000, 20, 75),
      look(freiburg, 150_000, 45, 130),
    ].map((view) => selectLevels(view));
    const draws = { masked: 0, nested: 0, unmasked: 0, below: 0, bare: 0 };
    for (let seed = 1; seed <= 240; seed++) {
      const next = random(seed);
      const wanted = views[seed % views.length]!;
      // Each pattern has its own share of ready tiles for each level.
      const shares = new Map<Level, number>(
        [...coarseToFine, 'N' as const].map((level) => [
          level,
          [0, 0.3, 0.9, 1][(next() * 4) | 0]!,
        ]),
      );
      const known = new Map<string, boolean>();
      const ready = (tile: TileId, level: Level) => {
        const key = `${level} ${tileKey(tile)}`;
        if (!known.has(key)) known.set(key, next() < shares.get(level)!);
        return known.get(key)!;
      };
      const drawn = drawSet(wanted, ready);
      const tiles = own(drawn);
      expect(new Set(keys(drawn)).size).toBe(drawn.length);
      for (const { tile, level } of drawn) expect(ready(tile, level)).toBe(true);

      const drawnKeys = new Set(tiles.map((w) => tileKey(w.tile)));
      const over = (tile: TileId): TileId[] =>
        tile.z <= 6
          ? []
          : [{ z: tile.z - 2, x: tile.x >> 2, y: tile.y >> 2 }].flatMap((p) => [p, ...over(p)]);

      // How often each cell of zoom 14 is drawn, in a grid for each zoom-6 tile.
      const grids = new Map<string, Uint8Array>();
      const cellsOf = (tile: TileId, each: (grid: Uint8Array, cell: number) => void) => {
        const root = [tile, ...over(tile)].at(-1)!;
        const key = tileKey(root);
        const grid = grids.get(key) ?? new Uint8Array(256 * 256);
        grids.set(key, grid);
        const n = 2 ** (14 - tile.z);
        const x0 = tile.x * n - root.x * 256,
          y0 = tile.y * n - root.y * 256;
        for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) each(grid, y * 256 + x);
      };
      const childAt = ({ z, x, y }: TileId, bit: number) => ({
        z: z + 2,
        x: x * 4 + (bit % 4),
        y: y * 4 + (bit >> 2),
      });
      const add = (tile: TileId) => cellsOf(tile, (grid, cell) => grid[cell]!++);
      for (const { tile, mask } of tiles) {
        if (mask === undefined) add(tile);
        else for (let bit = 0; bit < 16; bit++) if (!((mask >> bit) & 1)) add(childAt(tile, bit));
      }
      // No double: each cell is drawn once at most.
      for (const grid of grids.values()) expect(grid.every((n) => n <= 1)).toBe(true);

      for (const { tile, level } of own(wanted)) {
        let bare = 0,
          cells = 0;
        cellsOf(tile, (grid, cell) => {
          cells++;
          if (!grid[cell]) bare++;
        });
        const parents = over(tile);
        const readyAt = (t: TileId) => ready(t, coarseToFine[(t.z - 6) / 2]!);
        // No hole: a tile that is ready, or has one over it that is, is drawn whole.
        if (ready(tile, level) || parents.some(readyAt)) expect(bare).toBe(0);
        // A ready tile stays drawn while those over it can fill in for the others, each one
        // level down, or when none of them can.
        if (ready(tile, level) && (parents.every(readyAt) || !parents.some(readyAt)))
          expect(drawnKeys.has(tileKey(tile))).toBe(true);
        if (bare === cells) draws.bare++;
        else if (!drawnKeys.has(tileKey(tile)) && !parents.some((t) => drawnKeys.has(tileKey(t))))
          draws.below++;
      }
      const masked = new Set(tiles.flatMap((w) => (w.mask === undefined ? [] : tileKey(w.tile))));
      for (const { tile, mask, level } of tiles) {
        if (mask === undefined) {
          if (!own(wanted).some((w) => tileKey(w.tile) === tileKey(tile))) draws.unmasked++;
          continue;
        }
        draws.masked++;
        if (over(tile).some((t) => masked.has(tileKey(t)))) draws.nested++;
        // A mask leaves out some cells, not all, and each for something drawn there.
        expect(level).not.toBe('L1');
        expect(mask).toBeGreaterThan(0);
        expect(mask).toBeLessThan(0xffff);
        for (let bit = 0; bit < 16; bit++)
          if ((mask >> bit) & 1)
            expect(tiles.some((w) => inside(w.tile, childAt(tile, bit)))).toBe(true);
      }
      // Nothing is drawn that no wanted tile asks for.
      for (const { tile } of tiles)
        expect(own(wanted).some((w) => inside(w.tile, tile) || inside(tile, w.tile))).toBe(true);
      // Near detail lies on its own tile.
      for (const { tile } of at(drawn, 'N')) expect(drawnKeys.has(tileKey(tile))).toBe(true);
    }
    // The patterns reached each case.
    expect(Math.min(...Object.values(draws))).toBeGreaterThan(0);
  });
});
