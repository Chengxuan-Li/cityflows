import { expect, test } from 'vitest';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData, OsmTags } from '../../src/importers/osm/parse';
import { styleBits, wallStyle, type Outline } from '../../src/render3d/facade-style';
import {
  THEME_TEXELS,
  themeLayout,
  themeOf,
  themeRow,
  themes,
  themeTexels,
  themeTexture,
} from '../../src/render3d/themes';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { buildingThemes, citySchema } from '../../src/schema';

// TASK-570: the design themes' contract. The importer keeps a theme id from
// `building:architecture` and drops every other value (real cities never carry one); the schema
// takes the id and the city's opt-in; the Model city draws a theme only where the city opts in;
// the shader's table packs each theme's facade in its row; `themeLayout` lays the storeys out as
// the shader's themed branch does.

const positions = new Map([
  [1, { x: 0, y: 0 }],
  [2, { x: 20, y: 0 }],
  [3, { x: 20, y: 10 }],
  [4, { x: 0, y: 10 }],
]);
const bounds = { min: { x: -1, y: -1 }, max: { x: 21, y: 11 } };
const building = (tag: OsmTags): OsmData => ({
  node: [],
  relation: [],
  way: [{ id: 1, nd: [1, 2, 3, 4, 1], tag: { building: 'yes', ...tag } }],
});
const architecture = (value: string) => {
  const [f] = importContext(building({ 'building:architecture': value }), positions, bounds);
  return f?.kind === 'area' ? f.architecture : 'missing';
};

test('T570 the importer keeps theme ids only', () => {
  expect(architecture('haussmann')).toBe('haussmann');
  expect(architecture(' uk-terrace ')).toBe('uk-terrace');
  for (const real of ['gothic', 'baroque', 'modern', 'Haussmann', 'stalinist_neoclassicism'])
    expect(architecture(real)).toBeUndefined();
});

test('T570 the schema takes theme ids and the opt-in, nothing else', () => {
  const [f] = importContext(building({ 'building:architecture': 'machiya' }), positions, bounds);
  const city = grid5x5();
  const parse = (feature: unknown, themes: unknown = 'tagged') =>
    citySchema.safeParse({ ...city, context: { features: [feature], themes } }).success;
  expect(parse(f)).toBe(true);
  expect(parse({ ...f, architecture: 'gothic' })).toBe(false);
  expect(parse(f, 'all')).toBe(false);
});

test('T570 a theme draws only where the city opts in', () => {
  expect(themeOf('haussmann', false)).toBeUndefined();
  expect(themeOf(undefined, true)).toBeUndefined();
  expect(themeOf('haussmann', true)?.theme).toBe(themes.haussmann);
});

test('T570 every theme has its row; Haussmann fills its own', () => {
  expect(buildingThemes.map(themeRow)).toEqual(buildingThemes.map((_, i) => i + 1));
  expect(buildingThemes.length + 1).toBeLessThanOrEqual(64); // six bits in the style code
  const texture = themeTexture();
  expect(texture.image.width).toBe(THEME_TEXELS);
  expect(texture.image.height).toBe(buildingThemes.length + 1);
  const data = texture.image.data as Float32Array;
  const row = (id: (typeof buildingThemes)[number]) =>
    Array.from(
      data.subarray(themeRow(id) * THEME_TEXELS * 4, (themeRow(id) + 1) * THEME_TEXELS * 4),
    );
  expect(row('haussmann')).toEqual(themeTexels(themes.haussmann.facade!).map(Math.fround));
  expect(row('haussmann').length).toBe(THEME_TEXELS * 4);
  // Colours stay exact in float32.
  expect(row('haussmann')[27]).toBe(0x25282a);
  // TASK-571: medieval has its facade now.
  expect(row('medieval').some((v) => v !== 0)).toBe(true);
  texture.dispose();
});

test('T570 the themed storeys: a Haussmann block of seven levels', () => {
  const facade = themes.haussmann.facade!;
  // Ground floor and entresol (two levels) in the 5.4 m base, five storeys over it.
  const mapped = themeLayout(facade, 21.5, 7, false);
  expect(mapped.streetH).toBe(5.4);
  expect(mapped.storeys).toBe(5);
  expect(mapped.pitch).toBeCloseTo((21.5 - 5.4 - 0.3) / 5);
  // No mapped levels: the theme's pitch.
  expect(themeLayout(facade, 20, undefined, false).storeys).toBe(5);
  // On a lower part: no street storey.
  expect(themeLayout(facade, 9.6, undefined, true).streetH).toBe(0);
  // Too low for a storey over the base: all base.
  expect(themeLayout(facade, 7, 2, false).storeys).toBe(0);
});

test('T570 a themed wall carries its row, except on sheds and retail boxes', () => {
  const outline: Outline = {
    sub: 'apartments',
    heightM: 20,
    areaM2: 300,
    commercialLand: false,
    built: 0.6,
    seed: 0.4,
  };
  const theme = { row: themeRow('haussmann'), facade: themes.haussmann.facade! };
  const [, code] = wallStyle(outline, { levels: 7 }, false, 'slate', false, undefined, theme);
  expect(Math.floor(code / styleBits.themed) % 2).toBe(1);
  expect(Math.floor(code / styleBits.theme) % 64).toBe(themeRow('haussmann'));
  expect(code).toBeLessThan(2 ** 24);
  const [, plain] = wallStyle(outline, { levels: 7 }, false, 'slate');
  expect(Math.floor(plain / styleBits.themed) % 2).toBe(0);
  const [, shed] = wallStyle(
    { ...outline, sub: 'industrial' },
    {},
    false,
    'slate',
    false,
    undefined,
    theme,
  );
  expect(Math.floor(shed / styleBits.themed) % 2).toBe(0);
});
