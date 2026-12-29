import { expect, test, type Page } from '@playwright/test';
import {
  button,
  clickVehicle,
  departVehicle,
  driveEveryone,
  metrics,
  pageErrors,
  setSpeed,
} from './helpers';

// TASK-710: a car picked on the map is followed by the camera in 2D and 3D: the map keeps it in
// the middle of the part the panels leave visible, the panel over the map names it, a drag or
// Escape stops the follow (the car stays selected), and the end of its trip ends the follow with
// a note.

/** Where the drawn snapshot has vehicle `id` on the 2D map, and the middle of the map's part the
 * inspector leaves visible, in canvas pixels; after the drawn snapshot caught up with the run. */
async function centring(page: Page, id: number) {
  const timeS = (await metrics(page)).timeS;
  await expect
    .poll(() => page.evaluate(() => window.cityflows!.drawnSnapshot!()?.timeS))
    .toBe(timeS);
  // A frame or two for the follow to pan to the paused car.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return page.evaluate((id) => {
    const api = window.cityflows!;
    const snapshot = api.drawnSnapshot!()!;
    const i = snapshot.id.subarray(0, snapshot.count).indexOf(id);
    const at = api.worldToScreen!({ x: snapshot.x[i]!, y: snapshot.y[i]! });
    // The map less the docked panels over its sides (map-view.tsx `visibleArea`).
    const map = document.querySelector('canvas[aria-label="City map"]')!.getBoundingClientRect();
    let minX = 0,
      maxX = map.width;
    for (const panel of document.querySelectorAll('#side-panel, #inspector-column')) {
      const box = panel.getBoundingClientRect();
      if (box.width < 1 || box.right <= map.left || box.left >= map.right) continue;
      if (box.left + box.right < map.left + map.right) minX = Math.max(minX, box.right - map.left);
      else maxX = Math.min(maxX, box.left - map.left);
    }
    return { at, middle: { x: (minX + maxX) / 2, y: map.height / 2 } };
  }, id);
}

test('T710 a car is followed in 2D and 3D, and a drag, Escape or its arrival stops it', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await driveEveryone(page);
  await departVehicle(page, 1);
  await clickVehicle(page, 1);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const follow = inspector.getByRole('switch', { name: 'Follow with camera' });
  const panel = page.getByRole('region', { name: 'Following' });
  await follow.check();
  await expect(panel).toContainText(/^(Car|Van|Truck) 1/);
  await expect(panel).toContainText(/\d+ km\/h/);

  // Played at ×5 for a moment, then paused: the map has kept the car in the middle.
  await setSpeed(page, 5);
  await button(page, 'Play').click();
  await page.waitForTimeout(1500);
  await button(page, 'Pause').click();
  const { at, middle } = await centring(page, 1);
  expect(Math.abs(at.x - middle.x)).toBeLessThan(2);
  expect(Math.abs(at.y - middle.y)).toBeLessThan(2);
  await page.screenshot({ path: testInfo.outputPath('follow-2d.png') });

  // A drag pans the map away from it: the follow ends, the car stays selected.
  const map = (await page.getByLabel('City map').boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.75, map.y + map.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width * 0.75 - 60, map.y + map.height * 0.6 - 40, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(panel).toBeHidden();
  await expect(follow).not.toBeChecked();
  await expect(inspector.getByRole('heading', { name: 'Vehicle 1' })).toBeVisible();

  // Followed again in 3D: the view keeps the car in its middle while it drives.
  await follow.check();
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-follow', '1');
  await expect(panel.getByRole('button', { name: 'Chase' })).toBeVisible();
  await button(page, 'Play').click();
  await page.waitForTimeout(1500);
  const shown = await page.evaluate(() => ({
    car: window.cityflows!.vehicleToScreen!(1),
    width: document.querySelector('canvas[aria-label="3D city view"]')!.clientWidth,
    height: document.querySelector('canvas[aria-label="3D city view"]')!.clientHeight,
  }));
  expect(Math.abs(shown.car!.x - shown.width / 2)).toBeLessThan(12);
  expect(Math.abs(shown.car!.y - shown.height / 2)).toBeLessThan(12);
  await page.screenshot({ path: testInfo.outputPath('follow-3d.png') });

  // Escape stops following first; the car stays selected.
  await page.keyboard.press('Escape');
  await expect(view).toHaveAttribute('data-follow', '');
  await expect(panel).toBeHidden();
  await expect(inspector.getByRole('heading', { name: 'Vehicle 1' })).toBeVisible();

  // Followed to the end of its trip: the follow ends with a note.
  await follow.check();
  await button(page, 'Pause').click();
  await page.evaluate(async () => {
    const api = window.cityflows!;
    for (let step = 0; step < 1200; step++) {
      const detail = await api.inspect(1);
      if (detail && !['driving', 'queued_destination'].includes(detail.state)) return;
      await api.step(10);
    }
    throw new Error('Vehicle 1 did not finish its trip within twenty simulated minutes');
  });
  await expect(page.getByRole('status').filter({ hasText: /^(Car|Van|Truck) 1 / })).toContainText(
    /arrived|parked|left the map/,
  );
  await expect(view).toHaveAttribute('data-follow', '');
  expect(errors).toEqual([]);
});
