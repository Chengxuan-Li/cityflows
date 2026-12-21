import { Graphics } from 'pixi.js';
import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { afterEach, expect, test, vi } from 'vitest';
import { drawTurbines, towerBaseM } from '../../src/render/layers/turbines';
import { mapPalettes } from '../../src/render/style';
import type { ContextFeature } from '../../src/schema';
import { flashOn, rotorGeometry, rotorSpeed, Turbines3D } from '../../src/render3d/turbines';

const turbine = (x: number, y: number, hubM: number, rotorM: number): ContextFeature => ({
  kind: 'point',
  class: 'wind_turbine',
  pos: { x, y },
  heightM: hubM,
  crownM: rotorM,
});
// A 166 m hub with a 160 m rotor (tip 246 m), a 140 m hub with 112 m (196 m), the Wetterau 0.6 MW
// (65 m, 44 m: tip 87 m).
const features = [turbine(0, 0, 166, 160), turbine(500, 0, 140, 112), turbine(0, 500, 65, 44)];
const flat = () => 10;
const slope = (x: number) => 100 + 0.2 * x;

/** A camera at `x`, `z` (150 m up) looking at the hub at the origin, or toward `lookX`. */
function view(x: number, z: number, lookX = 0) {
  const camera = new PerspectiveCamera(45, 1, 1, 30_000);
  camera.position.set(x, 150, z);
  camera.lookAt(lookX, 150, 0);
  camera.updateMatrixWorld();
  return camera;
}

const at = (mesh: { getMatrixAt(i: number, m: Matrix4): void }, i: number) => {
  const m = new Matrix4();
  mesh.getMatrixAt(i, m);
  return new Vector3().setFromMatrixPosition(m);
};

test('turbines stand on the lowest ground round their base, the hub at its height', () => {
  const t = new Turbines3D(features, slope);
  expect(t.counts()).toEqual({ turbines: 3, banded: 2, lights: 2, towerLights: 2 });
  const { towers, nacelles, rotors } = t.meshes;
  expect(towers.map((m) => m.count)).toEqual([1, 2]);
  expect(nacelles.count).toBe(3);
  expect(rotors.map((m) => m.count)).toEqual([1, 2]);
  // The tall tower at x 0: the base 0.2 * (radius + 1) below the axis's ground, and 3 m more.
  const r = towerBaseM(166, 160) / 2 + 1;
  expect(t.sites[0]!.baseY).toBeCloseTo(100 - 0.2 * r);
  expect(at(towers[1]!, 0).y).toBeCloseTo(100 - 0.2 * r - 3);
  expect(at(nacelles, 1).y).toBeCloseTo(slope(500) + 140);
  t.dispose();
});

test('rotors face the wind, upwind of the tower, and turn at the rotor speed', () => {
  const t = new Turbines3D([turbine(0, 0, 140, 112)], flat);
  t.setWind({ windMs: 3, windFromDeg: 270 });
  const centre = at(t.meshes.rotors[1]!, 0);
  // From the west: the rotor 0.05 * 112 + 1 m west of the axis, at the hub.
  expect(centre.x).toBeCloseTo(-6.6, 1);
  expect(Math.abs(centre.z)).toBeLessThan(0.4);
  expect(centre.y).toBeCloseTo(150);
  // The rotor's axis points upwind (west), tilted up, with the yaw jitter of at most 3 degrees.
  const m = new Matrix4();
  t.meshes.rotors[1]!.getMatrixAt(0, m);
  const axis = new Vector3(1, 0, 0).transformDirection(m);
  expect(axis.x).toBeLessThan(-0.99);
  expect(axis.y).toBeGreaterThan(0.08);
  // Turning: a still picture without a clock, moving with one.
  const camera = view(-300, 0);
  expect(t.update(5000, camera, 800, false)).toBe(false);
  const still = new Matrix4();
  t.meshes.rotors[1]!.getMatrixAt(0, still);
  expect(t.update(5000, camera, 800, true)).toBe(true);
  // At most 30 frames a second.
  expect(t.update(5010, camera, 800, true)).toBe(false);
  expect(t.update(5100, camera, 800, true)).toBe(true);
  const turned = new Matrix4();
  t.meshes.rotors[1]!.getMatrixAt(0, turned);
  expect(turned.equals(still)).toBe(false);
  // A change of wind turns the heading but keeps the blades' angle.
  const before = new Matrix4().extractRotation(turned);
  t.setWind({ windMs: 3, windFromDeg: 180 });
  const after = new Matrix4();
  t.meshes.rotors[1]!.getMatrixAt(0, after);
  const blade = (m: Matrix4) => new Vector3(0, 1, 0).transformDirection(m).y;
  expect(blade(after)).toBeCloseTo(blade(before), 1);
  // Facing away, nothing to draw.
  expect(t.update(6000, view(-300, 0, -1000), 800, true)).toBe(false);
  t.dispose();
});

afterEach(() => vi.useRealTimers());

test('frames: only for a rotor large on screen, or a lit turbine in view switching its light', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const t = new Turbines3D([turbine(0, 0, 140, 112)], flat);
  // 9 km off the rotor is under 15 px: it turns, but asks for no frame of its own.
  const far = view(-9000, 0);
  vi.setSystemTime(0);
  expect(t.update(0, far, 800, true)).toBe(false);
  // By day the light's switching asks for nothing.
  vi.setSystemTime(1000);
  expect(t.update(1000, far, 800, true)).toBe(false);
  t.setLight(1);
  const frames = [500, 1000, 1200, 1500, 2000, 2500].map((ms) => {
    vi.setSystemTime(ms + 4000);
    return t.update(ms + 4000, far, 800, true);
  });
  expect(frames).toEqual([true, true, false, true, false, true]);
  // Facing away at an edge, or hidden: nothing.
  vi.setSystemTime(9000);
  expect(t.update(9000, view(-9000, 0, -20_000), 800, true)).toBe(false);
  t.group.visible = false;
  vi.setSystemTime(9500);
  expect(t.update(9500, far, 800, true)).toBe(false);
  t.dispose();
});

test('the shadow map follows the rotor only where its blades show in the map', () => {
  const t = new Turbines3D([turbine(0, 0, 140, 112)], flat);
  const near = { x: 50, z: 0 };
  // A 4.5 m chord over 2 texels of a 2048 map: an extent up to about 2.3 km.
  expect(t.shadowKey(near, 500, 2048)).not.toBe('');
  expect(t.shadowKey(near, 4000, 2048)).toBe('');
  expect(t.shadowKey({ x: 5000, z: 0 }, 500, 2048)).toBe('');
  t.dispose();
});

test('rotor speed: tip-speed ratio, idling and feathered', () => {
  const rpm = (w: number) => (w * 60) / (2 * Math.PI);
  expect(rpm(rotorSpeed(3, 140, 112))).toBeCloseTo(5.6, 1);
  expect(rpm(rotorSpeed(3, 65, 44))).toBeCloseTo(12.2, 1);
  expect(rpm(rotorSpeed(1, 140, 112))).toBeCloseTo(0.5);
  expect(rpm(rotorSpeed(30, 140, 112))).toBeCloseTo(0.2);
  // The tip at most 75 m/s.
  expect(rotorSpeed(12, 140, 112) * 56).toBeCloseTo(75);
});

test('the obstruction light flashes on 1 s, off 0.5 s, on 1 s, off 1.5 s', () => {
  expect([0, 1200, 2000, 3000, 4000].map(flashOn)).toEqual([true, false, true, false, true]);
});

test('blade tips are banded red and white only on the banded rotor', () => {
  const reds = (banded: boolean) => {
    const color = rotorGeometry(banded).getAttribute('color');
    let n = 0;
    for (let i = 0; i < color.count; i++) if (color.getX(i) > 2 * color.getY(i)) n++;
    return n;
  };
  expect(reds(false)).toBe(0);
  // Two red bands of two rings of six on each of three blades.
  expect(reds(true)).toBe(3 * 2 * 2 * 6);
});

test('turbines on the map: the rotor bar spans its diameter', () => {
  const g = new Graphics();
  drawTurbines(g, [turbine(0, 0, 140, 112)], mapPalettes.light);
  const b = g.getLocalBounds();
  expect(Math.hypot(b.width, b.height)).toBeGreaterThan(112);
  expect(Math.hypot(b.width, b.height)).toBeLessThan(125);
  const empty = new Graphics();
  drawTurbines(empty, [{ kind: 'point', class: 'tree', pos: { x: 0, y: 0 } }], mapPalettes.light);
  expect(empty.getLocalBounds().width).toBe(0);
});
