import { expect, test } from '@playwright/test';
import { button, pageErrors } from './helpers';

// TASK-488 phase 2: a generated river in 3D lies below the land behind its banks; it follows the
// Surroundings switch and is translucent below ground, as the ground is.
test('T488 a generated river in 3D: banks, the Surroundings switch and below ground', async ({
  page,
}) => {
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() =>
    window.cityflows!.openGenerated({ pattern: 'organic', seed: 1, blocks: 6, river: true }),
  );
  await button(page, '3D').click();
  const map3D = page.getByLabel('3D city view', { exact: true });
  await expect(map3D).toHaveAttribute('data-water-shown', 'true');
  const stats = JSON.parse((await map3D.getAttribute('data-water'))!) as Record<string, number>;
  expect(stats.rings).toBe(1);
  expect(stats.wallM).toBeGreaterThan(0);
  expect(stats.slopeM).toBeGreaterThan(1000);
  await button(page, 'Layers').click();
  const layers = page.getByRole('region', { name: 'Map layers' });
  await layers.getByLabel('Surroundings', { exact: true }).uncheck();
  await expect(map3D).toHaveAttribute('data-water-shown', 'false');
  await layers.getByLabel('Surroundings', { exact: true }).check();
  await expect(map3D).toHaveAttribute('data-water-shown', 'true');
  await button(page, 'Layers').click();
  await page.getByLabel('See below ground', { exact: true }).check();
  await expect(map3D).toHaveAttribute('data-water-opacity', '0.4');
  await page.getByLabel('See below ground', { exact: true }).uncheck();
  await expect(map3D).toHaveAttribute('data-water-opacity', '1');
  expect(errors).toEqual([]);
});
