import { expect, test, type Page } from '@playwright/test';
import {
  button,
  chooseLook,
  expectQuality,
  look,
  openPage,
  pageErrors,
  stateHash,
} from './helpers';

// TASK-512: the water in the Visual quality panel. Low draws the flat water as before; reflective
// water and the reflected scene each change the view; the waves move while the view draws and hold
// still otherwise; going back to Low gives the same picture again; none of it reaches the
// simulation.
const frames = (page: Page) => page.evaluate(() => window.cityflows!.capture3D!());
const frame = async (page: Page) => (await frames(page))[1]!;

test('V512 reflective water, the reflected scene and moving waves, and Low stays flat', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the water existed, kept in Standard: stored at TASK-538's version,
  // so it does not move to the model city.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v512'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({ shadows: false, shadowResolution: 1024, style: 'standard', version: 1 }),
      );
    sessionStorage.setItem('v512', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() =>
    window.cityflows!.openGenerated({ pattern: 'organic', seed: 1, blocks: 6, river: true }),
  );
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-water-shown', 'true');
  // Low over the river's middle, pitched low along it so the banks and the sky reflect.
  const river = await page.evaluate(() => {
    // The generated river's water: its left bank, then its right bank backwards (citygen's
    // `riverPolygon`), so the ring's k-th point and its k-th from the end face each other.
    const water = window.cityflows!.city!().context!.features.find(
      (f) => f.kind === 'area' && f.class === 'water',
    );
    if (water?.kind !== 'area') throw new Error('no river');
    const ring = water.rings[0]!.slice();
    const [first, last] = [ring[0]!, ring.at(-1)!];
    if (first.x === last.x && first.y === last.y) ring.pop();
    const k = Math.floor(ring.length / 4);
    const [a, b, c] = [ring[k]!, ring[ring.length - 1 - k]!, ring[k + 1]!];
    return {
      at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      bearing: (Math.atan2(c.x - a.x, -(c.y - a.y)) * 180) / Math.PI,
    };
  });
  await page.evaluate(({ at, bearing }) => window.cityflows!.setView3D!(at, 6, 20, bearing), river);
  await look(page);
  // TASK-531: the water is a quality setting, on Advanced.
  const panel = page.locator('#side-panel');
  await expectQuality(page, 'Low');
  await expect(view).toHaveAttribute('data-water-look', /"reflective":false/);
  const low = await frame(page);

  await openPage(page, 'Advanced');
  const water = panel.getByLabel('Water', { exact: true });
  const scene = panel.getByRole('switch', { name: 'Reflected scene', exact: true });
  await expect(water).toHaveValue('flat');
  await expect(scene).toBeDisabled();

  await water.selectOption('reflective');
  await expect(view).toHaveAttribute('data-water-look', /"reflective":true,"scene":false/);
  await expect(panel.getByText('Set by quality: Low, modified', { exact: true })).toBeVisible();
  const reflective = await frame(page);
  expect(reflective).not.toBe(low);
  // In tests the waves hold still unless the view draws continuously, so pictures repeat.
  expect(await frame(page)).toBe(reflective);

  await expect(scene).toBeEnabled();
  await scene.check();
  await expect(view).toHaveAttribute('data-water-look', /"scene":true/);
  const mirrored = await frame(page);
  expect(mirrored).not.toBe(reflective);
  await expect
    .poll(async () => Number(await view.getAttribute('data-water-reflections')))
    .toBeGreaterThan(0);

  // Close enough to see the river's wind waves (about 0.2 m long on its 80 m fetch; shorter than
  // 4 px they fade into roughness): drawing continuously, they move from one frame to the next.
  await page.evaluate(
    ({ at, bearing }) => window.cityflows!.setView3D!(at, 60, 20, bearing),
    river,
  );
  const [still, stillAgain] = await frames(page);
  expect(stillAgain).toBe(still);
  await page.evaluate(() => (window.cityflowsRenderContinuously = true));
  const [first, second] = await frames(page);
  expect(second).not.toBe(first);
  await page.evaluate(() => (window.cityflowsRenderContinuously = false));
  await page.evaluate(({ at, bearing }) => window.cityflows!.setView3D!(at, 6, 20, bearing), river);

  // The line style keeps its own flat water (the other drawn styles draw their own reflective
  // water since claude/model-city-style, merged 2026-12-11).
  await chooseLook(page, 'Style', 'Linework');
  await expect(view).toHaveAttribute('data-style', 'line');
  await openPage(page, 'Advanced');
  await expect(water).toBeDisabled();
  await expect(view).toHaveAttribute('data-water-look', /"reflective":false/);
  await chooseLook(page, 'Style', 'Standard');
  await expect(view).toHaveAttribute('data-style', 'standard');

  // Back to Low: the same picture as before.
  await chooseLook(page, 'Quality', 'Low');
  await expect(view).toHaveAttribute('data-water-look', /"reflective":false/);
  expect(await frame(page)).toBe(low);

  // Balanced turns reflective water on, with the reflected scene (owner 2026-12-14, TASK-538; it
  // was off in every preset from 2026-12-11).
  await chooseLook(page, 'Quality', 'Balanced');
  await expect(view).toHaveAttribute('data-water-look', /"reflective":true,"scene":true/);
  await openPage(page, 'Advanced');
  await expect(scene).toBeChecked();
  expect(await frame(page)).not.toBe(low);
  await chooseLook(page, 'Quality', 'High');
  await expect(view).toHaveAttribute('data-water-look', /"reflective":true,"scene":true/);
  await openPage(page, 'Advanced');
  await expect(scene).toBeChecked();

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
