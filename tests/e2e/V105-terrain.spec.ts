import { expect, test } from '@playwright/test';
import { button, city, pageErrors, toggleLayers } from './helpers';
import { fixtureTerrain } from './terrain-fixture';
import { placeCamera } from '../../bench/geometry-shots';
import { encode } from 'fast-png';

test('@smoke V105 wizard terrain drapes 3D, shades 2D and toggles back to the plain city', async ({
  page,
}, info) => {
  test.setTimeout(420_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://**/*', (route) => route.abort());
  const tile = Buffer.from(
    encode({ width: 1, height: 1, channels: 3, data: new Uint8Array([244, 241, 231]) }),
  );
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: tile,
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  await fixtureTerrain(page, 'fixtures/osm/sindelfingen-a81.osm');
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  async function importCity(terrain: boolean) {
    await button(page, 'Import').click();
    const dialog = page.getByRole('dialog', { name: 'Import city' });
    await dialog.getByLabel('OSM file').setInputFiles('fixtures/osm/sindelfingen-a81.osm');
    await dialog.getByLabel('Include terrain').setChecked(terrain);
    await button(page, 'Import roads').click();
    await expect(dialog.getByRole('region', { name: 'Import diagnostics' })).toContainText(
      '0 errors',
      { timeout: 60_000 },
    );
    if (terrain)
      await expect(dialog.getByRole('region', { name: 'Import diagnostics' })).toContainText(
        'AWS Terrain Tiles',
      );
    await button(page, 'Continue').click();
    await button(page, 'Accept city').click();
    await expect(dialog).toBeHidden({ timeout: 120_000 });
    await opened();
  }
  /** TASK-551: since TASK-529 the wizard closes once the city's traffic is loaded, while the map
   * is still drawn and, in 3D, the 3D view built behind the "Opening" strip; the build starts by
   * aiming the 3D camera at the new city, over any view the test set before. */
  async function opened() {
    await expect(page.locator('[aria-label^="Opening "]')).toHaveCount(0, { timeout: 120_000 });
  }
  await importCity(true);
  const imported = await city(page);
  expect(imported.terrain).toBeDefined();
  const { terrain, ...network } = imported;
  expect(terrain!.cols).toBe(169);
  await toggleLayers(page);
  const layers = page.getByRole('region', { name: 'Map layers' });
  // Labels (TASK-183) place once the camera settles, so frames right after a camera move differ.
  for (const name of ['Basemap', 'Places', 'Entrances and exits'])
    await layers.getByLabel(name, { exact: true }).uncheck();
  await layers.getByRole('switch', { name: 'All labels layers' }).uncheck();
  const toggle = layers.getByLabel('Terrain', { exact: true });
  await expect(toggle).toBeChecked();
  await toggleLayers(page);
  await placeCamera(page, [0, 0], 0.27);
  const map = page.getByLabel('City map', { exact: true });
  await expect(map).toHaveAttribute('data-terrain', 'true');
  const shaded = await map.screenshot({ path: info.outputPath('sindelfingen-hillshade.png') });
  await toggleLayers(page);
  await toggle.uncheck();
  await toggleLayers(page);
  await expect(map).toHaveAttribute('data-terrain', 'false');
  const plain2D = await map.screenshot();
  expect(shaded.equals(plain2D)).toBe(false);
  await button(page, '3D').click();
  const three = page.getByLabel('3D city view', { exact: true });
  // A cold software WebGL context can outlast the ordinary 20 s assertion budget.
  await expect(three).toHaveAttribute('data-view', '3d', { timeout: 120_000 });
  await expect(three).toHaveAttribute('data-terrain', 'false');
  // The build that set data-terrain began this view's opening stage; it ends with the build.
  await opened();
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 66, y: 203 }, 3, 35, 55));
  const flat = await windowFrames();
  await toggleLayers(page);
  await toggle.check();
  await toggleLayers(page);
  await expect(three).toHaveAttribute('data-terrain', 'true');
  const relief = await windowFrames();
  expect(relief[0]).not.toBe(flat[0]);
  await three.screenshot({ path: info.outputPath('sindelfingen-3d-terrain.png') });
  const bounds = (await three.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(bounds.x + bounds.width / 2 + 120, bounds.y + bounds.height / 2 - 40, {
    steps: 8,
  });
  await page.mouse.up({ button: 'right' });
  expect((await windowFrames())[0]).not.toBe(relief[0]);
  await three.screenshot({ path: info.outputPath('sindelfingen-orbit.png') });
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 66, y: 203 }, 6, 30, -65));
  await three.screenshot({ path: info.outputPath('sindelfingen-bridge.png') });
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 66, y: 203 }, 3, 35, 55));
  await toggleLayers(page);
  await toggle.uncheck();
  await toggleLayers(page);
  await expect(three).toHaveAttribute('data-terrain', 'false');
  await settlesTo(flat[0]);
  await toggleLayers(page);
  await toggle.check();
  await layers.getByLabel('Basemap', { exact: true }).check();
  await toggleLayers(page);
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 0, y: 0 }, 0.04, 45));
  await expect.poll(() => three.getAttribute('data-tiles').then(Number)).toBeGreaterThan(0);
  await three.screenshot({ path: info.outputPath('wide-basemap-terrain.png') });
  await toggleLayers(page);
  await toggle.uncheck();
  await layers.getByLabel('Basemap', { exact: true }).uncheck();
  await toggleLayers(page);
  await importCity(false);
  expect(await city(page)).toEqual(network);
  await expect(three).toHaveAttribute('data-terrain', 'false');
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 66, y: 203 }, 3, 35, 55));
  await settlesTo(flat[0]);
  expect(errors).toEqual([]);

  /** TASK-537: since TASK-529 the 3D view is rebuilt part by part after an import or a layer
   * change, so on a slow software GPU the frame two animation frames later can still be part
   * way; wait until it is the exact frame again. */
  async function settlesTo(frame: string | undefined) {
    await expect
      .poll(async () => (await windowFrames())[0], { timeout: 60_000, intervals: [250, 500, 1000] })
      .toBe(frame);
  }

  async function windowFrames() {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    return page.evaluate(() => window.cityflows!.capture3D!());
  }
});
