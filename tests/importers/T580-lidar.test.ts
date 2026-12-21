import { describe, expect, test } from 'vitest';
import { classify, Class, type Cloud, type Grid } from '../../src/importers/lidar/classify';
import { candidates, fitBuilding, surfaceAt } from '../../src/importers/lidar/roofs';
import { findCrowns } from '../../src/importers/lidar/trees';
import { applyLidar } from '../../src/importers/lidar/apply';
import { createRandom } from '../../src/geo/random';
import { pointInPolygon } from '../../src/geo/polyline';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { compile } from '../../src/network';
import { placeTrees } from '../../src/render/vegetation';
import { mappedRoofShape, buildingVerdict } from '../../src/render3d/facade-style';
import { guessRoof } from '../../src/render3d/guessed-roofs';
import { saveProject, saveProjectJson } from '../../src/project/save';
import { openProject } from '../../src/project/open';
import { citySchema, scenarioSchema } from '../../src/schema';
import type { City, ContextAreaFeature, RoofShape } from '../../src/schema';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-580: the LiDAR import on synthetic scenes.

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
    // The survey left everything unclassified: the classes are all ours.
    survey: new Uint8Array(n).fill(Class.unresolved),
  };
}
const flat = (z = 0): Grid => ({
  x0: -100,
  y0: -100,
  cellM: 2,
  cols: 200,
  rows: 200,
  z: new Float64Array(200 * 200).fill(z),
});
const gauss = (random: () => number, sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** A gabled roof along x over [x0, x0 + w] × [y0, y0 + d], eave and ridge above ground. */
const gable = (x0: number, y0: number, w: number, d: number, eave: number, ridge: number) => ({
  outline: rectangle(x0, y0, w, d),
  inside: (p: Vec2) => p.x >= x0 && p.x <= x0 + w && p.y >= y0 && p.y <= y0 + d,
  z: (p: Vec2) => eave + (ridge - eave) * (1 - Math.abs(p.y - (y0 + d / 2)) / (d / 2)),
});
/** A tree crown: a half ellipsoid with its top `top` above ground, multiple returns inside. */
const crown = (centre: Vec2, radius: number, top: number) => ({
  inside: (p: Vec2) => Math.hypot(p.x - centre.x, p.y - centre.y) <= radius,
  z: (p: Vec2) => {
    const r = Math.hypot(p.x - centre.x, p.y - centre.y) / radius;
    return top - radius * 0.8 * (1 - Math.sqrt(Math.max(0, 1 - r * r))) - radius * 0.8 * r * r;
  },
});

/** A scene sampled at about 4 points a square metre, ground sloping gently east. */
function scene(
  size: number,
  objects: { inside: (p: Vec2) => boolean; z: (p: Vec2) => number; tree?: boolean }[],
  seed = 580,
) {
  const random = createRandom(seed).next;
  const ground = (p: Vec2) => 100 + 0.02 * p.x;
  const points: Point[] = [];
  for (let x = 0; x < size; x += 0.5)
    for (let y = 0; y < size; y += 0.5) {
      const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
      const hit = objects.find((o) => o.inside(p));
      if (!hit) points.push({ ...p, z: ground(p) + gauss(random, 0.03) });
      else if (!hit.tree) points.push({ ...p, z: ground(p) + hit.z(p) + gauss(random, 0.03) });
      else {
        // A crown: a first return at its surface, one inside it, and the ground at times.
        const top = ground(p) + hit.z(p) + gauss(random, 0.2);
        points.push({ ...p, z: top, returns: 3, number: 1 });
        points.push({ ...p, z: top - 1 - random() * 3, returns: 3, number: 2 });
        if (random() < 0.4)
          points.push({ ...p, z: ground(p) + gauss(random, 0.03), returns: 3, number: 3 });
      }
    }
  return { cloud: cloudOf(points), ground };
}

describe('T580 classification', () => {
  test('a gabled house, a tree, ground and a bridge deck under an OSM bridge', () => {
    const house = gable(30, 30, 16, 10, 6, 10);
    const tree = crown({ x: 75, y: 35 }, 4, 12);
    // A deck 7 m over the ground, 10 m wide, crossing the scene from west to east.
    const deck = {
      inside: (p: Vec2) => Math.abs(p.y - 90) <= 5,
      z: () => 7,
    };
    const { cloud } = scene(120, [house, { ...tree, tree: true }, deck]);
    const { classes, terrain, surveyGround } = classify(cloud, {
      footprints: [house.outline],
      bridges: [
        {
          line: [
            { x: -10, y: 90 },
            { x: 130, y: 90 },
          ],
          widthM: 12,
        },
      ],
      water: [],
      power: [],
    });
    expect(surveyGround).toBe(false);
    const share = (test: (p: Vec2) => boolean, cls: number[]) => {
      let n = 0,
        hit = 0;
      for (let i = 0; i < cloud.count; i++) {
        if (!test({ x: cloud.x[i]!, y: cloud.y[i]! })) continue;
        n++;
        if (cls.includes(classes[i]!)) hit++;
      }
      return hit / n;
    };
    const inset = (o: { inside: (p: Vec2) => boolean }, m: number) => (p: Vec2) =>
      [
        [m, 0],
        [-m, 0],
        [0, m],
        [0, -m],
      ].every(([dx, dy]) => o.inside({ x: p.x + dx!, y: p.y + dy! }));
    // The roof, inside its eaves, is building.
    expect(share(inset(house, 1), [Class.building])).toBeGreaterThan(0.95);
    // The open ground, away from the objects, is ground.
    const open = (p: Vec2) =>
      p.y > 10 && p.y < 75 && !inset(house, -4)(p) && Math.hypot(p.x - 75, p.y - 35) > 8;
    expect(share(open, [Class.ground])).toBeGreaterThan(0.97);
    // The crown is vegetation, medium or high, and none of it building.
    const top = (p: Vec2) => Math.hypot(p.x - 75, p.y - 35) < 3;
    expect(share(top, [Class.medium, Class.high, Class.ground])).toBeGreaterThan(0.95);
    expect(share(top, [Class.building])).toBe(0);
    // The deck under the OSM bridge is bridge, never building or ground.
    const onDeck = (p: Vec2) => Math.abs(p.y - 90) < 4 && p.x > 5 && p.x < 115;
    expect(share(onDeck, [Class.bridge])).toBeGreaterThan(0.95);
    expect(share(onDeck, [Class.building, Class.ground])).toBe(0);
    // The ground under the deck is filled from the banks, not raised to it.
    const { x0, y0, cellM, cols } = terrain;
    const z = terrain.z[Math.floor((90 - y0) / cellM) * cols + Math.floor((60 - x0) / cellM)]!;
    expect(Math.abs(z - (100 + 0.02 * 60))).toBeLessThan(0.5);
  });
});

/** A building with a roof drawn by the renderer's own profile, sampled every 0.5 m with noise. */
function roofScene(
  outline: Vec2[],
  c: { shape: RoofShape; orientation?: 'along' | 'across'; directionDeg?: number },
  eave: number,
  ridge: number,
  hidden?: (p: Vec2) => boolean,
) {
  const feature: ContextAreaFeature = { kind: 'area', class: 'building', rings: [outline] };
  const profile = candidates(feature, c.shape).find(
    (k) => k.orientation === c.orientation && k.directionDeg === c.directionDeg,
  )!;
  const random = createRandom(57).next;
  const points: Point[] = [];
  const xs = outline.map((p) => p.x),
    ys = outline.map((p) => p.y);
  for (let x = Math.min(...xs) - 3; x < Math.max(...xs) + 3; x += 0.5)
    for (let y = Math.min(...ys) - 3; y < Math.max(...ys) + 3; y += 0.5) {
      const p = { x: x + random() * 0.5, y: y + random() * 0.5 };
      if (!pointInPolygon(p, outline) || hidden?.(p)) continue;
      const s = surfaceAt(profile.surface, p.x, p.y);
      if (Number.isNaN(s)) continue;
      points.push({ ...p, z: eave + (ridge - eave) * s + gauss(random, 0.05) });
    }
  const cloud = cloudOf(points);
  const classes = new Uint8Array(cloud.count).fill(Class.building);
  const members = points.map((_, i) => i);
  return { feature, cloud, classes, members };
}

describe('T580 roof fitting', () => {
  const box = rectangle(0, 0, 20, 10);
  test.each([
    ['gabled', { shape: 'gabled', orientation: 'along' }, 6, 10],
    ['gabled across', { shape: 'gabled', orientation: 'across' }, 6, 11],
    ['hipped', { shape: 'hipped', orientation: 'along' }, 7, 10.5],
    ['skillion', { shape: 'skillion', directionDeg: 180 }, 5, 7.5],
    ['flat', { shape: 'flat' }, 9, 9],
  ] as const)('recovers a %s roof with noise', (_, c, eave, ridge) => {
    const { feature, cloud, classes, members } = roofScene(box, c, eave, ridge);
    const fit = fitBuilding(feature, cloud, classes, flat(), members, { x: 0, y: 0 });
    expect(fit.fit?.shape).toBe(c.shape);
    if ('orientation' in c) expect(fit.fit?.orientation).toBe(c.orientation);
    if ('directionDeg' in c) expect(fit.fit?.directionDeg).toBe(c.directionDeg);
    expect(Math.abs(fit.fit!.topM - ridge)).toBeLessThan(0.15);
    if (c.shape !== 'flat') expect(Math.abs(fit.fit!.eaveM - eave)).toBeLessThan(0.15);
    expect(fit.confidence!.height).toBeGreaterThan(0.8);
  });

  test('recovers a gabled roof with one side hidden (a tree over it, its ridge seen)', () => {
    // The south side is hidden from a metre past the ridge: 40% of the roof is unseen.
    const hidden = (p: Vec2) => p.y > 6;
    const { feature, cloud, classes, members } = roofScene(
      box,
      { shape: 'gabled', orientation: 'along' },
      6,
      10,
      hidden,
    );
    const fit = fitBuilding(feature, cloud, classes, flat(), members, { x: 0, y: 0 });
    expect(fit.coverage).toBeLessThan(0.7);
    expect(fit.fit?.shape).toBe('gabled');
    expect(fit.fit?.orientation).toBe('along');
    expect(Math.abs(fit.fit!.topM - 10)).toBeLessThan(0.2);
    expect(Math.abs(fit.fit!.eaveM - 6)).toBeLessThan(0.2);
    // Half seen: the confidence says so.
    expect(fit.confidence!.height).toBeLessThan(1);
  });

  test('with the side hidden up to the ridge, OSM roof:shape decides and the fit only sizes it', () => {
    // Without the ridge, one plane fits a gable and a skillion alike: the unconstrained fit has
    // little to choose on and says so in its roof confidence.
    const hidden = (p: Vec2) => p.y > 5;
    const scene = roofScene(box, { shape: 'gabled', orientation: 'along' }, 6, 10, hidden);
    const args = [
      scene.feature,
      scene.cloud,
      scene.classes,
      flat(),
      scene.members,
      { x: 0, y: 0 },
    ] as const;
    const free = fitBuilding(...args);
    expect(free.confidence!.roof).toBeLessThan(0.3);
    const tagged = fitBuilding(...args, { shape: 'gabled' });
    expect(tagged.fit?.orientation).toBe('along');
    expect(Math.abs(tagged.fit!.topM - 10)).toBeLessThan(0.2);
    expect(Math.abs(tagged.fit!.eaveM - 6)).toBeLessThan(0.2);
  });
});

describe('T580 tree finder', () => {
  test('finds two separate crowns and merges no crown with a roof', () => {
    const house = gable(10, 10, 14, 10, 6, 11);
    // One tree beside the house, its crown over the eave, and another 12 m away.
    const a = crown({ x: 30, y: 15 }, 4, 13);
    const b = crown({ x: 42, y: 15 }, 3.5, 10);
    const { cloud } = scene(60, [house, { ...a, tree: true }, { ...b, tree: true }], 581);
    const masks = { footprints: [house.outline], bridges: [], water: [], power: [] };
    const { classes, terrain } = classify(cloud, masks);
    const crowns = findCrowns(cloud, classes, terrain, () => true);
    expect(crowns).toHaveLength(2);
    const [first, second] = crowns.toSorted((p, q) => p.pos.x - q.pos.x);
    expect(Math.hypot(first!.pos.x - 30, first!.pos.y - 15)).toBeLessThan(1.5);
    expect(Math.hypot(second!.pos.x - 42, second!.pos.y - 15)).toBeLessThan(1.5);
    expect(Math.abs(first!.heightM - 13)).toBeLessThan(1);
    expect(Math.abs(second!.heightM - 10)).toBeLessThan(1);
    // No crown reaches into the roof: crowns are about their own size, and none stands on it.
    for (const c of crowns) {
      expect(c.crownM).toBeLessThan(10);
      expect(house.inside(c.pos)).toBe(false);
    }
  });
});

describe('T580 survey rings and measured roofs', () => {
  const survey = {
    name: 'Synthetic LiDAR',
    licence: 'Public domain',
    attribution: 'Synthetic survey',
    date: '2020-05-13',
  };
  const park = rectangle(1000, 1000, 400);
  const ring = rectangle(1000, 1000, 200);
  function surveyed(areas = [ring]) {
    const city: City = grid5x5();
    city.context = {
      features: [
        { kind: 'area', class: 'green', sub: 'park', rings: [park] },
        { kind: 'point', class: 'tree', pos: { x: 1100, y: 1100 }, crownM: 6, heightM: 14 },
      ],
    };
    return applyLidar(city, 'lidar', survey, {
      buildings: new Map(),
      keepHeight: new Set(),
      crowns: [{ pos: { x: 1050, y: 1050 }, heightM: 9, crownM: 5, points: 40, cells: 12 }],
      areas,
    });
  }

  test.each([saveProject, saveProjectJson])(
    'surveyedTrees survives save and open (%#)',
    async (save) => {
      const city = surveyed();
      expect(city.context?.surveyedTrees).toEqual([ring]);
      expect(citySchema.safeParse(city).success).toBe(true);
      const project = { city, scenarios: [scenarioSchema.parse(defaultScenario('grid5x5'))] };
      expect(await openProject(await save(project))).toEqual({ ok: true, project });
    },
  );

  test('generated trees stay out of the survey rings; mapped and surveyed trees stay in', () => {
    // The same city without the ring: its park is planted inside it too.
    const before = surveyed([]);
    const compiled = compile(before);
    if (!compiled.ok) throw new Error('Invalid test city');
    const plain = placeTrees(compiled.compiled, before);
    expect(plain.trees.filter((t) => pointInPolygon(t.pos, ring)).length).toBeGreaterThan(20);
    const city = surveyed();
    const placed = placeTrees(compiled.compiled, city);
    const inside = placed.trees.filter((t) => pointInPolygon(t.pos, ring));
    expect(inside.map((t) => t.source).toSorted()).toEqual(['osm', 'osm']);
    // Outside the ring the park is planted as before, the same trees, no denser.
    const outside = (trees: typeof plain.trees) =>
      trees.filter((t) => !pointInPolygon(t.pos, ring)).map((t) => t.pos);
    expect(outside(placed.trees)).toEqual(outside(plain.trees));
  });

  test('a fitted roof gets no guessed roof, a fitted flat roof with pitched material included', () => {
    const outline = rectangle(0, 0, 12, 9);
    const sources = {
      heightM: { source: 'lidar', confidence: 0.9 },
      roof: { source: 'lidar', confidence: 0.9 },
    };
    const pieces: ContextAreaFeature[] = [
      {
        kind: 'area',
        class: 'building',
        sub: 'house',
        rings: [outline],
        heightM: 9.5,
        roof: { shape: 'gabled', heightM: 3.5, orientation: 'along' },
        sources,
      },
      // A flat roof with tiles reads as unmapped from OSM; measured, it is flat.
      {
        kind: 'area',
        class: 'building',
        sub: 'house',
        rings: [outline],
        heightM: 7,
        roof: { shape: 'flat', material: 'roof_tiles' },
        sources,
      },
    ];
    for (const piece of pieces) {
      expect(mappedRoofShape(piece.roof, piece.sources)).toBe(piece.roof!.shape);
      expect(
        buildingVerdict(
          {
            sub: piece.sub,
            heightM: piece.heightM!,
            areaM2: 108,
            commercialLand: false,
            built: 0.3,
            seed: 1,
          },
          piece,
          'neutral',
        ).roof,
      ).toBe('mapped');
      expect(guessRoof(piece)).toBeUndefined();
    }
    // Without the source the tiled flat roof is still guessed, as before TASK-580.
    expect(mappedRoofShape(pieces[1]!.roof)).toBeUndefined();
    expect(guessRoof({ ...pieces[1]!, sources: undefined })).toBeDefined();
  });
});
