import { expect, test } from 'vitest';
import { createEditor } from '../../src/editor';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile, detailAround } from '../../src/network';
import { addImplicitGarages } from '../../src/network/parking';

// TASK-523: a large place opens compiled by detail (ui/store.ts). Opening a city without garages
// adds implicit ones and compiles it again: that compile kept the city whole, so a large place
// without garages lost its walk detail on open.
test('T523 the editor keeps the walk detail when implicit garages change the city', () => {
  const city = grid5x5();
  expect(Object.values(city.parking ?? {}).some((f) => f.kind === 'garage')).toBe(false);
  const garaged = { ...city, parking: { ...city.parking } };
  addImplicitGarages(garaged);
  expect(garaged.nextId).not.toBe(city.nextId);

  const detail = detailAround({ x: 60, y: 60 }, 100, 100);
  const opened = compile(city, undefined, { detail });
  if (!opened.ok) throw new Error('compile');
  expect(opened.compiled.detail).toBeDefined();
  const editor = createEditor(city, opened);
  expect(Object.values(editor.city.parking ?? {}).some((f) => f.kind === 'garage')).toBe(true);
  expect(editor.compiled.detail).toEqual(opened.compiled.detail);
  // The walk of the detail, as the city with its garages compiles by it.
  const direct = compile(editor.city, undefined, { detail });
  if (!direct.ok) throw new Error('compile');
  expect(editor.compiled.walk.links.length).toBe(direct.compiled.walk.links.length);
  expect(editor.compiled.walk.links.length).toBeLessThan(
    (compile(editor.city) as { compiled: { walk: { links: unknown[] } } }).compiled.walk.links
      .length,
  );
});
