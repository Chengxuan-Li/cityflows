import { expect, test, type Page } from '@playwright/test';
import type { Vec2 } from '../../src/geo/vec2';
import { button, city, pageErrors } from './helpers';

// TASK-395 in York (full suite: it loads a real city): no ring fits at George Street's n:688, so
// the refusal offers a mini-roundabout; OSM's mini-roundabout at n:209 (TASK-269) is removed with
// one click on its centre and the junction gives priority to the bigger road.

function screen(page: Page, point: Vec2) {
  return page.evaluate((point) => {
    const { left, top } = document
      .querySelector('canvas[aria-label="City map"]')!
      .getBoundingClientRect();
    const p = window.cityflows!.worldToScreen!(point);
    return { x: left + p.x, y: top + p.y };
  }, point);
}

/** Pans the map so `point` is centred and zooms to `pxPerM`. */
async function frame(page: Page, point: Vec2, pxPerM = 6) {
  const box = (await page.getByLabel('City map').boundingBox())!;
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const inside = (p: Vec2) =>
    p.x > box.x + 20 &&
    p.x < box.x + box.width - 20 &&
    p.y > box.y + 20 &&
    p.y < box.y + box.height - 20;
  for (let k = 0; k < 10 && !inside(await screen(page, point)); k++) {
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.wheel(0, 400);
  }
  for (let k = 0; k < 8; k++) {
    const p = await screen(page, point);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(mid.x, mid.y, { steps: 5 });
    await page.mouse.up();
    const [a, b] = [await screen(page, point), await screen(page, { x: point.x + 1, y: point.y })];
    const scale = Math.hypot(b.x - a.x, b.y - a.y);
    if (Math.abs(Math.log2(pxPerM / scale)) < 0.05) break;
    await page.mouse.wheel(
      0,
      Math.round(Math.max(-500, Math.min(500, -300 * Math.log2(pxPerM / scale)))),
    );
  }
  await page.keyboard.press('Escape');
}

const flagged = (page: Page, id: string) =>
  city(page).then((c) => !!c.nodes[id]!.provenance.inferred?.includes('miniRoundabout'));

test('York: the refusal offers a mini-roundabout; an imported one is removed', async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=york');
  await expect(button(page, 'Play')).toBeEnabled({ timeout: 180_000 });
  const york = await city(page);

  const george = york.nodes['n:688']!.pos;
  await frame(page, george);
  await button(page, 'Roundabout').click();
  let c = await screen(page, george);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  const far = await screen(page, { x: george.x + 15, y: george.y - 15 });
  await page.mouse.move(far.x, far.y, { steps: 8 });
  await page.mouse.up();
  const refused = page.getByRole('status', { name: 'Roundabout refused' });
  await expect(refused).toContainText('No roundabout fits here');
  await page.screenshot({ path: info.outputPath('york-refusal.png') });
  await refused.getByRole('button', { name: 'Mini-roundabout instead' }).click();
  await expect.poll(() => flagged(page, 'n:688')).toBe(true);
  expect((await city(page)).nodes['n:688']!.control).toBe('yield');

  // Framing drags the map from the point itself: in the Select tool, not the Roundabout tool.
  await button(page, 'Select').click();
  const imported = york.nodes['n:209']!.pos;
  await frame(page, imported, 8);
  await button(page, 'Roundabout').click();
  c = await screen(page, imported);
  await page.mouse.click(c.x, c.y);
  await expect.poll(() => flagged(page, 'n:209')).toBe(false);
  const junction = (await city(page)).nodes['n:209']!;
  expect(junction.control).toBe('yield');
  expect(junction.minorRoads.map((id) => york.roads[id]!.roadClass)).toEqual(['residential']);
  await page.screenshot({ path: info.outputPath('york-removed.png') });
  await button(page, 'Undo').click();
  await expect.poll(() => flagged(page, 'n:209')).toBe(true);
  expect(errors).toEqual([]);
});
