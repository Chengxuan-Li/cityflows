import { expect, test } from '@playwright/test';
import { pageErrors, serveTilesRoot } from './helpers';

// TASK-732: the tiled page's loading status is docked in the map's bottom-left corner, not over
// the view: the stage in words in a polite live region, a bar; it reaches "Done" once the view is
// complete and the cars run, when the time of day is usable, and then goes. On a release root on
// disk named by CITYFLOWS_TILED_ROOT (as T712), skipped without one.

const root = process.env.CITYFLOWS_TILED_ROOT;

test('T732 the loading status sits in the corner, reaches Done and goes', async ({ page }) => {
  test.skip(
    !root,
    'CITYFLOWS_TILED_ROOT names no tiles root (the A2 tiles are not in the repository)',
  );
  test.setTimeout(300_000);
  const errors = pageErrors(page);
  await serveTilesRoot(page, root!, '/t732-tiles/');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?city=a2&tiled&view=3d&tiles=/t732-tiles/');
  const chip = page.locator('.load-status');
  await expect(chip).toBeVisible({ timeout: 120_000 });
  await expect(chip.getByRole('status')).toHaveText(/^Loading /);
  await expect(chip.getByRole('progressbar', { name: 'Loading the region' })).toBeVisible();
  // In the map's bottom-left corner, clear of the view's middle.
  const map = (await page.locator('main.map-view').boundingBox())!;
  const box = (await chip.boundingBox())!;
  expect(box.x).toBeLessThan(map.x + map.width / 4);
  expect(box.y).toBeGreaterThan(map.y + (map.height * 3) / 4);
  await expect(page.getByText('Loading the region…')).toHaveCount(0);
  // The stages as they change (the "Done" a moment only).
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { t732: string[] }).t732 = seen;
    const note = () => {
      const chip = document.querySelector<HTMLElement>('.load-status');
      const at = chip
        ? `${chip.dataset.stage}:${chip.querySelector('[role=status]')!.textContent}`
        : 'gone';
      if (seen[seen.length - 1] !== at) seen.push(at);
    };
    note();
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-stage'],
    });
  });
  // The view complete and the cars running: Done, then gone, the time of day usable.
  await expect(chip).toHaveCount(0, { timeout: 240_000 });
  const seen = await page.evaluate(() => (window as unknown as { t732: string[] }).t732);
  expect(seen.slice(-2)).toEqual(['done:Done', 'gone']);
  expect(
    seen.slice(0, -2).every((at) => /^(buildings|streets|ground|traffic):Loading /.test(at)),
  ).toBe(true);
  await expect(page.locator('.day-time input[type="range"]')).toBeEnabled();
  const stats = await page.evaluate(() => {
    const s = window.cityflowsTiled!.stats();
    return { timeS: s.timeS, view: s.view3d!.view };
  });
  expect(stats.timeS).not.toBeNull();
  expect(stats.view.pending).toBe(0);
  expect(errors).toEqual([]);
});
