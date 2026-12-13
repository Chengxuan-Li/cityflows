import { expect, test } from '@playwright/test';
import { button, expectQuality, look, lookOption, pageErrors, stateHash } from './helpers';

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
