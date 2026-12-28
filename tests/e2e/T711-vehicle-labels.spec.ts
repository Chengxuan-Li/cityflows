import { expect, test, type Page } from '@playwright/test';
import { button, pageErrors, panelTab, toggleLayers } from './helpers';

// TASK-711: labels on the moving trains, trams and aircraft, a switch a kind in Show, Vehicle
// labels: off by default, shown in 2D and 3D, never over each other, following their vehicles.

const hauptbahnhof = { x: -345, y: -289 };

interface Chip {
  key: string;
  kind: string;
  text: string;
  x: number;
  y: number;
  box: { left: number; top: number; right: number; bottom: number };
}

/** The vehicle labels shown on each of `frames` animation frames, and each frame's time (ms). */
function timedChips(page: Page, frames: number) {
  return page.evaluate(async (frames) => {
    const result: Chip[][] = [],
      times: number[] = [];
    for (let i = 0; i < frames; i++) {
      times.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)));
      result.push(
        [...document.querySelectorAll<HTMLElement>('.map-vehicle-label:not([hidden])')].map(
          (element) => {
            const { left, top, right, bottom } = element
              .querySelector('.map-vehicle-chip')!
              .getBoundingClientRect();
            const [x, y] = /translate\(([-\d.]+)px, ([-\d.]+)px\)/
              .exec(element.style.transform)!
              .slice(1)
              .map(Number);
            // As `plainLabel` writes it: "[S1] Hauptbahnhof", "DLH401 D-AIMA / Landing RWY 09".
            const part = (name: string) => {
              const e = element.querySelector<HTMLElement>(`.map-vehicle-${name}`);
              return e && !e.hidden ? e.textContent! : '';
            };
            const badge = part('badge');
            const first = [badge && `[${badge}]`, part('text'), part('aside')].filter(Boolean);
            return {
              key: element.dataset.key!,
              kind: element.dataset.kind!,
              text: [first.join(' '), part('detail')].filter(Boolean).join(' / '),
              x: x!,
              y: y!,
              box: { left, top, right, bottom },
            };
          },
        ),
      );
    }
    return { frames: result, times };
  }, frames);
}

/** The vehicle labels shown on each of `frames` animation frames. */
const chips = async (page: Page, frames = 1) => (await timedChips(page, frames)).frames;

const overlapping = (frame: Chip[]) =>
  frame.some((a, i) =>
    frame
      .slice(i + 1)
      .some(
        (b) =>
          a.box.left < b.box.right - 0.5 &&
          b.box.left < a.box.right - 0.5 &&
          a.box.top < b.box.bottom - 0.5 &&
          b.box.top < a.box.bottom - 0.5,
      ),
  );

async function vehicleSwitch(page: Page, label: string, on: boolean) {
  await page
    .getByRole('region', { name: 'Map layers' })
    .getByLabel(label, { exact: true })
    .setChecked(on);
}

test('T711 Freiburg: S-Bahn and tram labels by switch, in 3D and 2D, clear of each other', async ({
  page,
}, info) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(30_000);
  const errors = pageErrors(page);
  await page.route('https://**/*', (route) => route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?city=freiburg');
  await expect(button(page, '3D')).toBeEnabled({ timeout: 120_000 });
  const root = page.locator('.map-vehicle-labels');

  // The city's kinds only, all off.
  await toggleLayers(page);
  const region = page.getByRole('region', { name: 'Map layers' });
  for (const label of ['S-Bahn', 'Trams'])
    await expect(region.getByLabel(label, { exact: true })).not.toBeChecked();
  for (const label of ['Trains', 'Metro', 'Aircraft'])
    await expect(region.getByLabel(label, { exact: true })).toHaveCount(0);
  expect(await chips(page)).toEqual([[]]);
  await vehicleSwitch(page, 'S-Bahn', true);
  await vehicleSwitch(page, 'Trams', true);
  await toggleLayers(page);

  await button(page, '3D').click();
  const canvas = page.getByLabel('3D city view', { exact: true });
  await expect(canvas).toHaveAttribute('data-view', '3d');
  if (await button(page, 'Play').isVisible()) await button(page, 'Play').click();
  await page.evaluate((centre) => window.cityflows!.setView3D!(centre, 1.2, 50, 0), hauptbahnhof);
  await expect
    .poll(async () => Number(await root.getAttribute('data-labels')), { timeout: 60_000 })
    .toBeGreaterThan(0);
  await canvas.screenshot({ path: info.outputPath('freiburg-3d.png') });

  // Two seconds of frames: never over each other, each label at its vehicle's point every frame,
  // in one slot, moving in small steps; none blinks off and on.
  const { frames, times } = await timedChips(page, 120);
  for (const frame of frames) {
    expect(overlapping(frame)).toBe(false);
    for (const chip of frame) {
      expect(['sbahn', 'tram']).toContain(chip.kind);
      // A line badge and the destination, no arrow: "[S1] Freiburg (Breisgau) Hauptbahnhof".
      expect(chip.text).toMatch(/^\[(S|T)\d+\] [^→]+$/);
    }
  }
  const byKey = new Map<string, Chip[]>();
  frames.forEach((frame, i) => {
    for (const chip of frame) {
      const list = byKey.get(chip.key) ?? [];
      list[i] = chip;
      byKey.set(chip.key, list);
    }
  });
  for (const list of byKey.values()) {
    // A label that hides stays off at least the layout's hold (700 ms) before it shows again.
    let offSince: number | null = null;
    for (let i = 0; i < frames.length; i++) {
      const chip = list[i];
      if (!chip) {
        if (i > 0 && list[i - 1]) offSince = times[i]!;
        continue;
      }
      if (offSince !== null) expect(times[i]! - offSince).toBeGreaterThanOrEqual(650);
      offSince = null;
      // From frame to frame it moves in small steps with its vehicle.
      const before = list[i - 1];
      if (before) expect(Math.hypot(chip.x - before.x, chip.y - before.y)).toBeLessThan(40);
    }
  }

  // Trams off: only S-Bahn labels; all off: none.
  await toggleLayers(page);
  await vehicleSwitch(page, 'Trams', false);
  await expect
    .poll(async () => (await chips(page))[0]!.every((chip) => chip.kind === 'sbahn'))
    .toBe(true);
  await vehicleSwitch(page, 'S-Bahn', false);
  await expect(root).toHaveAttribute('data-labels', '0');
  await vehicleSwitch(page, 'S-Bahn', true);
  await vehicleSwitch(page, 'Trams', true);
  await toggleLayers(page);

  // The 2D map labels its vehicles too.
  await button(page, '2D').click();
  await page.evaluate((centre) => window.cityflows!.setView2D!(centre, 1.5), hauptbahnhof);
  await expect
    .poll(async () => Number(await root.getAttribute('data-labels')), { timeout: 60_000 })
    .toBeGreaterThan(0);
  for (const frame of await chips(page, 30)) expect(overlapping(frame)).toBe(false);
  await page
    .getByLabel('City map', { exact: true })
    .screenshot({ path: info.outputPath('freiburg-2d.png') });
  expect(errors).toEqual([]);
});

test('T711 synthetic airport: aircraft labels name the registration and the phase, as the follow panel does', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.goto('/?city=syntheticAirport');
  await expect(button(page, 'Play')).toBeEnabled();
  await toggleLayers(page);
  await vehicleSwitch(page, 'Aircraft', true);
  await toggleLayers(page);
  await expect(panelTab(page, 'Show')).toHaveAttribute('aria-pressed', 'false');
  await button(page, '3D').click();
  const view = page.getByLabel('3D city view', { exact: true });
  await expect(view).toHaveAttribute('data-view', '3d');
  await page.evaluate(() => window.cityflows!.step(1200));
  await expect(view).not.toHaveAttribute('data-aircraft', '0');
  const pose = await page.evaluate(async () => {
    const aircraft = (await window.cityflows!.snapshot!()).aircraft!;
    const a = aircraft.find((a) => !a.airborne) ?? aircraft[0]!;
    return { x: a.x, y: a.y };
  });
  await page.evaluate((centre) => window.cityflows!.setView3D!(centre, 1.5, 45, 0), pose);
  await expect
    .poll(async () => (await chips(page))[0]!.map((chip) => chip.text), { timeout: 30_000 })
    .toContainEqual(expect.stringMatching(/^[A-Z]{3}\d+[A-Z]{0,2} \S+ \/ [A-Z][a-z]/));
  // No label has the old bar in its kind's colour; a line badge is filled in its line's colour.
  expect(await page.locator('.map-vehicle-bar').count()).toBe(0);

  // Followed, the panel over the map says what its label says (TASK-710's panel): an aircraft
  // whose label shows and which the view draws.
  const found: { at: { x: number; y: number } | null } = { at: null };
  await expect
    .poll(async () => {
      for (const chip of (await chips(page))[0]!) {
        if (chip.kind !== 'aircraft') continue;
        const id = Number(chip.key.slice('aircraft:'.length));
        found.at = await page.evaluate((id) => window.cityflows!.aircraftToScreen!(id), id);
        if (found.at) return true;
      }
      return false;
    })
    .toBe(true);
  const box = (await view.boundingBox())!;
  await page.mouse.click(box.x + found.at!.x, box.y + found.at!.y);
  const inspector = page.getByRole('region', { name: 'Aircraft inspector' });
  await inspector.getByRole('switch', { name: 'Follow with camera' }).check();
  const followed = Number(await view.getAttribute('data-follow'));
  const panel = page.getByRole('region', { name: 'Following' }).locator('.follow-what');
  await expect(panel).toHaveAttribute('data-words', /\S/);
  await expect
    .poll(async () => {
      const label = (await chips(page))[0]!.find((chip) => chip.key === `aircraft:${followed}`);
      return label && label.text === (await panel.getAttribute('data-words'));
    })
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(view).toHaveAttribute('data-follow', '');
  expect(errors).toEqual([]);
});
