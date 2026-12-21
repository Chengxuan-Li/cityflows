import { PerspectiveCamera } from 'three';
import { describe, expect, test } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { createRandom } from '../../src/geo/random';
import { readLas } from '../../src/importers/lidar/las';
import { lonLatToUtm } from '../../src/importers/lidar/utm';
import { lidarClassKeys, defaultLidar } from '../../src/render/debug-settings';
import type { DebugPalette } from '../../src/render/debug-geometry';
import {
  classGroup,
  lidarDetail,
  LidarPoints,
  placeLas,
  tileCloud,
  utmZone,
  type LidarGround,
  type LidarTile,
  type PlacedPoints,
} from '../../src/render3d/lidar-points';
import { lasFile } from './las-file';

// TASK-585: the LiDAR view's tiles, level of detail and placement.

const GROUPS = lidarClassKeys.length;
const ithaca = createGeoReference({ lon: -76.4985, lat: 42.4425 });

/** `count` points evenly over a square of `sizeM` about the origin, of mixed classes. */
function scattered(count: number, sizeM: number, seed = 1): PlacedPoints {
  const random = createRandom(seed);
  const placed: PlacedPoints = {
    count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    z: new Float32Array(count),
    code: new Uint8Array(count),
  };
  for (let i = 0; i < count; i++) {
    placed.x[i] = random.uniform(-sizeM / 2, sizeM / 2);
    placed.y[i] = random.uniform(-sizeM / 2, sizeM / 2);
    placed.z[i] = 250 + random.uniform(0, 20);
    placed.code[i] = classGroup([1, 2, 2, 5, 6, 7][Math.floor(random.next() * 6)]!);
  }
  return placed;
}

const key = (x: number, y: number, z: number, code: number) => `${x},${y},${z},${code}`;

describe('tiles', () => {
  const parts = [scattered(20_000, 400, 1), scattered(5_000, 150, 2)];
  const cloud = tileCloud(parts, ithaca.origin, []);

  test('every point is kept, once, in its own tile and class group', () => {
    expect(cloud.count).toBe(25_000);
    const before = parts.flatMap((p) =>
      Array.from({ length: p.count }, (_, i) => key(p.x[i]!, p.z[i]!, p.y[i]!, p.code[i]!)),
    );
    const after = Array.from({ length: cloud.count }, (_, i) =>
      key(
        cloud.position[i * 3]!,
        cloud.position[i * 3 + 1]!,
        cloud.position[i * 3 + 2]!,
        cloud.code[i]!,
      ),
    );
    expect(after.sort()).toEqual(before.sort());
    let covered = 0;
    for (const tile of cloud.tiles) {
      expect(tile.runs[0]).toBe(covered);
      covered = tile.runs[GROUPS]!;
      for (let g = 0; g < GROUPS; g++)
        for (let i = tile.runs[g]!; i < tile.runs[g + 1]!; i++) {
          expect(cloud.code[i]! & 7).toBe(g);
          const x = cloud.position[i * 3]!,
            y = cloud.position[i * 3 + 2]!;
          expect(x >= tile.minX && x < tile.minX + cloud.tileM).toBe(true);
          expect(y >= tile.minY && y < tile.minY + cloud.tileM).toBe(true);
        }
    }
    expect(covered).toBe(cloud.count);
  });

  test("a tile's prefix is an even sample: its mean within a tenth of the tile of the whole", () => {
    const one = tileCloud([scattered(40_000, 75, 3)], ithaca.origin, [], 80);
    let checked = 0;
    for (const tile of one.tiles)
      for (let g = 0; g < GROUPS; g++) {
        const start = tile.runs[g]!,
          end = tile.runs[g + 1]!;
        if (end - start < 1000) continue;
        const mean = (n: number, axis: number) => {
          let s = 0;
          for (let i = start; i < start + n; i++) s += one.position[i * 3 + axis]!;
          return s / n;
        };
        for (const axis of [0, 2]) {
          const whole = mean(end - start, axis);
          expect(Math.abs(mean(100, axis) - whole)).toBeLessThan(one.tileM / 10);
          expect(Math.abs(mean(Math.floor((end - start) / 10), axis) - whole)).toBeLessThan(
            one.tileM / 10,
          );
        }
        checked++;
      }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('level of detail', () => {
  /** A row of equal tiles, each `n` points of one group, at distances 10, 20, 30... metres. */
  const row = (tiles: number, n: number): LidarTile[] =>
    Array.from({ length: tiles }, (_, t) => ({
      minX: t * 80,
      minY: 0,
      zMin: 0,
      zMax: 1,
      runs: Uint32Array.from({ length: GROUPS + 1 }, (_, g) => (g === 0 ? t * n : (t + 1) * n)),
    }));
  const shown = lidarClassKeys.map(() => true);

  test('draws no more than the budget, nearer tiles fuller, nothing out of view', () => {
    const tiles = row(20, 10_000);
    const distance2 = Float64Array.from(tiles, (_, t) =>
      t === 7 ? Infinity : (10 * (t + 1)) ** 2,
    );
    const out = new Uint32Array(tiles.length * GROUPS);
    const drawn = lidarDetail(tiles, distance2, shown, 50_000, out);
    expect(drawn).toBeLessThanOrEqual(50_000);
    expect(drawn).toBeGreaterThan(49_000);
    const per = tiles.map((_, t) => out[t * GROUPS]!);
    expect(per[7]).toBe(0);
    // Near tiles drawn whole before far ones are thinned.
    expect(per[0]).toBe(10_000);
    const inView = per.filter((_, t) => t !== 7);
    for (let i = 1; i < inView.length; i++) expect(inView[i]!).toBeLessThanOrEqual(inView[i - 1]!);
    expect(inView.at(-1)!).toBeLessThan(10_000);
  });

  test('halving the budget at least halves the points drawn; within the budget all are drawn', () => {
    const tiles = row(30, 20_000);
    const distance2 = Float64Array.from(tiles, (_, t) => (15 + 40 * t) ** 2);
    const out = new Uint32Array(tiles.length * GROUPS);
    let last = lidarDetail(tiles, distance2, shown, 400_000, out);
    for (const budget of [200_000, 100_000, 50_000]) {
      const drawn = lidarDetail(tiles, distance2, shown, budget, out);
      expect(drawn).toBeLessThanOrEqual(last / 2 + 1);
      expect(drawn).toBeLessThanOrEqual(budget);
      last = drawn;
    }
    expect(lidarDetail(tiles, distance2, shown, 10_000_000, out)).toBe(600_000);
  });

  test('hidden class groups take none of the budget', () => {
    const tiles = row(4, 1000);
    const distance2 = Float64Array.from(tiles, () => 100);
    const out = new Uint32Array(tiles.length * GROUPS);
    expect(
      lidarDetail(
        tiles,
        distance2,
        shown.map((_, g) => g !== 0),
        1e6,
        out,
      ),
    ).toBe(0);
  });
});

describe('placement', () => {
  test('a synthetic LAS at a known UTM spot lands at the expected local point', () => {
    expect(utmZone(ithaca.origin.lon)).toBe(18);
    const spot = { lon: -76.4952, lat: 42.4401 };
    const [e, n] = lonLatToUtm(18, spot);
    const las = readLas(
      lasFile([
        { e, n, z: 262.5, classification: 2 },
        { e: e + 10, n, z: 271, classification: 6, returnNumber: 1, numberOfReturns: 2 },
      ]),
    );
    const placed = placeLas(las, ithaca, { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 });
    const expected = lonLatToLocal(ithaca, spot);
    expect(placed.count).toBe(2);
    expect(placed.x[0]).toBeCloseTo(expected.x, 2);
    expect(placed.y[0]).toBeCloseTo(expected.y, 2);
    expect(placed.z[0]).toBeCloseTo(262.5, 3);
    // 10 m east in UTM is about 10 m east here (the grid's convergence is under a degree).
    expect(placed.x[1]! - placed.x[0]!).toBeCloseTo(10, 0);
    expect(placed.code[0]).toBe(0);
    expect(placed.code[1]).toBe(2 | (1 << 3));
  });

  test('points outside the city are dropped', () => {
    const centre = lonLatToUtm(18, ithaca.origin);
    const las = readLas(
      lasFile(
        [-3000, -500, 0, 500, 3000].map((d) => ({
          e: centre[0] + d,
          n: centre[1],
          z: 250,
          classification: 1,
        })),
      ),
    );
    const placed = placeLas(las, ithaca, { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 });
    expect(placed.count).toBe(3);
    expect([...placed.x].every((x) => Math.abs(x) < 1000)).toBe(true);
  });
});

describe('the drawn points', () => {
  const palette: DebugPalette = {
    ink: { blue: 1, teal: 2, green: 3, amber: 4, red: 5, purple: 6, pink: 7, grey: 8 },
    halo: 0xffffff,
    ramp: [1, 2, 3, 4, 5],
  };
  const cloud = tileCloud([scattered(30_000, 600, 4)], ithaca.origin, []);
  const camera = new PerspectiveCamera(45, 1.6, 1, 5000);
  camera.position.set(0, 1200, 900);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  /** TASK-588: the points set against `ground`, a slice a frame. */
  const fitted = (ground: LidarGround) => {
    const view = new LidarPoints(cloud);
    view.fitGround(ground);
    while (view.fitting) view.update(camera, defaultLidar, palette);
    return view;
  };

  test('on terrain no offset, and the ground points measured against the drawn ground', () => {
    const view = fitted({ at: () => 250.4, terrain: true });
    expect(view.offsetM).toBe(0);
    // The scattered ground lies evenly 250 to 270 m: its median is 10 m above 250.
    expect(view.groundM).toBeGreaterThan(9);
    expect(view.groundM).toBeLessThan(10.5);
    view.dispose();
  });

  test('on level ground the survey is lowered to it; a camera draws within the budget', () => {
    const view = fitted({ at: () => 0, terrain: false });
    expect(view.offsetM).toBeGreaterThan(-261);
    expect(view.offsetM).toBeLessThan(-259);
    expect(Math.abs(view.groundM!)).toBeLessThan(0.1);
    const all = view.update(camera, defaultLidar, palette);
    expect(all).toBe(30_000);
    expect(view.update(camera, { ...defaultLidar, budget: 10_000 }, palette)).toBeLessThanOrEqual(
      10_000,
    );
    view.dispose();
  });
});
