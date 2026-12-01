import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { busTown } from '../../src/fixtures/bus-town';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { button, city, pageErrors, sidebarSection, toolbarAction } from './helpers';

// TASK-453: bus lines generated from the panel, saved and opened again.

test('generate, save, reopen: the same lines', async ({ page }) => {
  const errors = pageErrors(page);
  const { manifest } = JSON.parse(
    await readFile('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
  );
  const project = { city: busTown(), population: [], scenarios: [defaultScenario('grid5x5')] };
  manifest.name = project.city.name;
  manifest.files = Object.fromEntries(
    Object.entries(project).map(([key, value]) => [
      `${key}.json`,
      createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    ]),
  );
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  const map = page.getByLabel('City map', { exact: true });
  const panel = page.getByRole('region', { name: 'Bus lines', exact: true });
  const lines = panel.getByRole('list', { name: 'Lines', exact: true }).getByRole('listitem');
  const generate = button(page, 'Generate bus lines');

  // A city without stops: no line, and why.
  await (await sidebarSection(page, 'Bus lines')).click();
  await generate.click();
  await expect(panel.getByRole('status')).toHaveText(/no bus stop a bus can use/);
  await expect(lines).toHaveCount(0);
  await expect(button(page, 'Play')).toBeEnabled();

  await page.getByLabel('Open project').setInputFiles({
    name: 'town.cityflows.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ manifest, ...project })),
  });
  await expect(map).toHaveAttribute('data-bus-stops');
  await expect(map).not.toHaveAttribute('data-bus-lines');
  await expect(generate).toBeEnabled();
  await page.getByLabel('Line seed', { exact: true }).fill('2');
  await generate.click();
  await expect(panel.getByRole('status')).toHaveText(/seed 2$/);
  const count = await lines.count();
  expect(count).toBeGreaterThan(1);
  await expect(lines.first()).toContainText(/km, \d+ \/ \d+ stops, every \d+/);
  await expect(panel).toContainText('30 seats, 70 places (assumed)');
  // Nothing is dropped in this town at this seed, so the list of reasons does not show.
  await expect(panel.getByLabel('Ways dropped', { exact: true })).toHaveCount(0);
  await expect(map).toHaveAttribute('data-bus-lines', new RegExp(`"lines":${count},`));
  const made = (await city(page)).transit!;
  expect(Object.keys(made.lines)).toHaveLength(count);

  // The run waits for a restart, and no bus drives the lines.
  await expect(page.getByText('Restart to apply changes')).toBeVisible();
  await expect(button(page, 'Play')).toBeDisabled();
  await (await toolbarAction(page, 'Restart')).click();
  await expect(button(page, 'Play')).toBeEnabled();

  // The same seed again changes nothing.
  await generate.click();
  await expect(generate).toBeEnabled();
  expect((await city(page)).transit).toEqual(made);
  await expect(page.getByText('Restart to apply changes')).toBeHidden();

  await panel.getByRole('checkbox', { name: 'Show on the map', exact: true }).uncheck();
  await expect(map).toHaveAttribute('data-bus-lines', /"lines":0,/);

  const download = page.waitForEvent('download');
  await (await toolbarAction(page, 'Save')).click();
  const file = (await (await download).path())!;
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.getByLabel('Open project').setInputFiles({
    name: 'town.cityflows',
    mimeType: 'application/zip',
    buffer: await readFile(file),
  });
  await expect(map).toHaveAttribute('data-bus-lines');
  await expect(button(page, 'Play')).toBeEnabled();
  expect((await city(page)).transit).toEqual(made);
  if (!(await panel.isVisible())) await (await sidebarSection(page, 'Bus lines')).click();
  await expect(lines).toHaveCount(count);
  expect(errors).toEqual([]);
});
