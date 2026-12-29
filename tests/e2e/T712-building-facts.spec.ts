import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { pageErrors } from './helpers';

// TASK-712: a click on a building in Frankfurt's tiled 3D view shows what it is: its ref, its
// values and where each came from; Escape or a click on the ground closes it, a drag picks nothing,
// and `window.cityflowsTiled.pickBuilding` agrees with the panel. The A2 tiles are not in the
// repository: the spec runs on a release root on disk named by CITYFLOWS_TILED_ROOT (TASK-712's
// trial root, `a2/r2/712/root`), served to the page from there, and is skipped without one.

const root = process.env.CITYFLOWS_TILED_ROOT;

/** Serves `root` to the page under /t712-tiles/, ranges included (the packs are read by range). */
async function serveRoot(page: Page, dir: string) {
  // By path: the page's own URL names the root in its query.
  await page.route(
    (url) => url.pathname.startsWith('/t712-tiles/'),
    async (route) => {
      const url = new URL(route.request().url());
      const path = join(dir, decodeURIComponent(url.pathname.slice('/t712-tiles/'.length)));
      if (!existsSync(path)) return route.fulfill({ status: 404, body: 'Not found' });
      const fd = openSync(path, 'r');
      try {
        const size = fstatSync(fd).size;
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        const body = Buffer.alloc(Math.max(0, end - start + 1));
        readSync(fd, body, 0, body.length, start);
        return route.fulfill({
          status: range ? 206 : 200,
          body,
          headers: {
            'content-type': path.endsWith('.json')
              ? 'application/json'
              : 'application/octet-stream',
            ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }),
          },
        });
      } finally {
        closeSync(fd);
      }
    },
  );
}

test('T712 a click on a building shows its facts, and Escape, the ground or a drag as they should', async ({
  page,
}) => {
  test.skip(
    !root,
    'CITYFLOWS_TILED_ROOT names no tiles root (the A2 tiles are not in the repository)',
  );
  test.setTimeout(300_000);
  const errors = pageErrors(page);
  await serveRoot(page, root!);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?city=a2&tiled&view=3d&tiles=/t712-tiles/&day=12:30&at=12:30');
  await page.waitForFunction(() => !!window.cityflowsTiled?.stats?.().view3d, null, {
    timeout: 180_000,
  });
  // The Hauptwache, looking west down the Zeil (unit z11-1073-693).
  await page.evaluate(() => window.cityflowsTiled!.setView3D({ x: -80, y: -420 }, 7, 72, 250));
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const v = window.cityflowsTiled!.stats().view3d!;
          return v.near.shown > 0 && !v.inFlight && !v.packs?.requests.active;
        }),
      { timeout: 180_000, intervals: [1000] },
    )
    .toBe(true);

  // A point on a building with facts, found by the scripts' pick.
  const found = await page.evaluate(async () => {
    const canvas = document.querySelector('canvas[data-view="3d"]')!.getBoundingClientRect();
    let hit: {
      x: number;
      y: number;
      picked: NonNullable<
        Awaited<ReturnType<NonNullable<Window['cityflowsTiled']>['pickBuilding']>>
      >;
    } | null = null;
    let ground: { x: number; y: number } | null = null;
    for (let y = canvas.height * 0.3; y < canvas.height * 0.9 && !(hit && ground); y += 40)
      for (let x = 40; x < canvas.width && !(hit && ground); x += 40) {
        const picked = await window.cityflowsTiled!.pickBuilding(x, y);
        if (!picked) ground ??= { x, y };
        else if (!hit && picked.tile && Object.keys(picked.values).length) hit = { x, y, picked };
      }
    return hit && ground && { ...hit, ground };
  });
  expect(found).not.toBeNull();
  const { x, y, picked, ground } = found!;
  expect(picked.ref).toMatch(/^osm:(way|relation)\/\d+/);
  expect(picked.tile).toMatch(/^16\/\d+\/\d+$/);
  // Every value has its source, the import's or a named one with how it was got.
  for (const field of Object.keys(picked.values))
    if (field !== 'roof' || picked.values.roof) expect(picked.sources[field]?.name).toBeTruthy();
  await page.keyboard.press('Escape');
  const panel = page.getByRole('region', { name: 'Building' });
  await expect(panel).toHaveCount(0);

  // A click there opens the panel with that ref, its values and their sources.
  const box = (await page.locator('canvas[data-view="3d"]').boundingBox())!;
  await page.mouse.click(box.x + x, box.y + y);
  await expect(panel).toHaveAttribute('data-ref', picked.ref, { timeout: 30_000 });
  await expect(panel).toContainText(picked.ref);
  await expect(panel.locator('.facts-source').first()).toContainText(/OpenStreetMap|·/);
  // Escape closes it.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // A drag over it picks nothing.
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await page.mouse.move(box.x + x + 40, box.y + y + 10, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  await expect(panel).toHaveCount(0);
  // Back to the pose: a click opens it again, one on the ground (no building there) closes it.
  await page.evaluate(() => window.cityflowsTiled!.setView3D({ x: -80, y: -420 }, 7, 72, 250));
  await page.waitForTimeout(1500);
  await page.mouse.click(box.x + x, box.y + y);
  await expect(panel).toHaveAttribute('data-ref', picked.ref, { timeout: 30_000 });
  await page.mouse.click(box.x + ground.x, box.y + ground.y);
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});
