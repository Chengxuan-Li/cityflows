import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Vec2 } from '../../src/geo/vec2';
import { button, city, pageErrors, stateHash } from './helpers';

// TASK-389 phase 2: Sindelfingen's imported rings: select one by its ring road, edit it from the
// inspector (the first edit adopts it), see a refused edit's reason, and remove another with the
// Roundabout tool. Screenshots crop to each ring.

const rings = { r191: { x: -391, y: 310 }, r212: { x: 123, y: 57 }, r1068: { x: -656, y: -7 } };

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
async function frame(page: Page, point: Vec2, pxPerM = 5) {
  // TASK-531: the details panel floats over the map's left side; a drag must start on the map.
  const close = button(page, 'Close inspector');
  if (await close.isVisible()) await close.click();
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

async function shot(page: Page, info: TestInfo, name: string, point: Vec2) {
  const c = await screen(page, point);
  await page.waitForTimeout(400);
  await page.screenshot({
    path: info.outputPath(`${name}.png`),
    clip: { x: c.x - 230, y: c.y - 230, width: 460, height: 460 },
  });
}

/** A point halfway along a road's centreline. */
async function roadMiddle(page: Page, id: string) {
  const line = (await city(page)).roads[id]!.centerline;
  return line[Math.floor(line.length / 2)]!;
}

test('select, edit and remove imported Sindelfingen roundabouts', async ({ page }, info) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=sindelfingen');
  await expect(button(page, 'Play')).toBeEnabled({ timeout: 120_000 });
  const shipped = await stateHash(page);
  const nextId = (await city(page)).nextId;
  const inspector = page.getByRole('complementary', { name: 'Inspector' });

  // Select a ring road: the roundabout section reads the imported ring without changing it.
  await frame(page, rings.r191);
  await shot(page, info, '15-sindelfingen-r191-before', rings.r191);
  await button(page, 'Select').click();
  const road = await screen(page, await roadMiddle(page, 'r:193'));
  await page.mouse.click(road.x, road.y);
  await expect(inspector.getByText('Imported ring', { exact: false })).toBeVisible();
  await inspector.screenshot({ path: info.outputPath('16-imported-ring-inspector.png') });
  expect(await stateHash(page)).toBe(shipped);
  expect((await city(page)).nodes[`n:${nextId}`]).toBeUndefined();

  // The first edit adopts it: two ring lanes. A 25 m ring would reach the building to the north
  // east: refused with the reason.
  await inspector
    .getByRole('group', { name: 'Ring lanes' })
    .getByRole('button', { name: '2' })
    .click();
  await expect
    .poll(async () => (await city(page)).nodes[`n:${nextId}`]?.roundabout?.ringRoads.length)
    .toBe(4);
  await shot(page, info, '17-sindelfingen-r191-two-lanes', rings.r191);
  await page.getByLabel('Radius (m)').fill('25');
  await page.getByLabel('Radius (m)').blur();
  await expect(page.getByRole('alert')).toHaveText(
    'A 25 m ring does not fit here: building 23 m north-east',
  );
  await page.screenshot({ path: info.outputPath('18-refused-building.png') });
  expect((await city(page)).nodes[`n:${nextId}`]!.roundabout!.radiusM).toBe(11.6);

  // A ring too small for two lanes says why and stays as it is.
  await frame(page, rings.r212);
  const small = await screen(page, await roadMiddle(page, 'r:214'));
  await page.mouse.click(small.x, small.y);
  await expect(inspector.getByText('Imported ring', { exact: false })).toBeVisible();
  await inspector
    .getByRole('group', { name: 'Ring lanes' })
    .getByRole('button', { name: '2' })
    .click();
  await expect(page.getByRole('alert')).toHaveText(
    'Two ring lanes need a radius of at least 10 m (this ring has 6.7 m)',
  );
  await page.screenshot({ path: info.outputPath('19-refused-two-lanes.png') });
  expect((await city(page)).roads['r:214']!.lanes).toHaveLength(1);

  // The Roundabout tool shows imported rings' handles; a click on the centre removes one.
  await frame(page, rings.r1068);
  await shot(page, info, '20-sindelfingen-r1068-before', rings.r1068);
  await button(page, 'Roundabout').click();
  await shot(page, info, '21-sindelfingen-r1068-handles', rings.r1068);
  const centre = await page.evaluate(() => {
    const source = window.cityflows!.city!();
    const ids = ['r:1068', 'r:1070', 'r:1071', 'r:1072'];
    // The ring's area centroid, as the tool places its handle (`ringCircle`).
    let area = 0,
      x = 0,
      y = 0;
    const o = source.nodes[source.roads[ids[0]!]!.from]!.pos;
    for (const id of ids) {
      const line = source.roads[id]!.centerline;
      for (let i = 1; i < line.length; i++) {
        const ax = line[i - 1]!.x - o.x,
          ay = line[i - 1]!.y - o.y,
          bx = line[i]!.x - o.x,
          by = line[i]!.y - o.y;
        const cross = ax * by - ay * bx;
        area += cross;
        x += (ax + bx) * cross;
        y += (ay + by) * cross;
      }
    }
    return { x: o.x + x / (3 * area), y: o.y + y / (3 * area) };
  });
  const c = await screen(page, centre);
  await page.mouse.click(c.x, c.y);
  await expect.poll(async () => (await city(page)).roads['r:1068']).toBeUndefined();
  await shot(page, info, '22-sindelfingen-r1068-removed', rings.r1068);
  expect(errors).toEqual([]);
});
