import { expect, test } from 'vitest';
import {
  themeLayout,
  themeRow,
  themes,
  themeTexels,
  THEME_TEXELS,
} from '../../src/render3d/themes';

// TASK-573: the UK themes have facades and roofs, and pack into the shader's table.

for (const id of ['uk-terrace', 'back-to-back', 'uk-postwar'] as const)
  test(`T573 ${id} has a facade, a roof and a table row`, () => {
    const theme = themes[id];
    expect(theme.facade && theme.roof && theme.extras).toBeTruthy();
    expect(themeRow(id)).toBeGreaterThan(0);
    const texels = themeTexels(theme.facade!);
    expect(texels).toHaveLength(THEME_TEXELS * 4);
    expect(texels.every(Number.isFinite)).toBe(true);
    const layout = themeLayout(theme.facade!, 7.5, 2, false);
    expect(layout.storeys).toBeGreaterThanOrEqual(1);
  });

test('T573 the terraces are two-storey brick, the estate panels', () => {
  expect(themes['uk-terrace'].facade!.wall.material).toBe('brick');
  expect(themes['back-to-back'].facade!.wall.material).toBe('brick');
  expect(themes['uk-postwar'].facade!.wall.material).toBe('panel');
  expect(themes['uk-postwar'].facade!.balconyLines).toBeDefined();
});
