import { expect, test } from 'vitest';
import { themeLayout, themes, themeTexels, THEME_TEXELS } from '../../src/render3d/themes';

// TASK-572: the five estate themes are complete facades that fit the shader's table.

const ids = ['eixample', 'microdistrict', 'hdb', 'condo', 'xiaoqu'] as const;

test.each(ids)('T572 %s has a facade, a roof and extras', (id) => {
  const theme = themes[id];
  expect(theme.facade).toBeDefined();
  expect(theme.roof).toBeDefined();
  expect(theme.extras).toBeTypeOf('function');
  const texels = themeTexels(theme.facade!);
  expect(texels).toHaveLength(THEME_TEXELS * 4);
  for (const v of texels) expect(Number.isFinite(v)).toBe(true);
});

test('T572 the layouts give whole storeys at the estates heights', () => {
  const eix = themes.eixample.facade!;
  expect(themeLayout(eix, 22, 6, false).storeys).toBeGreaterThanOrEqual(4);
  const hdb = themes.hdb.facade!;
  expect(themeLayout(hdb, 15 * 2.9, 15, false).storeys).toBeGreaterThanOrEqual(12);
  expect(themeLayout(themes.condo.facade!, 90, 30, false).streetH).toBe(6);
});
