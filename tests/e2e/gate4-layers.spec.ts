import { expect, test } from '@playwright/test';
import { button, data, panelTab, toggleLayers, toolbarAction } from './helpers';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { City, Scenario } from '../../src/schema';

test('layer toggles leave the simulation unchanged; minute charts show the morning peak', async ({
  page,
}, testInfo) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  const fixture = JSON.parse(
    await readFile(
      new URL('../../fixtures/projects/grid5x5.cityflows.json', import.meta.url),
      'utf8',
    ),
  ) as {
    city: City;
    scenarios: Scenario[];
    manifest: { files: Record<string, string> };
  };
  Object.values(fixture.city.places).find(({ kind }) => kind === 'residential')!.population = 2000;
  // Include the whole departure curve rather than releasing pre-07:00 trips in a startup burst.
  fixture.scenarios[0]!.startS = 6 * 3600;
  fixture.manifest.files['city.json'] = createHash('sha256')
    .update(JSON.stringify(fixture.city))
    .digest('hex');
  fixture.manifest.files['scenarios.json'] = createHash('sha256')
    .update(JSON.stringify(fixture.scenarios))
    .digest('hex');
  await page.getByLabel('Open project').setInputFiles({
    name: 'grid-2000.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture)),
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.cityflows!.metrics().then((metrics) => metrics.trips.pending)),
    )
    .toBe(4000);
  await page.evaluate(() => window.cityflows!.step(6000));
  const hash = await page.evaluate(() => window.cityflows!.hash());
  await toggleLayers(page);
  const layers = page.getByRole('region', { name: 'Map layers' });
  await expect(layers.getByLabel('Road classes', { exact: true })).not.toBeChecked();
  // Wait for the paused snapshot throttle before comparing presentation-only changes.
  await page.waitForTimeout(550);
  const screenshotOptions = {
    // The floating sheet can paint outside its box after a checkbox scrolls into view.
    style: '.layers-sheet { opacity: 0 !important; }',
    mask: [page.locator('#side-panel')],
  };
  const asphalt = await page.getByLabel('City map', { exact: true }).screenshot(screenshotOptions);
  await layers.getByLabel('Road classes', { exact: true }).check();
  await expect
    .poll(async () =>
      (await page.getByLabel('City map', { exact: true }).screenshot(screenshotOptions)).equals(
        asphalt,
      ),
    )
    .toBe(false);
  expect(await page.evaluate(() => window.cityflows!.hash())).toBe(hash);
  await layers.getByLabel('Road classes', { exact: true }).uncheck();
  await expect
    .poll(async () =>
      (await page.getByLabel('City map', { exact: true }).screenshot(screenshotOptions)).equals(
        asphalt,
      ),
    )
    .toBe(true);
  for (const checkbox of await layers.getByRole('checkbox').all()) {
    await checkbox.click();
    expect(await page.evaluate(() => window.cityflows!.hash())).toBe(hash);
    await checkbox.click();
  }
  await toggleLayers(page);
  // TASK-531: the data views are on the Data page.
  await data(page);
  await page.getByLabel('Road speeds', { exact: true }).check();
  await page.getByLabel('Queues', { exact: true }).check();
  await panelTab(page, 'Data').click();
  await page.evaluate(() => window.cityflows!.step(174000)); // Through 11:00, including the falling side.
  const finalHash = await page.evaluate(() => window.cityflows!.hash());
  await data(page);
  const chart = page.getByRole('region', { name: 'Traffic over time' });
  await expect(chart.getByText('Through 11:00 · every simulated minute')).toBeVisible();
  const points = await chart
    .getByRole('img', { name: 'Driving over simulated time', exact: true })
    .locator('polyline')
    .getAttribute('points');
  const values = points!.split(' ').map((point) => point.split(',').map(Number));
  expect(values).toHaveLength(301);
  const peak = values.reduce(
    (best, point, index) => (point[1]! < values[best]![1]! ? index : best),
    0,
  );
  expect(peak).toBeGreaterThan(15);
  expect(peak).toBeLessThan(240); // Morning peak before 10:00; recovered trips can queue past 09:00.
  // TASK-531: the compact plot spans 33 units, not 76: a quarter of its height, as before.
  expect(values[peak]![1]).toBeLessThan(values.at(-1)![1]! - 9);
  expect(await page.evaluate(() => window.cityflows!.hash())).toBe(finalHash);
  await page.screenshot({ path: testInfo.outputPath('morning-chart.png') });
  await data(page);
  await (await toolbarAction(page, 'Restart')).click();
  await page.evaluate((steps) => window.cityflows!.step(steps), peak * 600);
  // Allow the 500 ms snapshot heat throttle to deliver the paused peak frame.
  await page.waitForTimeout(550);
  await page.screenshot({ path: testInfo.outputPath('morning-heat.png') });
  await toggleLayers(page);
  await page.screenshot({ path: testInfo.outputPath('layer-list.png') });
  await toggleLayers(page);
  await expect(layers).toBeHidden();
  await (await toolbarAction(page, 'Restart')).click();
  await data(page);
  // TASK-531: the plots refresh themselves while Data is open.
  await expect(chart.getByText('Run for a simulated minute to see the curves.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('TASK-167 map labels show by default and follow their Layers toggle', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  const map = page.getByLabel('City map', { exact: true });
  const labels = async () =>
    JSON.parse((await map.getAttribute('data-labels')) ?? '{}') as Record<string, number>;
  // The grid's two places, Homes and Offices, under their markers.
  await expect.poll(async () => (await labels()).place).toBe(2);
  // TASK-185: every frame draws only the parts of the label texture that hold glyphs, a small
  // part of the map (a full-size label quad cost 4 to 6% of the frame on a software GPU).
  const drawn = await labels();
  expect(drawn.runs).toBeGreaterThan(0);
  expect(drawn.drawnPx).toBeGreaterThan(0);
  const { width, height } = (await map.boundingBox())!;
  expect(drawn.drawnPx).toBeLessThan(0.1 * width * height);
  const shown = await map.screenshot();
  await toggleLayers(page);
  const toggle = page
    .getByRole('region', { name: 'Map layers' })
    .getByRole('switch', { name: 'All labels layers' });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await toggleLayers(page);
  await expect.poll(async () => (await labels()).glyphs).toBe(0);
  expect((await map.screenshot()).equals(shown)).toBe(false);
  await toggleLayers(page);
  await toggle.check();
  await expect.poll(async () => (await labels()).place).toBe(2);
  expect(errors).toEqual([]);
});
