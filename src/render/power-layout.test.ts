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
  yardLayout,
  yardCap,
  yardsCap,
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

test('a line cut by the import fades toward the cut; one ending in a yard does not', () => {
  const run = [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 500, y: 0 },
  ];
  const cut = powerLayout([line(run, { voltageKv: 110 }), tower(run[0]!), tower(run[1]!)], flat);
  const loose = cut.wires.filter((w) => w.fade);
  expect(loose.length).toBeGreaterThan(0);
  // Drawn from the tower toward the cut.
  expect(loose.every((w) => w.b[0] === 500 && w.a[0] === 300)).toBe(true);
  const yard: ContextFeature = {
    kind: 'area',
    class: 'landuse',
    sub: 'substation',
    voltageKv: 110,
    rings: [
      [
        { x: 450, y: -50 },
        { x: 550, y: -50 },
        { x: 550, y: 50 },
        { x: 450, y: 50 },
        { x: 450, y: -50 },
      ],
    ],
  };
  const ending = powerLayout(
    [...[line(run, { voltageKv: 110 }), tower(run[0]!), tower(run[1]!)], yard],
    flat,
  );
  expect(ending.wires.some((w) => w.fade)).toBe(false);
});

test('a yard: a fence round it, bays of posts and gantries, transformers; a small one a kiosk', () => {
  const square = (x0: number, y0: number, w: number, h: number) => [
    { x: x0, y: y0 },
    { x: x0 + w, y: y0 },
    { x: x0 + w, y: y0 + h },
    { x: x0, y: y0 + h },
    { x: x0, y: y0 },
  ];
  const yard = (rings: Vec2[], voltageKv: number): ContextFeature => ({
    kind: 'area',
    class: 'landuse',
    sub: 'substation',
    voltageKv,
    rings: [rings],
  });
  const count = (features: ContextFeature[]) => {
    const parts: Record<string, number> = {};
    for (const b of yardLayout(features, flat)) parts[b.part] = (parts[b.part] ?? 0) + 1;
    return parts;
  };
  // 380 kV, 200 x 120 m: inset 8 m, 22 m bays (4 across) and 45 m rows (4 along).
  const big = count([yard(square(0, 0, 200, 120), 380)]);
  // The fence in pieces of about 20 m: 10 + 6 + 10 + 6.
  expect(big.mesh).toBe(32);
  expect(big.plinth).toBe(3 * (4 * 4 - 1));
  // No mapped transformer: one in every third bay of the last row.
  expect(big.transformer).toBe(1);
  // A building in the yard keeps the bays under it clear; mapped transformers replace the made-up.
  const building: ContextFeature = {
    kind: 'area',
    class: 'building',
    rings: [square(10, 10, 80, 100)],
  };
  const mapped: ContextFeature = {
    kind: 'point',
    class: 'power_transformer',
    pos: { x: 150, y: 60 },
  };
  const busy = count([yard(square(0, 0, 200, 120), 380), building, mapped]);
  expect(busy.plinth).toBeLessThan(big.plinth!);
  expect(busy.transformer).toBe(1);
  // Under 110 kV: one transformer; under 60 m², a kiosk.
  expect(count([yard(square(0, 0, 30, 20), 20)]).transformer).toBe(1);
  expect(count([yard(square(0, 0, 6, 6), 20)])).toEqual({ kiosk: 1 });
  // However large, a yard stays under the cap; a broken outline over 1 km is left out; all the
  // yards of a place stay under theirs.
  expect(yardLayout([yard(square(0, 0, 990, 990), 110)], flat).length).toBeLessThanOrEqual(yardCap);
  expect(yardLayout([yard(square(0, 0, 3000, 3000), 110)], flat)).toEqual([]);
  const many = Array.from({ length: 20 }, (_, i) => yard(square(i * 1000, 0, 990, 990), 110));
  expect(yardLayout(many, flat).length).toBeLessThanOrEqual(yardsCap);
});

test('an asymmetric design: each wire hangs from a slot where it is on its own tower', () => {
  // A 20 kV delta line of four towers: the end towers face the line, so one faces against it.
  const run = [0, 150, 300, 450].map((x) => ({ x, y: 0 }));
  const { supports, wires } = powerLayout(
    [line(run, { voltageKv: 20, cables: 3 }), ...run.map((p) => tower(p, 'delta'))],
    flat,
  );
  expect(supports.some((s) => s.dir.x < 0)).toBe(true);
  expect(supports.some((s) => s.dir.x > 0)).toBe(true);
  // The delta's slots are not mirror images: one is alone on its side.
  const lateral = supports[0]!.slots.map((s) => Math.sign(Math.round(s.lateral * 100)));
  expect(lateral.filter((l) => l > 0).length).not.toBe(lateral.filter((l) => l < 0).length);
  const slotsAt = (end: readonly number[]) => {
    const s = supports.find((t) => Math.abs(t.pos.x - end[0]!) < 20)!;
    return s.slots.map((slot) => [
      s.pos.x - s.dir.y * slot.lateral,
      s.pos.y + s.dir.x * slot.lateral,
      s.z0 + slot.z,
    ]);
  };
  const near = (p: readonly number[], q: readonly number[]) =>
    p.every((v, i) => Math.abs(v - q[i]!) < 1e-6);
  const phases = wires.filter((w) => w.kind === 'phase');
  expect(phases).toHaveLength(3 * 3);
  for (const w of phases)
    for (const end of [w.a, w.b]) expect(slotsAt(end).some((p) => near(p, end))).toBe(true);
  // Across each span the wires keep their order: none cross.
  for (let i = 0; i < 3; i++) {
    const span = phases.filter((w) => Math.min(w.a[0], w.b[0]) === run[i]!.x);
    const order = (pick: (w: PowerWire) => readonly number[]) =>
      [...span].sort((u, v) => pick(u)[1]! - pick(v)[1]! || pick(u)[2]! - pick(v)[2]!);
    const left = (w: PowerWire) => (w.a[0] < w.b[0] ? w.a : w.b),
      rightEnd = (w: PowerWire) => (w.a[0] < w.b[0] ? w.b : w.a);
    expect(order(left).map((w) => order(rightEnd).indexOf(w))).toEqual([0, 1, 2]);
  }
});
