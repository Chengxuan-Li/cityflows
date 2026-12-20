import { expect, test } from 'vitest';
import { createRandom } from '../../src/geo/random';
import { pointInPolygon } from '../../src/geo/polyline';
import { landCoverSampler, landCoverSamplerKeys } from '../../src/fixtures/land-cover-sampler';
import { landCover, landCoverValues } from '../../src/importers/osm/land-cover';
import {
  coverAxis,
  landCoverKeys,
  landCoverOf,
  landCoverTypes,
  modelExtra,
  type Cover,
} from '../../src/render/land-cover';
import { placeCover, type Tree } from '../../src/render/vegetation';
import { compile } from '../../src/network';
import { groveTrees } from '../../src/render3d/groves';
import { placeTrees } from '../../src/render/vegetation';

test('every kind the importer makes has a look', () => {
  const keys = new Set<string>();
  const refinements = [
    {},
    { leaf_type: 'broadleaved' },
    { leaf_type: 'needleleaved' },
    { leaf_type: 'mixed' },
    ...['wheat', 'maize', 'rape', 'potato', 'hay', 'flowers'].map((crop) => ({ crop })),
    { orchard: 'meadow_orchard' },
    ...['marsh', 'reedbed', 'swamp', 'bog', 'wet_meadow', 'fen', 'tidalflat'].map((wetland) => ({
      wetland,
    })),
  ];
  for (const [key, values] of Object.entries(landCoverValues))
    for (const value of values)
      for (const refinement of refinements) {
        const cover = landCover({ [key]: value, ...refinement });
        if (cover) keys.add(cover.key.replace(/^(wood|nature_reserve)\b/, 'forest'));
      }
  for (const key of keys) expect(landCoverTypes, key).toHaveProperty([key]);
});

test('the sampler has a patch of every kind, and each reads as that kind', () => {
  expect([...landCoverSamplerKeys].sort()).toEqual([...landCoverKeys].sort());
  const areas = landCoverSampler().context!.features.filter((f) => f.kind === 'area');
  for (const area of areas) {
    if (area.kind !== 'area') continue;
    const cover = landCoverOf(area);
    expect(cover, area.sub).toBeDefined();
    if (area.sub !== 'farmland') expect(cover!.key).toBe(area.sub);
  }
});

const rotated = (angle: number, length: number, width: number) => {
  const u = { x: Math.cos(angle), y: Math.sin(angle) },
    v = { x: -u.y, y: u.x };
  const at = (a: number, b: number) => ({ x: 500 + u.x * a + v.x * b, y: 300 + u.y * a + v.y * b });
  const ring = [at(0, 0), at(length, 0), at(length, width), at(0, width)];
  return [...ring, ring[0]!];
};

test("an area's long axis is its longest sides' direction", () => {
  for (const degrees of [0, 30, 75, 120, 170]) {
    const angle = (degrees * Math.PI) / 180;
    expect(coverAxis(rotated(angle, 120, 40))).toBeCloseTo(angle, 5);
  }
});

const place = (cover: Cover, ring: ReturnType<typeof rotated>, seed = 7) => {
  const trees: Tree[] = [];
  // Drained in one go: it yields only to spread the work over frames.
  const parts = placeCover(
    [ring],
    cover,
    createRandom(seed),
    (t) => pointInPolygon(t.pos, ring),
    (t) => {
      trees.push(t);
      return true;
    },
  );
  while (!parts.next().done);
  return trees;
};

test('cover patterns are repeatable for a seed and differ between seeds', () => {
  const ring = rotated(0.4, 200, 120);
  for (const key of ['orchard', 'scrub', 'forest', 'heath', 'vineyard', 'orchard:meadow']) {
    const cover = landCoverTypes[key]!.cover!;
    const once = place(cover, ring);
    expect(once.length, key).toBeGreaterThan(0);
    expect(place(cover, ring), key).toEqual(once);
    expect(place(cover, ring, 8), key).not.toEqual(once);
  }
});

test('orchard rows follow the long axis, with a few gaps', () => {
  const angle = (35 * Math.PI) / 180;
  const ring = rotated(angle, 200, 90);
  const cover = landCoverTypes.orchard!.cover as Extract<Cover, { kind: 'rows' }>;
  const trees = place(cover, ring);
  // Across the axis the plants sit on rows `rowM` apart, within half their jitter.
  const v = { x: -Math.sin(angle), y: Math.cos(angle) };
  const across = trees.map((t) => t.pos.x * v.x + t.pos.y * v.y);
  const first = Math.min(...across);
  for (const value of across) {
    const offset = (value - first) % cover.rowM;
    expect(Math.min(offset, cover.rowM - offset)).toBeLessThanOrEqual(cover.jitterM + 1e-6);
  }
  const rowCounts = new Map<number, number>();
  for (const tree of trees) {
    const across = tree.pos.x * v.x + tree.pos.y * v.y;
    const row = Math.round(across / cover.rowM);
    rowCounts.set(row, (rowCounts.get(row) ?? 0) + 1);
  }
  // About 90 / 6 rows; each about 200 / 4.5 trees less its gaps.
  expect(rowCounts.size).toBeGreaterThanOrEqual(13);
  const full = (200 / cover.alongM) * (90 / cover.rowM);
  expect(trees.length).toBeLessThan(full);
  expect(trees.length).toBeGreaterThan(full * 0.7);
});

test('scrub stands in thickets: its plants bunch more than an even scatter', () => {
  const ring = rotated(0, 400, 400);
  const scrub = place(landCoverTypes.scrub!.cover!, ring);
  const even = place({ ...landCoverTypes.scrub!.cover!, kind: 'scatter' } as Cover, ring);
  // The variance of counts in 25 m cells, over their mean.
  const dispersion = (trees: Tree[]) => {
    const cells = new Map<string, number>();
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) cells.set(`${x},${y}`, 0);
    for (const t of trees) {
      const key = `${Math.floor((t.pos.x - 500) / 25)},${Math.floor((t.pos.y - 300) / 25)}`;
      if (cells.has(key)) cells.set(key, cells.get(key)! + 1);
    }
    const counts = [...cells.values()];
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    return counts.reduce((a, b) => a + (b - mean) ** 2, 0) / counts.length / mean;
  };
  expect(dispersion(scrub)).toBeGreaterThan(2 * dispersion(even));
});

test("the sampler's vegetation is repeatable and keeps off open kinds", () => {
  const city = landCoverSampler();
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const first = placeTrees(result.compiled, city);
  expect(placeTrees(result.compiled, city)).toEqual(first);
  for (const source of ['orchard', 'wood', 'scrub', 'shrub', 'hedge'] as const)
    expect(first.counts[source], source).toBeGreaterThan(0);
  const open = city.context!.features.filter((f) => f.kind === 'area' && landCoverOf(f)?.type.open);
  for (const tree of first.trees)
    for (const area of open)
      if (area.kind === 'area') expect(pointInPolygon(tree.pos, area.rings[0]!)).toBe(false);
});

// The model city keeps a lawn open (an occasional grove tree, no shrubs), a town's meadow takes
// sparse clumps and a park its full groves (docs/findings/2026-12-12-land-cover, section 5).
test("the model city's groves: full in a park, sparse on a meadow, rare on a lawn", () => {
  const ring = [
    { x: 0, y: 0 },
    { x: 120, y: 0 },
    { x: 120, y: 120 },
    { x: 0, y: 120 },
  ];
  const groves = (sub: string) =>
    groveTrees(
      [{ kind: 'area', class: 'green', sub, rings: [ring] }],
      { x: 60, y: 60 },
      400,
      () => true,
      undefined,
      [],
    ).length;
  const [park, meadow, lawn] = [groves('park'), groves('meadow'), groves('grass')];
  expect(park).toBeGreaterThan(40);
  expect(meadow).toBeLessThan(park * 0.35);
  expect(lawn).toBeLessThan(park * 0.1);
  expect(modelExtra({ class: 'green', sub: 'grass', rings: [ring] }, 'shrubs')).toBe(false);
  expect(modelExtra({ class: 'green', sub: 'village_green', rings: [ring] }, 'beds')).toBe(true);
  expect(modelExtra({ class: 'green', sub: 'park', rings: [ring] }, 'shrubs')).toBe(true);
});

test('every kind has a category and a weather; sown and ploughed fields lie mostly white under snow', () => {
  for (const [key, type] of Object.entries(landCoverTypes)) {
    expect(['rural', 'woodland', 'managed', 'built', 'bare'], key).toContain(type.category);
    for (const v of [type.weather.wetDark, type.weather.snow]) {
      expect(v, key).toBeGreaterThan(0);
      expect(v, key).toBeLessThanOrEqual(1);
    }
  }
  expect(landCoverTypes['forest']!.category).toBe('woodland');
  expect(landCoverTypes['grass']!.category).toBe('managed');
  expect(landCoverTypes['meadow']!.category).toBe('rural');
  expect(landCoverTypes['farmland:ploughed']!.weather.snow).toBeGreaterThanOrEqual(0.8);
  expect(landCoverTypes['farmland']!.weather.snow).toBeGreaterThanOrEqual(0.8);
  expect(landCoverTypes['farmland']!.weather.puddles).toBe(1);
  expect(landCoverTypes['grass']!.weather.puddles).toBe(0);
});
