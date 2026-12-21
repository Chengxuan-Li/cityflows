import { expect, test } from 'vitest';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import {
  armSlots,
  clearCatenary,
  powerLayout,
  towerArms,
  wireZ,
  type PowerWire,
} from './power-layout';

const flat = () => 0;
const line = (
  points: Vec2[],
  more: Partial<Extract<ContextFeature, { kind: 'line' }>> = {},
): ContextFeature => ({ kind: 'line', class: 'power_line', sub: 'line', line: points, ...more });
const tower = (pos: Vec2, sub?: string): ContextFeature => ({
  kind: 'point',
  class: 'power_tower',
  pos,
  ...(sub && { sub }),
});

test('slots by design: donau 6, donau over one level 12, two-level with 12 cables 12', () => {
  expect(armSlots(towerArms('donau', 6, 380))).toHaveLength(6);
  expect(armSlots(towerArms('donau;one-level', 12, 380))).toHaveLength(12);
  expect(armSlots(towerArms('two-level', 12, 110))).toHaveLength(12);
  // Without a design: a delta for 3, a donau for 6, two levels for 12 at 110 kV.
  expect(armSlots(towerArms(undefined, 3, 20))).toHaveLength(3);
  expect(towerArms(undefined, 6, 380)).toEqual(towerArms('donau', 6, 380));
  expect(armSlots(towerArms(undefined, 12, 110))).toHaveLength(12);
  // The bottom arm fills first, inner pair outward, left before right.
  const donau = armSlots(towerArms('donau', 6, 380));
  expect(donau.slice(0, 4).every((s) => s.z === donau[0]!.z)).toBe(true);
  expect(Math.abs(donau[0]!.lateral)).toBeLessThan(Math.abs(donau[2]!.lateral));
  expect(donau[0]!.lateral).toBeLessThan(0);
  expect(donau[1]!.lateral).toBeGreaterThan(0);
});

test('heights by voltage when untagged, and every tower on its lowest foot', () => {
  const run = [0, 300, 600].map((x) => ({ x, y: 0 }));
  const heights = (kv: number) =>
    powerLayout([line(run, { voltageKv: kv }), ...run.map((p) => tower(p))], flat).supports.map(
      (s) => s.heightM,
    );
  expect(heights(380)).toEqual([60, 60, 60]);
  expect(heights(220)).toEqual([50, 50, 50]);
  expect(heights(110)).toEqual([38, 38, 38]);
  expect(heights(20)).toEqual([20, 20, 20]);
  const minor = powerLayout(
    [
      line(
        run.map((p) => ({ x: p.x / 10, y: 0 })),
        { sub: 'minor_line' },
      ),
    ],
    flat,
  );
  // Its ends have no support mapped: anchors; the bend between is a pole.
  expect(minor.supports.map((s) => [s.kind, s.heightM])).toEqual([['pole', 9]]);
  // On a slope rising east, a tower stands on the ground under its lowest (western) feet.
  const slope = (x: number) => x * 0.1;
  const [s] = powerLayout(
    [line(run, { voltageKv: 380 }), ...run.map((p) => tower(p))],
    slope,
  ).supports;
  expect(s!.z0).toBeCloseTo(-0.085 * 60 * 0.1, 6);
});

test('an angle tower heads along the bisector, and wires keep their side of each span', () => {
  // The line turns 30 degrees at the middle tower.
  const turn = (30 * Math.PI) / 180;
  const run = [
    { x: -300, y: 0 },
    { x: 0, y: 0 },
    { x: 300 * Math.cos(turn), y: 300 * Math.sin(turn) },
  ];
  const layout = powerLayout(
    [line(run, { voltageKv: 380, cables: 6, bundle: 4 }), ...run.map((p) => tower(p, 'donau'))],
    flat,
  );
  const middle = layout.supports.find((s) => s.pos.x === 0)!;
  expect(Math.atan2(middle.dir.y, middle.dir.x)).toBeCloseTo(turn / 2, 6);
  // Cables x bundle + earth per span.
  expect(layout.wires).toHaveLength(2 * (6 * 4 + 1));
  // A wire's side at its two ends: the same side of the span, at the same height.
  const side = (w: PowerWire) => {
    const dx = w.b[0] - w.a[0],
      dy = w.b[1] - w.a[1];
    const l = Math.hypot(dx, dy);
    const off = (p: [number, number, number], q: Vec2) =>
      ((p[0] - q.x) * -dy + (p[1] - q.y) * dx) / l;
    return [
      off(
        w.a,
        run.find((p) => Math.hypot(p.x - w.a[0], p.y - w.a[1]) < 30)!,
      ),
      w.a[2],
    ];
  };
  const phases = layout.wires.filter((w) => w.kind === 'phase');
  for (const w of phases) expect(w.a[2]).toBeCloseTo(w.b[2], 6);
  const sides = phases.map((w) => Math.sign(side(w)[0]!));
  expect(sides.filter((s) => s < 0)).toHaveLength(6);
  // Into and out of the middle tower, each slot's wires meet at one point.
  const ends = phases.flatMap((w) => [w.a, w.b]).filter((p) => Math.hypot(p[0], p[1]) < 30);
  const keys = new Set(ends.map((p) => p.map((v) => v.toFixed(3)).join()));
  expect(keys.size).toBe(6);
});

test('the catenary meets both ends and sags L^2/8a; the clearance guard lifts it', () => {
  const wire = {
    a: [0, 0, 40] as [number, number, number],
    b: [400, 0, 40] as [number, number, number],
    catenary: 1400,
  };
  expect(wireZ(wire, 0)).toBeCloseTo(40, 6);
  expect(wireZ(wire, 1)).toBeCloseTo(40, 6);
  const sag = 40 - wireZ(wire, 0.5);
  expect(Math.abs(sag - 400 ** 2 / (8 * 1400)) / sag).toBeLessThan(0.01);
  // Unequal ends: both met.
  const rising = { ...wire, b: [400, 0, 70] as [number, number, number] };
  expect(wireZ(rising, 1)).toBeCloseTo(70, 6);
  // A hump in the middle of the span: the guard flattens the wire until it clears 8 m.
  const hump = (x: number) => Math.max(0, 30 - Math.abs(x - 200) / 4);
  const a = clearCatenary(wire.a, wire.b, 1400, 8, hump);
  expect(a).toBeGreaterThan(1400);
  for (let i = 1; i < 16; i++)
    expect(wireZ({ ...wire, catenary: a }, i / 16) - hump((400 * i) / 16)).toBeGreaterThanOrEqual(
      8,
    );
  // Flat ground: unchanged.
  expect(clearCatenary(wire.a, wire.b, 1400, 8, flat)).toBe(1400);
});

test('two ways over one pair of supports are one set of conductors', () => {
  const run = [
    { x: 0, y: 0 },
    { x: 350, y: 0 },
  ];
  const layout = powerLayout(
    [
      line(run, { voltageKv: 380, cables: 6, bundle: 4 }),
      line([...run].reverse(), { voltageKv: 110, cables: 6, bundle: 2 }),
      ...run.map((p) => tower(p, 'donau;one-level')),
    ],
    flat,
  );
  expect(layout.spans).toBe(1);
  // 12 cables in quad bundles (the largest), one earth wire.
  expect(layout.wires.filter((w) => w.kind !== 'earth')).toHaveLength(12 * 4);
  expect(layout.wires.filter((w) => w.kind === 'earth')).toHaveLength(1);
});

test('an absurd conductor count from the map is clamped', () => {
  const run = [
    { x: 0, y: 0 },
    { x: 350, y: 0 },
  ];
  const layout = powerLayout(
    [
      line(run, { voltageKv: 380, cables: 4000, bundle: 4 }),
      line(run, { voltageKv: 380, cables: 4000 }),
      ...run.map((p) => tower(p)),
    ],
    flat,
  );
  expect(layout.supports.every((s) => s.slots.length <= 24)).toBe(true);
  expect(layout.wires.filter((w) => w.kind !== 'earth').length).toBeLessThanOrEqual(24 * 4);
});
