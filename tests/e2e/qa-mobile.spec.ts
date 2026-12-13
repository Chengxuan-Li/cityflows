import { expect, test, type Locator } from '@playwright/test';
import {
  button,
  city,
  clickVehicle,
  clickWorld,
  closeSidebarOverlay,
  data,
  departVehicle,
  driveEveryone,
  metrics,
  pageErrors,
  panelTab,
  sidebarSection,
  toggleLayers,
  toolbarAction,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function reachable(locator: Locator) {
  await expect(locator).toBeVisible();
  await expect
    .poll(() =>
      locator.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const inside =
          box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
        return inside && hit && element.contains(hit)
          ? 'reachable'
          : JSON.stringify({ box: box.toJSON(), hit: hit?.outerHTML.slice(0, 180) });
      }),
    )
    .toBe('reachable');
}

test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', (route) => route.abort());
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
});

test('QA phone plays and selects a rendered car', async ({ page }) => {
  const errors = pageErrors(page);
  // TASK-113: with mode choice on, vehicle 1's driver may walk; this case selects a car.
  await driveEveryone(page);
  await closeSidebarOverlay(page);
  await reachable(button(page, 'Play'));
  await button(page, 'Play').click();
  await expect.poll(async () => (await metrics(page)).trips.driving).toBeGreaterThan(0);
  await reachable(button(page, 'Pause'));
  await button(page, 'Pause').click();
  await departVehicle(page, 1);
  await clickVehicle(page, 1);
  await reachable(page.getByRole('heading', { name: 'Vehicle 1', exact: true }));
  expect(errors).toEqual([]);
});

test('QA phone selects a street', async ({ page }) => {
  const errors = pageErrors(page);
  await clickWorld(page, { x: 60, y: 2 });
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await reachable(inspector.getByRole('heading', { name: /^Street / }));
  await reachable(inspector.getByText('Lanes and street settings', { exact: true }));
  expect(errors).toEqual([]);
});

test('QA phone selects a junction', async ({ page }) => {
  const errors = pageErrors(page);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await clickWorld(page, { x: 240, y: 240 });
  await reachable(inspector.getByRole('heading', { name: /^Signal / }));
  // The sheet scrolls to it (TASK-534: its 44 px controls take more room).
  await inspector.getByText('Turns', { exact: true }).scrollIntoViewIfNeeded();
  await reachable(inspector.getByText('Turns', { exact: true }));
  expect(errors).toEqual([]);
});

// TASK-531: Show and Data are pages of the panel, a bottom sheet on a phone; Compare and Demand
// are sections of the preview build's Develop page.
for (const [label, content] of [
  ['Compare', 'compare'],
  ['Show', 'layers'],
  ['Data', 'metrics-chart'],
  ['Demand', 'demand'],
] as const) {
  test(`QA phone ${label} is reachable`, async ({ page }) => {
    const errors = pageErrors(page);
    const isPage = label === 'Show' || label === 'Data';
    if (isPage) await reachable(panelTab(page, label));
    if (label === 'Show') await toggleLayers(page);
    else if (label === 'Data') await panelTab(page, label).click();
    else {
      await reachable(await sidebarSection(page, label));
      await button(page, label).click();
    }
    const sheet = page.locator(`#${content}`);
    // The part is taller than a phone; the sheet scrolls to each control below.
    await expect(sheet).toBeVisible();
    for (const control of await sheet
      .locator('button:enabled, input:enabled, select:enabled, summary')
      .all()) {
      if (!(await control.isVisible())) continue;
      // A sheet taller than the phone scrolls; reach each control as a user would.
      await control.scrollIntoViewIfNeeded();
      await reachable(control);
    }
    if (isPage) await panelTab(page, label).click();
    else {
      await button(page, label).scrollIntoViewIfNeeded();
      await button(page, label).click();
    }
    await expect(sheet).toBeHidden();
    expect(errors).toEqual([]);
  });
}

test('QA phone trip counts are reachable', async ({ page }) => {
  await data(page);
  const counts = page.getByRole('button', { name: 'Trip counts', exact: true });
  // The Data sheet scrolls to it (TASK-531).
  await counts.scrollIntoViewIfNeeded();
  await reachable(counts);
  await counts.click();
  await page.getByRole('definition').first().scrollIntoViewIfNeeded();
  await reachable(page.getByRole('definition').first());
  await counts.click();
});

test('QA phone validation is reachable', async ({ page }) => {
  await sidebarSection(page, 'Validation');
  const validation = page.getByRole('button', { name: /^Validation/ });
  await validation.scrollIntoViewIfNeeded();
  await reachable(validation);
  await validation.click();
  await page.getByText('No network issues found.', { exact: true }).scrollIntoViewIfNeeded();
  await reachable(page.getByText('No network issues found.', { exact: true }));
});

test('QA phone imports a small OSM file through diagnostics and acceptance', async ({ page }) => {
  const errors = pageErrors(page);
  // A phone's toolbar keeps Import in its » overflow menu.
  await reachable(await toolbarAction(page, 'Import'));
  await button(page, 'Import').click();
  const dialog = page.getByRole('dialog', { name: 'Import city' });
  await reachable(dialog.getByLabel('OSM file'));
  await dialog.getByLabel('OSM file').setInputFiles('fixtures/osm/acute-y.osm');
  await reachable(button(page, 'Import roads'));
  await button(page, 'Import roads').click();
  await expect(dialog.getByRole('region', { name: 'Import diagnostics' })).toContainText(
    '0 errors',
    { timeout: 60_000 },
  );
  await reachable(button(page, 'Continue'));
  await button(page, 'Continue').click();
  await reachable(button(page, 'Accept city'));
  await button(page, 'Accept city').click();
  await expect(dialog).toBeHidden();
  expect(Object.keys((await city(page)).roads).length).toBeGreaterThan(0);
  await reachable(button(page, 'Play'));
  expect(errors).toEqual([]);
});

test('QA phone play, pause and step controls are reachable', async ({ page }) => {
  await reachable(button(page, 'Play'));
  const start = (await metrics(page)).timeS;
  await button(page, 'Play').click();
  await expect.poll(async () => (await metrics(page)).timeS).toBeGreaterThan(start);
  await reachable(button(page, 'Pause'));
  await button(page, 'Pause').click();
  const paused = (await metrics(page)).timeS;
  // A phone's toolbar keeps Step in its » overflow menu.
  await reachable(await toolbarAction(page, 'Step'));
  await (await toolbarAction(page, 'Step')).click();
  await expect.poll(async () => (await metrics(page)).timeS).toBeCloseTo(paused + 0.1, 6);
});
