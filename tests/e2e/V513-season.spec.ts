import { expect, test, type Page } from '@playwright/test';
import { button, pageErrors, sidebarSection, stateHash } from './helpers';

// TASK-513: the season in the Visual quality panel. Low keeps TASK-341's trees and draws no snow;
// from Balanced the trees follow the season (bare in winter) and the snow preset's cover lies on the
// ground and roofs, roads darker; back at Low in clear weather the picture is as before; none of it
// reaches the simulation.
const frame = (page: Page) => page.evaluate(async () => (await window.cityflows!.capture3D!())[1]!);
/** The mean sRGB level of a frame, 0 to 255. */
const brightness = (page: Page, image: string) =>
  page.evaluate(async (src) => {
    const picture = new Image();
    picture.src = src;
    await picture.decode();
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(picture, 0, 0);
    const { data } = context.getImageData(0, 0, picture.width, picture.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
    return sum / (data.length / 4);
  }, image);

test('V513 seasonal trees and snow cover from Balanced; Low stays as it was', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the season existed.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v513'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({ shadows: false, shadowResolution: 1024, style: 'standard' }),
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
  const snowCover = async () =>
    (JSON.parse((await view.getAttribute('data-weather')) ?? '{}') as { snowCover: number })
      .snowCover;
  // Close enough that the trees draw as kits.
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 120, y: 120 }, 4, 45, 25));
  await (await sidebarSection(page, 'Visual quality')).click();
  const panel = page.getByRole('region', { name: 'Visual quality' });
  const preset = panel.getByLabel('Preset', { exact: true });
  await expect(preset).toHaveValue('low');
  await expect.poll(treeLook).toEqual({ season: 'spring', seasonal: false });
  const low = await frame(page);

  await panel.getByRole('button', { name: 'Vegetation', exact: true }).click();
  await panel.getByRole('button', { name: 'Weather', exact: true }).click();
  const season = panel.getByLabel('Foliage season', { exact: true });
  const seasonal = panel.getByRole('switch', { name: 'Seasonal trees', exact: true });
  const snow = panel.getByRole('switch', { name: 'Snow cover', exact: true });
  const weather = panel.getByLabel('Weather', { exact: true });
  for (const control of [seasonal, snow]) await expect(control).not.toBeChecked();

  // Low: the snow preset changes the light and the fall's switch stays off; no snow lies.
  await weather.selectOption('snow');
  await expect.poll(snowCover).toBe(0);
  await expect(preset).toHaveValue('low');

  // Balanced turns both on: the snow lies, brightening the ground and roofs.
  await preset.selectOption('balanced');
  for (const control of [seasonal, snow]) await expect(control).toBeChecked();
  await panel.getByRole('switch', { name: 'Rain and snow', exact: true }).uncheck();
  await expect.poll(snowCover).toBe(1);
  const snowy = await frame(page);
  await snow.uncheck();
  await expect.poll(snowCover).toBe(0);
  const bare = await frame(page);
  expect(snowy).not.toBe(bare);
  expect(await brightness(page, snowy)).toBeGreaterThan((await brightness(page, bare)) + 3);
  await snow.check();
  await expect.poll(snowCover).toBe(1);

  // Winter: the seasonal trees are bare, a different picture from TASK-341's winter crowns.
  await weather.selectOption('clear');
  await season.selectOption('winter');
  await expect.poll(treeLook).toEqual({ season: 'winter', seasonal: true });
  const winter = await frame(page);
  await seasonal.uncheck();
  await expect.poll(treeLook).toEqual({ season: 'winter', seasonal: false });
  expect(await frame(page)).not.toBe(winter);
  await seasonal.check();
  await season.selectOption('autumn');
  await expect.poll(treeLook).toEqual({ season: 'autumn', seasonal: true });
  expect(await frame(page)).not.toBe(winter);

  // Auto follows the phenology: Munich's (the synthetic city's light) 1 November is autumn.
  await season.selectOption('auto');
  await page.evaluate(() => window.cityflows!.setVisual!({ date: '2026-11-01' }));
  await expect.poll(treeLook).toEqual({ season: 'autumn', seasonal: true });
  await expect(panel.locator('p.muted', { hasText: /^Autumn$/ })).toBeVisible();

  // A drawn style keeps its own look: no snow, the switch disabled.
  await weather.selectOption('snow');
  await panel.getByLabel('Style', { exact: true }).selectOption('diorama');
  await expect(view).toHaveAttribute('data-style', 'diorama');
  await expect(snow).toBeDisabled();
  await expect.poll(snowCover).toBe(0);
  await panel.getByLabel('Style', { exact: true }).selectOption('standard');
  await expect(view).toHaveAttribute('data-style', 'standard');

  // Back to the default day, clear, at Low: the same picture as before.
  await page.evaluate(() => window.cityflows!.setVisual!({ date: '2026-03-21' }));
  await weather.selectOption('clear');
  await preset.selectOption('low');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"off"/);
  await expect.poll(treeLook).toEqual({ season: 'spring', seasonal: false });
  await expect.poll(snowCover).toBe(0);
  expect(await frame(page)).toBe(low);

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
