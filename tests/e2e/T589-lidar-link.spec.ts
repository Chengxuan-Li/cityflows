import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { asprsTable, sidecarOf } from '../../src/importers/lidar/sidecar';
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

/** TASK-591: the survey's class sidecar: ground, then building, then a roof code of our own
 * (cyan), the 10 points outside the city ground; TASK-592: with `crowns`, each point's crown. */
function sidecar(
  classes = Uint8Array.from({ length: 2010 }, (_, i) =>
    i < 1500 || i >= 2000 ? 2 : i < 1800 ? 6 : 64,
  ),
  crowns?: Int32Array,
) {
  const table = [
    ...asprsTable,
    { code: 64, key: 'roof', name: 'Building roof', colour: '#00e5ff', parent: 6 },
  ];
  const json = sidecarOf(
    't589.las',
    classes,
    { classifier: 'T591', version: '1', sources: '-' },
    table,
    crowns,
  );
  return { bin: classes, json: JSON.stringify(json) };
}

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

test('T591 LiDAR link: our classes colour the points, counted in the legend, each one hidden by its box', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = pageErrors(page);
  // TASK-592: the roof points in four crowns of 50 (as if they were trees), the rest in none.
  const crowns = Int32Array.from({ length: 2010 }, (_, i) =>
    i >= 1800 && i < 2000 ? (i - 1800) % 4 : -1,
  );
  const { bin, json } = sidecar(undefined, crowns);
  await serve(page, {
    'lidar-data/view.json': JSON.stringify({
      ...manifest,
      classes: ['lidar-data/classes/t589.classes.json'],
    }),
    [manifest.project]: project(),
    [manifest.las[0]!]: survey(),
    'lidar-data/classes/t589.classes.json': json,
    'lidar-data/classes/t589.classes.bin': bin,
    'lidar-data/classes/t589.crowns.bin': new Uint8Array(crowns.buffer),
  });
  // No area: the camera the points aim shows them all.
  await page.goto('/?city=lidar&debug');

  const view = page.getByLabel('3D city view', { exact: true });
  const drawn = async () =>
    (
      JSON.parse((await view.getAttribute('data-debug-lidar')) ?? 'null') as {
        drawn: number;
      } | null
    )?.drawn;
  await expect.poll(drawn, { timeout: 60_000 }).toBe(2000);
  const debug = page.getByRole('region', { name: 'Debug views' });
  await expect(debug.getByLabel('Point colour')).toHaveValue('ours');
  // One box a class present in the city, with its points there (the 10 outside are not counted).
  const box = (name: string) => debug.getByRole('checkbox', { name, exact: true });
  for (const name of ['Ground 1,500', 'Building 300', 'Building roof 200'])
    await expect(box(name)).toBeChecked();
  await expect(debug.getByRole('group', { name: 'LiDAR' }).getByRole('checkbox')).toHaveCount(4);
  // Settled on the drawn ground, all drawn: the roof's cyan is on screen.
  await expect
    .poll(
      async () =>
        (JSON.parse((await view.getAttribute('data-debug-lidar'))!) as { ground: string }).ground,
      {
        timeout: 60_000,
      },
    )
    .toBe('drawn');
  await expect.poll(drawn).toBe(2000);
  const cyan = async () => {
    const png = (await view.screenshot()).toString('base64');
    return page.evaluate(async (src) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.width, image.height];
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      // Left of the Develop panel, whose legend shows the cyan too.
      for (let i = 0; i < data.length; i += 4)
        if (
          (i / 4) % canvas.width < canvas.width * 0.6 &&
          data[i]! < 16 &&
          Math.abs(data[i + 1]! - 0xe5) < 16 &&
          data[i + 2]! > 0xef
        )
          n++;
      return n;
    }, png);
  };
  await expect.poll(cyan).toBeGreaterThan(20);

  await box('Building roof 200').uncheck();
  await expect.poll(drawn).toBe(1800);
  await expect.poll(cyan).toBe(0);
  await box('Ground 1,500').uncheck();
  await expect.poll(drawn).toBe(300);
  await box('Building roof 200').check();
  await expect.poll(drawn).toBe(500);
  await expect.poll(cyan).toBeGreaterThan(20);
  expect(
    JSON.parse((await page.evaluate(() => localStorage.getItem('cityflows.debug')))!).lidar.hidden,
  ).toEqual([2]);
  // The survey's own classes are still there to colour by.
  await debug.getByLabel('Point colour').selectOption('class');
  await expect(
    debug.getByLabel('Point colour').getByRole('option', { name: 'Survey class' }),
  ).toBeAttached();
  // TASK-592: each crown its own colour, the roof's cyan gone; the class boxes still filter.
  await debug.getByLabel('Point colour').selectOption('crowns');
  await expect(debug.getByLabel('Crowns')).toHaveText(
    '4 crowns, 200 points, each crown its own colour · other points grey',
  );
  await expect.poll(cyan).toBe(0);
  await expect.poll(drawn).toBe(500);

  // "Open classes…" reads the open survey again with the classes chosen: every point a roof.
  const roofs = sidecar(new Uint8Array(2010).fill(64));
  await debug.getByLabel('LiDAR class files').setInputFiles([
    { name: 't589.classes.json', mimeType: 'application/json', buffer: Buffer.from(roofs.json) },
    {
      name: 't589.classes.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(roofs.bin),
    },
  ]);
  await expect(box('Building roof 2,000')).toBeChecked();
  await expect(debug.getByRole('group', { name: 'LiDAR' }).getByRole('checkbox')).toHaveCount(2);
  await expect(debug.getByLabel('Point colour')).toHaveValue('ours');
  await expect.poll(drawn).toBe(2000);
  expect(errors).toEqual([]);
});
