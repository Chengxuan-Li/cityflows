import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { transitTown } from '../../src/fixtures/transit-plan';
import { compile } from '../../src/network';
import { placeBusStops } from '../../src/render/bus-stops';
import {
  button,
  clickWorld,
  closeSidebarOverlay,
  openPage,
  pageErrors,
  toggleLayers,
} from './helpers';

// TASK-451: bus stops on the map, on a small synthetic city with an operations plan.

test('selecting a stop shows its name and bay', async ({ page }) => {
  const errors = pageErrors(page);
  const { city } = transitTown();
  city.transit.stops['sp:9001'] = {
    id: 'sp:9001',
    name: 'Old Mill',
    at: { kind: 'unused', pos: { x: 60, y: 60 }, reason: 'wrong_side' },
    bay: { kind: 'lane' },
  };
  city.nextId = 9002;
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const placements = placeBusStops(result.compiled, city);
  const signOf = (layby: boolean) =>
    placements.find((p) => {
      const stop = result.compiled.transit!.stops[p.stop]!;
      return stop.name === 'Middle Street' && (stop.bay === 'layby') === layby;
    })!.sign;

  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  const map = page.getByLabel('City map', { exact: true });
  await expect(map).not.toHaveAttribute('data-bus-stops');
  const { manifest } = JSON.parse(
    await readFile('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
  );
  const project = { city, population: [], scenarios: [defaultScenario('grid5x5')] };
  manifest.name = city.name;
  manifest.files = Object.fromEntries(
    Object.entries(project).map(([key, value]) => [
      `${key}.json`,
      createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    ]),
  );
  const json = JSON.stringify({ manifest, ...project });
  await page.getByLabel('Open project').setInputFiles({
    name: 'stops.cityflows.json',
    mimeType: 'application/json',
    buffer: Buffer.from(json),
  });
  await expect(map).toHaveAttribute(
    'data-bus-stops',
    JSON.stringify({ stops: 9, shelters: 0, bays: 1 }),
  );
  await expect(button(page, 'Play')).toBeEnabled();

  const inspector = page.getByRole('region', { name: 'Bus stop inspector' });
  await clickWorld(page, signOf(true));
  await expect(inspector.getByRole('heading', { name: 'Middle Street' })).toBeVisible();
  await expect(inspector).toContainText('Lay-by, 30 m');
  await expect(inspector).toContainText('2 buses');
  await clickWorld(page, signOf(false));
  await expect(inspector).toContainText('None, in the lane');

  // An unused stop is drawn and picked with the debug view of places only.
  await clickWorld(page, { x: 60, y: 60 });
  await expect(inspector).toBeHidden();

  await toggleLayers(page);
  await page.getByRole('checkbox', { name: 'Bus stops', exact: true }).uncheck();
  await toggleLayers(page);
  await expect(map).toHaveAttribute(
    'data-bus-stops',
    JSON.stringify({ stops: 0, shelters: 0, bays: 0 }),
  );
  await clickWorld(page, signOf(true));
  await expect(inspector).toBeHidden();

  await page.goto('/?city=grid5x5&debug');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.getByLabel('Open project').setInputFiles({
    name: 'stops.cityflows.json',
    mimeType: 'application/json',
    buffer: Buffer.from(json),
  });
  await expect(map).toHaveAttribute('data-bus-stops');
  await expect(button(page, 'Play')).toBeEnabled();
  const places = page.getByRole('checkbox', { name: 'Places and access', exact: true });
  // TASK-531: the debug views are on the Develop page, under Debug (open with ?debug).
  if (!(await places.isVisible())) await openPage(page, 'Develop');
  if (!(await places.isVisible())) await button(page, 'Debug').click();
  await places.check();
  await closeSidebarOverlay(page);
  await clickWorld(page, { x: 60, y: 60 });
  await expect(inspector.getByRole('heading', { name: 'Old Mill' })).toBeVisible();
  await expect(inspector).toContainText('wrong side of the roads');
  expect(errors).toEqual([]);
});
