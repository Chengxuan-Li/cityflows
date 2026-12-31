import { expect, test, type Page } from '@playwright/test';
import type { Vec2 } from '../../src/geo/vec2';
import { button, city, pageErrors, mapReady } from './helpers';

// TASK-395: where no ring fits, the Roundabout tool's refusal offers a mini-roundabout in one
// click; a click on a mini-roundabout's centre removes it. On the grid, a 52 m ring at the centre
// leaves its neighbour n:8 no room for a ring of its own.

function screen(page: Page, point: Vec2) {
  return page.evaluate((point) => {
    const { left, top } = document
      .querySelector('canvas[aria-label="City map"]')!
      .getBoundingClientRect();
    const p = window.cityflows!.worldToScreen!(point);
    return { x: left + p.x, y: top + p.y };
  }, point);
}
const mini = (page: Page, id: string) =>
  city(page).then(
    (c) =>
      c.nodes[id]!.control === 'yield' &&
      !!c.nodes[id]!.provenance.inferred?.includes('miniRoundabout'),
  );

test('a refused ring offers a mini-roundabout; a click on its centre removes it', async ({
  page,
}, info) => {
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() =>
    window.cityflows!.commit!({ kind: 'addRoundabout', nodeId: 'n:13', radiusM: 52 }),
  );
  await expect.poll(async () => (await city(page)).nodes['n:13']!.roundabout?.radiusM).toBe(52);

  await button(page, 'Roundabout').click();
  await mapReady(page);
  const c = await screen(page, { x: 240, y: 120 });
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  const far = await screen(page, { x: 240 + 20, y: 120 - 20 });
  await page.mouse.move(far.x, far.y, { steps: 8 });
  await expect(page.getByRole('status', { name: 'Roundabout size' })).toHaveText(
    /^No roundabout fits here: arms r:\d+ and r:\d+ meet at too sharp an angle$/,
  );
  await page.mouse.up();
  const refused = page.getByRole('status', { name: 'Roundabout refused' });
  await expect(refused).toContainText('No roundabout fits here');
  await page.screenshot({ path: info.outputPath('refusal-offers-mini.png') });
  await refused.getByRole('button', { name: 'Mini-roundabout instead' }).click();
  await expect.poll(() => mini(page, 'n:8')).toBe(true);
  await expect(refused).toBeHidden();
  const edited = await city(page);
  const entries = Object.values(edited.roads).filter((road) => road.to === 'n:8');
  expect([...edited.nodes['n:8']!.minorRoads].sort()).toEqual(entries.map((r) => r.id).sort());

  // Undo and redo, then a click on its centre removes it.
  await button(page, 'Undo').click();
  await expect.poll(() => mini(page, 'n:8')).toBe(false);
  await button(page, 'Redo').click();
  await expect.poll(() => mini(page, 'n:8')).toBe(true);
  await mapReady(page);
  await page.mouse.click(c.x, c.y);
  await expect.poll(() => mini(page, 'n:8')).toBe(false);
  const junction = (await city(page)).nodes['n:8']!;
  expect(junction.provenance.inferred ?? []).not.toContain('miniRoundabout');
  expect(junction.roundabout).toBeUndefined();
  expect(errors).toEqual([]);
});
