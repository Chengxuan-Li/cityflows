import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { button, pageErrors, showCheck, stateHash } from './helpers';

// TASK-536: in the model city a vivid vehicle's weakest colour channel went below zero, and the
// tilt-shift's gather (effects.ts) took its square root: NaN, spread over the gather and drawn
// black. The vehicles nearest the camera, where the blur is widest, showed black blobs. A first
// visit opens in the model city at Balanced, which takes the tilt-shift.
test.use({ storageState: { cookies: [], origins: [] } });

test('V536 vehicles near the camera in the model city have no black blobs', async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  // On until a few cars drive.
  await page.evaluate(async () => {
    const api = window.cityflows!;
    for (let i = 0; i < 40 && (await api.snapshot!()).count < 6; i++) await api.step(600);
  });
  const hash = await stateHash(page);
  // The cars' class colour, teal, is one of the vivid ones.
  await showCheck(page, 'Colour vehicles by class');
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-style', 'model', { timeout: 120_000 });
  // The tilt-shift draws with any tone curve.
  await expect(view).toHaveAttribute('data-quality', /"toneMapping":"(?!off")/);

  // Each vehicle in turn in the near field, where the tilt-shift blurs: the camera, about 60 m
  // from the point it looks at, low over the ground, has the vehicle 33 m before that point.
  const ids = await page.evaluate(() => {
    const s = window.cityflows!.drawnSnapshot!()!;
    return [...s.id.slice(0, s.count)].slice(0, 3);
  });
  expect(ids.length).toBeGreaterThan(0);
  const blobs: Record<number, number> = {};
  for (const id of ids) {
    const shot = await page.evaluate(async (id) => {
      const api = window.cityflows!;
      const s = api.drawnSnapshot!()!;
      const i = [...s.id.slice(0, s.count)].indexOf(id);
      const bearing = (30 * Math.PI) / 180;
      api.setView3D!(
        { x: s.x[i]! - 33 * Math.sin(bearing), y: s.y[i]! - 33 * Math.cos(bearing) },
        15,
        12,
        30,
      );
      const image = (await api.capture3D!())[1]!;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-view="3d"]')!;
      return { image, at: api.vehicleToScreen!(id), scale: canvas.width / canvas.clientWidth };
    }, id);
    await writeFile(
      info.outputPath(`vehicle-${id}.png`),
      Buffer.from(shot.image.split(',')[1]!, 'base64'),
    );
    if (!shot.at) continue;
    blobs[id] = await page.evaluate(async ({ image, at, scale }) => {
      const bitmap = await createImageBitmap(await (await fetch(image)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      // A box of 120 CSS pixels round the vehicle.
      const r = Math.round(60 * scale);
      const x0 = Math.max(0, Math.round(at!.x * scale) - r),
        y0 = Math.max(0, Math.round(at!.y * scale) - r);
      const px = context.getImageData(
        x0,
        y0,
        Math.min(bitmap.width - x0, 2 * r),
        Math.min(bitmap.height - y0, 2 * r),
      ).data;
      bitmap.close();
      let black = 0;
      for (let k = 0; k < px.length; k += 4) if (px[k]! + px[k + 1]! + px[k + 2]! === 0) black++;
      return black;
    }, shot);
  }
  console.info('V536 black pixels near each vehicle', JSON.stringify(blobs));
  expect(Object.keys(blobs).length).toBeGreaterThan(0);
  // The tyres' darkest pixels are pure black, about 50 round a car; a car drawn black, about 2,000.
  for (const black of Object.values(blobs)) expect(black, JSON.stringify(blobs)).toBeLessThan(300);
  expect(await stateHash(page)).toBe(hash);
  expect(errors).toEqual([]);
});
