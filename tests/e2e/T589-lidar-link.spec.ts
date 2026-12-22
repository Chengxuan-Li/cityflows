import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { lonLatToUtm } from '../../src/importers/lidar/utm';
import { importOsm } from '../../src/importers/osm';
import { lasFile, type LasPoint } from '../render3d/las-file';
import { pageErrors } from './helpers';

// TASK-589: `/?city=lidar&debug` opens the project and surveys lidar-data/view.json names, in 3D
// with the Debug section's LiDAR view on, with no click. The files are routed here: a small city
// imported from OSM, as a project file, and a synthetic survey over its middle.

const bbox: [number, number, number, number] = [10.996, 47.998, 11.004, 48.002];

/** Acute Y imported from OSM (so it has a geographic reference) as a one-document project file.
 * Written here, not by src/project/save.ts, which Playwright's loader cannot import (it reads
 * package.json); the open checks each member's SHA-256 as save writes it. */
function project() {
  const result = importOsm(readFileSync('fixtures/osm/acute-y.osm', 'utf8'), {
    importerVersion: '1',
    bbox,
    context: true,
    terrain: false,
  });
  if (!result.ok) throw new Error('Acute Y does not import');
  const scenario = defaultScenario('grid5x5');
  scenario.demand.personsPerResident = 0;
  const members = { city: result.city, scenarios: [scenario] };
  const files = Object.fromEntries(
    Object.entries(members).map(([key, value]) => [
      `${key}.json`,
      createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    ]),
  );
  const manifest = {
    format: 'cityflows',
    schemaVersion: result.city.schemaVersion,
    appVersion: 'T589',
    projectId: 't589',
    name: 'Acute Y',
    savedAt: '2026-12-21T00:00:00.000Z',
    files,
    licenses: ['ODbL-1.0'],
    attribution: null,
  };
  return JSON.stringify({ manifest, ...members });
}

/** 2,000 points on a 120 m square about the city's middle (UTM zone 32), 10 more 5 km away. */
function survey(): Uint8Array {
  const [e0, n0] = lonLatToUtm(32, { lon: 11, lat: 48 });
  const points: LasPoint[] = [];
  for (let i = 0; i < 2000; i++)
    points.push({
      e: e0 - 60 + ((i * 37) % 120),
      n: n0 - 60 + ((i * 53) % 120),
      z: i < 1500 ? 300 : 306 + (i % 7),
      classification: i < 1500 ? 2 : 1,
    });
  for (let i = 0; i < 10; i++) points.push({ e: e0 + 5000, n: n0 + i, z: 300, classification: 2 });
  return lasFile(points);
}

const manifest = {
  project: 'lidar-data/serve/t589.cityflows.json',
  las: ['lidar-data/serve/t589.las'],
  views: { middle: { centre: { x: 10, y: -20 }, zoom: 4, pitch: 50, bearing: 30 } },
};

async function serve(page: Page, files: Record<string, string | Uint8Array>) {
  await page.unrouteAll();
  await page.route('**/lidar-data/**', (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const body = files[path];
    return body === undefined
      ? route.fulfill({ status: 404, body: 'Not found' })
      : route.fulfill({
          contentType: path.endsWith('.json') ? 'application/json' : 'application/octet-stream',
          body: typeof body === 'string' ? body : Buffer.from(body),
        });
  });
}

test('T589 LiDAR link: one link opens the city in 3D with its survey drawn', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = pageErrors(page);
  await serve(page, {
    'lidar-data/view.json': JSON.stringify(manifest),
    [manifest.project]: project(),
    [manifest.las[0]!]: survey(),
  });
  await page.goto('/?city=lidar&debug&area=middle');

  const view = page.getByLabel('3D city view', { exact: true });
  const lidar = async () =>
    JSON.parse((await view.getAttribute('data-debug-lidar')) ?? 'null') as {
      drawn: number;
      ground: string;
    } | null;
  await expect.poll(async () => (await lidar())?.drawn, { timeout: 60_000 }).toBe(2000);
  const debug = page.getByRole('region', { name: 'Debug views' });
  await expect(debug.getByText('2,000 points in 1 file · 10 outside the city')).toBeVisible();
  await expect(debug.getByRole('checkbox', { name: 'LiDAR points', exact: true })).toBeChecked();
  await expect(debug.getByLabel('Point colour')).toHaveValue('height');
  await expect(page.getByRole('button', { name: '3D', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // The view the link asked for, once the build and the points have aimed the camera.
  await expect
    .poll(() => page.evaluate(() => window.cityflows!.view3D!()), { timeout: 60_000 })
    .toMatchObject({ centre: { x: expect.closeTo(10, 3), y: expect.closeTo(-20, 3) } });
  await expect.poll(async () => (await lidar())?.ground, { timeout: 60_000 }).toBe('drawn');
  // Set for this visit: the viewer's stored debug choices stay as they were.
  expect(await page.evaluate(() => localStorage.getItem('cityflows.debug'))).toBeNull();
  expect(errors).toEqual([]);
});

test('T589 LiDAR link: a missing manifest or survey is named', async ({ page }) => {
  test.setTimeout(120_000);
  await serve(page, {});
  await page.goto('/?city=lidar&debug');
  await expect(page.getByRole('alert')).toContainText(
    'No lidar-data/view.json on the dev server: it names the LiDAR project and surveys. ' +
      'Write it with node --experimental-strip-types --import ./bench/register.ts bench/lidar/link.ts',
  );
  await expect(page.getByLabel('Open project')).toBeAttached();

  await serve(page, { [manifest.project]: project() });
  await page.goto(`/?city=lidar&debug&project=${manifest.project}&las=lidar-data/serve/none.las`);
  await expect(page.getByRole('region', { name: 'Debug views' }).getByRole('alert')).toContainText(
    'lidar-data/serve/none.las is not on the dev server',
  );
  await expect(page.getByLabel('3D city view', { exact: true })).toHaveAttribute(
    'data-frames',
    /[1-9]/,
  );
});
