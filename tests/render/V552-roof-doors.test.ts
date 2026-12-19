import { describe, expect, it } from 'vitest';
import { InstancedMesh, Matrix4, Vector3 } from 'three';
import { buildContext } from '../../src/render3d/context';
import {
  garageBayM,
  garageDoorPlan,
  garageDoors,
  type GarageDoor,
} from '../../src/render3d/garage-doors';
import { penthouseRoofFinish, roofFinish, type RoofRegion } from '../../src/render3d/roof-finish';
import { looks } from '../../src/render3d/style-looks';

// TASK-552: two follow-ups to TASK-546 in the Model city: the penthouse's roof reads mid or dark
// in sunshine, and garages have doors on the wall a car drives in by.

type P = { x: number; y: number };
const rect = (x: number, y: number, w: number, d: number): P[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
];
const turn = (ring: P[], angle: number) =>
  ring.map((p) => ({
    x: p.x * Math.cos(angle) - p.y * Math.sin(angle),
    y: p.x * Math.sin(angle) + p.y * Math.cos(angle),
  }));
const seeds = (n: number) => Array.from({ length: n }, (_, i) => i * 7.31 + 0.5);
const regions: RoofRegion[] = ['tile', 'slate', 'shingle', 'neutral'];
const lum = (c: number) => 0.2126 * (c >> 16) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255);
/** A road along y = `y` (east-west), as the access. */
const roadAt = (y: number) => (p: P) => Math.abs(p.y - y);
/** Where a door's centre stands, and the way its wall faces. */
const doorAt = (d: GarageDoor) => {
  const l = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y);
  const along = { x: (d.b.x - d.a.x) / l, y: (d.b.y - d.a.y) / l };
  return {
    x: d.a.x + along.x * d.u,
    y: d.a.y + along.y * d.u,
    out: { x: along.y, y: -along.x },
    length: l,
  };
};

describe('TASK-552: the penthouse roof reads mid or dark', () => {
  it('draws every bare penthouse roof in a cool mid or dark grey, never near black', () => {
    for (const region of regions)
      for (const seed of seeds(400)) {
        const top = penthouseRoofFinish(region, seed, 300);
        if (top.finish === 'green') continue;
        const c = top.colour;
        // Mid or dark as named; the sun on a flat roof and the warm grade lift it. TASK-555: dark
        // grey to near black (V555), so the floor is lower than TASK-552's 0x40.
        expect(lum(c)).toBeLessThan(0x66);
        expect(lum(c)).toBeGreaterThan(0x24);
        // Not warm: the grade warms greys, so a warm grey drew tan (TASK-552's cause).
        expect(c & 255).toBeGreaterThanOrEqual(c >> 16);
      }
  });

  it('keeps it clearly darker than the bare flat roofs round it', () => {
    const ring = rect(0, 0, 30, 16);
    const plain = seeds(300).map((seed) =>
      roofFinish({ roof: undefined, rings: [ring] }, 'flat', 'tile', seed, 'modern'),
    );
    const pale = plain.filter((f) => f.finish === 'gravel' || f.finish === 'membrane');
    const lightest = Math.max(
      ...seeds(300)
        .map((seed) => penthouseRoofFinish('tile', seed, 300))
        .filter((f) => f.finish !== 'green')
        .map((f) => lum(f.colour)),
    );
    expect(pale.length).toBeGreaterThan(50);
    expect(pale.every((f) => lum(f.colour) > lightest + 0x30)).toBe(true);
  });
});

describe('TASK-552: garage doors', () => {
  it('puts a single garage’s door on its short wall toward the road, 2.5 m wide', () => {
    for (const [roadY, side] of [
      [20, 1],
      [-14, -1],
    ] as const) {
      const doors = garageDoorPlan(rect(0, 0, 3, 6), 'garage', 2.8, 'tile', 11, roadAt(roadY));
      expect(doors).toHaveLength(1);
      const d = doorAt(doors[0]!);
      expect(d.length).toBeCloseTo(3);
      expect(d.out.y).toBeCloseTo(side);
      expect(doors[0]!.widthM).toBeCloseTo(2.5);
      expect(doors[0]!.heightM).toBeGreaterThanOrEqual(2);
      expect(doors[0]!.heightM).toBeLessThanOrEqual(2.25);
    }
  });

  it('turns with the footprint and keeps the door on a short wall whatever the angle', () => {
    for (const angle of [0.3, 1.1, 2.0, 4.0]) {
      const ring = turn(rect(-1.5, -3, 3, 6), angle);
      const doors = garageDoorPlan(ring, 'garage', 3, 'tile', 5);
      expect(doors).toHaveLength(1);
      expect(doorAt(doors[0]!).length).toBeCloseTo(3);
    }
  });

  it('gives a double garage one sectional door 5 m wide, or an up-and-over door per bay', () => {
    const kinds = new Set<string>();
    for (const seed of seeds(200)) {
      const doors = garageDoorPlan(rect(0, 0, 6, 6), 'garage', 2.8, 'tile', seed, roadAt(15));
      kinds.add(doors[0]!.kind);
      if (doors[0]!.kind === 'sectional') {
        expect(doors).toHaveLength(1);
        expect(doors[0]!.widthM).toBeGreaterThanOrEqual(4.8);
        expect(doors[0]!.widthM).toBeLessThanOrEqual(5);
      } else {
        expect(doors).toHaveLength(2);
        expect(doors.every((d) => d.widthM === 2.5)).toBe(true);
      }
      expect(doors.every((d) => doorAt(d).out.y > 0.99)).toBe(true);
    }
    expect([...kinds].sort()).toEqual(['sectional', 'upAndOver']);
  });

  it('gives a row of garages one door per bay along its long wall toward the access', () => {
    const doors = garageDoorPlan(rect(0, 0, 18, 6), 'garages', 2.6, 'slate', 3, roadAt(-10));
    expect(doors).toHaveLength(Math.floor((18 - 0.2) / garageBayM));
    for (const d of doors) {
      expect(doorAt(d).out.y).toBeCloseTo(-1);
      expect(d.widthM).toBeLessThanOrEqual(2.5);
    }
    // Back to back: two garages deep, doors on both long walls.
    const both = garageDoorPlan(rect(0, 0, 18, 12), 'garages', 2.6, 'slate', 3, roadAt(-10));
    expect(both.filter((d) => doorAt(d).out.y < -0.99)).toHaveLength(6);
    expect(both.filter((d) => doorAt(d).out.y > 0.99)).toHaveLength(6);
  });

  it('keeps every door inside its wall, clear of the corners and of the next door', () => {
    const cases: [P[], string, number][] = [
      [rect(0, 0, 3, 6), 'garage', 3],
      [rect(0, 0, 6, 6), 'garage', 3],
      [rect(0, 0, 9, 6), 'garage', 3],
      [rect(0, 0, 20.5, 5.5), 'garages', 2.5],
      [turn(rect(0, 0, 14, 11), 0.7), 'garages', 2.5],
    ];
    for (const [ring, sub, wallM] of cases)
      for (const seed of seeds(40)) {
        const doors = garageDoorPlan(ring, sub, wallM, 'tile', seed);
        expect(doors.length).toBeGreaterThan(0);
        for (const d of doors) {
          const { length } = doorAt(d);
          expect(d.u - d.widthM / 2).toBeGreaterThanOrEqual(0.2);
          expect(d.u + d.widthM / 2).toBeLessThanOrEqual(length - 0.2);
          expect(d.heightM + 0.4).toBeLessThanOrEqual(wallM + 1e-9);
        }
        const byWall = new Map<string, GarageDoor[]>();
        for (const d of doors) {
          const key = `${d.a.x},${d.a.y}`;
          byWall.set(key, [...(byWall.get(key) ?? []), d]);
        }
        for (const list of byWall.values()) {
          list.sort((p, q) => p.u - q.u);
          for (let i = 1; i < list.length; i++)
            expect(list[i]!.u - list[i]!.widthM / 2).toBeGreaterThanOrEqual(
              list[i - 1]!.u + list[i - 1]!.widthM / 2 + 0.3,
            );
        }
      }
  });

  it('draws none on garages too small or too low for a door, nor on sheds', () => {
    // Too shallow for a car, too narrow for a door, too low for one, not a garage.
    expect(garageDoorPlan(rect(0, 0, 3.8, 3.5), 'garage', 2.8, 'tile', 1)).toEqual([]);
    expect(garageDoorPlan(rect(0, 0, 2.4, 6), 'garage', 2.8, 'tile', 1)).toEqual([]);
    expect(garageDoorPlan(rect(0, 0, 3, 6), 'garage', 2.2, 'tile', 1)).toEqual([]);
    expect(garageDoorPlan(rect(0, 0, 3, 6), 'shed', 2.8, 'tile', 1)).toEqual([]);
  });

  it('never opens a door into a building that stands against the wall', () => {
    // A garage built against a house on its road side: the door goes to the other short wall.
    const house = rect(-4, 6, 12, 9);
    const inHouse = (p: P) => p.x > -4 && p.x < 8 && p.y > 6 && p.y < 15;
    const doors = garageDoorPlan(rect(0, 0, 3, 6), 'garage', 2.8, 'tile', 2, roadAt(30), inHouse);
    expect(house).toHaveLength(4);
    expect(doors).toHaveLength(1);
    expect(doorAt(doors[0]!).out.y).toBeCloseTo(-1);
  });

  it('is the same garage, the same doors', () => {
    const a = garageDoorPlan(rect(5, 5, 6, 6), 'garage', 3, 'neutral', 9, roadAt(30));
    const b = garageDoorPlan(rect(5, 5, 6, 6), 'garage', 3, 'neutral', 9, roadAt(30));
    expect(a).toEqual(b);
  });

  it('builds the Model city’s doors on the garages near the camera, facing the road', () => {
    const features = [
      { kind: 'area', class: 'building', sub: 'garage', rings: [rect(0, 0, 3, 6)], heightM: 2.7 },
      {
        kind: 'area',
        class: 'building',
        sub: 'garages',
        rings: [rect(20, 0, 15, 6)],
        heightM: 2.6,
      },
      { kind: 'area', class: 'building', sub: 'house', rings: [rect(40, 0, 10, 9)], levels: 2 },
    ] as never[];
    const context = buildContext(features, undefined, false, undefined, undefined, false, 'tile');
    const road = [
      { x: -50, y: 12 },
      { x: 100, y: 12 },
    ];
    const doors = garageDoors(context.roofs, [road], { x: 0, y: 0 }, 400, 'tile');
    expect(doors.count).toBe(1 + Math.floor((15 - 0.2) / garageBayM));
    const leaves = doors.group.children.filter(
      (m): m is InstancedMesh => m instanceof InstancedMesh && m.count > 0,
    );
    // The reveals, and the leaves of one kind or both.
    const placed: Vector3[] = [];
    for (const mesh of leaves)
      for (let i = 0; i < mesh.count; i++) {
        const m = new Matrix4();
        mesh.getMatrixAt(i, m);
        placed.push(new Vector3().setFromMatrixPosition(m));
      }
    expect(placed).toHaveLength(2 * doors.count);
    // Every door on the garages' south walls (y = 6, the road's side), a few cm proud of them.
    for (const p of placed) {
      expect(p.z).toBeGreaterThan(6);
      expect(p.z).toBeLessThan(6.05);
    }
    // Far from the camera, none.
    expect(garageDoors(context.roofs, [road], { x: 2000, y: 0 }, 400, 'tile').count).toBe(0);
    doors.dispose();
  });

  it('is the Model city’s and its white model’s alone: no other style builds the extras the doors come with', () => {
    // The white model (Standard with All white) draws the model city's geometry in white
    // (owner, 2026-12-19).
    const styles = Object.entries(looks)
      .filter(([, look]) => look.extras?.guessedRoofs)
      .map(([style]) => style);
    expect(styles.sort()).toEqual(['model', 'white']);
  });
});
