import { expect, test, type Page } from '@playwright/test';
import { button, pageErrors, sidebarSection, stateHash } from './helpers';

// TASK-510: the 3D effects in the Visual quality panel. Low draws as before them; each effect
// changes the view; labels draw over the blurred frame; a drawn style takes the focal blur; going
// back to Low gives the same picture again; none of it reaches the simulation.
const frame = (page: Page) => page.evaluate(async () => (await window.cityflows!.capture3D!())[1]!);

test('V510 tone mapping, sky, haze and focal blur change the 3D view, and Low stays as it was', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the effects existed.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v510'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({ shadows: false, shadowResolution: 1024, style: 'standard' }),
      );
    sessionStorage.setItem('v510', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"off"/);
  // Low, pitched toward the horizon so the sky and the haze show.
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 120, y: 120 }, 2.5, 20, 25));
  await (await sidebarSection(page, 'Visual quality')).click();
  const panel = page.getByRole('region', { name: 'Visual quality' });
  const preset = panel.getByLabel('Preset', { exact: true });
  await expect(preset).toHaveValue('low');
  const low = await frame(page);

  await panel.getByRole('button', { name: 'Effects', exact: true }).click();
  const tone = panel.getByLabel('Tone mapping', { exact: true });
  const sky = panel.getByRole('switch', { name: 'Sky', exact: true });
  const haze = panel.getByRole('switch', { name: 'Distance haze', exact: true });
  const blur = panel.getByRole('switch', { name: 'Focal blur', exact: true });
  await expect(tone).toHaveValue('off');
  for (const control of [sky, haze, blur]) await expect(control).not.toBeChecked();

  const seen = [low];
  await tone.selectOption('neutral');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"neutral"/);
  await expect(preset).toHaveValue('custom');
  seen.push(await frame(page));
  for (const control of [sky, haze, blur]) {
    await control.check();
    seen.push(await frame(page));
  }
  await expect(panel.getByRole('slider', { name: 'Blur strength' })).toBeVisible();
  // Every step changed the picture.
  expect(new Set(seen).size).toBe(seen.length);
  // Labels are drawn over the blurred frame, not lost in it: hiding them changes the picture.
  const glyphs = async () =>
    JSON.parse((await view.getAttribute('data-labels')) ?? '{}').glyphs as number;
  await expect.poll(glyphs).toBeGreaterThan(0);
  const labelled = await frame(page);
  const labelsLayer = async (on: boolean) => {
    await button(page, 'Layers').click();
    await page
      .getByRole('region', { name: 'Map layers' })
      .getByLabel('Labels', { exact: true })
      .setChecked(on);
    await button(page, 'Layers').click();
    // The sidebar may have folded the panel meanwhile.
    if (!(await panel.isVisible())) await (await sidebarSection(page, 'Visual quality')).click();
    if (!(await tone.isVisible()))
      await panel.getByRole('button', { name: 'Effects', exact: true }).click();
  };

  await labelsLayer(false);
  await expect.poll(glyphs).toBe(0);
  expect(await frame(page)).not.toBe(labelled);
  await labelsLayer(true);
  await expect.poll(glyphs).toBeGreaterThan(0);

  // A drawn style keeps its look and takes the focal blur.
  await panel.getByLabel('Style', { exact: true }).selectOption('diorama');
  await expect(view).toHaveAttribute('data-style', 'diorama');
  await expect(tone).toBeDisabled();
  const blurred = await frame(page);
  await blur.uncheck();
  expect(await frame(page)).not.toBe(blurred);
  await panel.getByLabel('Style', { exact: true }).selectOption('standard');
  await expect(view).toHaveAttribute('data-style', 'standard');

  // Back to Low: the same picture as before any effect.
  await preset.selectOption('low');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"off"/);
  expect(await frame(page)).toBe(low);

  // Balanced turns the effects that met the frame bar on.
  await preset.selectOption('balanced');
  await expect(view).toHaveAttribute('data-quality', /"shadowResolution":2048/);
  expect(await frame(page)).not.toBe(low);

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
