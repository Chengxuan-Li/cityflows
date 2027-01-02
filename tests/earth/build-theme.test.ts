import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import type { TileBuilt, TileFeatures } from '../../src/earth/contract';
import { current } from '../../src/earth/rules';
import { styleBits } from '../../src/render3d/facade-style';
import { themeRow } from '../../src/render3d/themes';
import { building, tile } from './made-up';

const houses = [building('a', 0, 0, 12, 10), building('b', 12, 0, 11, 10, { levels: 4 })];
const named = (theme: 'haussmann' | 'machiya'): TileFeatures =>
  tile(houses.map((house) => ({ ...house, architecture: theme })));

/** The rows of the themes' table that the walls of a tile name, as the facades' shader reads them. */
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

describe('a building that names a design theme', () => {
  it('has walls that name the theme, and roofs that name none', () => {
    expect(rows(buildTile(tile(houses), current))).toEqual([0]);
    expect(rows(buildTile(named('haussmann'), current))).toEqual([0, themeRow('haussmann')]);
    expect(rows(buildTile(named('machiya'), current))).toEqual([0, themeRow('machiya')]);
  });

  it('is drawn otherwise than without one, and the same twice', () => {
    const plain = buildTile(tile(houses), current);
    const themed = buildTile(named('haussmann'), current);
    expect(buildTile(named('haussmann'), current)).toEqual(themed);
    expect([...themed.drawn]).not.toEqual([...plain.drawn]);
    expect(themed.ids).toEqual(plain.ids);
  });

  it('keeps the colours of its theme at the light level', () => {
    const light = (features: TileFeatures) =>
      buildTile(features, current, { detail: 'light' }).meshes.find(
        ({ material }) => material === 'walls',
      )!.colours!;
    expect([...light(named('haussmann'))]).not.toEqual([...light(tile(houses))]);
    expect([...light(named('haussmann'))]).not.toEqual([...light(named('machiya'))]);
  });
});
