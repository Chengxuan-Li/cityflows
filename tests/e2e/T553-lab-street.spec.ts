import { expect, test } from '@playwright/test';
import { pageErrors } from './helpers';

// TASK-553: the Building lab's Street camera stands a pedestrian across the street and looks up
// at the building, below the 3D view's usual lowest pitch (10°); a rebuild keeps that view, and
// Overview brings the usual pitch back. In Stock mode it looks along a row.
test('T553 the lab street camera looks from eye height and stays through a rebuild', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const errors = pageErrors(page);
  const view = () => page.evaluate(() => window.cityflows!.view3D!()!);
  // Where a ground point shows, once a frame has drawn the camera where it is now.
  const onScreen = (p: { x: number; y: number }) =>
    page.evaluate(async (p) => {
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      return window.cityflows!.worldToScreen!(p);
    }, p);
  const camera = page.getByRole('group', { name: 'Camera' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?lab=buildings');
  const report = page.locator('.lab-results');
  await expect(report.getByText('apartments', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);

  await camera.getByRole('button', { name: 'Street' }).click();
  const street = await view();
  // Looking up at the building from eye height.
  expect(street.pitch).toBeLessThan(0);
  const spot = { x: street.centre.x, y: street.centre.y };
  const shown = await onScreen(spot);
  expect(shown.x).toBeGreaterThan(0);
  expect(shown.y).toBeGreaterThan(0);

  await page.getByLabel('Storeys', { exact: true }).fill('6');
  await expect(report.getByText('18 m', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  expect(await view()).toEqual(street);
  expect(await onScreen(spot)).toEqual(shown);

  await camera.getByRole('button', { name: 'Overview' }).click();
  expect((await view()).pitch).toBeCloseTo(38, 0);

  await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Stock' }).click();
  await expect(page.getByText('36 buildings', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  await camera.getByRole('button', { name: 'Street' }).click();
  expect((await view()).pitch).toBeLessThan(10);
  expect(errors).toEqual([]);
});
