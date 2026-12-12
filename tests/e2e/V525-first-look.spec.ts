import { expect, test } from '@playwright/test';
import { button, pageErrors, sidebarSection, stateHash } from './helpers';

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
  await (await sidebarSection(page, 'Visual quality')).click();
  const style = page
    .getByRole('region', { name: 'Visual quality' })
    .getByLabel('Style', { exact: true });
  await expect(style).toHaveValue('model');

  await style.selectOption('standard');
  await expect(view).toHaveAttribute('data-style', 'standard');
  await page.reload();
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  await button(page, '3D').click();
  await expect(view).toHaveAttribute('data-style', 'standard');
  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
