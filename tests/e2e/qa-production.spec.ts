import { expect, test } from '@playwright/test';
import { button, data, openPage, pageErrors, panelTab, runAction } from './helpers';

// TASK-198: the budgets are this machine's, with its GPU (as TASK-197 measured); elsewhere the
// browser keeps its default renderer and the figures are reported without the gate. A trace's
// snapshots would be timed too.
test.use({ trace: 'off' });
if (process.platform === 'win32')
  test.use({
    launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] },
  });

test('QA production Pages build loads and plays with no test API or requests outside /cityflows/', async ({
  page,
  baseURL,
}) => {
  // The public build opens Freiburg playing in 3D (TASK-529); on CI's software GPU every step
  // waits for its frames: 47.6 s for this test and over 60 s for T527 in Full 49198318322 (6.6 s
  // each locally). The Freiburg landing's limit (TASK-532).
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  const requests: string[] = [];
  const failed: string[] = [];
  page.context().on('request', (request) => requests.push(request.url()));
  page.context().on('requestfailed', (request) => failed.push(request.url()));
  page.context().on('response', (response) => {
    if (response.status() >= 400) failed.push(response.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?city=freiburg');
  // TASK-198: the landing city, drawn within its load budget: the first frame within 3 s of
  // page load, the 3D view within a further 5 s (this machine, idle; CI's software GPU and four
  // cores report the figures without the gate, as T62 does). TASK-529: a computer opens it in
  // 3D, playing; the loading screen shows within 1 s and the map is drawn first, under its
  // caption, within 4 s: the city is compiled in a worker and sent to the page (0.3 to 0.5 s
  // more than the page compiling it itself), and the 3D view plays sooner.
  await page.waitForFunction(
    () => performance.getEntriesByName('cityflows:first-frame').length > 0,
    null,
    { timeout: 60_000 },
  );
  await page.waitForFunction(
    () => performance.getEntriesByName('cityflows:first-frame-3d').length > 0,
    null,
    { timeout: 60_000 },
  );
  const load = await page.evaluate(() => ({
    pageLoadMs: performance.getEntriesByType('navigation')[0]!.toJSON().loadEventEnd as number,
    loadingShownMs: performance.getEntriesByName('cityflows:loading-shown')[0]!.startTime,
    firstFrameMs: performance.getEntriesByName('cityflows:first-frame')[0]!.startTime,
    firstFrame3DMs: performance.getEntriesByName('cityflows:first-frame-3d')[0]!.startTime,
  }));
  const threeDMs = load.firstFrame3DMs - load.firstFrameMs;
  console.info('Freiburg landing load', JSON.stringify({ ...load, threeDMs }));
  if (!process.env.CI) {
    expect(load.loadingShownMs, 'loading screen').toBeLessThanOrEqual(1000);
    expect(load.firstFrameMs - load.pageLoadMs, 'first frame after page load').toBeLessThanOrEqual(
      4000,
    );
    expect(threeDMs, '3D after the first frame').toBeLessThanOrEqual(5000);
  }
  await expect(
    page.getByRole('heading', { name: 'Freiburg im Breisgau', exact: true }),
  ).toBeVisible();
  await expect(button(page, '3D')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.cityflows)).toBeUndefined();
  const clock = page.getByLabel('Simulation clock', { exact: true });
  await expect(button(page, 'Pause')).toBeEnabled();
  await expect(clock).not.toHaveText('07:00:00.0');
  await button(page, 'Pause').click();
  await expect(runAction(page, 'Step')).toBeEnabled();
  expect(requests.some((url) => /worker.*\.js/.test(url))).toBe(true);
  const origin = new URL(baseURL!).origin;
  expect(
    requests.filter((url) => {
      const request = new URL(url);
      return request.origin !== origin || !request.pathname.startsWith('/cityflows/');
    }),
  ).toEqual([]);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
});

// TASK-527: the Pages build is the public channel (playwright.config.ts builds it with
// VITE_CITYFLOWS_CHANNEL=public): no toolbox, Import, Open, Save or Undo, no Preview badge, and
// `?debug` does nothing, while the city still opens and plays.
test('T527 public build hides unfinished features and still plays', async ({ page }) => {
  // As above: the same Freiburg playing in 3D, more steps.
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?debug');
  await expect(
    page.getByRole('heading', { name: 'Freiburg im Breisgau', exact: true }),
  ).toBeVisible();
  // A computer opens the city playing (TASK-529).
  await expect(button(page, 'Pause')).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByRole('navigation', { name: 'Toolbox' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Tool' })).toHaveCount(0);
  for (const name of ['Import', 'Open', 'Save', 'Undo', 'Redo'])
    await expect(button(page, name)).toHaveCount(0);
  // TASK-531: the way to another city is the Cities link; the export opens from Data.
  await expect(button(page, 'New')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Cities' })).toBeVisible();
  await expect(panelTab(page, 'Develop')).toHaveCount(0);
  await expect(page.getByText('Preview', { exact: true })).toHaveCount(0);
  for (const name of ['Demand', 'Bus lines', 'Compare', 'Debug'])
    await expect(button(page, name)).toHaveCount(0);
  await expect(page.locator('.debug-overlay')).toHaveCount(0);
  // A first visit gets the tour (TASK-534): the same three steps as a preview build.
  const tour = page.getByRole('region', { name: 'Tour' });
  await expect(tour).toContainText('1 / 3');
  await tour.getByRole('button', { name: 'Skip' }).click();
  await data(page);
  await expect(button(page, 'Export data…')).toBeVisible();
  await openPage(page, 'Advanced');
  await expect(page.getByRole('switch', { name: 'Developer tools' })).toHaveCount(0);
  // Neither the command menu nor the keys reach a hidden feature.
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('import');
  await expect(page.getByText('No matching command')).toBeVisible();
  await page.keyboard.press('Escape');
  const clock = page.getByLabel('Simulation clock', { exact: true });
  const start = await clock.innerText();
  await expect(clock).not.toHaveText(start);
  await button(page, 'Pause').click();
  await button(page, 'Play').click();
  await expect(button(page, 'Pause')).toBeEnabled();
  expect(errors).toEqual([]);
});
