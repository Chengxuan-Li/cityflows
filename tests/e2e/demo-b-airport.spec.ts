import { expect, test } from '@playwright/test';
import type { Vec2 } from '../../src/geo/vec2';
import { compile } from '../../src/network';
import {
  button,
  city,
  clickVehicle,
  closeSidebarOverlay,
  data,
  fitted,
  pageErrors,
  runAction,
  sampleQueues,
  toolbarAction,
  writeMetrics,
} from './helpers';

test.use({
  video: { mode: 'on', size: { width: 1440, height: 900 } },
  viewport: { width: 1440, height: 900 },
});

type Samples = Awaited<ReturnType<typeof sampleQueues>>;
const eventStartS = 8 * 3600 + 5 * 60;
const beforeEvent = (samples: Samples) =>
  Math.max(...samples.filter(({ timeS }) => timeS <= eventStartS).map(({ queue }) => queue));
const peak = (samples: Samples) => Math.max(...samples.map(({ queue }) => queue));

// The bundled Station city stands in for the airport: a terminal-style place whose timetable
// event lands 80 arrivals in five minutes, each picked up at a curb that serves 6 cars a minute.
test('demo B, terminal access: the 08:05 arrival wave queues cars; a dedicated arrival connector lowers the peak', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await (await toolbarAction(page, 'New')).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Station', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Station', level: 1 })).toBeVisible();
  await expect(button(page, 'Play')).toBeEnabled();
  const source = await city(page);
  const compiled = compile(source);
  if (!compiled.ok) throw new Error('Station city must compile');
  const screen = fitted(compiled.compiled, source);
  const place = Object.values(source.places).find(({ kind }) => kind === 'station')!;
  const at = await screen(page, (place.shape as { pos: Vec2 }).pos);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByRole('heading', { name: 'Station', level: 2 })).toBeVisible();
  await page.getByText('Events', { exact: true }).click();
  await expect(page.getByLabel('Starts at')).toHaveValue('08:05');
  await expect(page.getByLabel('Lasts (min)')).toHaveValue('5');
  await expect(page.getByLabel('Cars arriving')).toHaveValue('80');
  await page.screenshot({ path: info.outputPath('event.png') });
  await page.keyboard.press('Escape');

  await (await toolbarAction(page, 'Restart')).click();
  await expect(runAction(page, 'Step')).toBeEnabled();
  // TASK-531: queues are a data view, on the Data page.
  await data(page);
  await page.getByLabel('Queues', { exact: true }).check();
  await closeSidebarOverlay(page);
  const without = await sampleQueues(page, 8);
  expect(beforeEvent(without)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: info.outputPath('queue-one-connector.png') });

  await expect
    .poll(() => page.evaluate(() => window.cityflows!.drawnSnapshot!()?.timeS))
    .toBe(without.at(-1)!.timeS);
  const queuedId = await page.evaluate(() => {
    const snapshot = window.cityflows!.drawnSnapshot!();
    const index = snapshot?.state.subarray(0, snapshot.count).indexOf(2) ?? -1;
    return index < 0 ? null : snapshot!.id[index]!;
  });
  expect(queuedId).not.toBeNull();
  await clickVehicle(page, queuedId!);
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(
    'Waiting for space at the destination',
  );
  await page.screenshot({ path: info.outputPath('vehicle-waiting.png') });
  await page.keyboard.press('Escape');
  without.push(...(await sampleQueues(page, 12)));
  expect(peak(without)).toBeGreaterThan(40);

  await page.mouse.click(at.x, at.y);
  await expect(page.getByRole('heading', { name: 'Station', level: 2 })).toBeVisible();
  await page.getByText('Connectors', { exact: true }).click();
  await button(page, 'Add connector').click();
  await expect(page.getByText(/^Edit applied ·/)).toBeVisible();
  await page.getByLabel('Direction').nth(2).selectOption('in');
  // An edit runs in a worker: the city has it a moment later.
  await expect
    .poll(async () => (await city(page)).places[place.id]!.connectors.map((c) => c.direction)[2])
    .toBe('in');
  const connectors = (await city(page)).places[place.id]!.connectors;
  expect(connectors).toHaveLength(3);
  await page.screenshot({ path: info.outputPath('arrival-connector.png') });
  await page.keyboard.press('Escape');

  await (await toolbarAction(page, 'Restart')).click();
  await expect(runAction(page, 'Step')).toBeEnabled();
  const withConnector = await sampleQueues(page, 20);
  expect(beforeEvent(withConnector)).toBeLessThanOrEqual(2);
  expect(peak(withConnector)).toBeLessThan(peak(without));
  const end = await page.evaluate(() => window.cityflows!.metrics());
  expect(end.trips.failed).toBe(0);
  await page.screenshot({ path: info.outputPath('queue-two-connectors.png') });

  await writeMetrics(info, {
    demo: 'B, terminal access (bundled Station city, 08:05 arrival of 80 cars over 5 min)',
    queueBeforeEvent: {
      oneConnector: beforeEvent(without),
      twoConnectors: beforeEvent(withConnector),
    },
    peakQueue: { oneConnector: peak(without), twoConnectors: peak(withConnector) },
    queueByMinute: {
      timeS: without.map(({ timeS }) => timeS),
      oneConnector: without.map(({ queue }) => queue),
      twoConnectors: withConnector.map(({ queue }) => queue),
    },
    addedConnector: connectors[2],
    screenshots: [
      'event.png',
      'queue-one-connector.png',
      'vehicle-waiting.png',
      'arrival-connector.png',
      'queue-two-connectors.png',
    ],
  });
  expect(errors).toEqual([]);
});

test('both synthetic airports open from Test layouts and fit the runway on the map', async ({
  page,
}, info) => {
  const errors = pageErrors(page);
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  for (const { id, name, pads } of [
    { id: 'syntheticAirport', name: 'Synthetic airport', pads: 0 },
    { id: 'syntheticAirportBacktrack', name: 'Synthetic airport (backtrack)', pads: 2 },
  ]) {
    await (await toolbarAction(page, 'New')).click();
    const layouts = page.getByRole('region', { name: 'Test layouts', exact: true });
    await layouts.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
    await expect(button(page, 'Play')).toBeEnabled();

    const source = await city(page);
    await expect(page.getByRole('table', { name: 'Departures' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Arrivals' })).toBeVisible();
    expect(source.airport?.turnPads).toHaveLength(pads);
    const ends = Object.values(source.airport!.runways)[0]!.ends.map(({ pos }) => pos);
    const canvas = page.locator('canvas[data-airside-areas]');
    await expect(canvas).toHaveAttribute('data-airside-areas', /^[1-9]\d*$/);
    await expect
      .poll(() =>
        canvas.evaluate((element, ends) => {
          const { width, height } = element.getBoundingClientRect();
          return ends.every((pos) => {
            const { x, y } = window.cityflows!.worldToScreen!(pos);
            return x >= 0 && y >= 0 && x < width && y < height;
          });
        }, ends),
      )
      .toBe(true);
    const stand = Object.values(source.airport!.stands).find(({ ref }) => ref === 'M1')!;
    const point = await canvas.evaluate((element, pos) => {
      const { left, top } = element.getBoundingClientRect();
      const { x, y } = window.cityflows!.worldToScreen!(pos);
      return { x: left + x, y: top + y };
    }, stand.pos);
    await page.mouse.click(point.x, point.y);
    const inspector = page.getByRole('region', { name: 'Stand inspector' });
    await expect(inspector.getByRole('heading', { name: 'Stand M1' })).toBeVisible();
    await expect(inspector).toContainText('Maintenance');
    await expect(inspector).toContainText('Occupancy');
    // TASK-531: Data › Flights opens the flight board (the status bar's button before).
    await data(page);
    await button(page, 'Open flight board').click();
    const departures = page.getByRole('table', { name: 'Departures' });
    await expect(departures).toBeVisible();
    const firstFlight = await departures.locator('tbody tr').first().innerText();
    await page
      .getByRole('region', { name: 'Departures' })
      .getByRole('button', { name: 'Later' })
      .click();
    await expect(departures.locator('tbody tr').first()).not.toHaveText(firstFlight);
    await page.screenshot({ path: info.outputPath(`${id}.png`) });

    await page.goto(`/?city=${id}`);
    await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
    await expect(button(page, 'Play')).toBeEnabled();
    expect((await city(page)).airport).toEqual(source.airport);
  }
  expect(errors).toEqual([]);
});

// TASK-300: the wind control in the flight board turns the synthetic airport from 27 to 09.
test('the wind control changes the runway configuration of the synthetic airport', async ({
  page,
}, info) => {
  const errors = pageErrors(page);
  await page.goto('/?city=syntheticAirport');
  await expect(button(page, 'Play')).toBeEnabled();
  const runways = page.getByRole('region', { name: 'Runways' });
  await expect(runways).toContainText('In use27');
  await page.getByLabel('Wind from (°)').fill('70');
  await page.getByLabel('Wind speed (kt)').fill('12');
  await page.screenshot({ path: info.outputPath('wind-set.png') });
  // A minute at a time until the change has opened 09.
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.cityflows!.step(600));
        return runways.innerText();
      },
      { timeout: 60_000, intervals: [100] },
    )
    // TASK-531: the details' labels show in capitals.
    .toMatch(/In use\s*09[\s\S]*Last change\s*27 to 09/i);
  await page.screenshot({ path: info.outputPath('runway-09.png') });
  expect(errors).toEqual([]);
});
