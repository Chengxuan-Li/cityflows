import { expect, test, type Page } from '@playwright/test';
import {
  button,
  chooseLook,
  expectQuality,
  look,
  openPage,
  pageErrors,
  stateHash,
} from './helpers';

// TASK-511: the weather in the Visual quality panel. Low stays as it was; each preset changes the
// view, with its clouds and its rain or snow where the switches allow; a drawn style keeps its own
// sky; going back to clear at Low gives the same picture again; none of it reaches the simulation.
const frame = (page: Page) => page.evaluate(async () => (await window.cityflows!.capture3D!())[1]!);

test('V511 weather presets change the 3D view, and clear at Low stays as it was', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the weather existed, kept in Standard: stored at TASK-538's version,
  // so it does not move to the model city.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v511'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({ shadows: false, shadowResolution: 1024, style: 'standard', version: 1 }),
      );
    sessionStorage.setItem('v511', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  const weatherState = async () =>
    JSON.parse((await view.getAttribute('data-weather')) ?? '{}') as {
      weather: string;
      clouds: boolean;
      precipitation: string | null;
    };
  // Low, pitched toward the horizon so the sky and the cloud layer show.
  await page.evaluate(() => window.cityflows!.setView3D!({ x: 120, y: 120 }, 1.5, 10, 25));
  // TASK-531: the weather is a Look row; its clouds and rain switches are quality, on Advanced.
  const panel = page.locator('#side-panel');
  await expectQuality(page, 'Low');
  await expect.poll(async () => (await weatherState()).weather).toBe('clear');
  const low = await frame(page);

  const weather = panel.getByLabel('Weather', { exact: true });
  const clouds = panel.getByRole('switch', { name: 'Clouds', exact: true });
  const fall = panel.getByRole('switch', { name: 'Rain and snow', exact: true });
  await expect(weather).toHaveValue('clear');
  await openPage(page, 'Advanced');
  for (const control of [clouds, fall]) await expect(control).not.toBeChecked();

  // At Low a preset changes the light alone; the weather leaves the quality preset as it was.
  await look(page);
  await weather.selectOption('overcast');
  await expect.poll(weatherState).toMatchObject({ weather: 'overcast', clouds: false });
  await expectQuality(page, 'Low');
  expect(await frame(page)).not.toBe(low);

  // With the effects, the clouds and the rain or snow on, every preset draws its own picture.
  await chooseLook(page, 'Quality', 'Balanced');
  await expect(view).toHaveAttribute('data-quality', /"shadowResolution":2048/);
  // Balanced turns the rain and snow on; the cloud layer is off in every preset (its cost; owner
  // 2026-12-11: the branch's presets win over TASK-516's clouds from Balanced).
  await openPage(page, 'Advanced');
  await expect(fall).toBeChecked();
  await expect(clouds).not.toBeChecked();
  for (const control of [clouds, fall]) await control.check();
  await look(page);
  const seen: string[] = [];
  const expected = {
    clear: { clouds: false, precipitation: null },
    partlyCloudy: { clouds: true, precipitation: null },
    overcast: { clouds: true, precipitation: null },
    rain: { clouds: true, precipitation: 'rain' },
    snow: { clouds: true, precipitation: 'snow' },
    fog: { clouds: false, precipitation: null },
  } as const;
  for (const [name, state] of Object.entries(expected)) {
    await weather.selectOption(name);
    await expect.poll(weatherState).toMatchObject({ weather: name, ...state });
    seen.push(await frame(page));
  }
  expect(new Set(seen).size).toBe(seen.length);
  // The rain and snow switch takes the fall away; the clouds switch the layer.
  await weather.selectOption('snow');
  await openPage(page, 'Advanced');
  await fall.uncheck();
  await expect.poll(weatherState).toMatchObject({ clouds: true, precipitation: null });
  await clouds.uncheck();
  await expect.poll(weatherState).toMatchObject({ clouds: false, precipitation: null });
  await clouds.check();
  await fall.check();

  // The drawn styles show the weather's clouds and rain or snow too, over their own sky
  // (claude/model-city-style, merged 2026-12-11: the branch's behaviour wins).
  await chooseLook(page, 'Style', 'Diorama');
  await expect(view).toHaveAttribute('data-style', 'diorama');
  await openPage(page, 'Advanced');
  await expect(clouds).toBeEnabled();
  await expect.poll(weatherState).toMatchObject({ clouds: true, precipitation: 'snow' });
  await chooseLook(page, 'Style', 'Standard');
  await expect(view).toHaveAttribute('data-style', 'standard');

  // Back to clear at Low: the same picture as before any weather.
  await weather.selectOption('clear');
  await chooseLook(page, 'Quality', 'Low');
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"off"/);
  await expect.poll(weatherState).toMatchObject({ weather: 'clear', clouds: false });
  expect(await frame(page)).toBe(low);

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
