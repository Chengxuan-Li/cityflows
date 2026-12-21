import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { lonLatToUtm } from '../../src/importers/lidar/utm';
import { lasFile, type LasPoint } from '../render3d/las-file';
import { button, openPage, pageErrors, stateHash } from './helpers';

// TASK-585: a small synthetic survey opened in the Debug section's LiDAR view draws its points
// over the 3D scene; the class filter takes the hidden points out of the budget; the city and the
// simulation stay as they were; Clear lets the survey go.

const bbox: [number, number, number, number] = [10.996, 47.998, 11.004, 48.002];

/** 1,500 ground points 300 m above sea level and 500 more 6 to 12 m over them, on a 120 m square
 * about the city's middle (UTM zone 32), and 10 points 5 km away. */
function survey(): LasPoint[] {
  const [e0, n0] = lonLatToUtm(32, { lon: 11, lat: 48 });
  const points: LasPoint[] = [];
  for (let i = 0; i < 2000; i++) {
    const e = e0 - 60 + ((i * 37) % 120),
      n = n0 - 60 + ((i * 53) % 120);
    points.push(
      i < 1500
        ? { e, n, z: 300, classification: 2 }
        : { e, n, z: 306 + (i % 7), classification: 1, numberOfReturns: 2, returnNumber: 1 },
    );
  }
  for (let i = 0; i < 10; i++) points.push({ e: e0 + 5000, n: n0 + i, z: 300, classification: 2 });
  return points;
}

test('T585 LiDAR view: a synthetic LAS opened in the debug section draws its points', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5&debug');
  await expect(button(page, 'Play')).toBeEnabled();
  const xml = readFileSync('fixtures/osm/acute-y.osm', 'utf8');
  await page.evaluate(([xml, bbox]) => window.cityflows!.openOsm(xml, bbox, 'Acute Y'), [
    xml,
    bbox,
  ] as const);
  await page.evaluate(() => window.cityflows!.step(120));
  const hash = await stateHash(page);
  const city = await page.evaluate(() => JSON.stringify(window.cityflows!.city!()));

  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-frames', /[1-9]/);
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 0, y: 0 }, 2, 45, 20));
  // TASK-531: the debug views are on the Develop page, under Debug (open with ?debug).
  await openPage(page, 'Develop');
  const debug = page.getByRole('region', { name: 'Debug views' });
  if (!(await debug.isVisible())) await button(page, 'Debug').click();
  await debug.getByLabel('LiDAR files').setInputFiles({
    name: 'synthetic.las',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(lasFile(survey())),
  });
  await expect(debug.getByText('2,000 points in 1 file · 10 outside the city')).toBeVisible();
  const lidar = async () =>
    JSON.parse((await view.getAttribute('data-debug-lidar')) ?? 'null') as {
      loaded: number;
      drawn: number;
      offsetM: number;
      groundM: number;
      ground: string;
    } | null;
  await expect.poll(async () => (await lidar())?.drawn).toBe(2000);
  // TASK-588: drawn at once, then set on the drawn ground in slices.
  await expect.poll(async () => (await lidar())?.ground).toBe('drawn');
  // No terrain: the survey's ground is brought to the level ground, and the view says so.
  const stats = (await lidar())!;
  expect(stats.offsetM).toBeCloseTo(-300, 3);
  expect(stats.groundM).toBeCloseTo(0, 3);
  await expect(debug.getByLabel('LiDAR readout')).toContainText('Survey heights −300.00 m');

  // Only what stands above the ground: the hidden ground takes none of the budget.
  await debug.getByRole('checkbox', { name: 'Ground', exact: true }).uncheck();
  await expect.poll(async () => (await lidar())?.drawn).toBe(500);
  await debug.getByLabel('Point budget').selectOption({ label: '250,000' });
  await debug.getByLabel('Point colour').selectOption({ label: 'Height above ground' });
  await expect(debug.getByText('Ground blue to 20 m red')).toBeVisible();
  await expect.poll(async () => (await lidar())?.drawn).toBe(500);
  await debug.getByRole('checkbox', { name: 'Ground', exact: true }).check();

  // The view changes neither the city nor the simulation.
  expect(await stateHash(page)).toBe(hash);
  expect(await page.evaluate(() => JSON.stringify(window.cityflows!.city!()))).toBe(city);

  await debug.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(lidar).toBeNull();
  await expect(debug.getByLabel('LiDAR readout')).toHaveCount(0);
  expect(errors).toEqual([]);
});
