import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { transitTown } from '../../src/fixtures/transit-plan';
import { compile } from '../../src/network';
import type { City, Scenario } from '../../src/schema';
import { createEngine } from '../../src/sim/engine';
import { button, city, clickWorld, pageErrors, sidebarSection, toolbarAction } from './helpers';

// TASK-456: the Transit tool and the inspectors of lines and stops, on a small synthetic city.

const { city: town } = transitTown();
const compiled = (() => {
  const result = compile(town);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled;
})();
/** Where a stop of a name is clicked: the first the way there, the second the way back. */
const kerb = (name: string, nth = 0) =>
  compiled.transit!.stops.filter((stop) => stop.name === name)[nth]!.kerb!;

async function openTown(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  const { manifest } = JSON.parse(
    await readFile('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
  );
  const project = { city: town, population: [], scenarios: [defaultScenario('grid5x5')] };
  manifest.name = town.name;
  manifest.files = Object.fromEntries(
    Object.entries(project).map(([key, value]) => [
      `${key}.json`,
      createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    ]),
  );
  await page.getByLabel('Open project').setInputFiles({
    name: 'town.cityflows.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ manifest, ...project })),
  });
  await expect(page.getByRole('heading', { name: town.name, exact: true })).toBeVisible();
  await expect(button(page, 'Play')).toBeEnabled();
}
const inspector = (page: Page) => page.getByRole('region', { name: 'Line inspector' });
const lineCount = (page: Page) =>
  city(page).then(({ transit }) => Object.keys(transit?.lines ?? {}).length);

test('draw a line, set ten minutes, save, reopen, run: a bus calls', async ({ page }) => {
  const errors = pageErrors(page);
  await openTown(page);
  await button(page, 'Transit').click();
  const says = page.getByRole('status', { name: 'Transit tool' });
  await clickWorld(page, kerb('West Street'));
  await expect(says).toHaveText('West Street, eastbound');
  await clickWorld(page, kerb('Middle Street'));
  await expect(says).toHaveText(/^Middle Street, eastbound · 0\.\d\d km$/);
  await clickWorld(page, kerb('East Street'));
  await expect(page.getByRole('list', { name: 'Stops of the line' })).toContainText('East Street');
  await page.keyboard.press('Enter');

  // It goes there and back, and its inspector is open.
  await expect(inspector(page).getByRole('heading', { name: 'Line 3', exact: true })).toBeVisible();
  await expect(inspector(page).getByText('not a real timetable')).toHaveCount(0);
  const directions = inspector(page).getByRole('combobox', { name: 'Direction', exact: true });
  await expect(directions.getByRole('option')).toHaveText(['To East Street', 'To West Street']);
  const every = inspector(page).getByLabel('Window 1 every (min)', { exact: true });
  await expect(every).toHaveValue('15');
  await every.fill('10');
  await every.press('Enter');
  await expect(every).toHaveValue('10');

  // The edges of the window move by key on the day chart.
  const start = inspector(page).getByRole('slider', { name: 'Window 1 start' });
  await start.press('ArrowRight');
  await expect(start).toHaveAttribute('aria-valuetext', '06:15');
  await start.press('ArrowLeft');
  await expect(start).toHaveAttribute('aria-valuetext', '06:00');

  const made = (await city(page)).transit!;
  const line = Object.values(made.lines).find(({ name }) => name === '3')!;
  expect(line.patterns.map(({ service }) => service)).toEqual(
    [1, 2].map(() => ({
      kind: 'headway',
      windows: [{ fromS: 6 * 3600, toS: 24 * 3600, headwayS: 600 }],
    })),
  );

  const download = page.waitForEvent('download');
  await (await toolbarAction(page, 'Save')).click();
  const bytes = await readFile((await (await download).path())!);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page
    .getByLabel('Open project')
    .setInputFiles({ name: 'town.cityflows', mimeType: 'application/zip', buffer: bytes });
  await expect(page.getByRole('heading', { name: town.name, exact: true })).toBeVisible();
  await expect(button(page, 'Play')).toBeEnabled();
  expect((await city(page)).transit).toEqual(made);
  await (await sidebarSection(page, 'Bus lines')).click();
  await page
    .getByRole('list', { name: 'Lines', exact: true })
    .getByText('3', { exact: true })
    .click();
  await expect(every).toHaveValue('10');
  expect(errors).toEqual([]);

  // The app has no bus service yet (architecture section 8): the saved project runs with it here.
  const files = unzipSync(new Uint8Array(bytes));
  const saved = compile(JSON.parse(strFromU8(files['city.json']!)) as City);
  if (!saved.ok) throw new Error(JSON.stringify(saved.diagnostics));
  const engine = createEngine();
  engine.load({
    compiled: saved.compiled,
    trips: [],
    scenario: (JSON.parse(strFromU8(files['scenarios.json']!)) as Scenario[])[0]!,
    population: [],
    busService: true,
  });
  const called = () =>
    engine
      .busRuns()
      .some(
        ({ run, calls }) =>
          run.startsWith(`${line.patterns[0]!.id}@`) && calls[1]!.departedS !== null,
      );
  for (let minute = 0; minute < 20 && !called(); minute++) engine.step(600);
  expect(called()).toBe(true);
});

test('a line drawn, changed and given a depot by keyboard, and undone', async ({ page }) => {
  const errors = pageErrors(page);
  await openTown(page);
  const before = (await city(page)).transit;
  await page.keyboard.press('7');
  const options = page.getByLabel('Transit options');
  const stop = options.getByRole('combobox', { name: 'Stop', exact: true });
  for (const label of ['West Street, eastbound', 'East Street, eastbound']) {
    await stop.selectOption({ label });
    await button(page, 'Add stop').press('Enter');
  }
  await button(page, 'Finish line').press('Enter');
  await expect.poll(() => lineCount(page)).toBe(4);

  // Another stop on its way, and its vehicle.
  await inspector(page).getByRole('button', { name: 'Change stops on the map' }).press('Enter');
  await stop.selectOption({ label: 'Middle Street, eastbound' });
  await button(page, 'Add stop').press('Enter');
  await button(page, 'Apply').press('Enter');
  await expect(
    inspector(page).getByRole('list', { name: 'Stops' }).getByRole('listitem'),
  ).toHaveText([/^West Street/, /^Middle Street/, /^East Street/]);
  const depot = inspector(page).getByRole('combobox', { name: 'Depot', exact: true });
  await depot.selectOption({ index: 1 });
  await expect(inspector(page).getByLabel('Depot holds')).toBeVisible();

  await button(page, 'Select').click();
  for (let i = 0; i < 3; i++) await (await toolbarAction(page, 'Undo')).click();
  await expect.poll(async () => (await city(page)).transit).toEqual(before);
  expect(errors).toEqual([]);
});

test('stops: one is added by a kerb, given a bay and moved; unused ones say why', async ({
  page,
}) => {
  const errors = pageErrors(page);
  await openTown(page);
  await button(page, 'Transit').click();
  await page
    .getByLabel('Transit options')
    .getByRole('button', { name: 'Stop', exact: true })
    .click();
  const road = compiled.roads.find(({ lengthM, lanes }) => {
    const { polyline } = compiled.lanes[lanes[0]!]!;
    return lengthM > 100 && polyline[0]!.y + 50 < polyline.at(-1)!.y && polyline[0]!.x > 300;
  })!;
  const lane = compiled.lanes[road.lanes[0]!]!;
  const middle = {
    x: (lane.polyline[0]!.x + lane.polyline.at(-1)!.x) / 2,
    y: (lane.polyline[0]!.y + lane.polyline.at(-1)!.y) / 2,
  };
  await clickWorld(page, middle);
  const stop = page.getByRole('region', { name: 'Bus stop inspector' });
  await expect(stop).toContainText('Southbound');
  await stop.getByText('Edit stop').click();
  await stop.getByLabel('Name').fill('Mill Lane');
  await stop.getByLabel('Name').press('Enter');
  await expect(stop.getByRole('heading', { name: 'Mill Lane' })).toBeVisible();
  await stop.getByRole('combobox', { name: 'Bay', exact: true }).selectOption('layby');
  await expect(stop).toContainText('Lay-by, 15 m');
  const placed = () =>
    city(page).then(({ transit }) =>
      Object.values(transit!.stops).find(({ name }) => name === 'Mill Lane')!,
    );
  const { at } = await placed();
  if (at.kind !== 'road') throw new Error(at.kind);

  // Dragged along its kerb.
  const onScreen = (y: number) =>
    page.evaluate(
      (point) => {
        const { left, top } = document
          .querySelector('canvas[aria-label="City map"]')!
          .getBoundingClientRect();
        const p = window.cityflows!.worldToScreen!(point);
        return { x: left + p.x, y: top + p.y };
      },
      { x: middle.x, y },
    );
  const from = await onScreen(middle.y);
  const to = await onScreen(middle.y + 20);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const now = (await placed()).at;
      return now.kind === 'road' && now.roadId === at.roadId ? now.positionM - at.positionM : 0;
    })
    .toBeGreaterThan(15);

  // A stop that cannot be used is in the panel with its reason.
  const { id } = await placed();
  await page.evaluate(
    (id) =>
      window.cityflows!.commit!({
        kind: 'moveStop',
        stopId: id,
        at: { kind: 'unused', pos: { x: 60, y: 60 }, reason: 'wrong_side' },
      }),
    id,
  );
  await (await sidebarSection(page, 'Bus lines')).click();
  await page.getByText('Unused stops (1)').click();
  const unused = page.getByRole('list', { name: 'Unused stops' }).getByRole('button');
  await expect(unused).toContainText('wrong side of the roads');
  await unused.click();
  await expect(stop).toContainText('Not used');
  await button(page, 'Delete stop').click();
  await expect(unused).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a city without a plan has the tool and no line', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await (await sidebarSection(page, 'Bus lines')).click();
  await expect(page.getByRole('list', { name: 'Lines', exact: true })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Unused stops' })).toHaveCount(0);
  await button(page, 'Transit').click();
  await expect(page.getByLabel('Transit options')).toContainText('No stop a bus can use');
  await page.keyboard.press('1');
  expect((await city(page)).transit).toBeUndefined();
});

test('a stop clicked and deleted by key before the pointer moves: the run has the edit', async ({
  page,
}) => {
  const errors = pageErrors(page);
  await openTown(page);
  await button(page, 'Transit').click();
  await page
    .getByLabel('Transit options')
    .getByRole('button', { name: 'Stop', exact: true })
    .click();
  const count = async () => Object.keys((await city(page)).transit!.stops).length;
  const before = await count();
  await clickWorld(page, kerb('Middle Street'));
  const stop = page.getByRole('region', { name: 'Bus stop inspector' });
  await expect(stop.getByRole('heading', { name: /^Middle Street/ })).toBeVisible();
  await page.keyboard.press('Delete');
  await expect.poll(count).toBe(before - 1);
  // The tool redraws without the stop it still had under the pointer, so the edit reaches the run.
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(button(page, 'Play')).toBeEnabled();
  await button(page, 'Play').click();
  await expect(button(page, 'Pause')).toBeVisible();
  expect(errors).toEqual([]);
});
