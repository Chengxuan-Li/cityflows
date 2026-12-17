import { expect, test } from '@playwright/test';
import { pageErrors } from './helpers';

// TASK-564: the Generation lab's Reference mode. The town's fingerprint against its morphology's
// references shows with a verdict; a reference area (real OSM) opens in the same view with its
// own column in the table, and stays there while a parameter change measures the town again.
test('T564 the Generation lab shows a reference area and the fingerprint', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const settings = Buffer.from(JSON.stringify({ morphology: 'medieval', sizeM: 300 })).toString(
    'base64url',
  );
  await page.goto(`/?lab=generation&s=${settings}`);
  const results = page.locator('.lab-results');
  const panel = page.getByRole('region', { name: 'Fingerprint' });
  const idle = () => expect(page.locator('.lab-pending')).toHaveCount(0, { timeout: 90_000 });
  await expect(results.getByRole('heading', { name: 'Medieval town' })).toBeVisible({
    timeout: 90_000,
  });
  const verdict = panel.locator('.genlab-verdict');
  await expect(verdict).toContainText(/\d+ of \d+ in range, core \d of 6/, { timeout: 60_000 });
  await expect(panel.getByRole('rowheader', { name: /Block area, median/ })).toBeVisible();

  // A reference: real OSM in the same view, its values beside the town's.
  await page.getByRole('combobox', { name: 'Show' }).selectOption('regensburg-altstadt');
  await expect(results.getByRole('heading', { name: 'Altstadt, Regensburg' })).toBeVisible({
    timeout: 90_000,
  });
  await idle();
  await expect(panel.getByRole('columnheader', { name: 'Altstadt' })).toBeVisible();
  await expect(page.locator('.genlab-attribution')).toContainText('OpenStreetMap');

  // A parameter change measures the town again; the reference stays in the view.
  const blockArea = panel
    .getByRole('row', { name: /Block area, median/ })
    .getByRole('cell')
    .first();
  const before = await blockArea.textContent();
  await page.getByRole('switch', { name: 'Town fills the area' }).click();
  await expect(blockArea).not.toHaveText(before!, { timeout: 60_000 });
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  await expect(results.getByRole('heading', { name: 'Altstadt, Regensburg' })).toBeVisible();

  // Back to the town.
  await page.getByRole('combobox', { name: 'Show' }).selectOption('');
  await expect(results.getByRole('heading', { name: 'Medieval town' })).toBeVisible({
    timeout: 90_000,
  });
  expect(errors).toEqual([]);
});
