import { PerspectiveCamera, type BufferAttribute, type BufferGeometry, type Points } from 'three';
import { describe, expect, test } from 'vitest';
import { createGeoReference } from '../../src/geo/projection';
import type { DebugPalette } from '../../src/render/debug-geometry';
import { defaultLidar } from '../../src/render/debug-settings';
import {
  classGroup,
  LidarPoints,
  tileCloud,
  type PlacedPoints,
} from '../../src/render3d/lidar-points';
import { finish } from '../../src/render3d/steps';
import {
  createTerrain,
  drape,
  drapeSteps,
  groundMesh,
  groundMeshSteps,
} from '../../src/render3d/terrain';
import { buffer } from '../../src/render3d/geometry';
import type { ContextFeature } from '../../src/schema/city';

// TASK-588: the LiDAR view draws its points before the drawn terrain exists, coloured by height
// over the survey's own ground, and sets them against the drawn ground once it is there; the 3D
// build's ground, cut and drape in steps are the same meshes as at once.

const ithaca = createGeoReference({ lon: -76.4985, lat: 42.4425 });
const slope = (x: number) => 200 + 0.1 * x;
/** The house: a 12 m square of roof points 8 m over the slope, no ground return under it. */
const inHouse = (x: number, y: number) => x >= 10 && x <= 22 && y >= 10 && y <= 22;

/** Ground every `stepM` over 200 m square on a 10% slope (none under the house), and the roof. */
function survey(stepM: number): PlacedPoints {
  const points: [number, number, number, number][] = [];
  for (let x = -100; x < 100; x += stepM)
    for (let y = -100; y < 100; y += stepM)
      if (!inHouse(x, y)) points.push([x, y, slope(x), classGroup(2)]);
  for (let x = 10; x <= 22; x++)
    for (let y = 10; y <= 22; y++) points.push([x, y, slope(16) + 8, classGroup(1)]);
  return {
    count: points.length,
    x: Float32Array.from(points, (p) => p[0]),
    y: Float32Array.from(points, (p) => p[1]),
    z: Float32Array.from(points, (p) => p[2]),
    code: Uint8Array.from(points, (p) => p[3]),
  };
}

const palette: DebugPalette = {
  ink: { blue: 1, teal: 2, green: 3, amber: 4, red: 5, purple: 6, pink: 7, grey: 8 },
  halo: 0xffffff,
  ramp: [1, 2, 3, 4, 5],
};
const camera = new PerspectiveCamera(45, 1.6, 1, 5000);
camera.position.set(0, 600, 400);
camera.lookAt(0, 200, 0);
camera.updateMatrixWorld();
const aboveOf = (view: LidarPoints) =>
  (view.scene.children[0] as Points).geometry.getAttribute('above') as BufferAttribute;

describe('points before the drawn terrain', () => {
  const cloud = tileCloud([survey(2)], ithaca.origin, []);
  const roofs = () =>
    Array.from({ length: cloud.count }, (_, i) => i).filter((i) => (cloud.code[i]! & 7) === 4);

  test("heights over the survey's own ground: ground near 0, the roof over the hole under it", () => {
    for (let i = 0; i < cloud.count; i++)
      if ((cloud.code[i]! & 7) === 0) {
        // The lowest ground return of a 4 m cell on a 10% slope: up to 0.4 m below a point.
        expect(cloud.above[i]).toBeGreaterThanOrEqual(0);
        expect(cloud.above[i]).toBeLessThan(0.45);
      }
    const roof = roofs();
    expect(roof.length).toBe(169);
    // The cells under the roof take the nearest cell's ground, a few metres up or down the slope.
    for (const i of roof) {
      expect(cloud.above[i]).toBeGreaterThan(6.5);
      expect(cloud.above[i]).toBeLessThan(9.5);
    }
  });

  test('drawn at once at their own heights; set against the drawn ground after, uploaded once', () => {
    const surveyAbove = cloud.above.slice();
    const view = new LidarPoints(cloud);
    expect(view.stats()).toMatchObject({ ground: 'survey', offsetM: 0, groundM: null });
    expect(view.update(camera, defaultLidar, palette)).toBe(cloud.count);
    const above = aboveOf(view);
    expect([...(above.array as Float32Array)]).toEqual([...cloud.above]);
    // The drawn ground is 0.25 m above the survey's.
    view.fitGround({ at: (x) => slope(x) + 0.25, terrain: true });
    expect(view.stats().ground).toBe('fitting');
    const version = above.version;
    while (view.fitting) view.update(camera, defaultLidar, palette);
    expect(above.version).toBe(version + 1);
    expect(view.stats()).toMatchObject({ ground: 'drawn', offsetM: 0 });
    expect(view.groundM).toBeCloseTo(-0.25, 4);
    for (const i of roofs())
      expect((above.array as Float32Array)[i]).toBeCloseTo(
        slope(16) + 8 - slope(cloud.position[i * 3]!) - 0.25,
        3,
      );
    // The cloud keeps the survey's own heights for a view built again.
    expect(cloud.above).toEqual(surveyAbove);
    view.dispose();
  });

  test('a large survey is set against the drawn ground over several frames', () => {
    const large = tileCloud([survey(0.36)], ithaca.origin, []);
    expect(large.count).toBeGreaterThan(300_000);
    const view = new LidarPoints(large);
    const above = aboveOf(view);
    const version = above.version;
    let frames = 0;
    view.fitGround({
      // A ground slow enough that a slice of 65,536 points fills a frame's 8 ms.
      at: (x) => {
        let s = 0;
        for (let k = 0; k < 400; k++) s += Math.sqrt(k);
        return slope(x) + s * 0;
      },
      terrain: true,
    });
    while (view.fitting) {
      expect(above.version).toBe(version);
      view.update(camera, defaultLidar, palette);
      frames++;
    }
    expect(frames).toBeGreaterThan(2);
    expect(above.version).toBe(version + 1);
    view.dispose();
  });

  test('on level ground the survey is lowered to it when the drawn ground comes', () => {
    const view = new LidarPoints(cloud);
    // Its tile's ground (an 80 m tile on the slope) where to aim before the drawn ground is there.
    const before = view.surveyGroundAt(0, 0);
    expect(before).toBeGreaterThan(slope(0));
    expect(before).toBeLessThan(slope(80));
    view.fitGround({ at: () => 0, terrain: false });
    while (view.fitting) view.update(camera, defaultLidar, palette);
    // The survey's median ground (the slope's middle, 200 m) brought to 0.
    expect(view.offsetM).toBeCloseTo(-slope(0), 0);
    expect(Math.abs(view.groundM!)).toBeLessThan(0.5);
    expect(view.surveyGroundAt(0, 0)).toBeCloseTo(before + view.offsetM, 4);
    view.dispose();
  });
});

describe('the 3D build’s ground in steps', () => {
  // A 200 m grid with bumps, cut by houses and a pond.
  const cols = 21,
    bytes = Buffer.alloc(cols * cols * 2);
  for (let r = 0; r < cols; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(
        Math.round((5 * Math.sin(c / 3) + 3 * Math.cos(r / 2)) * 10),
        (r * cols + c) * 2,
      );
  const square = (x: number, y: number, s: number) => [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
    { x, y },
  ];
  const features: ContextFeature[] = [
    ...Array.from({ length: 12 }, (_, k): ContextFeature => ({
      kind: 'area',
      class: 'building',
      rings: [square(8 + (k % 4) * 45, 12 + Math.floor(k / 4) * 55, 13)],
      heightM: 9,
    })),
    { kind: 'area', class: 'water', rings: [square(60, 150, 30)] },
  ];
  const terrain = createTerrain(
    {
      source: 'Test elevations',
      originM: { x: 0, y: 0 },
      cellM: 10,
      cols,
      rows: cols,
      baseM: 100,
      heights: bytes.toString('base64'),
    },
    features,
  );
  const same = (a: BufferGeometry, b: BufferGeometry) => {
    expect(Object.keys(a.attributes).sort()).toEqual(Object.keys(b.attributes).sort());
    for (const name of Object.keys(a.attributes))
      expect(Buffer.from((a.attributes[name]!.array as Float32Array).buffer)).toEqual(
        Buffer.from((b.attributes[name]!.array as Float32Array).buffer),
      );
    expect(a.index?.array).toEqual(b.index?.array);
  };
  const stepsOf = <T>(steps: Generator<undefined, T>) => {
    let yields = 0;
    for (;;) {
      const next = steps.next();
      if (next.done) return { value: next.value, yields };
      yields++;
    }
  };

  test('the ground mesh, cut round the houses and the pond, is the same in steps', () => {
    const bounds = { minX: 0, minY: 0, maxX: 200, maxY: 200 };
    const { value, yields } = stepsOf(groundMeshSteps(terrain, bounds, -0.04));
    expect(yields).toBeGreaterThan(5);
    same(value, groundMesh(terrain, bounds, -0.04));
  });

  test('a draped area is the same in steps', () => {
    const area = () => {
      const positions: number[] = [];
      for (let x = 0; x < 200; x += 5)
        for (let y = 0; y < 200; y += 5)
          positions.push(
            x,
            0,
            y,
            x,
            0,
            y + 5,
            x + 5,
            0,
            y,
            x + 5,
            0,
            y,
            x,
            0,
            y + 5,
            x + 5,
            0,
            y + 5,
          );
      return buffer(positions);
    };
    const { value, yields } = stepsOf(drapeSteps(area(), terrain, -0.02, false, true));
    expect(yields).toBeGreaterThan(5);
    same(value, drape(area(), terrain, -0.02, false, true));
    same(value, finish(drapeSteps(area(), terrain, -0.02, false, true)));
  });
});
