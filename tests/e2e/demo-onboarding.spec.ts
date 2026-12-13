import { expect, test, type Locator, type Page } from '@playwright/test';
import { button, clickVehicle, pageErrors, panelTab, runAction } from './helpers';

// TASK-534: the three-step tour (Watch, Look around, Panels) that replaced the 8-step hints.

const tour = (page: Page) => page.getByRole('region', { name: 'Tour' });

/** Help › Show the tour, there while the tour is not on screen. */
const showTour = (page: Page) => runAction(page, 'Show the tour');

/** The ring sits around the control the step is about, and the card's arrow points at it: the
 *  card stands under the control, or over it where there is no room below. */
async function pointsAt(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  await expect
    .poll(async () => {
      const ring = (await page.locator('.tour-ring').boundingBox())!;
      const box = (await target.boundingBox())!;
      return [ring.x - box.x, ring.y - box.y, ring.width - box.width, ring.height - box.height].map(
        Math.round,
      );
    })
    .toEqual([-3, -3, 6, 6]);
  const card = (await tour(page).boundingBox())!;
  const box = (await target.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(card.y >= box.y + box.height || card.y + card.height <= box.y).toBe(true);
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
  expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
}

const runControls = (page: Page) => page.getByRole('group', { name: 'Run controls' });
const viewSwitch = (page: Page) => page.getByRole('group', { name: 'View', exact: true });
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Panels' });

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`the tour shows its three steps once at ${viewport.width} × ${viewport.height}`, async ({
    page,
  }, info) => {
    const errors = pageErrors(page);
    await page.setViewportSize(viewport);
    await page.goto('/?city=grid5x5');
    await expect(button(page, 'Play')).toBeEnabled();
    // Test builds start without the tour; the query opens it.
    await expect(tour(page)).toBeHidden();
    await expect(showTour(page)).toHaveCount(1);

    await page.goto('/?hints&city=grid5x5');
    await expect(button(page, 'Play')).toBeEnabled();
    const shot = (step: number) =>
      page.screenshot({ path: info.outputPath(`tour-${viewport.width}-${step}.png`) });

    await expect(tour(page)).toContainText('1 / 3');
    await expect(tour(page)).toContainText('Watch');
    await expect(tour(page)).toContainText('The day runs from 07:00.');
    await expect(showTour(page)).toHaveCount(0);
    await pointsAt(page, runControls(page));
    await shot(1);
    // Doing what a step shows moves on.
    await button(page, 'Play').click();

    await expect(tour(page)).toContainText('2 / 3');
    await expect(tour(page)).toContainText('Look around');
    await pointsAt(page, viewSwitch(page));
    await shot(2);
    await tour(page).getByRole('button', { name: 'Next' }).click();

    await expect(tour(page)).toContainText('3 / 3');
    await expect(tour(page)).toContainText('Look sets the style, light and weather');
    await expect(tour(page).getByRole('button', { name: 'Skip' })).toHaveCount(0);
    await pointsAt(page, tabs(page));
    await shot(3);
    await panelTab(page, 'Show').click();
    await expect(tour(page)).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('cityflows.tour'))).toBe('done');

    await page.goto('/?city=grid5x5');
    await expect(button(page, 'Play')).toBeEnabled();
    await page.waitForTimeout(500);
    await expect(tour(page)).toBeHidden();
    await expect(showTour(page)).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test('the tour can be skipped and reopened from Help @smoke', async ({ page }) => {
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await button(page, 'Help').click();
  await showTour(page).click();
  await expect(tour(page)).toContainText('Watch');
  await tour(page).getByRole('button', { name: 'Skip' }).click();
  await expect(tour(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('cityflows.tour'))).toBe('done');

  // Selecting something is what the second step shows.
  await page.evaluate(() => window.cityflows!.resetTour!());
  await tour(page).getByRole('button', { name: 'Next' }).click();
  await expect(tour(page)).toContainText('Look around');
  await button(page, 'Play').click();
  await expect
    .poll(() => page.evaluate(() => window.cityflows!.drawnSnapshot!()?.count ?? 0))
    .toBeGreaterThan(0);
  const id = await page.evaluate(() => window.cityflows!.drawnSnapshot!()!.id[0]!);
  await clickVehicle(page, id);
  await expect(tour(page)).toContainText('Panels');
  await tour(page).getByRole('button', { name: 'Done' }).click();
  await expect(tour(page)).toBeHidden();
  await expect(showTour(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});
