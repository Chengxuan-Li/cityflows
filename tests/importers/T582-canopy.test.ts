import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { classify, Class, type Cloud } from '../../src/importers/lidar/classify';
import { findCrowns, treeSettings } from '../../src/importers/lidar/trees';
import { applyLidar } from '../../src/importers/lidar/apply';
import { createRandom } from '../../src/geo/random';
import { pointInPolygon } from '../../src/geo/polyline';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile } from '../../src/network';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-582: crowns off roofs, eaves and poles, and crowns kept apart, on synthetic scenes.

const rectangle = (x: number, y: number, w: number, h = w): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
  { x, y },
];

interface Point {
  x: number;
  y: number;
  z: number;
  returns?: number;
  number?: number;
}
function cloudOf(points: Point[]): Cloud {
  const n = points.length;
  return {
    count: n,
    x: Float64Array.from(points, (p) => p.x),
    y: Float64Array.from(points, (p) => p.y),
    z: Float64Array.from(points, (p) => p.z),
    numberOfReturns: Uint8Array.from(points, (p) => p.returns ?? 1),
    returnNumber: Uint8Array.from(points, (p) => p.number ?? 1),
    survey: new Uint8Array(n).fill(Class.unresolved),
  };
}
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

type Surface = (p: Vec2) => number | undefined;
/** A gabled roof along x over the rectangle, eave and ridge above ground. */
const gable =
  (x0: number, y0: number, w: number, d: number, eave: number, ridge: number): Surface =>
  (p) =>
    p.x >= x0 && p.x <= x0 + w && p.y >= y0 && p.y <= y0 + d
      ? eave + (ridge - eave) * (1 - Math.abs(p.y - (y0 + d / 2)) / (d / 2))
      : undefined;
/** A tree crown: a half ellipsoid with its top `top` above ground. */
const crown =
  (centre: Vec2, radius: number, top: number): Surface =>
  (p) => {
    const r = Math.hypot(p.x - centre.x, p.y - centre.y) / radius;
    return r > 1
      ? undefined
      : top - radius * 0.8 * (1 - Math.sqrt(Math.max(0, 1 - r * r))) - radius * 0.8 * r * r;
  };

/** Sampled at about 4 points a square metre on flat ground at 100 m. Roofs give one return;
 * crowns give three (surface, inside, ground at times); `edge` surfaces give two returns, the
 * second on the ground (a pulse split on a gutter or the edge of a roof). */
function scene(
  size: number,
  parts: { roofs?: Surface[]; trees?: Surface[]; edges?: Surface[]; extra?: Point[] },
  seed = 582,
) {
  const random = createRandom(seed).next;
  const points: Point[] = [...(parts.extra ?? [])];
  for (let x = 0; x < size; x += 0.5)
    for (let y = 0; y < size; y += 0.5) {
      const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
      const tree = (parts.trees ?? []).map((t) => t(p)).find((z) => z !== undefined);
      const roof = (parts.roofs ?? []).map((t) => t(p)).find((z) => z !== undefined);
      const edge = (parts.edges ?? []).map((t) => t(p)).find((z) => z !== undefined);
      if (tree !== undefined && (roof === undefined || tree > roof)) {
        const top = 100 + tree + gauss(random, 0.2);
        points.push({ ...p, z: top, returns: 3, number: 1 });
        points.push({ ...p, z: top - 1 - random() * 3, returns: 3, number: 2 });
        if (random() < 0.4)
          points.push({ ...p, z: (roof ?? 0) + 100 + gauss(random, 0.03), returns: 3, number: 3 });
      } else if (roof !== undefined) points.push({ ...p, z: 100 + roof + gauss(random, 0.03) });
      else if (edge !== undefined) {
        points.push({ ...p, z: 100 + edge + gauss(random, 0.1), returns: 2, number: 1 });
        points.push({ ...p, z: 100 + gauss(random, 0.03), returns: 2, number: 2 });
      } else points.push({ ...p, z: 100 + gauss(random, 0.03) });
    }
  return cloudOf(points);
}

/** The crowns with today's rules and with TASK-580's (no eave, footprint or vote rules). */
function crownsOf(cloud: Cloud, footprints: Vec2[][]) {
  const masks = { footprints, bridges: [], water: [], power: [] };
  const { classes, terrain } = classify(cloud, masks);
  const inside = (p: Vec2) => (footprints.some((f) => pointInPolygon(p, f)) ? 0 : Infinity);
  const distance = (p: Vec2) => {
    if (inside(p) === 0) return 0;
    let best = Infinity;
    for (const ring of footprints)
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]!,
          b = ring[i]!;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)),
        );
        best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
      }
    return best <= 3 ? best : Infinity;
  };
  const before = { ...treeSettings, eaveBelowM: 0, eaveAboveM: 0, peakRadiusPerM: 0.23 };
  return {
    now: findCrowns(cloud, classes, terrain, () => true, treeSettings, distance),
    before: findCrowns(cloud, classes, terrain, () => true, before),
  };
}

describe('T582 crowns off roofs, eaves and poles', () => {
  test('a split pulse along the eave gives no crown; the tree beside the house still does', () => {
    const house = rectangle(10, 10, 14, 10);
    // A band a metre wide outside the outline at the eave's height, two returns a pulse.
    const eave: Surface = (p) => {
      const inX = p.x >= 9 && p.x <= 25,
        inY = p.y >= 9 && p.y <= 21;
      const outside = p.x < 10 || p.x > 24 || p.y < 10 || p.y > 20;
      return inX && inY && outside ? 6 : undefined;
    };
    const cloud = scene(50, {
      roofs: [gable(10, 10, 14, 10, 6, 11)],
      edges: [eave],
      trees: [crown({ x: 36, y: 15 }, 4, 13)],
    });
    const { now, before } = crownsOf(cloud, [house]);
    const nearHouse = (c: { pos: Vec2 }) => c.pos.x < 27 && c.pos.y > 7 && c.pos.y < 23;
    // TASK-580's finder took the band for crowns; today none stands on it.
    expect(before.filter(nearHouse).length).toBeGreaterThan(0);
    expect(now.filter(nearHouse)).toHaveLength(0);
    expect(now.filter((c) => Math.hypot(c.pos.x - 36, c.pos.y - 15) < 1.5)).toHaveLength(1);
  });

  test('a roof the classes missed gives no crown; a tall tree over a house still does', () => {
    // A house whose roof returns split (two returns, a few metres apart, as under thin branches)
    // so the classes call it vegetation, and beside it a house with a 16 m tree over it.
    const missed: Surface = (p) =>
      p.x >= 6 && p.x <= 18 && p.y >= 6 && p.y <= 16 ? 9 + (0.3 * (p.x - 6)) / 12 : undefined;
    const cloud = scene(60, {
      edges: [missed],
      roofs: [gable(32, 6, 14, 10, 5, 8)],
      trees: [crown({ x: 39, y: 11 }, 5, 16)],
    });
    const { now, before } = crownsOf(cloud, [rectangle(6, 6, 12, 10), rectangle(32, 6, 14, 10)]);
    expect(before.filter((c) => c.pos.x < 22).length).toBeGreaterThan(0);
    expect(now.filter((c) => c.pos.x < 22)).toHaveLength(0);
    const over = now.filter((c) => Math.hypot(c.pos.x - 39, c.pos.y - 11) < 2);
    expect(over).toHaveLength(1);
    expect(Math.abs(over[0]!.heightM - 16)).toBeLessThan(1);
  });

  test('a pole gives no crown', () => {
    const random = createRandom(5820).next;
    const pole: Point[] = [];
    for (let k = 0; k < 120; k++)
      pole.push({
        x: 25 + gauss(random, 0.08),
        y: 25 + gauss(random, 0.08),
        z: 100 + random() * 9,
        returns: 2,
        number: 1,
      });
    const cloud = scene(50, { extra: pole });
    expect(crownsOf(cloud, []).now).toHaveLength(0);
  });

  test('one tree gives one crown', () => {
    const cloud = scene(40, { trees: [crown({ x: 20, y: 20 }, 5.5, 15)] });
    const { now } = crownsOf(cloud, []);
    expect(now).toHaveLength(1);
    expect(Math.hypot(now[0]!.pos.x - 20, now[0]!.pos.y - 20)).toBeLessThan(1.5);
  });

  test('two trees 8 m apart give two crowns', () => {
    const cloud = scene(50, {
      trees: [crown({ x: 21, y: 25 }, 4.2, 12), crown({ x: 29, y: 25 }, 4.2, 11)],
    });
    const { now } = crownsOf(cloud, []);
    expect(now).toHaveLength(2);
    const [a, b] = now.toSorted((p, q) => p.pos.x - q.pos.x);
    expect(Math.hypot(a!.pos.x - 21, a!.pos.y - 25)).toBeLessThan(1.5);
    expect(Math.hypot(b!.pos.x - 29, b!.pos.y - 25)).toBeLessThan(1.5);
  });

  test('crowns change nothing the network compiles', () => {
    const hash = (value: unknown) =>
      createHash('sha256')
        .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
        .digest('hex');
    const city = applyLidar(
      grid5x5(),
      'lidar',
      { name: 'Synthetic LiDAR', licence: 'Public domain', attribution: 'Synthetic', date: '2020' },
      {
        buildings: new Map(),
        keepHeight: new Set(),
        crowns: [{ pos: { x: 50, y: 50 }, heightM: 12, crownM: 7, points: 80, cells: 30 }],
        areas: [rectangle(0, 0, 100)],
      },
    );
    expect(hash(compile(city))).toBe(hash(compile(grid5x5())));
  });
});
