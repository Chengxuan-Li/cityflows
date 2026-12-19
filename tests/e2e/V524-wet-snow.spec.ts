import { expect, test, type Page } from '@playwright/test';
import { button, chooseLook, expectQuality, pageErrors, stateHash } from './helpers';

// TASK-524: wet and snowy surfaces while rain or snow falls. Low leaves them off; from Balanced
// rain wets the ground and fills the gutters, and snow lies on it in piles beside the cleared walks
// and roads, in Standard and in the drawn styles; the switch, or a clear sky, gives the same picture
// as without them; none of it reaches the simulation.
const frame = async (page: Page) => (await page.evaluate(() => window.cityflows!.capture3D!()))[1]!;

test('V524 rain wets the ground and snow lies on it, from Balanced, and clear stays as it was', async ({
  page,
}) => {
  // TASK-549: the Model city facades and roofs (TASK-543, 544) made its frames slower on CI's software
  // renderer; the test took 3.0 min before them and runs past 4 min after.
  test.setTimeout(420_000);
  const errors = pageErrors(page);
  // A viewer who chose Low before the wet surfaces existed (and after ambient occlusion moved to
  // Balanced, so the stored Low has it off), kept in Standard: stored at TASK-538's version, so it
  // does not move to the model city.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('v524'))
      localStorage.setItem(
        'cityflows.visual',
        JSON.stringify({
          shadows: false,
          shadowResolution: 1024,
          ambientOcclusion: false,
          style: 'standard',
          version: 1,
        }),
      );
    sessionStorage.setItem('v524', '1');
  });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await page.evaluate(() =>
    window.cityflows!.openGenerated({ pattern: 'organic', seed: 1, blocks: 6, river: true }),
  );
  await page.evaluate(() => window.cityflows!.step(600));
  const hash = await stateHash(page);
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  // Close over the streets, pitched so the paving reflects the sky (and near enough for the snow
  // piles, built within 250 m of the camera). Set again until the 3D view has taken it.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityflows!.setView3D!({ x: 0, y: 0 }, 5, 35, 30));
      return (await page.evaluate(() => window.cityflows!.view3D!()))?.zoom;
    })
    .toBeCloseTo(5);
  const surfaces = async () =>
    JSON.parse((await view.getAttribute('data-surfaces')) ?? '{}') as {
      on: boolean;
      wet: number;
      puddles: number;
      snow: number;
    };
  const set = (next: Record<string, unknown>) =>
    page.evaluate((v) => window.cityflows!.setVisual!(v), next);

  await expectQuality(page, 'Low');
  // At Low rain leaves the ground as it was (in tests the surfaces settle at once).
  await set({ weather: 'rain' });
  await expect.poll(surfaces).toMatchObject({ on: false, wet: 1, puddles: 1 });
  await set({ weather: 'clear' });

  await chooseLook(page, 'Quality', 'Balanced');
  await expect.poll(surfaces).toMatchObject({ on: false, wet: 0, snow: 0 });
  const clear = await frame(page);
  await set({ surfaceWeather: false });
  expect(await frame(page)).toBe(clear);
  await set({ surfaceWeather: true });

  // In each style rain and snow change the picture, and the sky clearing gives the same picture as
  // before any weather. (A style switch itself can redraw a few trees differently, so each style
  // keeps its own clear picture.)
  for (const style of ['standard', 'model'] as const) {
    await set({ style, weather: 'clear' });
    await expect(view).toHaveAttribute('data-style', style);
    const before = style === 'standard' ? clear : await frame(page);
    for (const [weather, state] of [
      ['rain', { wet: 1, puddles: 1, snow: 0 }],
      ['snow', { wet: 0, puddles: 0, snow: 1 }],
    ] as const) {
      await set({ weather, surfaceWeather: false });
      await expect.poll(surfaces).toMatchObject({ on: false, ...state });
      const dry = await frame(page);
      await set({ surfaceWeather: true });
      await expect.poll(surfaces).toMatchObject({ on: true, ...state });
      expect(await frame(page), `${style} ${weather}`).not.toBe(dry);
      // Water drains by the drainage map round the view; snow is piled beside the cleared walks
      // and roads, and lies on the roofs as a layer, both built round the view over a few frames.
      await expect(view).toHaveAttribute('data-drain', /^-?\d+,-?\d+$/);
      if (weather === 'snow') {
        await expect
          .poll(async () => JSON.parse((await view.getAttribute('data-snow-banks')) ?? '{}').pieces)
          .toBeGreaterThan(0);
        await expect
          .poll(
            async () => JSON.parse((await view.getAttribute('data-roof-snow')) ?? '{}').triangles,
          )
          .toBeGreaterThan(0);
      }
    }
    await set({ weather: 'clear' });
    await expect.poll(surfaces).toMatchObject({ on: false, wet: 0, puddles: 0, snow: 0 });
    expect(await frame(page), `${style} clear again`).toBe(before);
  }

  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
