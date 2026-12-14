import { expect, test } from '@playwright/test';
import {
  button,
  chooseLook,
  expectQuality,
  look,
  lookOption,
  pageErrors,
  stateHash,
} from './helpers';

// TASK-525: a viewer with nothing stored. The other specs open in Standard (standard-look.ts).
test.use({ storageState: { cookies: [], origins: [] } });

test('V525 a first visit opens 3D in the model city, and Standard stays chosen', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-style', 'model', { timeout: 120_000 });
  await look(page);
  // TASK-531: Look's Style row; the first visit reads as Balanced, not modified.
  await expect(lookOption(page, 'Style', 'Model city')).toHaveAttribute('aria-pressed', 'true');
  await expectQuality(page, 'Balanced');

  await lookOption(page, 'Style', 'Standard').click();
  await expect(view).toHaveAttribute('data-style', 'standard');
  await page.reload();
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  await button(page, '3D').click();
  await expect(view).toHaveAttribute('data-style', 'standard');
  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});

// TASK-538 (owner 2026-12-14): settings stored before it move to the model city once, at their
// quality; a preset keeps the style's look, and a style keeps the preset.
test('V538 stored settings move to the model city once; presets and styles keep each other', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A Standard viewer at Low, with a fixed evening, from before TASK-538.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v538'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({
          shadows: false,
          shadowResolution: 1024,
          style: 'standard',
          mode: 'fixed',
          time: '17:30',
        }),
      );
    sessionStorage.setItem('v538', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-style', 'model', { timeout: 120_000 });
  await expect(view).toHaveAttribute('data-quality', /"shadowResolution":1024/);
  // Low in the model city keeps its tone curve, sky and haze.
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"agx","sky":true,"haze":true/);
  await expect(view).toHaveAttribute('data-lighting', /"mode":"fixed"/);
  await look(page);
  await expect(lookOption(page, 'Style', 'Model city')).toHaveAttribute('aria-pressed', 'true');
  await expectQuality(page, 'Low');

  await chooseLook(page, 'Quality', 'High');
  await expect(view).toHaveAttribute('data-quality', /"shadowResolution":4096/);
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"agx"/);
  await expectQuality(page, 'High');
  await chooseLook(page, 'Style', 'Standard');
  await expect(view).toHaveAttribute('data-style', 'standard');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"highlights"/);
  await expect(view).toHaveAttribute('data-quality', /"shadowResolution":4096/);
  await expectQuality(page, 'High');

  // Moved once: Standard, chosen afterwards, stays.
  await page.reload();
  await expect(button(page, 'Play')).toBeEnabled();
  await button(page, '3D').click();
  await expect(view).toHaveAttribute('data-style', 'standard', { timeout: 120_000 });
  await expectQuality(page, 'High');
  expect(errors).toEqual([]);
});
