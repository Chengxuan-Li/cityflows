import { expect, test } from '@playwright/test';
import { pageErrors } from './helpers';

interface LabProbe {
  workers: Set<Worker>;
  contexts: number;
  overlay: boolean;
}

// TASK-548: a change in the Building lab replaces its town in place: no loading screen, the
// camera stays, and no worker or WebGL context is left behind; the trees switch keeps the scene
// drawing; a reload reloads the page with its settings.
test('T548 the Building lab updates in place, draws its trees and reloads', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    const probe: LabProbe = { workers: new Set(), contexts: 0, overlay: false };
    (window as unknown as { labProbe: LabProbe }).labProbe = probe;
    const Base = window.Worker;
    window.Worker = class extends Base {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        probe.workers.add(this);
      }
      override terminate() {
        probe.workers.delete(this);
        super.terminate();
      }
    };
    const getContext = HTMLCanvasElement.prototype.getContext;
    const seen = new WeakSet<object>();
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof getContext>
    ) {
      const context = getContext.apply(this, args);
      const type = args[0];
      if (context && type.startsWith('webgl') && !seen.has(context)) {
        seen.add(context);
        probe.contexts++;
      }
      return context;
    } as typeof getContext;
    new MutationObserver(() => {
      if (document.querySelector('.loading-slim, .loading-panel')) probe.overlay = true;
    }).observe(document, { childList: true, subtree: true });
  });
  const probe = () =>
    page.evaluate(() => {
      const { workers, contexts, overlay } = (window as unknown as { labProbe: LabProbe }).labProbe;
      return { workers: workers.size, contexts, overlay };
    });
  const view = () => page.evaluate(() => window.cityflows!.view3D!());

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?lab=buildings');
  const report = page.locator('.lab-results');
  const shape = page.getByRole('combobox', { name: /^Shape/ });
  await expect(report.getByText('apartments', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  await page.evaluate(
    () => ((window as unknown as { labProbe: LabProbe }).labProbe.overlay = false),
  );
  const opened = await probe();
  const camera = await view();

  for (const [kind, name] of [
    ['courtyard', 'Courtyard ring'],
    ['U', 'U'],
    ['trapezoid', 'Trapezoid'],
    ['rect', 'Rectangle'],
  ] as const) {
    await shape.selectOption(kind);
    await expect(report.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.lab-pending')).toHaveCount(0);
  }
  await page.getByRole('slider', { name: 'Width', exact: true }).fill('40');
  await expect(report.getByText('720 m²', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.lab-pending')).toHaveCount(0);
  expect(await probe()).toEqual({ ...opened, overlay: false });
  expect(await view()).toEqual(camera);

  // The switch's change used to throw in a state update and take the page down (white).
  const canvas = page.getByLabel('3D city view');
  const frames = Number(await canvas.getAttribute('data-frames'));
  await page.getByRole('switch', { name: 'Trees' }).check();
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-frames')))
    .toBeGreaterThan(frames);
  await expect(page.getByRole('heading', { name: 'Building lab' })).toBeVisible();
  await expect(canvas).toBeVisible();

  const url = page.url();
  await page.evaluate(() => ((window as unknown as { beforeReload: boolean }).beforeReload = true));
  await page.reload();
  expect(await page.evaluate(() => 'beforeReload' in window)).toBe(false);
  expect(page.url()).toBe(url);
  await expect(report.getByText('Rectangle', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('switch', { name: 'Trees' })).toBeChecked();
  expect(errors).toEqual([]);
});
