import { expect, test } from '@playwright/test';
import { button, pageErrors } from './helpers';

// TASK-530: a visit without `?city=` gets the front page: ten cards, no app code. A card opens the
// city in the app at `?city=<id>`; the Docs link opens the docs page.
test('T530 the front page lists the places without the app, and a card opens the city', async ({
  page,
}) => {
  const errors = pageErrors(page);
  const scripts: { url: string; bytes: number }[] = [];
  const recording = { on: true };
  page.on('response', async (response) => {
    if (!recording.on || response.request().resourceType() !== 'script') return;
    scripts.push({ url: response.url(), bytes: (await response.body()).length });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.locator('.card')).toHaveCount(10);
  await expect(page.locator('.cards.city .card')).toHaveCount(6);
  await expect(page.locator('.cards.airport .size.large')).toHaveCount(3);
  await expect(page.getByRole('link', { name: 'Open Freiburg in 3D' })).toBeVisible();
  recording.on = false;
  // The front page's own script is a few kilobytes: the app's bundle is not fetched.
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.reduce((sum, { bytes }) => sum + bytes, 0)).toBeLessThan(10_000);
  expect(await page.evaluate(() => window.cityflows)).toBeUndefined();

  await page.getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Using / })).toBeVisible();
  await page.getByRole('link', { name: 'Cities', exact: true }).click();

  await page.locator('.card a', { hasText: 'Freiburg im Breisgau' }).click();
  await expect(page).toHaveURL(/\/\?city=freiburg$/);
  await expect(page.locator('#site')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Freiburg im Breisgau', exact: true }),
  ).toBeVisible();
  await expect(button(page, 'Play')).toBeEnabled();
  expect(errors).toEqual([]);
});
