import { expect, test } from '@playwright/test';
import { pageErrors } from './helpers';

// TASK-547: `?lab=buildings` opens the Building lab, a chunk of its own: the app draws the lab's
// town in 3D and the panel lists what the rules chose. A change of footprint opens a new town and
// goes into the address; the address opens the same building again. A city does not fetch the lab.
test('T547 the Building lab opens, rebuilds on a change and keeps its settings in the address', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = pageErrors(page);
  const scripts: string[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() === 'script') scripts.push(response.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?lab=buildings');
  const report = page.locator('.lab-results');
  await expect(page.getByRole('heading', { name: 'Building lab' })).toBeVisible();
  await expect(report.getByText('apartments', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  await expect(page.getByLabel('3D city view')).toBeVisible();
  expect(scripts.some((url) => /\/lab-[\w-]+\.js$/.test(url))).toBe(true);

  await page.getByRole('combobox', { name: /^Shape/ }).selectOption('courtyard');
  await expect(page).toHaveURL(/[?&]s=/);
  await expect(report.getByText('Courtyard ring')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  const url = page.url();

  await page.goto(url);
  await expect(page.getByRole('combobox', { name: /^Shape/ })).toHaveValue('courtyard');
  await expect(report.getByText('Courtyard ring')).toBeVisible({ timeout: 60_000 });

  scripts.length = 0;
  await page.goto('/?city=grid5x5');
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 60_000 });
  expect(scripts.some((url) => /\/lab-[\w-]+\.js$/.test(url))).toBe(false);
  expect(errors).toEqual([]);
});
