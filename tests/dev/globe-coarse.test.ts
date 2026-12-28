// Prototype (not for main): the coarse levels of the globe (dev/globe/coarse.ts, levels.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assembleBuildings, type TileBuildings } from '../../dev/globe/assemble';
import {
  LEAST_URBAN,
  PICTURE_PX,
  RASTER,
  REFINE_FROM,
  SHARE_PX,
  boxMesh,
  boxesOf,
  builtGround,
  builtOnUrban,
  closeSea,
  coarseErrorM,
  coarseGround,
  coarseHeights,
  coarseLevels,
  decodeCoarse,
  decodeSegments,
  heightField,
  heldBoxes,
  keepsBox,
  linesFor,
  missingAt,
  pixelU,
  rasterZoomOf,
  rastersFor,
  refined,
  sharesOf,
  surfaceOf,
  townOf,
  type CoarseLevel,
  type LayerLike,
  type Segment,
} from '../../dev/globe/coarse';
import { inRange, levelOrder, standIns, stepsAt } from '../../dev/globe/levels';
import {
  EXTENT,
  WORLD,
  tileFrame,
  unitToLonLat,
  type RawFeature,
  type TileId,
  type Unit,
} from '../../dev/globe/overture';
import { zoomOf } from '../../dev/globe/select';
import { sheetKey, sheetsAt, worldSheet, type Region, type Sheets } from '../../dev/globe/sheets';
import { coarse, type CoarseResult } from '../../dev/globe/job-coarse';
import type { TileResult } from '../../dev/globe/tile-layer';
import { terrainGrid } from '../../dev/globe/ground';
import { buildingMesh } from '../../dev/globe/job-build';
import { repaint, townLook } from '../../dev/globe/palette';
import { createTerrain } from '../../src/render3d/terrain';
import { vertexOf } from './globe-corners';

/** What the job's loaders (worker-data.ts) give and what it posts. */
const worker = vi.hoisted(() => ({
  base: {} as object,
  footprints: [] as unknown[],
  heightAt: (() => 0) as (ux: number, uy: number) => number,
  held: (() => undefined) as (tile: { x: number; y: number }) => unknown,
  posted: [] as unknown[],
}));
vi.mock('../../dev/globe/worker-data', () => ({
  decodedMs: () => 0,
  decodedBytes: () => 0,
  loadCoarseBase: () => Promise.resolve(worker.base),
  loadFootprints: () => Promise.resolve({ features: worker.footprints, skipped: 0 }),
  loadLines: () => Promise.resolve({ segments: [], seen: [new Set(), new Set()] }),
  loadCoarseHeights: () => Promise.resolve(worker.heightAt),
  loadBuildings: (_: number, tile: { x: number; y: number }) =>
    Promise.resolve(worker.held(tile) ?? { buildings: [], parts: [] }),
  post: (message: unknown) => worker.posted.push(message),
}));

// Frankfurt's zoom-12 tile.
const tile: TileId = { z: 12, x: 2146, y: 1387 };
const span = WORLD / 2 ** tile.z,
  x0 = tile.x * span,
  y0 = tile.y * span;
const levels: CoarseLevel[] = ['L2', 'L3', 'L4', 'L5'];

const square = (x: number, y: number, side: number, depth = side): Unit[] => [
  [x, y],
  [x + side, y],
  [x + side, y + depth],
  [x, y + depth],
  [x, y],
];
const polygon = (rings: Unit[][], props = {}, id = 'a'): RawFeature => ({
  id,
  type: 3,
  props,
  geometry: rings,
  crosses: false,
});

describe('the levels of each feature class', () => {
  it('covers every level by a chain that only gets simpler', () => {
    for (const [feature, chain] of Object.entries(standIns)) {
      const starts = chain.map((entry) => levelOrder.indexOf(entry.levels.from));
      expect(
        [...starts].sort((a, b) => a - b),
        feature,
      ).toEqual(starts);
      for (const { levels: range } of chain)
        expect(levelOrder.indexOf(range.from)).toBeLessThanOrEqual(levelOrder.indexOf(range.to));
    }
    for (const level of levelOrder)
      for (const feature of ['building', 'tree', 'street', 'water'] as const)
        expect(stepsAt(feature, level), `${feature} ${level}`).not.toEqual([]);
  });

  it('draws a building as a box at L2 only, over the tint', () => {
    expect(stepsAt('building', 'N')).toEqual(['detail']);
    expect(stepsAt('building', 'L1')).toEqual(['prism-with-roof']);
    expect(stepsAt('building', 'L2')).toEqual(['box', 'built-up-tint']);
    expect(stepsAt('building', 'L3')).toEqual(['built-up-tint']);
    expect(stepsAt('rail', 'L5')).toEqual([]);
  });

  it('reads a range from the finest level to the coarsest', () => {
    expect(inRange('L1', { from: 'N', to: 'L1-plain' })).toBe(true);
    expect(inRange('L2', { from: 'N', to: 'L1-plain' })).toBe(false);
    expect(inRange('N', { from: 'L1', to: 'L5' })).toBe(false);
  });
});

describe('level ranges in a sheet', () => {
  const region: Region = {
    name: 'r',
    polygon: [
      [8, 50],
      [9, 50],
      [9, 51],
      [8, 51],
    ],
    sheet: { 'height.default': 7, 'storey.height': 4 },
  };
  it('leaves out a rule at the levels it does not name', () => {
    const sheets: Sheets = {
      world: worldSheet,
      region: { ...region, levels: { 'height.default': { from: 'N', to: 'L1-plain' } } },
    };
    expect(sheetsAt(sheets, 'L1').region?.sheet).toEqual(region.sheet);
    expect(sheetsAt(sheets, 'L2').region?.sheet).toEqual({ 'storey.height': 4 });
  });
  it('changes nothing in sheets that name no range', () => {
    const sheets: Sheets = { world: worldSheet, region };
    expect(sheetsAt(sheets, 'L2')).toBe(sheets);
    expect(sheetsAt({ world: worldSheet }, 'L5')).toEqual({ world: worldSheet });
    expect(sheetKey(sheetsAt(sheets, 'L2'), tile)).toBe(sheetKey(sheets, tile));
  });
});

/** A vector tile's layer made by hand, in its own 4096 grid. */
const layerOf = (
  features: { id: number; type: number; props?: object; lines: [number, number][][] }[],
): LayerLike & { read: number[] } => {
  const read: number[] = [];
  return {
    read,
    length: features.length,
    extent: EXTENT,
    feature(i) {
      const f = features[i]!;
      const xs = f.lines.flat().map((p) => p[0]),
        ys = f.lines.flat().map((p) => p[1]);
      return {
        id: f.id,
        type: f.type,
        properties: (f.props ?? {}) as Record<string, string>,
        bbox: () => [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        loadGeometry() {
          read.push(f.id);
          return f.lines.map((line) => line.map(([x, y]) => ({ x, y })));
        },
      };
    },
  };
};

describe('decoding a coarse tile', () => {
  it('skips a feature smaller than a picture pixel without reading its outline', () => {
    const layer = layerOf([
      { id: 1, type: 3, props: { class: 'pond' }, lines: [square(100, 100, 15)] },
      { id: 2, type: 3, props: { class: 'lake' }, lines: [square(200, 200, 16)] },
      // Narrow, but a pixel long.
      { id: 3, type: 3, props: { class: 'river' }, lines: [square(300, 300, 400, 2)] },
    ]);
    expect(pixelU(tile)).toBe(span / PICTURE_PX);
    const { features, skipped } = decodeCoarse(layer, tile, () => true, pixelU(tile));
    expect(features.map((f) => f.props.class)).toEqual(['lake', 'river']);
    expect(skipped).toBe(1);
    expect(layer.read).toEqual([2, 3]);
    // In units, on the integer lattice.
    expect(features[0]!.geometry[0]![0]).toEqual([x0 + 200 * 4, y0 + 200 * 4]);
  });

  it('skips what the level does not want', () => {
    const layer = layerOf([
      { id: 1, type: 3, lines: [square(0, 0, 900)] },
      { id: 2, type: 3, props: { class: 'park' }, lines: [square(0, 0, 900)] },
    ]);
    const { features, skipped } = decodeCoarse(layer, tile, (_, props) => 'class' in props, 1);
    expect(features).toHaveLength(1);
    expect(skipped).toBe(1);
    expect(layer.read).toEqual([2]);
  });

  it('keeps a short road, a link of a longer one, with its number', () => {
    const layer = layerOf([
      {
        id: 77,
        type: 2,
        lines: [
          [
            [5, 5],
            [6, 5],
          ],
        ],
      },
    ]);
    expect(decodeSegments(layer, tile)).toEqual([
      {
        key: 77,
        lines: [
          [
            [x0 + 20, y0 + 20],
            [x0 + 24, y0 + 20],
          ],
        ],
      },
    ]);
  });
});

describe('roads by level', () => {
  const at = (level: CoarseLevel): TileId => {
    const up = tile.z - zoomOf(level);
    return { z: zoomOf(level), x: tile.x >> up, y: tile.y >> up };
  };
  const line: Unit[] = [
    [x0 + 10, y0 + 10],
    [x0 + 5000, y0 + 5000],
  ];
  const classes = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential'];
  const named: Segment[] = classes.map((cls, key) => ({
    key,
    subtype: 'road',
    cls,
    lines: [line],
  }));
  const kept = (level: CoarseLevel, segments: Segment[], seen: ReadonlySet<number>[]) =>
    linesFor(level, at(level), segments, seen)
      .map((f) => String(f.props.subtype === 'rail' ? 'rail' : f.props.class))
      .sort();

  it('keeps the classes of the level', () => {
    const none = [new Set<number>(), new Set<number>()];
    expect(kept('L2', named, none)).toEqual(['motorway', 'primary', 'secondary', 'trunk']);
    expect(kept('L3', named, [])).toEqual(['motorway', 'primary', 'trunk']);
    expect(kept('L4', named, [])).toEqual(['motorway', 'trunk']);
    expect(kept('L5', named, [])).toEqual(['motorway', 'trunk']);
  });

  it('tells a road without a class by the coarsest zoom that has it', () => {
    // In zoom 7 (primary and above), in zoom 8 only (rail), in zoom 9 only (secondary).
    const segments: Segment[] = [1, 2, 3].map((key) => ({
      key,
      lines: [line.map(([x, y]): Unit => [x + key * 100, y])],
    }));
    expect(coarseLevels.L2.thinning.map((t) => t.zoom)).toEqual([7, 8, 9]);
    expect(kept('L2', segments, [new Set([1]), new Set([1, 2])])).toEqual([
      'primary',
      'rail',
      'secondary',
    ]);
    // At the coarser levels the tile that is read holds nothing below the level's classes.
    expect(kept('L3', segments, [])).toEqual(['primary']);
    expect(kept('L5', segments, [])).toEqual(['trunk']);
  });

  it('draws no ferry', () => {
    // Overture's ferries (subtype water) appear at zoom 10, most without saying what they are, so
    // no level may read its lines from there on.
    for (const level of levels)
      for (const { zoom } of coarseLevels[level].thinning) expect(zoom).toBeLessThan(10);
    const ferry: Segment = { key: 5, subtype: 'water', lines: [line] };
    for (const level of levels)
      expect(kept(level, [ferry], [new Set<number>(), new Set<number>()])).toEqual([]);
  });

  it('takes a short segment that meets a road for a road, not for rail', () => {
    const joint: Unit = [x0 + 1000, y0 + 1000];
    const to = (key: number, dx: number): Segment => ({
      key,
      lines: [[joint, [joint[0] + dx, joint[1]]]],
    });
    const road: Segment = { key: 1, lines: [[[x0, y0], joint]] };
    const seen = [new Set([1]), new Set([1, 2])];
    // Zoom 7's lattice has steps of 128 units.
    expect(kept('L2', [road, to(2, 128)], seen)).toEqual(['primary']);
    expect(kept('L2', [road, to(2, 160)], seen)).toEqual(['primary', 'rail']);
    // On its own, or known for rail, it stays rail.
    expect(kept('L2', [to(2, 128)], seen)).toEqual(['rail']);
    const known = { ...to(2, 128), subtype: 'rail', cls: 'standard_gauge' };
    expect(kept('L2', [road, known], seen)).toEqual(['primary', 'rail']);
  });

  it('draws rail at L2 only, and no tram or underground', () => {
    const rail: Segment[] = ['standard_gauge', 'tram', 'subway'].map((cls, key) => ({
      key,
      subtype: 'rail',
      cls,
      lines: [line],
    }));
    const [only, ...more] = linesFor('L2', tile, rail, [new Set(), new Set()]);
    expect(more).toEqual([]);
    expect(only!.props.subtype).toBe('rail');
    expect(only!.geometry).toHaveLength(1);
    expect(linesFor('L3', at('L3'), rail, [])).toEqual([]);
  });

  it('leaves out roads that do not reach the tile', () => {
    const far: Segment = {
      key: 9,
      subtype: 'road',
      cls: 'motorway',
      lines: [
        [
          [x0 - 9000, y0],
          [x0 - 8000, y0],
        ],
      ],
    };
    expect(linesFor('L2', tile, [far], [new Set(), new Set()])).toEqual([]);
  });
});

describe('the sea', () => {
  it('is outlined, and other water is not', () => {
    const sea = [square(x0, y0, 900), square(x0 + 900, y0, 900)].map((ring) =>
      polygon([ring], { subtype: 'ocean', class: 'ocean' }),
    );
    const lake = polygon([square(x0, y0 + 2000, 900)], { subtype: 'lake', class: 'lake' });
    const water = closeSea([...sea, lake]);
    expect(water.slice(0, 3)).toEqual([...sea, lake]);
    expect(water).toHaveLength(4);
    expect(water[3]).toMatchObject({ type: 2, geometry: sea.flatMap((f) => f.geometry) });
    expect(closeSea([lake])).toEqual([lake]);
  });
});

describe('the built-up ground', () => {
  const px = pixelU(tile);
  // 12 of the picture's pixels by 10, from pixel (20, 32), with a hole of four by four.
  const block = polygon([
    square(x0 + 20 * px, y0 + 32 * px, 12 * px, 10 * px),
    square(x0 + 24 * px, y0 + 32 * px, 4 * px),
  ]);
  const at = (c: number, r: number, w: number, h = w, props = {}) =>
    polygon([square(x0 + c * px, y0 + r * px, w * px, h * px)], props);
  const urban = (c: number, r: number, w: number, h = w) => at(c, r, w, h, { subtype: 'urban' });
  const open = { landCover: [], water: [] };
  /** Of the pixel over the picture's (c, r). */
  const channel = (shares: Uint8Array, c: number, r: number) => {
    const wide = PICTURE_PX / SHARE_PX;
    const i = (Math.floor(r / wide) * SHARE_PX + Math.floor(c / wide)) * 2;
    return [...shares.subarray(i, i + 2)];
  };

  it('covers the footprints and nothing else', () => {
    const { shares } = sharesOf(tile, [block], open);
    for (let r = 0; r < PICTURE_PX; r += 4)
      for (let c = 0; c < PICTURE_PX; c += 4) {
        const inside = c >= 20 && c < 32 && r >= 32 && r < 44,
          hole = c === 24 && r === 32;
        const found = String(channel(shares, c, r));
        // The block ends half way down its last pixels.
        if (found !== (inside && !hole ? (r === 40 ? '128,0' : '255,0') : '0,0'))
          throw new Error(`pixel ${c}, ${r}: ${found}`);
      }
  });

  it('is partial where a footprint covers part of a pixel', () => {
    const { shares } = sharesOf(tile, [at(40, 40, 1, 4)], open);
    expect(channel(shares, 40, 40)).toEqual([64, 0]);
  });

  it('weighs little beside the tile, whose budget it shares', () => {
    const { shares } = sharesOf(tile, [block], open);
    // A tile without it: a picture of 256 pixels with its smaller copies, and a ground.
    expect((shares.byteLength * 4) / 3).toBeLessThan(700e3 / 50);
  });

  it('knows its urban cover, off the water by its polygons', () => {
    const base = {
      landCover: [urban(0, 0, 64, 32), at(70, 0, 20, 20, { subtype: 'forest' })],
      water: [at(16, 0, 16, 32, { subtype: 'river' })],
    };
    const cellar = at(2, 2, 4, 4, { is_underground: true });
    const { shares, urban: town, own } = sharesOf(tile, [at(48, 0, 32, 16), cellar], base);
    expect(channel(shares, 8, 8)).toEqual([0, 255]);
    expect(channel(shares, 20, 8)).toEqual([0, 0]);
    expect(channel(shares, 50, 8)).toEqual([255, 255]);
    expect(channel(shares, 75, 8)).toEqual([255, 0]);
    // Of the first square, 64 pixels by 64: 48 by 32 are urban and dry, 16 by 16 of them built on.
    expect(town.slice(0, 2)).toEqual([0.375, 0]);
    expect(own.slice(0, 2)).toEqual([0.0625, 0]);
  });

  describe('what its footprints leave out', () => {
    const at14 = { z: 14, x: tile.x * 4, y: tile.y * 4 };
    const base = { landCover: [urban(0, 0, 48, 64)], water: [] };
    const large = at(4, 4, 16),
      small = at(32, 8, 8);

    it('is what the sheets say, by the scope of each square', () => {
      const world: Sheets = { world: worldSheet };
      expect(missingAt(tile, world)).toEqual(
        new Array<number>(16).fill(worldSheet['urban.built-missing']),
      );
      // A region over the west half of the tile.
      const corner = (dx: number, dy: number): [number, number] => {
        const { lon, lat } = unitToLonLat(x0 + dx * 256 * px, y0 + dy * 256 * px);
        return [lon, lat];
      };
      const region: Region = {
        name: 'west',
        polygon: [corner(0, 0), corner(0.5, 0), corner(0.5, 1), corner(0, 1)],
        sheet: { 'urban.built-missing': 0.3 },
      };
      const of = worldSheet['urban.built-missing'];
      const row = [0.3, 0.3, of, of];
      expect(missingAt(tile, { ...world, region })).toEqual([...row, ...row, ...row, ...row]);
      const fine: Region = {
        ...region,
        levels: { 'urban.built-missing': { from: 'N', to: 'L1' } },
      };
      expect(missingAt(tile, sheetsAt({ ...world, region: fine }, 'L2'))).toEqual(
        missingAt(tile, world),
      );
    });

    it('is measured where a zoom-14 tile is known', () => {
      const facts = sharesOf(tile, [large], base);
      const missing = new Array<number>(16).fill(0.17);
      const measured = [builtOnUrban(at14, [large, small], base)];
      const found = refined({ ...facts, missing }, measured);
      expect(found[0]).toBeCloseTo(64 / (48 * 64), 9);
      expect(found.slice(1)).toEqual(missing.slice(1));
      // The same buildings at both zooms: nothing is missing.
      expect(refined({ ...facts, missing }, [builtOnUrban(at14, [large], base)])[0]).toBe(0);
      // Nothing is known: the sheets hold. No urban ground: there is nothing to say of it.
      expect(refined({ ...facts, missing }, [])).toEqual(missing);
      expect(refined({ ...facts, missing }, [undefined, 0.2])).toEqual(missing);
    });

    it('stays as the sheets have it where a town barely reaches into the square', () => {
      // Zoom 13 has a town where zoom 12 has a trace of one: 1 % of the square is urban, and 8 % of it
      // is urban with a building on it.
      const facts = (urban: number) => ({ urban: [urban], own: [0], missing: [0.14] });
      expect(refined(facts(0.01), [0.08])).toEqual([0.14]);
      expect(refined(facts(LEAST_URBAN * 0.99), [0.08])).toEqual([0.14]);
      expect(refined(facts(0.4), [0.08])[0]).toBeCloseTo(0.2, 9);
    });

    it('stays as the sheets have it where the measured is next to it', () => {
      const facts = { urban: [1], own: [0.1], missing: [0.17] };
      expect(refined(facts, [0.27 + REFINE_FROM * 0.9])).toEqual([0.17]);
      expect(refined(facts, [0.27 + REFINE_FROM * 1.1])[0]).toBeGreaterThan(0.17);
      expect(refined(facts, [2])).toEqual([1]);
      expect(refined(facts, [0])).toEqual([0]);
    });
  });

  describe('what its towns look like', () => {
    const frame = tileFrame(tile);
    const house = (id: string, side: number, colour: string, dx: number, dy = 3000, height = 9) =>
      polygon([square(x0 + dx, y0 + dy, side)], { height, id, roof_color: colour }, id);
    /** `count` alike, apart from each other. */
    const houses = (count: number, side: number, colour: string, dy: number, height?: number) =>
      Array.from({ length: count }, (_, i) =>
        house(
          `${colour}-${dy}-${i}`,
          side,
          colour,
          3000 + (i % 32) * 400,
          dy + Math.floor(i / 32) * 400,
          height,
        ),
      );
    const world: Sheets = { world: worldSheet };
    const roofOf = (own: RawFeature[], sheets = world, of = frame) =>
      townLook(townOf(of, own, sheets)).plainRoof;
    const [RED, BLUE] = ['#cc2222', '#2222cc'];
    const between = (a: number[], b: number[], t: number) =>
      a.map((v, i) => v * (1 - t) + b[i]! * t);
    const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 2));

    it('has the mean of the roofs by their area', () => {
      const mixed = [...houses(40, 300, RED, 3000), ...houses(40, 100, BLUE, 9000)];
      const [r, b] = [roofOf(houses(80, 200, RED, 3000)), roofOf(houses(80, 200, BLUE, 3000))];
      near(roofOf(mixed), between(r, b, 0.1));
    });

    it('is that of the region’s houses where it has no buildings, the same in each tile', () => {
      const other = tileFrame({ ...tile, x: tile.x + 1 });
      expect(townLook(townOf(other, [], world))).toEqual(townLook(townOf(frame, [], world)));
      expect(townLook(townOf(frame, [], world)).sides).toBeCloseTo(4 / Math.PI, 1);
      // Another region has other roofs.
      const boston = tileFrame({ z: 12, x: 1239, y: 1514 });
      const roof = (of: typeof frame) => townLook(townOf(of, [], world)).roof;
      expect(roof(boston)).not.toEqual(roof(frame));
      for (const [z, x, y] of [
        [10, 533, 355],
        [8, 133, 88],
        [6, 33, 22],
      ] as const)
        expect(townLook(townOf(tileFrame({ z, x, y }), [], world)).sides).toBeGreaterThan(1);
    });

    it('goes over to them as its buildings get few', () => {
      // As large as the region's: each counts for one.
      const side = worldSheet['height.default'] / frame.mPerUnit;
      const [all, none] = [roofOf(houses(64, side, RED, 3000)), roofOf([])];
      // The region's houses differ, and half of them are not quite the mean of all.
      const half = roofOf(houses(32, side, RED, 3000));
      between(all, none, 0.5).forEach((v, i) => expect(Math.abs(half[i]! - v)).toBeLessThan(0.05));
    });

    it('tells how much of their sides is seen', () => {
      const sidesOf = (height: number) =>
        townLook(townOf(frame, houses(64, 200, RED, 3000, height), world)).sides;
      // A square is 4 / pi times its side broad on the mean.
      const side = 200 * frame.mPerUnit;
      expect(sidesOf(20)).toBeCloseTo((20 * 4) / Math.PI / side, 3);
      expect(sidesOf(40)).toBeCloseTo(2 * sidesOf(20), 6);
    });

    it('follows a rule for colours without the footprints', () => {
      const own = Array.from({ length: 400 }, (_, i) =>
        polygon([square(x0 + 3000 + i * 120, y0 + 3000, 60)], { height: 8 }, `h${i}`),
      );
      const green: Sheets = {
        world: { ...worldSheet, 'roof.colour': { '#118833': 1 }, 'wall.colour': { '#118833': 1 } },
      };
      // Of its own, and where it has none.
      for (const list of [own, []]) {
        const town = townOf(frame, list, world, 'a');
        expect(town.painting.buildings.length).toBeLessThanOrEqual(256);
        const before = townLook(town);
        repaint(town.painting, [], green, 'b');
        const after = townLook(town);
        for (const part of ['roof', 'wall', 'plainRoof'] as const)
          expect(after[part]).not.toEqual(before[part]);
        expect(after).toEqual(townLook(townOf(frame, list, green, 'b')));
      }
    });

    it('is of no use to open land', () => {
      const forest = { landCover: [at(0, 0, 99, 99, { subtype: 'forest' })], water: [] };
      expect(builtGround(frame, [], forest, world)).toBeUndefined();
      expect(
        builtGround(frame, [], { landCover: [urban(0, 0, 9)], water: [] }, world),
      ).toBeDefined();
    });
  });
});

const hills = (ux: number, uy: number) =>
  300 + 200 * Math.sin(ux / 7001) * Math.cos(uy / 5003) + ((ux * 31 + uy * 17) % 97) / 7;
const N = 65;
const heightsAlong = (positions: Float32Array, from: number, step: number) =>
  Array.from({ length: N }, (_, k) => positions[(from + k * step) * 3 + 1]!);

describe('the ground of a coarse tile', () => {
  const ground = (t: TileId, heightAt = hills) =>
    coarseGround(tileFrame(t), coarseHeights(t, heightAt));

  it('agrees exactly with its neighbours along their shared edges', () => {
    for (const level of levels) {
      const up = tile.z - zoomOf(level);
      const t = { z: zoomOf(level), x: tile.x >> up, y: tile.y >> up };
      const own = ground(t),
        east = ground({ ...t, x: t.x + 1 }),
        south = ground({ ...t, y: t.y + 1 });
      expect(heightsAlong(own.positions, N - 1, N)).toEqual(heightsAlong(east.positions, 0, N));
      expect(heightsAlong(own.positions, (N - 1) * N, 1)).toEqual(
        heightsAlong(south.positions, 0, 1),
      );
    }
  });

  it('has 64 cells a side and corners in the tile’s own metres', () => {
    const frame = tileFrame(tile),
      mesh = ground(tile);
    expect(mesh.positions.length / 3).toBe(N * N + 4 * N);
    expect(mesh.indices.length).toBe((64 * 64 + 4 * 64) * 6);
    expect(mesh.positions[0]).toBeCloseTo(-frame.sideM / 2, 2);
    expect(mesh.positions[(N * N - 1) * 3 + 2]).toBeCloseTo(frame.sideM / 2, 2);
  });

  it('has a skirt down every edge, below the lowest point of the edge', () => {
    for (const t of [tile, { z: 6, x: 33, y: 21 }]) {
      const { positions } = ground(t);
      const errorM = coarseErrorM(tileFrame(t));
      const edges = [
        [0, 1],
        [(N - 1) * N, 1],
        [0, N],
        [N - 1, N],
      ] as const;
      edges.forEach(([from, step], side) => {
        const low = Math.min(...heightsAlong(positions, from, step));
        for (let k = 0; k < N; k++) {
          const top = from + k * step,
            foot = N * N + side * N + k;
          expect(positions[foot * 3]).toBe(positions[top * 3]);
          expect(positions[foot * 3 + 2]).toBe(positions[top * 3 + 2]);
          expect(positions[foot * 3 + 1]).toBeLessThanOrEqual(low - Math.max(40, errorM) + 0.01);
        }
      });
    }
  });

  it('gives the height of the mesh between its corners', () => {
    const frame = tileFrame(tile),
      heights = coarseHeights(tile, hills),
      { positions } = coarseGround(frame, heights),
      at = surfaceOf(frame, heights);
    const y = (i: number) => positions[i * 3 + 1]!,
      cell = frame.sideM / 64,
      half = frame.sideM / 2;
    expect(at(-half, -half)).toBeCloseTo(y(0), 3);
    // The middle of a cell lies on the diagonal its two triangles share.
    expect(at(-half + 3.5 * cell, -half + 2.5 * cell)).toBeCloseTo(
      (y(2 * N + 4) + y(3 * N + 3)) / 2,
      3,
    );
  });
});

describe('heights from raster tiles', () => {
  const raster = (seed: number) =>
    Float32Array.from(
      { length: RASTER * RASTER },
      (_, i) => ((i * 7919 + seed * 104729) % 9973) / 10,
    );
  const fieldFor = (t: TileId) => {
    const z = rasterZoomOf(t);
    return heightField(
      z,
      new Map(rastersFor(t).map(({ x, y }) => [`${x}/${y}`, raster(x * 1000 + y)])),
    );
  };

  it('reads one pixel a cell', () => {
    for (const level of levels) {
      const z = zoomOf(level);
      const pixelsASide = (RASTER * 2 ** rasterZoomOf({ z, x: 0, y: 0 })) / 2 ** z;
      expect(pixelsASide).toBe(64);
    }
  });

  it('agrees exactly on both sides of an edge, across raster tiles and the date line', () => {
    const pairs: [TileId, TileId][] = [
      [tile, { ...tile, x: tile.x + 1 }],
      // An edge between two height tiles.
      [
        { z: 12, x: 2151, y: 1387 },
        { z: 12, x: 2152, y: 1387 },
      ],
      [
        { z: 6, x: 63, y: 21 },
        { z: 6, x: 0, y: 21 },
      ],
    ];
    for (const [a, b] of pairs) {
      const west = coarseGround(tileFrame(a), coarseHeights(a, fieldFor(a))),
        east = coarseGround(tileFrame(b), coarseHeights(b, fieldFor(b)));
      const edge = heightsAlong(west.positions, N - 1, N);
      expect(edge).toEqual(heightsAlong(east.positions, 0, N));
      expect(new Set(edge).size).toBeGreaterThan(30);
    }
  });

  it('is 0 where there is no height tile, and within the world at its edges', () => {
    const t = { z: 6, x: 0, y: 0 };
    for (const { x, y } of rastersFor(t)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(8);
    }
    expect(heightField(3, new Map())(0, 0)).toBe(0);
  });
});

describe('building boxes', () => {
  const frame = tileFrame(tile),
    errorM = coarseErrorM(frame);
  const child: TileId = { z: 14, x: tile.x * 4 + 1, y: tile.y * 4 + 1 };
  const m = 1 / frame.mPerUnit;
  const cx = (child.x + 0.5) * EXTENT,
    cy = (child.y + 0.5) * EXTENT;
  const building = (id: string, longM: number, shortM: number, height: number, dx = 0) =>
    polygon(
      [square(Math.round(cx + dx), Math.round(cy), Math.round(longM * m), Math.round(shortM * m))],
      { height, id },
      id,
    );
  const boxes = (raws: RawFeature[]) =>
    boxesOf(
      assembleBuildings({ ...frame, tile: child }, { buildings: raws, parts: [] }, [], {
        world: worldSheet,
      }).features,
      errorM,
    );

  it('drops one whose long side and height are below the level’s error', () => {
    expect(errorM).toBeGreaterThan(20);
    expect(errorM).toBeLessThan(30);
    expect(keepsBox(errorM, 1, errorM)).toBe(true);
    expect(keepsBox(errorM - 0.1, errorM - 0.1, errorM)).toBe(false);
    expect(boxes([building('small', 12, 10, 9)])).toEqual([]);
    expect(boxes([building('long', 60, 12, 9)])).toHaveLength(1);
    expect(boxes([building('tower', 12, 12, 45)])).toHaveLength(1);
  });

  it('lies round the outline, with its height', () => {
    const [box] = boxes([building('long', 60, 12, 9)]);
    expect(box!.long).toBeCloseTo(60, 0);
    expect(box!.short).toBeCloseTo(12, 0);
    expect(box!.topM).toBe(9);
    expect(box!.bottomM).toBe(0);
    // In the coarse tile's frame: the child's middle is off the tile's.
    expect(box!.x).toBeCloseTo((cx - frame.cx) * frame.mPerUnit + 30, 0);
  });

  it('gives a turned outline a turned box', () => {
    const turned: Unit[] = [
      [0, 0],
      [80, 80],
      [60, 100],
      [-20, 20],
      [0, 0],
    ].map(([x, y]) => [cx + x!, cy + y!]);
    const [box] = boxes([polygon([turned], { height: 40 }, 't')]);
    expect(box!.long / box!.short).toBeCloseTo(4, 1);
    expect(Math.abs(box!.ux)).toBeCloseTo(Math.SQRT1_2, 3);
  });

  describe('from the zoom-14 tiles that are held', () => {
    const edge = (child.x + 1) * EXTENT;
    const held = (tiles: [number, RawFeature[]][]) => {
      const byX = new Map(
        tiles.map(([dx, buildings]) => [child.x + dx, { buildings, parts: [] } as TileBuildings]),
      );
      return (t: TileId) => (t.y === child.y ? byX.get(t.x) : undefined);
    };
    const piece = (from: number, to: number): RawFeature => ({
      ...polygon([square(from, cy, to - from, 200)], { height: 60 }, 'cut'),
      crosses: true,
    });
    const whole = building('whole', 60, 12, 9);
    const from = (tiles: [number, RawFeature[]][]) =>
      heldBoxes(frame, held(tiles), { world: worldSheet });

    it('joins a building cut by an edge, and draws it once', () => {
      const { boxes: found, children } = from([
        [0, [whole, piece(edge - 300, edge)]],
        [1, [piece(edge, edge + 200)]],
      ]);
      expect(children).toHaveLength(2);
      expect(found).toHaveLength(2);
      expect(Math.max(...found.map((box) => box.long))).toBeCloseTo(500 * frame.mPerUnit, 3);
    });

    it('leaves out a building that reaches into a tile that is not held', () => {
      const { boxes: found } = from([[0, [whole, piece(edge - 300, edge)]]]);
      expect(found).toHaveLength(1);
      expect(found[0]!.long).toBeCloseTo(60, 0);
    });

    it('does so in every tile that has a piece of it', () => {
      // Over three tiles, the first not held: the third does not touch the gap.
      const tiles: [number, RawFeature[]][] = [
        [1, [piece(edge, edge + EXTENT)]],
        [2, [piece(edge + EXTENT, edge + EXTENT + 3000)]],
      ];
      expect(from(tiles).boxes).toEqual([]);
      const all = from([[0, [piece(edge - 300, edge)]], ...tiles]).boxes;
      expect(all).toHaveLength(1);
      expect(all[0]!.long).toBeCloseTo((EXTENT + 3300) * frame.mPerUnit, 2);
    });
  });

  it('has the attributes of the plain buildings of L1, and faces out', () => {
    const list = boxes([building('long', 60, 12, 9), building('tower', 12, 12, 45, 300)]);
    const mesh = boxMesh(list, () => 100);
    const at = tileFrame(child);
    const one = { buildings: [building('b', 60, 12, 9)], parts: [] };
    const plain = buildingMesh(
      at,
      assembleBuildings(at, one, [], { world: worldSheet }),
      createTerrain(
        terrainGrid(at, () => 100),
        [],
      ),
      'far',
      '',
    ).packed;
    expect(
      Object.fromEntries(Object.entries(mesh.attributes).map(([name, a]) => [name, a.itemSize])),
    ).toEqual(
      Object.fromEntries(Object.entries(plain.attributes).map(([name, a]) => [name, a.itemSize])),
    );
    const p = mesh.attributes.position!.array as Float32Array,
      index = mesh.index as Uint16Array;
    expect(index.length).toBe(list.length * 30);
    const point = (i: number) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!] as const;
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [point(index[t]!), point(index[t + 1]!), point(index[t + 2]!)];
      const u = b.map((v, k) => v - a[k]!),
        w = c.map((v, k) => v - a[k]!);
      const face = [
        u[1]! * w[2]! - u[2]! * w[1]!,
        u[2]! * w[0]! - u[0]! * w[2]!,
        u[0]! * w[1]! - u[1]! * w[0]!,
      ];
      const { normal } = vertexOf(mesh, index[t]!);
      const length = Math.hypot(...face);
      expect(face.reduce((sum, v, k) => sum + (v / length) * normal[k]!, 0)).toBeGreaterThan(0.98);
      // Away from the middle of its box.
      const box = list[Math.floor(index[t]! / 20)]!;
      const out =
        (a[0] - box.x) * normal[0]! + (a[1] - 101) * normal[1]! + (a[2] - box.y) * normal[2]!;
      expect(out).toBeGreaterThan(0);
    }
    const tops = Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1]!);
    expect(Math.max(...tops)).toBe(145);
    expect(Math.min(...tops)).toBeLessThan(100);
  });
});

describe('the same input twice', () => {
  it('gives byte-identical buffers', () => {
    const make = () => {
      const frame = tileFrame(tile),
        heights = coarseHeights(tile, hills),
        px = pixelU(tile);
      const raw = polygon([square(x0 + 3000, y0 + 3000, 200, 90)], { height: 30, id: 'b' }, 'b');
      const home = {
        z: 14,
        x: Math.floor((x0 + 3000) / EXTENT),
        y: Math.floor((y0 + 3000) / EXTENT),
      };
      const { features } = assembleBuildings(
        { ...frame, tile: home },
        { buildings: [raw], parts: [] },
        [],
        { world: worldSheet },
      );
      const boxes = boxMesh(boxesOf(features, coarseErrorM(frame)), surfaceOf(frame, heights));
      const ground = coarseGround(frame, heights);
      const base = {
        landCover: [polygon([square(x0, y0, 77.3 * px)], { subtype: 'urban' })],
        water: [],
      };
      const built = builtGround(frame, [raw], base, { world: worldSheet })!;
      return [
        ...Object.values(boxes.attributes).map((a) => a.array),
        boxes.index!,
        ground.positions,
        ground.normals,
        ground.uvs,
        ground.indices,
        built.shares,
        new Float64Array([...built.urban, ...built.own, ...built.missing]),
        built.town.painting.texels,
      ].map((view) =>
        Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64'),
      );
    };
    const first = make();
    expect(first.every((text) => text.length > 0)).toBe(true);
    expect(make()).toEqual(first);
  });
});

describe('the job', () => {
  const basis = { sheets: { world: worldSheet }, release: 'test', useCache: false };
  afterEach(() => vi.unstubAllGlobals());

  const stubCanvas = () => {
    // A canvas that notes what is painted, in place of the browser's.
    class Canvas {
      log: unknown[] = [];
      getContext() {
        const { log } = this;
        return new Proxy({} as Record<string, unknown>, {
          get:
            (_, name) =>
            (...args: unknown[]) => {
              if (name === 'getImageData')
                return { data: new Uint8ClampedArray(PICTURE_PX ** 2 * 4).fill(200) };
              log.push([name, ...structuredClone(args)]);
            },
          set: (_, name, value) => log.push([name, value]) > 0,
        });
      }
    }
    vi.stubGlobal('OffscreenCanvas', Canvas);
    vi.stubGlobal('createImageBitmap', ({ log }: Canvas) => Promise.resolve(log));
  };
  const emptyBase = {
    landCover: [] as RawFeature[],
    land: [],
    landUse: [],
    water: [] as RawFeature[],
    infrastructure: [],
    kept: 0,
    skipped: 0,
  };

  it('makes the same ground whether or not it holds zoom-14 tiles', async () => {
    stubCanvas();
    const px = pixelU(tile);
    const town = polygon([square(x0, y0, 90 * px)], { subtype: 'urban' });
    worker.base = {
      landCover: [town],
      land: [],
      landUse: [],
      water: [polygon([square(x0, y0 + 9000, 500)], { subtype: 'lake', class: 'lake' })],
      infrastructure: [],
      kept: 2,
      skipped: 0,
    };
    worker.footprints = [polygon([square(x0 + 3000, y0 + 3000, 200, 90)])];
    worker.heightAt = hills;
    const run = async (buildings?: RawFeature[]) => {
      const home = { z: 14, x: tile.x * 4, y: tile.y * 4 };
      worker.held = (t) =>
        buildings && t.x === home.x && t.y === home.y ? { buildings, parts: [] } : undefined;
      worker.posted = [];
      const children = buildings ? [home] : [];
      await coarse({ type: 'coarse', id: 1, tile, level: 'L2', ...basis, children });
      return worker.posted[0] as CoarseResult;
    };
    const without = await run(),
      // Not the building that the tile itself has: a taller one, and one that it leaves out.
      withTile = await run([
        polygon([square(x0 + 3000, y0 + 3000, 200, 90)], { height: 30, id: 'b' }, 'b'),
        polygon([square(x0 + 3600, y0 + 3000, 150)], { height: 8, id: 'c' }, 'c'),
      ]);
    expect(without.buildings).toBeUndefined();
    expect(withTile.buildings).toBeDefined();
    expect(withTile.stats.children).toHaveLength(1);
    expect(withTile.ground).toEqual(without.ground);
    expect((withTile.bitmap as unknown as unknown[]).length).toBeGreaterThan(10);
    expect(withTile.bitmap).toEqual(without.bitmap);
    expect(without.built!.shares.some((share) => share > 0)).toBe(true);
    expect(withTile.built).toEqual(without.built);
  });

  it('has the boxes of the tiles it is told of, whatever the worker holds', async () => {
    stubCanvas();
    worker.base = emptyBase;
    worker.footprints = [];
    worker.heightAt = () => 0;
    const [z, y] = [14, tile.y * 4];
    const [home, out] = [
      { z, x: tile.x * 4, y },
      { z, x: tile.x * 4 - 1, y },
    ];
    // One building in the child, and one that reaches out of the coarse tile, most of it inside.
    const inside = polygon([square(x0 + 2000, y0 + 2000, 200)], { height: 30, id: 'b' }, 'b');
    const piece = {
      ...polygon([square(x0 - 20, y0 + 1000, 200)], { height: 30, id: 'c' }, 'c'),
      crosses: true,
    };
    worker.held = ({ x }) =>
      x === home.x ? { buildings: [inside, piece], parts: [] } : { buildings: [piece], parts: [] };
    const boxes = async (children: TileId[], beside: TileId[]) => {
      worker.posted = [];
      await coarse({ type: 'coarse', id: 1, tile, level: 'L2', ...basis, children, beside });
      return (worker.posted[0] as CoarseResult).stats.buildings;
    };
    expect(await boxes([], [out])).toBe(0);
    // Only a piece of the other is known.
    expect(await boxes([home], [])).toBe(1);
    expect(await boxes([home], [out])).toBe(2);
  });

  it('gives towns a look where a level has no footprints', async () => {
    stubCanvas();
    for (const [level, z] of [
      ['L3', 10],
      ['L4', 8],
      ['L5', 6],
    ] as const) {
      const far = { z, x: tile.x >> (12 - z), y: tile.y >> (12 - z) };
      const span = WORLD / 2 ** z;
      const town = polygon([square(far.x * span, far.y * span, span / 2)], { subtype: 'urban' });
      worker.base = { ...emptyBase, landCover: [town] };
      worker.footprints = [];
      worker.posted = [];
      await coarse({ type: 'coarse', id: 1, tile: far, level, ...basis });
      const { built } = worker.posted[0] as CoarseResult;
      expect(built!.urban.slice(0, 4)).toEqual([1, 1, 0, 0]);
      expect(built!.missing[0]).toBe(worldSheet['urban.built-missing']);
      expect(built!.town.painting.buildings.length).toBeGreaterThan(30);
    }
  });
});

describe('the result', () => {
  it('is what a tile’s layer is made from', () => {
    // Checked by the compiler: TileLayers.make takes a TileResult.
    const asTile = (result: CoarseResult): TileResult => result;
    expect(asTile).toBeTypeOf('function');
  });
});
