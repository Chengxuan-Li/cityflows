import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Vec2 } from '../../src/geo/vec2';
import type { City, Place, Scenario } from '../../src/schema';
import { button, city, metrics, pageErrors, runAction, toolbarAction } from './helpers';

// TASK-389: build a roundabout on the grid, edit it with its handles and the inspector, run
// traffic round it and remove it. Each step leaves a screenshot cropped to the junction.

const centre = { x: 240, y: 240 };

/** The grid with four places at the middle of its edges: homes north and west, work south and
 * east, so morning trips cross the centre straight on and turning. */
async function openCrossTraffic(page: Page) {
  const project = JSON.parse(
    await readFile('fixtures/projects/grid5x5.cityflows.json', 'utf8'),
  ) as {
    city: City;
    scenarios: Scenario[];
    manifest: { files: Record<string, string> };
  };
  const source = project.city;
  source.name = 'Roundabout grid';
  const nodeAt = (p: Vec2) =>
    Object.values(source.nodes).find((n) => n.pos.x === p.x && n.pos.y === p.y)!.id;
  const ends = [
    { pos: { x: 240, y: 0 }, kind: 'residential' },
    { pos: { x: 480, y: 240 }, kind: 'work' },
    { pos: { x: 240, y: 480 }, kind: 'work' },
    { pos: { x: 0, y: 240 }, kind: 'residential' },
  ] as const;
  let next = source.nextId;
  const places = ends.map(({ pos, kind }, i): Place => {
    const edge = nodeAt(pos);
    const inward = Object.values(source.roads).find(
      (r) =>
        r.from === edge &&
        Math.hypot(source.nodes[r.to]!.pos.x - centre.x, source.nodes[r.to]!.pos.y - centre.y) ===
          120,
    )!;
    const outward = Object.values(source.roads).find((r) => r.from === inward.to && r.to === edge)!;
    return {
      id: `p:${next++}`,
      kind,
      name: `${kind === 'work' ? 'Offices' : 'Homes'} ${i + 1}`,
      shape: { kind: 'point', pos: { x: pos.x + 12, y: pos.y + 12 } },
      population: kind === 'residential' ? 150 : 0,
      jobs: kind === 'work' ? 150 : 0,
      attraction: 1,
      capacity: null,
      connectors: [
        { roadId: inward.id, direction: 'out' as const, positionM: 5 },
        { roadId: outward.id, direction: 'in' as const, positionM: 95 },
      ].map(({ roadId, direction, positionM }) => ({
        id: `c:${next++}`,
        roadId,
        lane: source.roads[roadId]!.lanes.length - 1,
        positionM,
        direction,
        throughputPerMin: 30,
      })),
      profile: null,
      events: [],
      provenance: { source: 'authored' },
    };
  });
  source.places = Object.fromEntries(places.map((p) => [p.id, p]));
  source.nextId = next;
  const scenario = project.scenarios[0]!;
  scenario.startS = 7.5 * 3600;
  scenario.demand.workStart = { meanS: 7.75 * 3600, sdS: 600 };
  scenario.demand.modeChoice = { enabled: false };
  const cars = { car: 1, van: 0, truck: 0, bus: 0 };
  scenario.demand.classShares = { local: cars, through: cars };
  for (const [name, data] of [
    ['city.json', source],
    ['scenarios.json', project.scenarios],
  ] as const)
    project.manifest.files[name] = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  await page.getByLabel('Open project').setInputFiles({
    name: 'roundabout.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(page.getByRole('heading', { name: source.name })).toBeVisible();
}

/** A world point in page pixels. */
function screen(page: Page, point: Vec2) {
  return page.evaluate((point) => {
    const { left, top } = document
      .querySelector('canvas[aria-label="City map"]')!
      .getBoundingClientRect();
    const p = window.cityflows!.worldToScreen!(point);
    return { x: left + p.x, y: top + p.y };
  }, point);
}

async function drag(page: Page, from: Vec2, to: Vec2) {
  const [a, b] = [await screen(page, from), await screen(page, to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await page.mouse.up();
}

/** The ring handle (`roundaboutHandles`): on the ring, in the widest gap between ring nodes. */
function ringHandle(source: City) {
  const node = source.nodes['n:13']!;
  const { radiusM, ringRoads } = node.roundabout!;
  const bearings = ringRoads
    .map((id) => source.nodes[source.roads[id]!.from]!.pos)
    .map((p) => Math.atan2(p.y - node.pos.y, p.x - node.pos.x))
    .sort((a, b) => a - b);
  let bearing = 0;
  let widest = -1;
  for (const [i, b] of bearings.entries()) {
    const next = i + 1 < bearings.length ? bearings[i + 1]! : bearings[0]! + 2 * Math.PI;
    if (next - b > widest) [widest, bearing] = [next - b, b + (next - b) / 2];
  }
  const at = (r: number) => ({
    x: node.pos.x + r * Math.cos(bearing),
    y: node.pos.y + r * Math.sin(bearing),
  });
  return { handle: at(radiusM), at };
}

async function shot(page: Page, info: TestInfo, name: string, half = 230) {
  const c = await screen(page, centre);
  await page.waitForTimeout(300);
  await page.screenshot({
    path: info.outputPath(`${name}.png`),
    clip: { x: c.x - half, y: c.y - half, width: 2 * half, height: 2 * half },
  });
}

const record = async (page: Page) => (await city(page)).nodes['n:13']!.roundabout;

test('add, edit with handles and inspector, run and remove a roundabout', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const errors = pageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/?city=grid5x5');
  await expect(button(page, 'Play')).toBeEnabled();
  await openCrossTraffic(page);
  const c = await screen(page, centre);
  await page.mouse.move(c.x, c.y);
  await page.mouse.wheel(0, -700);

  // Add: drag from the junction to size the ring (TASK-049).
  await button(page, 'Roundabout').click();
  await drag(page, centre, { x: 265, y: 240 });
  await expect.poll(async () => (await record(page))?.radiusM).toBe(25);
  await shot(page, info, '01-added-with-handles');

  // Select the center: the inspector and the two handles.
  await button(page, 'Select').click();
  await page.mouse.click(c.x, c.y);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Roundabout n:13' })).toBeVisible();
  await shot(page, info, '02-selected-handles');
  await inspector.screenshot({ path: info.outputPath('03-inspector.png') });

  // The ring handle sizes it; the center handle moves it; undo moves it back.
  const { handle, at } = ringHandle(await city(page));
  await drag(page, handle, at(35));
  await expect.poll(async () => (await record(page))?.radiusM).toBe(35);
  await shot(page, info, '04-radius-handle', 260);
  await drag(page, centre, { x: 250, y: 240 });
  await expect.poll(async () => (await city(page)).nodes['n:13']!.pos.x).toBeCloseTo(250, 3);
  await shot(page, info, '05-centre-handle', 260);
  await (await toolbarAction(page, 'Undo')).click();
  await expect.poll(async () => (await city(page)).nodes['n:13']!.pos.x).toBeCloseTo(240, 3);
  await page.getByLabel('Radius (m)').fill('30');
  await page.getByLabel('Radius (m)').blur();
  await expect.poll(async () => (await record(page))?.radiusM).toBe(30);

  // Two ring lanes; one entry and one exit lane on the west arm; no crossing on the north arm.
  await inspector
    .getByRole('group', { name: 'Ring lanes' })
    .getByRole('button', { name: '2' })
    .click();
  await expect
    .poll(async () => {
      const source = await city(page);
      return source.roads[source.nodes['n:13']!.roundabout!.ringRoads[0]!]!.lanes.length;
    })
    .toBe(2);
  await shot(page, info, '06-two-lane-ring');
  for (const side of ['Entry', 'Exit'])
    await inspector
      .getByRole('group', { name: `${side} lanes, West` })
      .getByRole('button', { name: '1' })
      .click();
  await expect(
    inspector.getByRole('group', { name: 'Exit lanes, West' }).getByRole('button', { name: '1' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    inspector.getByRole('group', { name: 'Entry lanes, West' }).getByRole('button', { name: '1' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await shot(page, info, '07-west-arm-one-lane');
  // The box follows the city, which has the edit a moment later (`uncheck` wants it at once).
  await inspector.getByLabel('Crossing, North').click();
  await expect(inspector.getByLabel('Crossing, North')).not.toBeChecked();
  await expect(inspector.getByLabel('Crossing, South')).toBeChecked();
  await shot(page, info, '08-north-crossing-off');

  // Traffic round the two-lane ring.
  await (await toolbarAction(page, 'Restart')).click();
  await expect(runAction(page, 'Step')).toBeEnabled();
  await page.evaluate(() => window.cityflows!.step(9000));
  const ring = (await record(page))!.ringRoads;
  const circulating = await page.evaluate(async (ring) => {
    const api = window.cityflows!;
    const cars = await Promise.all(Array.from({ length: 120 }, (_, i) => api.inspect(i + 1)));
    return cars.filter((car) =>
      car?.route?.movements.some((m) => ring.some((r) => api.movementId(m).includes(`${r}#`))),
    ).length;
  }, ring);
  expect(circulating).toBeGreaterThan(20);
  const m = await metrics(page);
  expect(m.trips.completed).toBeGreaterThan(20);
  expect(m.trips.failed).toBe(0);
  await shot(page, info, '09-traffic-two-lane');

  // Remove from the inspector: the grid's signal comes back; its control stays editable.
  await inspector.getByRole('button', { name: 'Remove roundabout' }).click();
  await expect.poll(async () => (await city(page)).nodes['n:13']!.control).toBe('signal');
  expect(await record(page)).toBeUndefined();
  await shot(page, info, '10-removed');
  await inspector.getByRole('combobox', { name: 'Control', exact: true }).selectOption('yield');
  await expect.poll(async () => (await city(page)).nodes['n:13']!.control).toBe('yield');
  expect(errors).toEqual([]);
});
