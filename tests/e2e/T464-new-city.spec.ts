import process from 'node:process';
import { expect, test, type Page } from '@playwright/test';
import { developGroup, toolbarAction } from './helpers';

// TASK-464: the New-city sheet's "Generate a city" at the smallest size: generate, run, save and
// reopen; the same options and seed twice; a radial plan with its river in the United Kingdom;
// cancel and the replace question keep the old city; the credit line; no request leaves the app. `CITYFLOWS_T464_HEAP=1` also reads the generator worker's JS heap at
// the largest size offered through a CDP session (a reading, not a gate).

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page) => page.locator('.toolbar-title h1');
const form = (page: Page) => page.getByRole('dialog', { name: 'Generate a city' });

async function openForm(page: Page) {
  await (await toolbarAction(page, 'New')).click();
  await page
    .getByRole('dialog', { name: 'New city' })
    .getByRole('button', { name: 'Generate a city…' })
    .click();
  await expect(form(page)).toBeVisible();
}

/** The size in blocks a side, stepped up from the smallest (4). */
async function fill(page: Page, blocks: number, seed: number) {
  const size = form(page).getByRole('slider', { name: 'Size' });
  await size.press('Home');
  const least = Number(await size.getAttribute('min'));
  for (let b = least; b < blocks; b++) await size.press('ArrowRight');
  await form(page).getByRole('spinbutton', { name: 'Seed' }).fill(String(seed));
}

async function generate(page: Page, name: string) {
  await button(page, 'Create city').click();
  // The sheet closes once the new session is set; the name alone may be the old city's.
  await expect(form(page)).toBeHidden({ timeout: 60_000 });
  await expect(title(page)).toHaveText(name);
  await expect(button(page, 'Play')).toBeEnabled();
}

/** The engine's state hash one simulated minute after the start. */
async function minuteHash(page: Page) {
  await page.evaluate(() => window.cityflows!.step(600));
  return page.evaluate(() => window.cityflows!.hash());
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
});

const generated = 'Generated cities and test layouts';
const summary7 =
  'Organic grid · 4 × 4 blocks · 150 a hectare · river · Germany · bus plan · seed 7';

test('T464 generate, run one minute, save, reopen: the same hash', async ({ page }) => {
  await openForm(page);
  await expect(form(page).getByRole('slider', { name: 'Size' })).toHaveValue('15');
  await fill(page, 4, 7);
  const name = await form(page).getByLabel('City name').inputValue();
  await expect(form(page).getByText(/^Organic grid · [\d.]+ km² · about \d+ roads$/)).toBeVisible();
  // Decision 3's defaults for the newer fields.
  await expect(form(page).getByRole('button', { name: 'Organic grid' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(form(page).getByRole('button', { name: '150' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(form(page).getByRole('switch', { name: 'River' })).toBeChecked();
  await expect(form(page).getByRole('switch', { name: 'Bus plan' })).toBeChecked();
  await expect(form(page).getByRole('switch', { name: 'Bus plan' })).toHaveAccessibleDescription(
    /buses do not run/,
  );
  await expect(form(page).getByLabel('Country')).toHaveValue('de');
  await expect(form(page).getByRole('img', { name: /^Street plan of seed 7/ })).toBeVisible();
  await generate(page, name);
  const first = await minuteHash(page);

  const downloading = page.waitForEvent('download');
  await button(page, 'Save').click();
  const download = await downloading;

  // Generate again: Develop shows the options and fills the form with them (TASK-531).
  await developGroup(page, generated);
  await expect(page.getByText(summary7)).toBeVisible();
  await button(page, 'Generate again…').click();
  await expect(form(page).getByRole('spinbutton', { name: 'Seed' })).toHaveValue('7');
  await expect(form(page).getByLabel('City name')).toHaveValue(name);
  await generate(page, name);
  expect(await minuteHash(page)).toBe(first);

  await page.getByLabel('Open project').setInputFiles((await download.path())!);
  await expect(button(page, 'Undo')).toBeDisabled();
  await developGroup(page, generated);
  await expect(page.getByText(summary7)).toBeVisible();
  await expect(button(page, 'Play')).toBeEnabled();
  expect(await minuteHash(page)).toBe(first);
});

test('T464 a radial plan with its river in the United Kingdom', async ({ page }) => {
  await openForm(page);
  await form(page).getByRole('button', { name: 'Radial' }).click();
  await form(page).getByRole('button', { name: '80' }).click();
  await form(page).getByLabel('Country').selectOption('gb');
  await fill(page, 6, 2);
  await expect(form(page).getByText(/^Radial · [\d.]+ km² · about \d+ roads$/)).toBeVisible();
  // With a river the radial plan starts at 6 blocks, and the form says why.
  await expect(form(page).getByRole('slider', { name: 'Size' })).toHaveAttribute('min', '6');
  await expect(form(page).getByText(/a radial plan is at least 6 blocks across/)).toBeVisible();
  // The preview draws the radial plan's streets and its river's water.
  const preview = form(page).getByRole('img', { name: /^Street plan of seed 2/ });
  const inks = () =>
    preview.evaluate((canvas: HTMLCanvasElement) => {
      const water = getComputedStyle(canvas).getPropertyValue('--preview-water').trim();
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(water.slice(i, i + 2), 16));
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let drawn = 0;
      let river = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! === 0) continue;
        drawn++;
        if (data[i] === r && data[i + 1] === g && data[i + 2] === b) river++;
      }
      return { drawn, river };
    });
  const withRiver = await inks();
  expect(withRiver.river).toBeGreaterThan(1000);
  expect(withRiver.drawn).toBeGreaterThan(withRiver.river + 1000);
  await form(page).getByRole('switch', { name: 'River' }).click();
  await expect.poll(async () => (await inks()).river).toBe(0);
  await form(page).getByRole('switch', { name: 'River' }).click();

  const name = await form(page).getByLabel('City name').inputValue();
  await generate(page, name);
  const city = await page.evaluate(() => {
    const { drivingSide, markingTheme, country } = window.cityflows!.city!();
    return { drivingSide, markingTheme, country };
  });
  expect(city).toEqual({ drivingSide: 'left', markingTheme: 'uk', country: 'gb' });
  const first = await minuteHash(page);

  // Develop shows every option; Generate again fills them and makes the same city.
  await developGroup(page, generated);
  const summary = page.getByText(
    'Radial · 6 blocks across · 80 a hectare · river · United Kingdom · bus plan · seed 2',
  );
  await expect(summary).toBeVisible();
  await button(page, 'Generate again…').click();
  await expect(form(page).getByRole('button', { name: 'Radial' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(form(page).getByRole('button', { name: '80' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(form(page).getByLabel('Country')).toHaveValue('gb');
  await expect(form(page).getByRole('switch', { name: 'River' })).toBeChecked();
  await generate(page, name);
  expect(await minuteHash(page)).toBe(first);
});

test('T464 cancel keeps the old city', async ({ page }) => {
  // An edit: every path that replaces the city asks first.
  await page.evaluate(async () => {
    const place = Object.values(window.cityflows!.city!().places)[0]!;
    await window.cityflows!.commit!({
      kind: 'updatePlace',
      placeId: place.id,
      patch: { population: place.population + 1 },
    });
  });
  await expect(button(page, 'Undo')).toBeEnabled();
  const question = page.getByRole('alertdialog', { name: 'Replace 5 × 5 grid?' });

  await (await toolbarAction(page, 'New')).click();
  await page
    .getByRole('dialog', { name: 'New city' })
    .getByRole('button', { name: 'Town' })
    .click();
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();

  await page
    .getByRole('dialog', { name: 'New city' })
    .getByRole('button', { name: 'Generate a city…' })
    .click();
  await fill(page, 14, 2);
  await button(page, 'Create city').click();
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(form(page)).toBeVisible();
  await button(page, 'Create city').click();
  await question.getByRole('button', { name: 'Replace' }).click();
  await expect(form(page).getByRole('progressbar', { name: 'Generation progress' })).toBeVisible();
  await form(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(button(page, 'Create city')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(form(page)).toBeHidden();
  await expect(title(page)).toHaveText('5 × 5 grid');
  await expect(button(page, 'Undo')).toBeEnabled();
});

test('T464 the credit line says generated', async ({ page }) => {
  await openForm(page);
  await fill(page, 4, 1);
  await form(page).getByLabel('City name').fill('Testburg');
  await generate(page, 'Testburg');
  await expect(page.locator('.attribution')).toHaveText('Generated city');
});

test('T464 no tile request', async ({ page, baseURL }) => {
  const away: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(baseURL!) && !request.url().startsWith('data:'))
      away.push(request.url());
  });
  await openForm(page);
  await fill(page, 4, 3);
  await generate(page, await form(page).getByLabel('City name').inputValue());
  await page.evaluate(() => window.cityflows!.step(600));
  await expect(page.getByLabel('City map')).toBeVisible();
  expect(away).toEqual([]);
});

test('T464 the worker heap at the largest size offered', async ({ page, browser }) => {
  test.skip(!process.env.CITYFLOWS_T464_HEAP, 'a reading: CITYFLOWS_T464_HEAP=1');
  test.setTimeout(240_000);
  const cdp = await browser.newBrowserCDPSession();
  let peak = 0;
  let id = 0;
  const attached = new Set<string>();
  const sessions = new Set<string>();
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const reply = JSON.parse(message) as { result?: { usedSize?: number } };
    peak = Math.max(peak, reply.result?.usedSize ?? 0);
  });
  await openForm(page);
  // The largest offered: one step under the first size the create button refuses.
  const size = form(page).getByRole('slider', { name: 'Size' });
  await size.press('End');
  while (await button(page, 'Create city').isDisabled()) await size.press('ArrowLeft');
  const name = await form(page).getByLabel('City name').inputValue();
  const roads = await form(page).locator('output').textContent();
  await button(page, 'Create city').click();
  const started = Date.now();
  const reading = setInterval(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const target of targetInfos)
      if (target.type === 'worker' && !attached.has(target.targetId)) {
        attached.add(target.targetId);
        const { sessionId } = await cdp.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: false,
        });
        sessions.add(sessionId);
      }
    for (const sessionId of sessions)
      void cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id: ++id, method: 'Runtime.getHeapUsage' }),
        })
        .catch(() => sessions.delete(sessionId));
  }, 250);
  await expect(title(page)).toHaveText(name, { timeout: 200_000 });
  clearInterval(reading);
  const seconds = (Date.now() - started) / 1000;
  const description = `${roads}: peak worker JS heap ${(peak / 2 ** 30).toFixed(2)} GiB over ${id} readings, generate and open ${seconds.toFixed(1)} s`;
  console.log(description);
  test.info().annotations.push({ type: 'worker heap', description });
});
