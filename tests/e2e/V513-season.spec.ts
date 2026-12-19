import { expect, test, type Page } from '@playwright/test';
import {
  button,
  chooseLook,
  expectQuality,
  look,
  openPage,
  pageErrors,
  stateHash,
} from './helpers';

// TASK-513: the season in the Visual quality panel. Low keeps TASK-341's trees; from Balanced the
// trees follow the season (bare in winter); back at Low the picture is as before; none of it
// reaches the simulation. (TASK-513's snow cover was replaced by TASK-524's wet and snowy surfaces,
// V524-wet-snow.spec.ts, when claude/model-city-style merged, 2026-12-11.)
const frame = (page: Page) => page.evaluate(async () => (await window.cityflows!.capture3D!())[1]!);

test('V513 seasonal trees from Balanced; Low stays as it was', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the season existed, kept in Standard: stored at TASK-538's version,
  // so it does not move to the model city.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v513'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({ shadows: false, shadowResolution: 1024, style: 'standard', version: 1 }),
      );
    sessionStorage.setItem('v513', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  const treeLook = async () =>
    JSON.parse((await view.getAttribute('data-tree-look')) ?? '{}') as {
      season: string;
      seasonal: boolean;
    };
  // Close enough that the trees draw as kits.
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 120, y: 120 }, 4, 45, 25));
  await look(page);
  // TASK-531: the season is a Look row; the seasonal trees are quality, on Advanced.
  const panel = page.locator('#side-panel');
  await expectQuality(page, 'Low');
  await expect.poll(treeLook).toEqual({ season: 'spring', seasonal: false });
  const low = await frame(page);

  const season = panel.getByLabel('Foliage season', { exact: true });
  const seasonal = panel.getByRole('switch', { name: 'Seasonal trees', exact: true });
  await openPage(page, 'Advanced');
  await expect(seasonal).not.toBeChecked();

  // Balanced turns the seasonal trees on.
  await chooseLook(page, 'Quality', 'Balanced');
  await openPage(page, 'Advanced');
  await expect(seasonal).toBeChecked();

  // Winter: the seasonal trees are bare, a different picture from TASK-341's winter crowns.
  await look(page);
  await season.selectOption('winter');
  await expect.poll(treeLook).toEqual({ season: 'winter', seasonal: true });
  const winter = await frame(page);
  await openPage(page, 'Advanced');
  await seasonal.uncheck();
  await expect.poll(treeLook).toEqual({ season: 'winter', seasonal: false });
  expect(await frame(page)).not.toBe(winter);
  await seasonal.check();
  await look(page);
  await season.selectOption('autumn');
  await expect.poll(treeLook).toEqual({ season: 'autumn', seasonal: true });
  expect(await frame(page)).not.toBe(winter);

  // Auto follows the phenology: Munich's (the synthetic city's light) 1 November is autumn.
  await season.selectOption('auto');
  await page.evaluate(() => window.cityflows!.setVisual!({ date: '2026-11-01' }));
  await expect.poll(treeLook).toEqual({ season: 'autumn', seasonal: true });
  await expect(season.locator('option[value="auto"]')).toHaveText('Auto: autumn');

  // Back to the default day at Low: the same picture as before.
  await page.evaluate(() => window.cityflows!.setVisual!({ date: '2026-03-21' }));
  await chooseLook(page, 'Quality', 'Low');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"off"/);
  await expect.poll(treeLook).toEqual({ season: 'spring', seasonal: false });
  expect(await frame(page)).toBe(low);

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
