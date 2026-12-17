import { expect, test } from '@playwright/test';
import { pageErrors } from './helpers';

// TASK-556: the Generation lab opens a generated town, switches morphology in place, rerolls its
// styles (the same plan, other tags) and shows the rules of a picked plot; its settings live in
// the address. The towns are small (the least area) to keep CI quick.
test('T556 the Generation lab generates, switches morphology and rerolls', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const settings = Buffer.from(JSON.stringify({ sizeM: 300 })).toString('base64url');
  await page.goto(`/?lab=generation&s=${settings}`);
  const report = page.locator('.lab-results');
  const idle = () => expect(page.locator('.lab-pending')).toHaveCount(0, { timeout: 90_000 });
  await expect(report.getByRole('heading', { name: 'Grid', exact: true })).toBeVisible({
    timeout: 90_000,
  });
  await idle();
  const buildings = report
    .locator('dt', { hasText: 'Buildings' })
    .locator('xpath=following-sibling::dd[1]');
  await expect(buildings).toContainText('apartments');

  // Another morphology: generated, imported and opened in place.
  await page.getByRole('combobox', { name: 'Morphology' }).selectOption('medieval');
  await expect(report.getByRole('heading', { name: 'Medieval town' })).toBeVisible({
    timeout: 90_000,
  });
  await idle();
  await expect(buildings).toContainText('townhouse');
  expect(new URL(page.url()).searchParams.get('lab')).toBe('generation');
  const plots = await report
    .locator('dt', { hasText: 'Plots' })
    .first()
    .locator('xpath=following-sibling::dd[1]')
    .textContent();

  // A reroll keeps the plan and moves the style seed.
  await page.getByRole('button', { name: 'Reroll styles' }).click();
  await expect(page.getByText('style seed 2')).toBeVisible();
  await idle();
  await expect(
    report.locator('dt', { hasText: 'Plots' }).first().locator('xpath=following-sibling::dd[1]'),
  ).toHaveText(plots!);

  // A click in the middle of the map picks a building or a plot and shows its rules.
  const map = page.locator('.lab-map');
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(
    report.getByRole('heading', { name: /^(Building|Plot) \d+$/ }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to the town' }).click();
  await expect(report.getByRole('heading', { name: 'Medieval town' })).toBeVisible();
  expect(errors).toEqual([]);
});
