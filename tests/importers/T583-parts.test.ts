import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { Class, type Cloud, type Grid } from '../../src/importers/lidar/classify';
import { fitBuilding, type BuildingFit } from '../../src/importers/lidar/roofs';
import { applyLidar } from '../../src/importers/lidar/apply';
import { buildingPieces, buildRoof } from '../../src/render3d/roofs';
import { createRandom } from '../../src/geo/random';
import { pointInPolygon } from '../../src/geo/polyline';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { openProject } from '../../src/project/open';
import { citySchema, scenarioSchema } from '../../src/schema';
import type { ContextAreaFeature } from '../../src/schema';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-583: buildings split into parts where the roof changes, on synthetic scenes.

const flat: Grid = {
  x0: -100,
  y0: -100,
  cellM: 2,
  cols: 200,
  rows: 200,
  z: new Float64Array(200 * 200),
};
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** A building's roof points every 0.5 m with 5 cm noise, `z` giving the roof over the ground. */
function building(outline: Vec2[], z: (p: Vec2) => number) {
  const random = createRandom(583).next;
  const xs = outline.map((p) => p.x),
    ys = outline.map((p) => p.y);
  const pts: { x: number; y: number; z: number }[] = [];
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.5)
    for (let y = Math.min(...ys); y < Math.max(...ys); y += 0.5) {
      const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
      if (pointInPolygon(p, outline)) pts.push({ ...p, z: z(p) + gauss(random, 0.05) });
    }
  const n = pts.length;
  const cloud: Cloud = {
    count: n,
    x: Float64Array.from(pts, (p) => p.x),
    y: Float64Array.from(pts, (p) => p.y),
    z: Float64Array.from(pts, (p) => p.z),
    numberOfReturns: new Uint8Array(n).fill(1),
    returnNumber: new Uint8Array(n).fill(1),
    survey: new Uint8Array(n).fill(Class.unresolved),
  };
  const feature: ContextAreaFeature = {
    kind: 'area',
    class: 'building',
    sub: 'house',
    rings: [outline],
  };
  const fit = fitBuilding(
    feature,
    cloud,
    new Uint8Array(n).fill(Class.building),
    flat,
    pts.map((_, i) => i),
    { x: 0, y: 0 },
  );
  return { feature, fit };
}

/** A gable's height: eave at the sides, ridge along the middle of [lo, hi] in one coordinate. */
const gable = (lo: number, hi: number, eave: number, ridge: number) => (c: number) =>
  eave + (ridge - eave) * (1 - Math.abs(c - (lo + hi) / 2) / ((hi - lo) / 2));
const centre = (ring: Vec2[]) => {
  const open = ring.slice(0, -1);
  return {
    x: open.reduce((s, p) => s + p.x, 0) / open.length,
    y: open.reduce((s, p) => s + p.y, 0) / open.length,
  };
};
const area = (ring: Vec2[]) => {
  let a = 0;
  for (let i = 1; i < ring.length; i++)
    a += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return Math.abs(a / 2);
};

// An L: a main body 20 by 8 m with its ridge along x, and a wing 8 by 10 m north of its west end
// with its ridge along y, eaves at 6 m, ridges at 9 m.
const lShape: Vec2[] = [
  { x: 0, y: 0 },
  { x: 20, y: 0 },
  { x: 20, y: 8 },
  { x: 8, y: 8 },
  { x: 8, y: 18 },
  { x: 0, y: 18 },
  { x: 0, y: 0 },
];
const mainRoof = gable(0, 8, 6, 9),
  wingRoof = gable(0, 8, 6, 9);
const lHouse = () => building(lShape, (p) => (p.y < 8 ? mainRoof(p.y) : wingRoof(p.x)));

// A block 30 by 12 m: two storeys (6 m) west of x = 12, five (15 m) east of it, both flat.
const block: Vec2[] = [
  { x: 0, y: 0 },
  { x: 30, y: 0 },
  { x: 30, y: 12 },
  { x: 0, y: 12 },
  { x: 0, y: 0 },
];
const steppedBlock = () => building(block, (p) => (p.x < 12 ? 6 : 15));

describe('T583 parts', () => {
  test('an L-shaped house splits into two gabled parts, each ridge along its wing', () => {
    const { fit } = lHouse();
    expect(fit.parts).toHaveLength(2);
    const [main, wing] = fit.parts!.toSorted(
      (a, b) => centre(a.rings[0]!).y - centre(b.rings[0]!).y,
    );
    for (const part of [main!, wing!]) {
      expect(part.fit.shape).toBe('gabled');
      // Each part's longer side runs along its ridge.
      expect(part.fit.orientation).toBe('along');
      expect(Math.abs(part.fit.topM - 9)).toBeLessThan(0.2);
      expect(Math.abs(part.fit.eaveM - 6)).toBeLessThan(0.2);
    }
    expect(Math.abs(area(main!.rings[0]!) - 160)).toBeLessThan(2);
    expect(Math.abs(area(wing!.rings[0]!) - 80)).toBeLessThan(2);
  });

  test('a two- and five-storey flat block splits into two parts at their heights', () => {
    const { fit } = steppedBlock();
    expect(fit.parts).toHaveLength(2);
    const [low, high] = fit.parts!.toSorted((a, b) => a.fit.topM - b.fit.topM);
    expect(low!.fit.shape).toBe('flat');
    expect(high!.fit.shape).toBe('flat');
    expect(Math.abs(low!.fit.topM - 6)).toBeLessThan(0.15);
    expect(Math.abs(high!.fit.topM - 15)).toBeLessThan(0.15);
    expect(Math.abs(area(low!.rings[0]!) - 144)).toBeLessThan(2);
    expect(Math.abs(area(high!.rings[0]!) - 216)).toBeLessThan(2);
  });

  test('a plain gabled house is not split', () => {
    const outline = block.map((p) => ({ x: (p.x * 12) / 30, y: (p.y * 8) / 12 }));
    const { fit } = building(outline, (p) => gable(0, 8, 5, 8)(p.y));
    expect(fit.parts).toBeUndefined();
    expect(fit.fit?.shape).toBe('gabled');
    expect(fit.fit?.orientation).toBe('along');
  });
});

describe('T583 parts in the city', () => {
  const survey = {
    name: 'Synthetic LiDAR',
    licence: 'Public domain',
    attribution: 'Synthetic survey',
    date: '2020-05-13',
  };
  function city() {
    const base = grid5x5();
    const l = lHouse(),
      b = steppedBlock();
    const shifted = (f: ContextAreaFeature, fit: BuildingFit, dx: number) => ({
      feature: { ...f, rings: f.rings.map((r) => r.map((p) => ({ x: p.x + dx, y: p.y + 500 }))) },
      fit: {
        ...fit,
        parts: fit.parts?.map((p) => ({
          ...p,
          rings: p.rings.map((r) => r.map((q) => ({ x: q.x + dx, y: q.y + 500 }))),
        })),
      },
    });
    const one = shifted(l.feature, l.fit, 500),
      two = shifted(b.feature, b.fit, 560);
    base.context = { features: [one.feature, two.feature] };
    return applyLidar(base, 'lidar', survey, {
      buildings: new Map([
        [0, one.fit],
        [1, two.fit],
      ]),
      keepHeight: new Set(),
      crowns: [],
      areas: [],
    });
  }

  test('the parts are written with their sources; the outline keeps the tallest part', () => {
    const [l, b] = city().context!.features as ContextAreaFeature[];
    expect(l!.parts).toHaveLength(2);
    expect(b!.parts).toHaveLength(2);
    expect(b!.heightM).toBe(15);
    for (const part of [...l!.parts!, ...b!.parts!]) {
      expect(part.sources?.rings?.source).toBe('lidar');
      expect(part.sources?.heightM?.source).toBe('lidar');
      expect(part.sources?.roof?.source).toBe('lidar');
    }
  });

  test('buildRoof draws every part without a fallback', () => {
    for (const feature of city().context!.features as ContextAreaFeature[]) {
      const pieces = buildingPieces(feature);
      expect(pieces.length).toBeGreaterThanOrEqual(2);
      for (const piece of pieces) {
        const roof = buildRoof(piece);
        expect(roof.fallbackReason).toBeUndefined();
        expect(roof.shape).toBe(piece.roof?.shape ?? 'flat');
      }
    }
  });

  test.each([saveProject, saveProjectJson])('parts survive save and open (%#)', async (save) => {
    const c = city();
    expect(citySchema.safeParse(c).success).toBe(true);
    const project = { city: c, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
    expect(await openProject(await save(project))).toEqual({ ok: true, project });
  });

  test('parts change nothing the network compiles', () => {
    const hash = (value: unknown) =>
      createHash('sha256')
        .update(JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? [...v] : v)))
        .digest('hex');
    const withParts = city();
    const without = city();
    for (const f of without.context!.features) delete (f as ContextAreaFeature).parts;
    expect(hash(compile(withParts))).toBe(hash(compile(without)));
  });
});
