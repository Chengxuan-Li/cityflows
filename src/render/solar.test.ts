import { expect, test } from 'vitest';
import { pointInPolygon } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import {
  coverAxis,
  coverAxisAttribute,
  coverAxisOf,
  equatorAxis,
  solarPhase,
  solarRows,
} from './land-cover';
import { SOLAR_DEPTH_M, SOLAR_PITCH_M, SOLAR_SHORTEST_M, solarTables } from './solar';

const deg = Math.PI / 180;
/** A `length` by `width` rectangle along `angle`, from (x, y). */
function rect(angle: number, length: number, width: number, x = 0, y = 0): Vec2[] {
  const u = { x: Math.cos(angle), y: Math.sin(angle) },
    v = { x: -u.y, y: u.x };
  const at = (a: number, b: number) => ({ x: x + u.x * a + v.x * b, y: y + u.y * a + v.y * b });
  const ring = [at(0, 0), at(length, 0), at(length, width), at(0, width)];
  return [...ring, ring[0]!];
}
const area = (sub: string, ring: Vec2[]): ContextFeature => ({
  kind: 'area',
  class: 'landuse',
  sub,
  rings: [ring],
});

test('solar rows face the equator: east-west, or along a long axis within 30° of it', () => {
  // A north-south strip takes rows across it.
  expect(equatorAxis(rect(90 * deg, 2800, 109))).toBeCloseTo(0, 9);
  expect(equatorAxis(rect(20 * deg, 300, 100))).toBeCloseTo(20 * deg, 9);
  expect(equatorAxis(rect(160 * deg, 300, 100))).toBeCloseTo(160 * deg, 9);
  expect(equatorAxis(rect(40 * deg, 300, 100))).toBe(0);
  // Every other kind keeps its long axis.
  const vineyard = { sub: 'vineyard', rings: [rect(40 * deg, 300, 100)] };
  expect(coverAxisOf(vineyard)).toBe(coverAxis(vineyard.rings[0]!));
  expect(coverAxisOf(vineyard)).toBeCloseTo(40 * deg, 9);
  // A solar area's rows: its axis on a grid of 2^-15 rad, where they start within the pitch.
  const park = { sub: 'solar', rings: [rect(20 * deg, 300, 100, 13.37, -5)] };
  const { axis, steps } = solarRows(park);
  expect(axis).toBeCloseTo(20 * deg, 4);
  expect(axis * 2 ** 15).toBe(Math.round(axis * 2 ** 15));
  expect(solarPhase(steps)).toBeGreaterThanOrEqual(0);
  expect(solarPhase(steps)).toBeLessThan(SOLAR_PITCH_M);
});

test('the 3D ground’s axis attribute reads back exactly from a float32', () => {
  const f32 = (v: number) => Math.fround(v);
  // As render3d/land-cover.ts takes it apart, in float32 steps.
  const decode = (v: number) => {
    const steps = Math.floor(f32(v * 0.25));
    return { axis: f32(v - 4 * steps), steps };
  };
  for (const angle of [0, 7, 20, 29.9, 150.1, 160, 179.99])
    for (const [x, y] of [
      [0, 0],
      [13.37, -5],
      [-4321.5, 2877.25],
      [29_000, -31_000],
    ])
      for (const sub of ['solar', 'solar:array', 'solar:floating']) {
        const feature = { sub, rings: [rect(angle * deg, 300, 77.7, x, y)] };
        const rows = solarRows(feature);
        expect(rows.steps).toBeLessThan(128);
        expect(decode(f32(coverAxisAttribute(feature)))).toEqual(rows);
      }
  // Every other kind's attribute is its axis as before, and reads back as its float32.
  for (const angle of [0, 40, 89.5, 179.9]) {
    const vineyard = { sub: 'vineyard', rings: [rect(angle * deg, 300, 100, 5, 5)] };
    const old = coverAxis(vineyard.rings[0]!);
    expect(coverAxisAttribute(vineyard)).toBe(old);
    expect(decode(f32(old))).toEqual({ axis: f32(old), steps: 0 });
  }
});

test('the low edge faces the equator whichever way the axis runs', () => {
  for (const angle of [20, 160]) {
    const tables = solarTables([area('solar', rect(angle * deg, 300, 100))], () => true, 1);
    expect(tables.count).toBeGreaterThan(0);
    // The low edge's direction across the row, facing · (-sin, cos): toward +y, the south.
    for (let i = 0; i < tables.count; i++)
      expect(tables.facing[i]! * Math.cos(tables.axis[i]!)).toBeGreaterThan(0.8);
  }
  const north = solarTables([area('solar', rect(160 * deg, 300, 100))], () => true, -1);
  expect(north.facing[0]! * Math.cos(north.axis[0]!)).toBeLessThan(-0.8);
});

test('a park’s tables stand on the pattern’s bands, inside it and off obstacles', () => {
  const ring = rect(0, 100, 60, 3, 2);
  const tables = solarTables([area('solar', ring)], () => true, 1);
  // The bands centred across the park (y 2 to 62): 3.2 to 6.8, ..., 57.2 to 60.8; seven rows of
  // tables from x = 3 (the outline) to 20.6, 21.2 to 41.2, ..., 83 to 103.
  expect(solarPhase(solarRows({ sub: 'solar', rings: [ring] }).steps)).toBeCloseTo(3.2, 9);
  expect(tables.count).toBe(7 * 5);
  for (let i = 0; i < tables.count; i++) {
    const x = tables.x[i]!,
      y = tables.y[i]!,
      half = tables.lengthM[i]! / 2;
    // On a band: its middle a little under a fifth of the pitch into it.
    const f = ((((y - 3.2) / SOLAR_PITCH_M) % 1) + 1) % 1;
    expect(f * SOLAR_PITCH_M).toBeCloseTo(SOLAR_DEPTH_M / 2, 6);
    expect(tables.lengthM[i]).toBeGreaterThanOrEqual(SOLAR_SHORTEST_M - 1e-6);
    expect(tables.lengthM[i]).toBeLessThanOrEqual(20 + 1e-6);
    // Wholly in the park.
    expect(x - half).toBeGreaterThanOrEqual(3 - 1e-6);
    expect(x + half).toBeLessThanOrEqual(103 + 1e-6);
    expect(y - SOLAR_DEPTH_M / 2).toBeGreaterThanOrEqual(2);
    expect(y + SOLAR_DEPTH_M / 2).toBeLessThanOrEqual(62);
    expect(pointInPolygon({ x, y }, ring)).toBe(true);
    expect(tables.facing[i]).toBe(1);
  }
  // A track 6 m wide across the park at x = 50: no table reaches it.
  const track = (p: Vec2, radius: number) => Math.abs(p.x - 50) > 3 + radius;
  const cut = solarTables([area('solar', ring)], track, 1);
  expect(cut.count).toBeGreaterThan(0);
  for (let i = 0; i < cut.count; i++) {
    const half = cut.lengthM[i]! / 2;
    expect(cut.x[i]! + half < 47 || cut.x[i]! - half > 53).toBe(true);
  }
  // South of the equator the low edges face north.
  expect(solarTables([area('solar', ring)], () => true, -1).facing[0]).toBe(-1);
  // A park whose arrays are mapped, and a floating one, stand none.
  expect(
    solarTables([area('solar:grounds', ring), area('solar:floating', ring)], () => true, 1).count,
  ).toBe(0);
});

test('a mapped array’s rows are centred across it', () => {
  const ring = rect(0, 41.2, 21, 0, -1);
  const tables = solarTables([area('solar:array', ring)], () => true, 1);
  // 21 m deep: two bands, 3.2 to 6.8 and 12.2 to 15.8, the 4.2 m to spare at either side; two
  // tables along each.
  expect(solarPhase(solarRows({ sub: 'solar:array', rings: [ring] }).steps)).toBeCloseTo(3.2, 9);
  expect([...new Set([...tables.y].map((y) => Math.round(y * 10) / 10))]).toEqual([5, 14]);
  expect(tables.count).toBe(4);
  // One row's depth or less: one band in its middle, reaching over a little.
  const thin = rect(0, 30, 3, 0, 0);
  const one = solarTables([area('solar:array', thin)], () => true, 1);
  expect(one.count).toBe(2);
  for (const y of one.y) expect(y).toBeCloseTo(1.5, 1);
});
