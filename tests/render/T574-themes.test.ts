import { expect, test } from 'vitest';
import { themeLayout, themeRow, themes, themeTexels } from '../../src/render3d/themes';

// TASK-574: the Americas and Japan themes' data. Each draws a facade and a roof; the Kyoto
// machiya's street storey is lattice and its upper storey the lowest the shader allows; Tokyo's
// storey rails stand over French windows; the US grid's windows are double-hung.

const ids = ['us-grid', 'sprawl', 'tokyo', 'machiya'] as const;

test('T574 every theme has a facade that packs into its row without NaN', () => {
  for (const id of ids) {
    const t = themes[id];
    expect(t.facade, id).toBeDefined();
    expect(t.roof, id).toBeDefined();
    expect(themeRow(id)).toBeGreaterThan(0);
    const texels = themeTexels(t.facade!);
    expect(texels.every(Number.isFinite), id).toBe(true);
  }
});

test('T574 machiya: a lattice street storey under a low upper storey, grey kawara', () => {
  const f = themes.machiya.facade!;
  expect(f.ground.base.kind).toBe('lattice');
  expect(f.storeyM).toBeLessThanOrEqual(2.8);
  const layout = themeLayout(f, f.ground.heightM + f.storeyM + 0.4, 2, false);
  expect(layout.storeys).toBe(1);
  expect(themes.machiya.roof!.pitched).toEqual({ tile: 1 });
  expect(themes.machiya.roof!.items).toMatchObject({ chimney: 0, dormer: 0 });
});

test('T574 tokyo: siding, French windows with rails on the first upper floor', () => {
  const f = themes.tokyo.facade!;
  expect(f.wall.material).toBe('siding');
  expect(f.windows.french).toEqual([0]);
  expect(f.balconettes).toEqual([0]);
});

test('T574 the US grid draws brick with a cornice, sprawl siding over a brick base', () => {
  expect(themes['us-grid'].facade!.wall.material).toBe('brick');
  expect(themes['us-grid'].facade!.corniceM).toBeGreaterThan(0);
  expect(themes.sprawl.facade!.wall.material).toBe('siding');
  expect(themes.sprawl.facade!.windows.panes).toEqual([2, 3]);
});
