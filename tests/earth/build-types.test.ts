import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { looksOf, typedLook } from '../../src/earth/build/type-looks';
import type { Rules, TileBuilt, TileFeatures } from '../../src/earth/contract';
import { current } from '../../src/earth/rules';
import { ruledBuildings } from '../../src/earth/rules/apply';
import { allTypes, typeNamed } from '../../src/earth/types';
import { lookOf } from '../../src/render3d/building-look';
import { buildContext, type RoofSource } from '../../src/render3d/context';
import { guessRoof } from '../../src/render3d/guessed-roofs';
import { styleBits } from '../../src/render3d/facade-style';
import {
  lookNamed,
  lookRow,
  themeRow,
  themeTexture,
  THEME_TEXELS,
} from '../../src/render3d/themes';
import { buildingThemes } from '../../src/schema';
import type { ContextAreaFeature } from '../../src/schema/city';
import { building, tile } from './made-up';

const houses = [building('a', 0, 0, 12, 10), building('b', 12, 0, 11, 10, { levels: 4 })];
const typed = (type: string): TileFeatures => tile(houses.map((house) => ({ ...house, type })));

/** The rows of the looks' table that the walls of a tile name, as the facades' shader reads them. */
function rows(built: TileBuilt) {
  const style = built.meshes.find(({ material }) => material === 'facades')!.attributes!.wallStyle!
    .array;
  const found = new Set<number>();
  for (let i = 1; i < style.length; i += 2) {
    const code = style[i]!;
    found.add(
      Math.floor(code / styleBits.themed) % 2 ? Math.floor(code / styleBits.theme) % 64 : 0,
    );
  }
  return [...found].sort((a, b) => a - b);
}
/** The roof shape that each building of a tile is given, built as the tile's builder does. */
const shapes = ({ features }: TileFeatures, rules: Rules) =>
  (
    buildContext(
      ruledBuildings(features as ContextAreaFeature[], rules),
      ...([undefined, false, undefined, undefined, false, 'neutral', true, false] as const),
      looksOf(rules),
    ).roofs as RoofSource[]
  ).map(({ piece, verdict, look }) => guessRoof(piece, 'neutral', verdict, look)?.shape ?? 'flat');

describe('the table of looks', () => {
  it('has a row for each type behind the themes, in the order of their ids', () => {
    const ids = allTypes.map(({ id }) => id);
    expect(ids).toEqual([...ids].sort());
    expect(ids.map(lookRow)).toEqual(ids.map((_, i) => buildingThemes.length + 1 + i));
    expect(lookRow('haussmann')).toBe(themeRow('haussmann'));
    expect(lookRow('no such type')).toBe(0);
    expect(lookNamed('no such type')).toBeUndefined();
  });

  it('holds the facade of each type in its row', () => {
    const table = themeTexture();
    const { data, width, height } = table.image as unknown as {
      data: Float32Array;
      width: number;
      height: number;
    };
    expect([width, height]).toEqual([THEME_TEXELS, buildingThemes.length + 1 + allTypes.length]);
    for (const { id, facade } of allTypes) {
      const at = lookRow(id) * THEME_TEXELS * 4;
      // Texel 1: the storey's height and the window's width.
      expect([data[at + 4], data[at + 5]]).toEqual([
        Math.fround(facade.storeyM),
        Math.fround(facade.windows.widthM),
      ]);
    }
  });
});

describe('a building with a type', () => {
  it('has walls that name the row of its type', () => {
    expect(rows(buildTile(tile(houses), current))).toEqual([0]);
    for (const id of ['paris-haussmann', 'kanazawa-machiya', 'nyc-brownstone'])
      expect(rows(buildTile(typed(id), current))).toEqual([0, lookRow(id)]);
  });

  it('is drawn otherwise than another type, and the same twice', () => {
    const paris = buildTile(typed('paris-haussmann'), current);
    expect(buildTile(typed('paris-haussmann'), current)).toEqual(paris);
    expect([...paris.drawn]).not.toEqual([...buildTile(typed('nyc-brownstone'), current).drawn]);
    expect([...paris.drawn]).not.toEqual([...buildTile(tile(houses), current).drawn]);
  });

  it('is drawn as without types where the rules turn them off', () => {
    const off: Rules = { ...current, types: 'none' };
    expect(rows(buildTile(typed('paris-haussmann'), off))).toEqual([0]);
    expect([...buildTile(typed('paris-haussmann'), off).drawn]).toEqual([
      ...buildTile(tile(houses), off).drawn,
    ]);
  });

  it('has the roof shapes of its type', () => {
    // A brownstone's roof is flat, whatever the region's rules.
    const gabled: Rules = { ...current, roofShapes: { gabled: 1 } };
    expect(shapes(tile(houses), gabled)).toEqual(['gabled', 'gabled']);
    expect(shapes(typed('nyc-brownstone'), gabled)).toEqual(['flat', 'flat']);
  });

  it('has the roof of its type where the generator would leave a building flat', () => {
    // All mansards, so that the seed decides nothing.
    const mansards: Rules = { ...current, roofShapes: { mansard: 1 }, changed: ['roofShapes'] };
    const ring = (x: number, y: number, w: number, d: number) => building('', x, y, w, d).rings[0]!;
    const hard = [
      // Taller than 25 m, larger than 1,500 m2, an office, and a block round a courtyard.
      building('tall', 0, 0, 14, 12, { heightM: 31 }),
      building('large', 100, 0, 60, 40, { heightM: 20 }),
      building('office', 200, 0, 14, 12, { heightM: 18, sub: 'office' }),
      {
        ...building('court', 300, 0, 40, 40, { heightM: 20 }),
        rings: [ring(300, 0, 40, 40), [...ring(310, 10, 20, 20)].reverse()],
      },
    ];
    const plain = shapes(tile(hard), mansards);
    expect(plain.filter((shape) => shape === 'mansard')).toHaveLength(0);
    expect(
      shapes(tile(hard.map((house) => ({ ...house, type: 'paris-haussmann' }))), mansards),
    ).toEqual(['mansard', 'mansard', 'mansard', 'mansard']);
  });

  it('follows a rule that the visitor changed before its type', () => {
    const gabled: Rules = { ...current, roofShapes: { gabled: 1 }, changed: ['roofShapes'] };
    expect(shapes(typed('nyc-brownstone'), gabled)).toEqual(['gabled', 'gabled']);
  });
});

describe('the look of a typed building', () => {
  const type = typeNamed('paris-haussmann')!;
  const regional: Rules = {
    ...current,
    roofShapes: { hipped: 1 },
    roofPitchDeg: 40,
    roofColours: [{ colour: '#aa5533', share: 1 }],
    wallColours: [{ colour: '#ddccbb', share: 1 }],
  };

  it("is its type's where nothing was changed: shapes, pitch, and no colours of the rules", () => {
    expect(typedLook(type, regional)).toEqual({
      typed: true,
      roofShapes: type.roof.shapes,
      apartmentRoofShapes: type.roof.shapes,
      roofPitchDeg: type.roof.pitchDeg,
      roofColours: [],
      wallColours: [],
    });
  });

  it('takes each changed rule from the rules, and blocks follow changed houses', () => {
    const changed: Rules = { ...regional, changed: ['roofShapes', 'wallColours'] };
    expect(typedLook(type, changed)).toEqual({
      typed: true,
      roofShapes: { hipped: 1 },
      roofPitchDeg: type.roof.pitchDeg,
      roofColours: [],
      wallColours: regional.wallColours,
    });
  });

  it('is one look for all where types are off, and the type for each otherwise', () => {
    expect(looksOf({ ...regional, types: 'none' })).toEqual(lookOf(regional));
    const each = looksOf(regional);
    expect(typeof each).toBe('function');
    if (typeof each !== 'function') return;
    expect(each({ ref: 'a' })).toEqual(lookOf(regional));
    const house = { ref: 'b', type: type.id };
    expect(each(house)).toEqual(typedLook(type, regional));
    expect(each(house)).toBe(each(house));
  });

  it('is by the rules of each building where an area has rules of its own', () => {
    const area: Rules = { ...regional, roofPitchDeg: 50, changed: ['roofPitchDeg'] };
    const each = looksOf(regional, (ref) => (ref === 'in' ? area : regional));
    if (typeof each !== 'function') throw new Error('one look for all');
    expect(each({ ref: 'in' })).toEqual(lookOf(area));
    expect(each({ ref: 'out' })).toEqual(lookOf(regional));
    const typed = (ref: string) => each({ ref, type: type.id } as { ref: string });
    expect(typed('in')).toEqual(typedLook(type, area));
    expect(typed('in')!.roofPitchDeg).toBe(50);
    expect(typed('out')).toEqual(typedLook(type, regional));
  });
});
