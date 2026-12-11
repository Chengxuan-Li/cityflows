import { Vector3 } from 'three';
import { describe, expect, test } from 'vitest';
import type { ContextFeature } from '../../src/schema';
import { buildContext } from '../../src/render3d/context';
import {
  layOn,
  layWithProps,
  RoofSnow,
  roofSnow,
  roofSnowShape,
  SnowMesh,
  snowDepth,
} from '../../src/render3d/roof-snow';
import { buildRoof } from '../../src/render3d/roofs';
import type { RoofPlan } from '../../src/render3d/rooftops';

// TASK-516: the snow on the roofs, a layer with depth that follows each roof's shape.

type Area = Extract<ContextFeature, { kind: 'area' }>;
const box = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const building = (rings: Area['rings'], heightM: number, roof?: Area['roof']): Area => ({
  kind: 'area',
  class: 'building',
  rings,
  heightM,
  ...(roof && { roof }),
});
/** The snow on `roof` (a piece standing on the ground), laid on its triangles. */
const snowOn = (piece: Area) => {
  const built = buildRoof(piece);
  const out = new SnowMesh();
  layOn(built.roof.getAttribute('position').array, out);
  return { built, out };
};
/** The corners of `out` as points, with the roof under each (position less its rise). */
const corners = (out: SnowMesh) =>
  Array.from({ length: out.position.length / 3 }, (_, i) => ({
    x: out.position[i * 3]!,
    y: out.position[i * 3 + 1]!,
    z: out.position[i * 3 + 2]!,
    under: out.position[i * 3 + 1]! - out.rise[i * 3 + 1]!,
    rise: Math.hypot(out.rise[i * 3]!, out.rise[i * 3 + 1]!, out.rise[i * 3 + 2]!),
  }));
/** The height of the snow's top straight above (x, z), or undefined where none lies. */
function topAt(out: SnowMesh, x: number, z: number) {
  let best: number | undefined;
  const p = out.position;
  for (let t = 0; t < out.index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => out.index[t + k]! * 3) as [number, number, number];
    const d = (p[b]! - p[a]!) * (p[c + 2]! - p[a + 2]!) - (p[c]! - p[a]!) * (p[b + 2]! - p[a + 2]!);
    if (Math.abs(d) < 1e-9) continue;
    const s = ((x - p[a]!) * (p[c + 2]! - p[a + 2]!) - (p[c]! - p[a]!) * (z - p[a + 2]!)) / d;
    const u = ((p[b]! - p[a]!) * (z - p[a + 2]!) - (x - p[a]!) * (p[b + 2]! - p[a + 2]!)) / d;
    if (s < -1e-9 || u < -1e-9 || s + u > 1 + 1e-9) continue;
    const y = p[a + 1]! + s * (p[b + 1]! - p[a + 1]!) + u * (p[c + 1]! - p[a + 1]!);
    best = Math.max(best ?? -Infinity, y);
  }
  return best;
}

describe('V516 roof snow', () => {
  test('its depth: whole to 30 degrees, thinner on steeper pitches, none from 60', () => {
    const { depthM } = roofSnowShape;
    expect(depthM).toBeGreaterThanOrEqual(0.2);
    expect(depthM).toBeLessThanOrEqual(0.5);
    for (const deg of [0, 10, 20, 30]) expect(snowDepth(deg)).toBe(depthM);
    let last = depthM;
    for (let deg = 31; deg < 60; deg++) {
      expect(snowDepth(deg)).toBeLessThan(last);
      expect(snowDepth(deg)).toBeGreaterThan(0);
      last = snowDepth(deg);
    }
    for (const deg of [60, 65, 75, 90]) expect(snowDepth(deg)).toBe(0);
  });

  test('a flat roof: the layer covers its outline at its depth, rounded over past the edge', () => {
    const { out } = snowOn(building([box(0, 0, 20, 12)], 15));
    const { depthM, overhang, droop } = roofSnowShape;
    for (const [x, z] of [
      [10, 6],
      [0.5, 0.5],
      [19.5, 11.5],
    ])
      expect(topAt(out, x!, z!)).toBeCloseTo(15 + depthM, 5);
    const points = corners(out);
    // Past the edge by the cornice's reach, and no lower than its droop.
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(-overhang * depthM, 5);
    expect(Math.max(...xs)).toBeCloseTo(20 + overhang * depthM, 5);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(15 - droop * depthM - 0.03);
    expect(Math.max(...ys)).toBeCloseTo(15 + depthM, 5);
    // The layer collapses onto the roof as the snow melts: every corner less its rise is on it.
    for (const p of points) expect(p.under).toBeCloseTo(15, 1);
  });

  test('a gabled roof: snow on both slopes, its depth by their pitch, over the ridge', () => {
    // 35 degrees over a 5 m half width: a ridge 3.5 m up.
    const rise = 5 * Math.tan((35 * Math.PI) / 180);
    const { built, out } = snowOn(
      building([box(0, 0, 10, 20)], 10 + rise, { shape: 'gabled', heightM: rise }),
    );
    expect(built.shape).toBe('gabled');
    const depth = snowDepth(35);
    expect(depth).toBeGreaterThan(0.15);
    expect(depth).toBeLessThan(roofSnowShape.depthM);
    // The ridge runs along the long side: the roof's height at x is 10 + rise * (1 - |x - 5| / 5).
    for (const [x, z] of [
      [2, 10],
      [8, 3],
      [5, 10],
      [0.3, 19.5],
    ]) {
      const roof = 10 + rise * (1 - Math.abs(x! - 5) / 5);
      expect(topAt(out, x!, z!)! - roof).toBeCloseTo(depth, 3);
    }
    // Nothing floats: every corner sits on the roof (less its rise) within the roof's height.
    for (const p of corners(out)) {
      expect(p.under).toBeGreaterThanOrEqual(10 - 0.05);
      expect(p.under).toBeLessThanOrEqual(10 + rise + 0.01);
    }
  });

  test('a steep roof holds none; a mansard only on its gentle top', () => {
    // A 70 degree gable sheds it all.
    const steep = snowOn(
      building([box(0, 0, 6, 12)], 18, {
        shape: 'gabled',
        heightM: 3 * Math.tan((70 * Math.PI) / 180),
      }),
    );
    expect(steep.out.triangles).toBe(0);
    const mansard = snowOn(building([box(0, 0, 16, 24)], 20, { shape: 'mansard', heightM: 6 }));
    expect(mansard.out.triangles).toBeGreaterThan(0);
    // The steep lower slopes (to 0.75 of the roof's height) are bare: the snow lies above, but for
    // its cornice drooping over the break.
    const { droop, depthM } = roofSnowShape;
    for (const p of corners(mansard.out))
      expect(p.y).toBeGreaterThan(14 + 0.75 * 6 - droop * depthM - 0.05);
    expect(topAt(mansard.out, 8, 12)).toBeGreaterThan(20);
    expect(topAt(mansard.out, 0.5, 12)).toBeUndefined();
  });

  test('a courtyard stays open: the layer follows the outline and its hole', () => {
    const { out } = snowOn(building([box(0, 0, 30, 30), box(10, 10, 20, 20)], 12));
    expect(topAt(out, 5, 5)).toBeCloseTo(12 + roofSnowShape.depthM, 5);
    expect(topAt(out, 15, 15)).toBeUndefined();
    expect(topAt(out, 31, 15)).toBeUndefined();
  });

  test('a roof with props: inside the parapet, drifted against it, clear of the warm plant', () => {
    const plan: RoofPlan = {
      ring: [...box(0, 0, 30, 20), { x: 0, y: 0 }],
      holes: [],
      parapetM: 0.4,
      items: [
        // A plant unit (warm: the snow keeps 0.25 m off it) and a stair housing (it drifts).
        { x: 10, y: 10, angle: 0.3, w: 3, d: 2, gapM: 0.25 },
        { x: 22, y: 10, angle: 0, w: 4, d: 3, gapM: 0 },
      ],
    };
    const out = new SnowMesh();
    layWithProps(plan, 18, out);
    expect(out.triangles).toBeGreaterThan(0);
    const { depthM, driftM } = roofSnowShape;
    for (const p of corners(out)) {
      // Never under the parapet, nor on the plant.
      expect(p.x).toBeGreaterThanOrEqual(0.4 - 1e-3);
      expect(p.x).toBeLessThanOrEqual(30 - 0.4 + 1e-3);
      expect(p.z).toBeGreaterThanOrEqual(0.4 - 1e-3);
      expect(p.z).toBeLessThanOrEqual(20 - 0.4 + 1e-3);
      expect(p.y).toBeGreaterThanOrEqual(18);
      expect(p.y).toBeLessThanOrEqual(18 + depthM + driftM + 1e-6);
    }
    expect(topAt(out, 10, 10)).toBeUndefined();
    // Even in the open, deeper against the parapet and the housing, thinner near the plant.
    expect(topAt(out, 15, 4)).toBeCloseTo(18 + depthM, 3);
    expect(topAt(out, 15, 0.45)!).toBeGreaterThan(18 + depthM + 0.6 * driftM);
    expect(topAt(out, 19.9, 10)!).toBeGreaterThan(18 + depthM + 0.6 * driftM);
    const near = topAt(out, 10 + Math.cos(0.3) * 1.5 + 0.3, 10 - Math.sin(0.3) * 1.5);
    expect(near === undefined || near < 18 + depthM).toBe(true);
  });

  test('each piece of a city is snowed as it is drawn; the layer builds round the camera', () => {
    const features: ContextFeature[] = [];
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++)
        features.push(
          building([box(i * 100, j * 100, i * 100 + 12, j * 100 + 9)], 12, {
            shape: (i + j) % 2 ? 'hipped' : 'flat',
            heightM: 3,
          }),
        );
    const context = buildContext(features);
    expect(context.roofs).toHaveLength(36);
    for (const r of context.roofs) {
      expect(r.base).toBe(0);
      expect(r.topM).toBe(12);
    }
    // Plain blocks have a flat top at their height; their mapped roofs a hip on some.
    const look = { blocks: false, groundAt: () => 0 };
    const hip = new SnowMesh();
    roofSnow(context.roofs[1]!, look, hip);
    expect(topAt(hip, 6, 104.5)!).toBeGreaterThan(12);
    const block = new SnowMesh();
    roofSnow(context.roofs[1]!, { ...look, blocks: true }, block);
    expect(topAt(block, 6, 104.5)).toBeCloseTo(12 + roofSnowShape.depthM, 5);
    const snow = new RoofSnow(context.roofs);
    snow.setLook(look);
    // From far above nothing is built.
    expect(snow.update(new Vector3(300, 5000, 300), 1000)).toEqual({
      built: false,
      pending: false,
    });
    expect(snow.stats.tiles).toBe(0);
    // Close to a corner of the city, the tiles in range are built, nearest first.
    let step = snow.update(new Vector3(0, 50, 0), 1000);
    expect(step.built).toBe(true);
    expect(step.pending).toBe(false);
    const near = snow.stats.tiles;
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(16);
    expect(snow.stats.triangles).toBeGreaterThan(0);
    expect(snow.group.children.length).toBe(near);
    // A new look builds them again, keeping their meshes until then.
    snow.setLook({ ...look, blocks: true });
    expect(snow.group.children.length).toBe(near);
    step = snow.update(new Vector3(0, 50, 0), 1000);
    expect(step.built).toBe(true);
    expect(snow.group.children.length).toBe(near);
    snow.dispose();
    context.buildings.dispose();
    context.detailedBuildings.dispose();
    context.ground.dispose();
  });
});
