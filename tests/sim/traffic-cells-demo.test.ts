import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import type { Vec2 } from '../../src/geo/vec2';
import { cellExtent } from '../../src/render/debug-geometry';
import {
  DEMO_CUTOFF_M,
  DEMO_HOLD_MS,
  DEMO_NEAR_M,
  DEMO_TOUR_S,
  activateCells,
  cellsInNearZone,
  convexOverlap,
  demoBounds,
  demoFootprint,
  tourPose,
  type DemoCameraPose,
} from '../../src/render/demo-camera';
import type { CellsDebug } from '../../src/sim/debug-snapshot';
import { createEngine } from '../../src/sim/engine';
import { focusArea, type Bounds } from '../../src/sim/focus';
import { PUPPET_GAP_M, packPuppets, type PuppetEntry } from '../../src/sim/puppets';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// Traffic cells, the demo camera (docs/decisions/2026-12-17-traffic-cells.md, section 20): a
// virtual camera over the cells map activates the cells under its near zone, whose records are
// drawn as puppets; the run is all coarse and nothing of the camera reaches it.

type Engine = ReturnType<typeof createEngine>;

const box = (x: number, y: number, size: number): Bounds => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});
const square = (x: number, y: number, size: number): Vec2[] => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

function start(personsPerResident = 0.3) {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = personsPerResident;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: {
      ...settings,
      simParams: { farField: 'cells', cells: { laneKm: 6, allCoarse: true } },
    },
    // A fixed focus as the other cells tests give: the demo camera's run is all coarse anyway.
    farFieldFocus: focusArea(box(0, 0, 400), 200),
  });
  return { engine, compiled };
}

const stepTo = (engine: Engine, untilS: number) => {
  while (engine.timeS + 1e-8 < untilS) engine.step(1);
};

test('the near zone lies ahead of the camera, within its reach, and under the cut-off only', () => {
  // Looking north from 100 m, 30 degrees down: the zone is ahead (y below the camera).
  const pose: DemoCameraPose = { x: 0, y: 0, heightM: 100, headingDeg: 0, pitchDeg: 30 };
  const { trapezoid, zone } = demoFootprint(pose);
  expect(trapezoid).toHaveLength(4);
  expect(zone).toHaveLength(4);
  for (const p of zone) {
    expect(p.y).toBeLessThan(0);
    expect(-p.y).toBeLessThanOrEqual(DEMO_NEAR_M + 1e-6);
  }
  const ahead = square(-50, -350, 100);
  const behind = square(-50, 250, 100);
  const far = square(-50, -1500, 100);
  const hulls = [ahead, behind, far];
  expect(cellsInNearZone(pose, hulls)).toEqual([0]);
  // Turned south: the cell behind.
  expect(cellsInNearZone({ ...pose, headingDeg: 180 }, hulls)).toEqual([1]);
  // Above the cut-off, nothing.
  expect(cellsInNearZone({ ...pose, heightM: DEMO_CUTOFF_M }, hulls)).toEqual([]);
  // Straight down from 300 m: the zone is round the ground point.
  expect(cellsInNearZone({ ...pose, heightM: 300, pitchDeg: 90 }, [square(-20, -20, 40)])).toEqual([
    0,
  ]);
  // The snapshots' view holds the footprint and the camera.
  const bounds = demoBounds(pose);
  for (const p of [...trapezoid, pose]) {
    expect(p.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(p.y).toBeLessThanOrEqual(bounds.maxY);
  }
  expect(convexOverlap(square(0, 0, 1), square(2, 2, 1))).toBe(false);
  expect(convexOverlap(square(0, 0, 2), square(1, 1, 2))).toBe(true);
});

test('activated cells hold for a while after they leave the zone, and drop above the cut-off', () => {
  const lastIn = new Map<number, number>();
  expect(activateCells(lastIn, [3, 1], 0, false)).toEqual([1, 3]);
  expect(activateCells(lastIn, [1], 1000, false)).toEqual([1, 3]);
  expect(activateCells(lastIn, [1], DEMO_HOLD_MS - 1, false)).toEqual([1, 3]);
  expect(activateCells(lastIn, [1], DEMO_HOLD_MS + 1, false)).toEqual([1]);
  expect(activateCells(lastIn, [2], DEMO_HOLD_MS + 2, true)).toEqual([]);
  expect(lastIn.size).toBe(0);
});

test('the tour starts low, stays under the cut-off most of the loop, and climbs above it once', () => {
  const heights = Array.from({ length: DEMO_TOUR_S * 2 }, (_, i) => tourPose(i / 2).heightM);
  expect(heights[0]).toBeLessThan(DEMO_CUTOFF_M);
  expect(Math.max(...heights)).toBeGreaterThan(DEMO_CUTOFF_M);
  expect(Math.min(...heights)).toBeLessThan(100);
  const under = heights.filter((h) => h < DEMO_CUTOFF_M).length / heights.length;
  expect(under).toBeGreaterThan(0.75);
  expect(tourPose(0)).toEqual(tourPose(DEMO_TOUR_S));
});

test('puppets on a lane keep a car length and a gap apart, and a red light holds the lead', () => {
  const entries: PuppetEntry[] = [];
  let id = 0;
  for (let lane = 0; lane < 5; lane++)
    for (let k = 0; k < 12; k++)
      entries.push({
        id: id++,
        lane,
        // Several at the same place (a queue at the lane's end) and some bunched behind.
        freeM: k < 4 ? 80 : 80 - (k % 5) * 3,
        limitM: lane === 2 ? 60 : Infinity,
        lengthM: k % 3 === 0 ? 12 : 4.5,
        dueS: 100 + k,
      });
  const { atM, held } = packPuppets(entries);
  for (let lane = 0; lane < 5; lane++) {
    const onLane = entries
      .map((entry, i) => ({ entry, at: atM[i]! }))
      .filter(({ entry }) => entry.lane === lane)
      .sort((a, b) => b.at - a.at);
    for (let k = 1; k < onLane.length; k++)
      expect(onLane[k - 1]!.at - onLane[k]!.at).toBeGreaterThanOrEqual(
        onLane[k - 1]!.entry.lengthM + PUPPET_GAP_M - 1e-9,
      );
    for (const { entry, at } of onLane) expect(at).toBeLessThanOrEqual(entry.freeM);
    if (lane === 2) expect(onLane[0]!.at).toBe(60);
  }
  expect(held.reduce((a, b) => a + b, 0)).toBe(1);
});

/** The town's cell hulls as polygons. */
function hullsOf(engine: Engine, compiled: ReturnType<typeof setup>, cells: CellsDebug) {
  const layout = { id: cells.layout, cellOfRoad: cells.cellOfRoad!, cellOfNode: cells.cellOfNode! };
  void engine;
  return cellExtent(compiled, layout).hull.map((ring) => ring.map((n) => compiled.nodes[n]!.pos));
}

test(
  'the demo run is all coarse; its puppets never overlap and its queues match the exit FIFOs',
  () => {
    // A busy town (a trip for every resident), whose exits queue from 08:00.
    const { engine, compiled } = start(1);
    stepTo(engine, 7.5 * 3600);
    const first = engine.snapshot({ cells: true }).debug!.cells!;
    expect(first.cells.every((cell) => cell.tier !== 0)).toBe(true);
    const all = first.cells.map((_, c) => c);
    let queued = 0;
    for (const untilS of [8 * 3600, 8.25 * 3600, 8.5 * 3600]) {
      stepTo(engine, untilS);
      const cells = engine.snapshot({ cells: true, puppetCells: all }).debug!.cells!;
      const puppets = cells.puppets!;
      const records = cells.cells.reduce((sum, cell) => sum + cell.records, 0);
      expect(puppets.id.length + puppets.capped).toBe(records);
      // No two puppets on a lane overlap.
      const byLane = new Map<number, number[]>();
      for (let i = 0; i < puppets.id.length; i++) {
        const list = byLane.get(puppets.lane[i]!) ?? [];
        list.push(i);
        byLane.set(puppets.lane[i]!, list);
      }
      for (const list of byLane.values()) {
        list.sort((a, b) => puppets.alongM[b]! - puppets.alongM[a]!);
        for (let k = 1; k < list.length; k++)
          expect(puppets.alongM[list[k - 1]!]! - puppets.alongM[list[k]!]!).toBeGreaterThanOrEqual(
            puppets.lengthM[list[k - 1]!]! + PUPPET_GAP_M - 1e-3,
          );
      }
      // Each exit's queue: as many puppets queued on the road as records wait in its FIFO.
      const queuedOn = new Map<number, number>();
      for (let i = 0; i < puppets.id.length; i++)
        if (puppets.queued[i])
          queuedOn.set(puppets.road[i]!, (queuedOn.get(puppets.road[i]!) ?? 0) + 1);
      expect(Object.fromEntries(queuedOn)).toEqual(
        Object.fromEntries(cells.fifos.map(({ road, waiting }) => [road, waiting])),
      );
      queued += puppets.queued.reduce((a, b) => a + b, 0);
      // The puppets are the records' vehicles.
      for (let i = 0; i < puppets.id.length; i += 13)
        expect(engine.inspect(puppets.id[i]!)?.cells?.tier).toBeDefined();
    }
    expect(queued).toBeGreaterThan(0);
    void compiled;
  },
  limit(120_000),
);

test(
  'the demo camera changes nothing in the run, whichever way it flies',
  () => {
    // The camera flies across the town on two paths (or is not there), and at every snapshot the
    // page's request is made: its footprint as the view and its activated cells as puppets.
    const paths: (((s: number) => DemoCameraPose) | null)[] = [
      null,
      (s) => ({ x: 200 + s / 2, y: 1600 - s, heightM: 150, headingDeg: 0, pitchDeg: 35 }),
      (s) => ({
        x: 1500 - s / 3,
        y: 200 + s / 4,
        heightM: s % 600 < 300 ? 60 : 2000,
        headingDeg: (s / 2) % 360,
        pitchDeg: 30,
      }),
    ];
    const results = paths.map((path) => {
      const { engine, compiled } = start();
      const lastIn = new Map<number, number>();
      let hulls: Vec2[][] | null = null;
      let layout: number | undefined;
      let activatedEver = 0;
      for (let s = 0; s < 25 * 60; s++) {
        engine.step(1);
        if (!path || s % 10 !== 0) continue;
        const pose = path(s);
        const inside = hulls ? cellsInNearZone(pose, hulls) : [];
        const activated = activateCells(lastIn, inside, s * 1000, pose.heightM >= DEMO_CUTOFF_M);
        activatedEver += activated.length;
        const snapshot = engine.snapshot(
          { cells: true, cellsLayout: layout, puppetCells: activated },
          { coarseView: demoBounds(pose) },
        );
        const cells = snapshot.debug!.cells!;
        if (cells.cellOfRoad) hulls = hullsOf(engine, compiled, cells);
        layout = cells.layout;
        for (let i = 0; i < (cells.puppets?.id.length ?? 0); i += 11)
          engine.inspect(cells.puppets!.id[i]!);
      }
      if (path) expect(activatedEver).toBeGreaterThan(0);
      return { hash: engine.stateHash(), metrics: engine.metrics() };
    });
    expect(results[1]!.hash).toBe(results[0]!.hash);
    expect(results[2]!.hash).toBe(results[0]!.hash);
    expect(results[1]!.metrics).toEqual(results[0]!.metrics);
    expect(results[2]!.metrics).toEqual(results[0]!.metrics);
  },
  limit(180_000),
);
