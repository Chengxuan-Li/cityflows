import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { buildContext } from '../../src/render3d/context';
import { guessRoof } from '../../src/render3d/guessed-roofs';
import { buildingHeights, buildRoof, storeyM, tagTopM } from '../../src/render3d/roofs';
import type { ContextFeature } from '../../src/schema';

// TASK-554: a building with walls keeps at least a storey of them above its min_height, and
// building:levels counts the storeys under the roof (OSM), so a roof sits on them rather than in
// them: no roof lies on the ground.

type Area = Extract<ContextFeature, { kind: 'area' }>;
const rect = (x: number, y: number, w: number, d: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + d },
  { x, y: y + d },
  { x, y },
];
const building = (extra: Partial<Area>): Area => ({
  kind: 'area',
  class: 'building',
  sub: 'house',
  rings: [rect(0, 0, 12, 9)],
  ...extra,
});
const lowest = (g: BufferGeometry) => {
  g.computeBoundingBox();
  return g.boundingBox!.min.y;
};
const highest = (g: BufferGeometry) => {
  g.computeBoundingBox();
  return g.boundingBox!.max.y;
};

describe('TASK-554: a storey of wall under every roof', () => {
  it('sets one level and one roof level as a storey of wall with the roof on it', () => {
    const piece = building({ levels: 1, roof: { shape: 'hipped', levels: 1 } });
    const roof = buildRoof(piece);
    expect(roof.wallHeightM).toBe(storeyM);
    expect(roof.roofHeightM).toBe(3);
    expect(roof.shape).toBe('hipped');
    // The eaves at the wall top, the ridge a roof storey above.
    expect(lowest(roof.roof)).toBeCloseTo(3, 6);
    expect(highest(roof.roof)).toBeCloseTo(6, 6);
    expect(buildingHeights(piece)).toEqual({ wallM: 3, roofM: 3, topM: 6 });
  });

  it('sets a roof with no roof height on the levels at its own pitch', () => {
    const roof = buildRoof(building({ levels: 1, roof: { shape: 'gabled' } }));
    expect(roof.wallHeightM).toBe(3);
    // A 35 degree pitch over the 9 m depth's half.
    expect(roof.roofHeightM).toBeCloseTo(4.5 * Math.tan((35 * Math.PI) / 180), 6);
  });

  it('keeps a mapped height and gives the roof what is left over a storey', () => {
    const roof = buildRoof(building({ heightM: 6, roof: { shape: 'gabled', heightM: 5 } }));
    expect(roof.wallHeightM).toBe(3);
    expect(roof.roofHeightM).toBe(3);
    // A mapped height with room for both is as before.
    const tall = buildRoof(building({ heightM: 12, roof: { shape: 'gabled', heightM: 5 } }));
    expect([tall.wallHeightM, tall.roofHeightM]).toEqual([7, 5]);
  });

  it('raises a height too low for a storey to one, flat', () => {
    const roof = buildRoof(building({ heightM: 2, roof: { shape: 'gabled' } }));
    expect(roof.wallHeightM).toBe(3);
    expect(roof.roofHeightM).toBe(0);
    expect(roof.shape).toBe('flat');
    expect(tagTopM(building({ heightM: 2 }))).toBe(3);
    expect(tagTopM(building({ levels: 0 }))).toBe(3);
    expect(buildRoof(building({ levels: 0 })).wallHeightM).toBe(3);
  });

  it('leaves canopies and carports their heights', () => {
    const canopy = building({
      sub: 'roof',
      heightM: 3.4,
      minHeightM: 3.2,
      roof: { shape: 'gabled' },
    });
    const roof = buildRoof(canopy);
    expect(roof.wallHeightM + roof.roofHeightM).toBeCloseTo(3.4, 9);
    expect(roof.wallHeightM).toBeGreaterThanOrEqual(3.2);
    expect(tagTopM(building({ sub: 'carport', heightM: 2.2 }))).toBe(2.2);
    expect(buildRoof(building({ sub: 'carport', heightM: 2.2 })).wallHeightM).toBe(2.2);
  });

  it('keeps a part its min_height base and a storey above it', () => {
    const part = building({ sub: 'yes', minHeightM: 6, heightM: 7, roof: { shape: 'gabled' } });
    const roof = buildRoof(part);
    expect(roof.wallHeightM).toBe(9);
    expect(roof.shape).toBe('flat');
    const levels = buildRoof(
      building({ sub: 'yes', minHeightM: 6, levels: 4, roof: { shape: 'gabled', levels: 1 } }),
    );
    expect([levels.wallHeightM, levels.roofHeightM]).toEqual([12, 3]);
  });

  it('builds walls, roof and block to the same top in the 3D view', () => {
    const house = building({ levels: 1, roof: { shape: 'hipped', levels: 1 } });
    const shelter = building({
      sub: 'roof',
      rings: [rect(30, 0, 6, 4)],
      roof: { shape: 'flat' },
      minHeightM: 3,
      heightM: 3.4,
    });
    const outline = building({
      sub: 'yes',
      rings: [rect(60, 0, 10, 10)],
      heightM: 12,
      parts: [
        { sub: 'yes', rings: [rect(60, 0, 10, 10)], levels: 2 },
        { sub: 'yes', rings: [rect(60, 0, 10, 5)], minHeightM: 6, heightM: 7 },
      ],
    });
    const context = buildContext([house, shelter, outline], undefined, false);
    const [bungalow, canopy, ...parts] = context.roofs;
    expect(bungalow!.wallM).toBe(3);
    expect(bungalow!.topM).toBe(6);
    // The canopy's slab where it was: its tagged height, from its 3 m clearance.
    expect(canopy!.topM).toBe(3.4);
    // The overhang: from its min_height, a storey of wall.
    const overhang = parts.find((s) => s.piece.minHeightM === 6)!;
    expect(overhang.wallM).toBe(9);
    // The plain buildings' blocks stand to their pieces' tops: the overhang's storey is the tallest.
    expect(highest(context.buildings)).toBe(9);
    const plain = buildContext([house], undefined, false);
    expect(highest(plain.buildings)).toBeCloseTo(6, 6);
    expect(lowest(plain.buildings)).toBeCloseTo(0, 6);
  });

  it('gives a guessed roof the same wall top as the flat roof it replaces', () => {
    for (let i = 0; i < 40; i++) {
      const piece = building({ sub: 'shed', heightM: 2, rings: [rect(i * 13.7, 0, 6, 4)] });
      const guess = guessRoof(piece, 'shingle');
      if (guess) expect(guess.heightM).toBe(3);
    }
  });
});

// TASK-523 with TASK-554: an outbuilding with neither height nor levels stands one storey, its
// roof on it (as building:levels=1); a mapped height or levels still rule it.
describe('TASK-523: an untagged outbuilding is one storey', () => {
  it('draws a flat shed a storey tall and a gabled one with its roof on the storey', () => {
    const flat = building({ sub: 'shed', rings: [rect(0, 0, 4, 3)] });
    expect(tagTopM(flat)).toBe(storeyM);
    expect(buildingHeights(flat)).toEqual({ wallM: storeyM, roofM: 0, topM: storeyM });
    const gabled = building({
      sub: 'garage',
      rings: [rect(0, 0, 6, 3)],
      roof: { shape: 'gabled' },
    });
    const heights = buildingHeights(gabled);
    expect(heights.wallM).toBe(storeyM);
    expect(heights.roofM).toBeGreaterThan(0);
    expect(heights.topM).toBeCloseTo(storeyM + heights.roofM, 6);
  });

  it('keeps a mapped height or levels, and 10 m for any other building', () => {
    expect(tagTopM(building({ sub: 'shed', heightM: 5 }))).toBe(5);
    expect(tagTopM(building({ sub: 'garage', levels: 2 }))).toBe(2 * storeyM);
    expect(tagTopM(building({}))).toBe(10);
  });
});
