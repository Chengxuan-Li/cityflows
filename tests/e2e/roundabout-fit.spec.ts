import { expect, test, type Page } from '@playwright/test';
import type { Vec2 } from '../../src/geo/vec2';
import { button, city, pageErrors, mapReady } from './helpers';

// TASK-389 phase 3: the Roundabout tool shows the largest ring that fits while dragging, builds it
// when the drag goes past, and builds compact rings down to 13 m outer radius.

const centre = { x: 240, y: 240 };

function screen(page: Page, point: Vec2) {
  return page.evaluate((point) => {
    const { left, top } = document
      .querySelector('canvas[aria-label="City map"]')!
      .getBoundingClientRect();
    const p = window.cityflows!.worldToScreen!(point);
    return { x: left + p.x, y: top + p.y };
  }, point);
}

test('drag past the limit, see why, and get the largest ring; then a compact one', async ({
  page,
}, info) => {
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await button(page, 'Roundabout').click();
  const c = await screen(page, centre);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  const far = await screen(page, { x: 240 + 70 * Math.SQRT1_2, y: 240 - 70 * Math.SQRT1_2 });
  await page.mouse.move(far.x, far.y, { steps: 10 });
  const status = page.getByRole('status', { name: 'Roundabout size' });
  await expect(status).toHaveText(
    '70 m does not fit: max 52 m (arm r:52 is 120 m to a junction of 4 arms (n:8)). Release builds 52 m',
  );
  await page.screenshot({ path: info.outputPath('live-limit.png') });
  await page.mouse.up();
  await expect.poll(async () => (await city(page)).nodes['n:13']!.roundabout?.radiusM).toBe(52);
  await expect(status).toBeHidden();

  // Remove it (a click on its centre), then drag a compact ring: 13 m to its outer edge.
  await mapReady(page);
  await page.mouse.click(c.x, c.y);
  await expect.poll(async () => (await city(page)).nodes['n:13']!.roundabout).toBeUndefined();
  await mapReady(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  const near = await screen(page, { x: 240 + 5, y: 240 });
  await page.mouse.move(near.x, near.y, { steps: 5 });
  await expect(status).toHaveText('Radius 11.25 m · fits up to 52 m');
  await page.mouse.up();
  await expect.poll(async () => (await city(page)).nodes['n:13']!.roundabout?.radiusM).toBe(11.25);
  await page.mouse.move(c.x + 300, c.y + 300);
  await page.mouse.wheel(0, -600);
  await page.screenshot({ path: info.outputPath('compact.png') });
  expect(errors).toEqual([]);
});
