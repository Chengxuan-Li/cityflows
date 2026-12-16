import { describe, expect, it } from 'vitest';
import {
  defaultShape,
  footprintOf,
  outlineArea,
  outlineProblem,
  shapeKinds,
  shapeRanges,
  type ShapeParams,
} from '../../src/ui/lab/footprints';
import { createRandom } from '../../src/geo/random';
import { buildingFacts } from '../../dev/specimen/rules';
import { labFacts, stockSummary, facadeOf } from '../../src/ui/lab/facts';
import { realFootprints, realMatches, realOutline } from '../../src/ui/lab/real';
import {
  defaultSettings,
  notWalled,
  parseSettings,
  realGroupOf,
  realGroups,
  settingsFromQuery,
  settingsQuery,
  type LabSettings,
  type RealGroup,
} from '../../src/ui/lab/settings';
import { importTown } from '../../src/ui/lab/import';
import { labTown, townFeatures, townXml } from '../../src/ui/lab/town';

// The rooftop signs draw on a canvas: a stand-in that draws nothing (no DOM here).
const pen = new Proxy({}, { get: () => () => undefined, set: () => true });
(globalThis as { document?: unknown }).document ??= {
  createElement: () => ({ getContext: () => pen }),
};

// TASK-547: the Building lab's generators give valid outlines across their ranges, the same for the
// same seed; its towns import whole and are the same for the same settings; its settings survive
// the address; its stock summary counts what the rules choose.
describe('building lab footprints', () => {
  const draw = (shape: ShapeParams['shape'], seed: number): ShapeParams => {
    const r = createRandom(seed);
    const pick = (key: keyof typeof shapeRanges) => {
      const [lo, hi] = shapeRanges[key];
      // A third of the draws at the ends of the range.
      const u = r.next();
      return u < 0.17 ? lo : u > 0.83 ? hi : lo + (hi - lo) * r.next();
    };
    return {
      shape,
      w: pick('w'),
      d: pick('d'),
      rotation: pick('rotation'),
      free: pick('free'),
      corner: r.pick(['none', 'notch', 'chamfer'] as const),
      cornerM: pick('cornerM'),
      arm: pick('arm'),
      taper: pick('taper'),
      skew: pick('skew'),
      vertices: pick('vertices'),
      radiusJitter: pick('radiusJitter'),
      angleJitter: pick('angleJitter'),
      units: pick('units'),
      unitJitter: pick('unitJitter'),
      arc: pick('arc'),
      seed: Math.floor(r.next() * 1e6),
    };
  };

  for (const shape of shapeKinds)
    it(`${shape}: valid over 400 random parameter sets`, () => {
      for (let seed = 1; seed <= 400; seed++) {
        const params = draw(shape, seed * 7919);
        const outline = footprintOf(params);
        expect(outlineProblem(outline), JSON.stringify(params)).toBeUndefined();
        if (shape === 'courtyard') expect(outline.holes).toHaveLength(1);
      }
    });

  it('is deterministic for a seed and changes with it', () => {
    for (const shape of shapeKinds) {
      const params = { ...defaultShape, shape, free: 0.6, seed: 42 };
      expect(footprintOf(params)).toEqual(footprintOf({ ...params }));
    }
    const irregular = { ...defaultShape, shape: 'irregular' as const, seed: 1 };
    expect(footprintOf(irregular)).not.toEqual(footprintOf({ ...irregular, seed: 2 }));
  });

  it('keeps square corners at no freedom and bends them with it', () => {
    const square = (outline: ReturnType<typeof footprintOf>) =>
      outline.outer.every((p, i, ring) => {
        const q = ring[(i + 1) % ring.length]!;
        return Math.abs(p.x - q.x) < 1e-9 || Math.abs(p.y - q.y) < 1e-9;
      });
    for (const shape of ['rect', 'L', 'T', 'U', 'H', 'courtyard', 'terrace', 'irregular'] as const)
      expect(square(footprintOf({ ...defaultShape, shape, free: 0 })), shape).toBe(true);
    expect(square(footprintOf({ ...defaultShape, shape: 'L', free: 1 }))).toBe(false);
    expect(square(footprintOf({ ...defaultShape, shape: 'irregular', free: 1 }))).toBe(false);
  });
});

const stock = (change: Partial<LabSettings['stock']>): LabSettings => ({
  ...defaultSettings,
  mode: 'stock',
  stock: { ...defaultSettings.stock, ...change },
});

describe('building lab towns', () => {
  it('real footprints are valid outlines of buildings with walls, in every class', () => {
    for (const f of realFootprints) expect(outlineProblem(realOutline(f)), f.id).toBeUndefined();
    expect(realFootprints.filter((f) => notWalled.has(f.building))).toEqual([]);
    for (const group of Object.keys(realGroups) as RealGroup[])
      expect(
        realMatches({ city: 'all', group, minM2: 20, maxM2: 6000 }).length,
        group,
      ).toBeGreaterThan(9);
    expect(realGroupOf('church')).toBe('other');
    expect(realGroupOf('garages')).toBe('small');
  });

  it('imports every building of every shape, the same for the same settings', () => {
    const settings = stock({
      rows: 4,
      cols: 12,
      irregularity: 0.8,
      sweepX: 'shape',
      shapes: Object.fromEntries(
        Object.keys(defaultSettings.stock.shapes).map((k) => [k, 1]),
      ) as LabSettings['stock']['shapes'],
    });
    const town = labTown(settings);
    expect(new Set(town.buildings.map((b) => b.shape)).size).toBe(12);
    const city = importTown(town);
    expect(townFeatures(city, town)).toHaveLength(48);
    expect(townXml(labTown(settings))).toBe(townXml(town));
    expect(townXml(labTown({ ...settings, stock: { ...settings.stock, seed: 2 } }))).not.toBe(
      townXml(town),
    );
  });

  it('sweeps area across and storeys down', () => {
    const town = labTown(stock({ rows: 3, cols: 5, sweepX: 'area', sweepY: 'height' }));
    const at = (row: number, col: number) =>
      town.buildings.find((b) => b.cell?.row === row && b.cell.col === col)!;
    for (let col = 1; col < 5; col++)
      expect(outlineArea(at(1, col).outline)).toBeGreaterThan(outlineArea(at(1, col - 1).outline));
    expect([0, 1, 2].map((row) => at(row, 2).levels)).toEqual([2, 4, 6]);
    expect(town.axes.x?.values).toHaveLength(5);
  });

  it('single: dense surroundings put the building in a dense centre', () => {
    const facts = (surround: LabSettings['surround']) => {
      const town = labTown({ ...defaultSettings, surround });
      const city = importTown(town);
      return buildingFacts(city, townFeatures(city, town)[0]!);
    };
    expect(facts('open').outline.built).toBeLessThan(0.1);
    expect(facts('dense').outline.built).toBeGreaterThanOrEqual(0.4);
  });

  it('single: the mapped tags reach the rules', () => {
    const town = labTown({
      ...defaultSettings,
      inputs: {
        ...defaultSettings.inputs,
        use: 'house',
        levels: 2,
        roofShape: 'hipped',
        wallMaterial: 'brick',
        wallColour: '#aa3322',
      },
    });
    const city = importTown(town);
    const { facts, roof } = labFacts(city, townFeatures(city, town))[0]!;
    expect(facts.outline.sub).toBe('house');
    expect(facts.wall).toMatchObject({ material: 'brick', mapped: true });
    expect(roof).toMatchObject({ shape: 'hipped', source: 'mapped' });
  });
});

describe('building lab settings', () => {
  it('round-trip through the address', () => {
    expect(settingsQuery(defaultSettings)).toBe('?lab=buildings');
    expect(settingsFromQuery(settingsQuery(defaultSettings))).toEqual(defaultSettings);
    const changed: LabSettings = {
      ...stock({ sweepX: 'area', sweepY: 'use', rows: 9, minM2: 333 }),
      region: 'slate',
      light: 'night',
      trees: true,
      source: 'real',
      shape: { ...defaultShape, shape: 'courtyard', w: 41.5, corner: 'chamfer' },
      real: { ...defaultSettings.real, city: 'york', group: 'flats', draw: 7, mapped: true },
      inputs: {
        ...defaultSettings.inputs,
        heightM: 17.5,
        roofColour: '#123456',
        roofShape: 'flat',
      },
      nudge: 12,
      surround: 'dense',
    };
    expect(settingsFromQuery(settingsQuery(changed))).toEqual(changed);
  });

  it('take the defaults for what an address gets wrong', () => {
    expect(settingsFromQuery('?lab=buildings&s=not-json')).toEqual(defaultSettings);
    const parsed = parseSettings({
      mode: 'nope',
      shape: { shape: 'circle', w: 1e9, vertices: 2.4 },
      inputs: { roofColour: '<script>', heightM: 'tall', use: 'castle' },
      stock: { rows: -3, shapes: { rect: 99, star: 3 } },
    });
    expect(parsed.mode).toBe('single');
    expect(parsed.shape).toMatchObject({ shape: 'L', w: 120, vertices: 3 });
    expect(parsed.inputs).toMatchObject({ roofColour: null, heightM: null, use: 'apartments' });
    expect(parsed.stock.rows).toBe(1);
    expect(parsed.stock.shapes.rect).toBe(10);
    expect('star' in parsed.stock.shapes).toBe(false);
  });
});

describe('building lab stock summary', () => {
  it('counts what the rules choose for each building', () => {
    const town = labTown(stock({ rows: 5, cols: 6, irregularity: 0.5, spacingM: 3 }));
    const city = importTown(town);
    const features = townFeatures(city, town);
    const list = labFacts(city, features);
    const summary = stockSummary(list);
    const count = (values: string[]) =>
      Object.fromEntries(values.map((v) => [v, values.filter((w) => w === v).length]));
    const direct = features.map((f) => buildingFacts(city, f));
    expect(summary.n).toBe(30);
    expect(Object.fromEntries(summary.age)).toEqual(count(direct.map((f) => f.age)));
    expect(Object.fromEntries(summary.facade)).toEqual(count(direct.map(facadeOf)));
    expect(Object.fromEntries(summary.ground)).toEqual(count(direct.map((f) => f.ground)));
    expect(Object.fromEntries(summary.roof)).toEqual(count(list.map((l) => l.roof.shape)));
    expect(summary.roof.reduce((s, [, n]) => s + n, 0)).toBe(30);
    expect(summary.dense).toBe(direct.filter((f) => f.outline.built >= 0.4).length);
  });
});
