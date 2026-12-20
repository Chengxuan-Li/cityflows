import { expect, test } from 'vitest';
import { generatePopulation, scheduleTrips } from '../../src/demand';
import { defaultScenario } from '../../src/fixtures/scenarios';
import { town } from '../../src/fixtures/town';
import {
  cellExtent,
  cellsMapDetailBand,
  cellsMapSummary,
  cellsNetworkLayer,
  flatHeights,
  colourCells,
  convexHull,
} from '../../src/render/debug-geometry';
import { createEngine } from '../../src/sim/engine';
import { focusArea, type Bounds } from '../../src/sim/focus';
import { limit } from '../timeouts';
import { setup } from './fixtures';

// Traffic cells, the debug overlay and the cells map (docs/decisions/2026-12-17-traffic-cells.md,
// section 19): on
// the fixture town cut into cells of 6 lane-km, every cell coarse but those of its south-west
// corner, the overlay's cell extents and entry roads match the layout, its rates match a count by
// hand of the records coming and going, and asking for it changes nothing in the run.

type Engine = ReturnType<typeof createEngine>;

const box = (x: number, y: number, size: number): Bounds => ({
  minX: x,
  minY: y,
  maxX: x + size,
  maxY: y + size,
});
const WHOLE = box(-1000, -1000, 4000);

function start() {
  const city = town();
  const compiled = setup(city);
  const settings = { ...defaultScenario('town', 1), startS: 7 * 3600, endS: 11 * 3600 };
  settings.demand.personsPerResident = 0.3;
  settings.demand.modeChoice = { enabled: false };
  const population = generatePopulation(city, settings.demand);
  const trips = scheduleTrips(city, population, settings, compiled);
  const engine = createEngine();
  engine.load({
    compiled,
    trips,
    population,
    scenario: { ...settings, simParams: { farField: 'cells', cells: { laneKm: 6 } } },
    farFieldFocus: focusArea(box(0, 0, 400), 200),
  });
  return { engine, compiled };
}

const stepTo = (engine: Engine, untilS: number) => {
  while (engine.timeS + 1e-8 < untilS) engine.step(1);
};

test('the convex hull of a square and its inner points is its corners', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 1, y: 0.5 },
    { x: 2, y: 0 },
    { x: 1, y: 1 },
    { x: 2, y: 2 },
    { x: 0, y: 2 },
  ];
  expect(convexHull(points).sort()).toEqual([0, 2, 4, 5]);
  expect(convexHull(points.slice(0, 2))).toEqual([0, 1]);
});

test(
  "the town's cell extents hold their nodes, and every way into a cell is one of its entries",
  () => {
    const { engine, compiled } = start();
    stepTo(engine, 7 * 3600 + 60);
    const cells = engine.snapshot({ cells: true }).debug!.cells!;
    expect(cells.cellOfRoad).toBeDefined();
    // Asking again with the layout held sends no arrays.
    expect(
      engine.snapshot({ cells: true, cellsLayout: cells.layout }).debug!.cells!.cellOfRoad,
    ).toBeUndefined();
    const layout = {
      id: cells.layout,
      cellOfRoad: cells.cellOfRoad!,
      cellOfNode: cells.cellOfNode!,
    };
    const { hull, entries } = cellExtent(compiled, layout);
    expect(hull.length).toBe(cells.cells.length);
    expect(cells.cells.some((cell) => cell.tier === 2)).toBe(true);
    expect(cells.cells.some((cell) => cell.tier !== 2)).toBe(true);
    // Each cell's nodes lie inside (or on) its hull.
    compiled.nodes.forEach((node, n) => {
      const c = layout.cellOfNode[n]!;
      if (c < 0) return;
      const ring = hull[c]!.map((k) => compiled.nodes[k]!.pos);
      if (ring.length < 3) return;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!;
        const cross = (b.x - a.x) * (node.pos.y - a.y) - (b.y - a.y) * (node.pos.x - a.x);
        expect(cross).toBeGreaterThanOrEqual(-1e-6);
      }
    });
    // A movement from a road of another cell (or the corridor) onto a road of cell c: that road
    // is one of c's entries; and each entry starts outside its cell.
    const isEntry = new Set(entries.flatMap((roads, c) => roads.map((r) => `${c}:${r}`)));
    let crossings = 0;
    for (const m of compiled.movements) {
      const from = compiled.lanes[m.fromLane]!.road;
      const to = compiled.lanes[m.toLane]!.road;
      const c = layout.cellOfRoad[to]!;
      if (c < 0 || layout.cellOfRoad[from] === c) continue;
      crossings++;
      expect(isEntry.has(`${c}:${to}`)).toBe(true);
    }
    expect(crossings).toBeGreaterThan(0);
    // Each entry is a road of its cell reached from outside it: a movement from a road of
    // another cell or the corridor, or an upstream node not the cell's.
    const reached = new Set<string>();
    for (const m of compiled.movements) {
      const from = compiled.lanes[m.fromLane]!.road;
      const to = compiled.lanes[m.toLane]!.road;
      if (layout.cellOfRoad[from] !== layout.cellOfRoad[to])
        reached.add(`${layout.cellOfRoad[to]}:${to}`);
    }
    entries.forEach((roads, c) => {
      for (const r of roads) {
        expect(layout.cellOfRoad[r]).toBe(c);
        expect(reached.has(`${c}:${r}`) || layout.cellOfNode[compiled.roads[r]!.from] !== c).toBe(
          true,
        );
      }
    });
  },
  limit(60_000),
);

test(
  "the cells' rates match a count by hand of the records coming and going",
  () => {
    const { engine } = start();
    stepTo(engine, 7.4 * 3600);
    // Each record's cell before and after each step: a car whose cell changes to c came into c,
    // one whose cell changes from c left it, at the step's end.
    const events: { timeS: number; cell: number; into: boolean }[] = [];
    let before = Int32Array.from(engine.probe().recordCell!);
    const endS = 7.4 * 3600 + 8 * 60 + 30;
    while (engine.timeS + 1e-8 < endS) {
      engine.step(1);
      const now = engine.probe().recordCell!;
      for (let id = 0; id < now.length; id++) {
        if (now[id] === before[id]) continue;
        if (before[id]! >= 0) events.push({ timeS: engine.timeS, cell: before[id]!, into: false });
        if (now[id]! >= 0) events.push({ timeS: engine.timeS, cell: now[id]!, into: true });
      }
      before = Int32Array.from(now);
    }
    const cells = engine.snapshot({ cells: true }).debug!.cells!;
    const minute = Math.floor(engine.timeS / 60);
    const windowS = engine.timeS - (minute - 5) * 60;
    const handIn = new Map<number, number>();
    const handOut = new Map<number, number>();
    for (const { timeS, cell, into } of events) {
      if (Math.floor(timeS / 60) < minute - 5) continue;
      const counts = into ? handIn : handOut;
      counts.set(cell, (counts.get(cell) ?? 0) + 1);
    }
    expect(events.length).toBeGreaterThan(20);
    let compared = 0;
    cells.cells.forEach((cell, c) => {
      const into = ((cell.entriesPerH + cell.departuresPerH) * windowS) / 3600;
      const out = ((cell.exitsPerH + cell.arrivalsPerH) * windowS) / 3600;
      expect(into).toBeCloseTo(handIn.get(c) ?? 0, 6);
      expect(out).toBeCloseTo(handOut.get(c) ?? 0, 6);
      if (into || out) compared++;
      if (cell.records) {
        expect(cell.expectedExitPerH).toBeGreaterThan(0);
        expect(cell.exitCapacityPerH).toBeGreaterThan(0);
      }
      expect(cell.waiting).toBeLessThanOrEqual(cell.records);
    });
    expect(compared).toBeGreaterThan(0);
    // Each record's delay in its cell, and its trip's against its schedule, read from `inspect`.
    const recordCell = engine.probe().recordCell!;
    const record = [...recordCell.keys()].find((id) => recordCell[id]! >= 0)!;
    const detail = engine.inspect(record + 1)!.cells!;
    expect(detail.tier).toBe(2);
    expect(detail.cell).toBe(recordCell[record]);
    expect(detail.record!.enteredS).toBeLessThanOrEqual(engine.timeS);
    expect(detail.record!.goneS).toBeLessThanOrEqual(detail.record!.freeFlowS + 1e-9);
    expect(detail.record!.delayS).toBeGreaterThanOrEqual(-1e-6);
    expect(detail.schedule!.departedS).toBeGreaterThanOrEqual(detail.schedule!.scheduledS);
    expect(detail.schedule!.delayS).toBeGreaterThanOrEqual(-1e-6);
  },
  limit(120_000),
);

test(
  'asking for the cells overlay or the cells map changes nothing in the run',
  () => {
    const plain = start().engine;
    const watched = start().engine;
    let layout: number | undefined;
    for (let s = 0; s < 25 * 60; s++) {
      plain.step(1);
      watched.step(1);
      if (s % 20 !== 0) continue;
      // The cells overlay's request, then the cells map's (cells alone: the summary counts every
      // car on the road, and a view of a corner of the town).
      const overlay = s % 40 === 0;
      const snapshot = watched.snapshot(
        { cells: true, vehicles: overlay, cellsLayout: layout },
        { coarseView: overlay ? WHOLE : box(0, 0, 400) },
      );
      layout = snapshot.debug!.cells!.layout;
      if (!overlay) expect(snapshot.debug!.cells!.summary.onRoad).toBeGreaterThan(0);
      for (let i = 0; i < snapshot.count; i += 7) watched.inspect(snapshot.id[i]!);
    }
    expect(watched.stateHash()).toBe(plain.stateHash());
    expect(watched.metrics()).toEqual(plain.metrics());
  },
  limit(120_000),
);

test('the cells map colours neighbouring cells apart', () => {
  // A wheel: a hub with eight cells round it, each touching the next.
  const wheel = Array.from({ length: 9 }, (_, c) =>
    c === 0
      ? [1, 2, 3, 4, 5, 6, 7, 8]
      : [0, ((c % 8) + 1) as number, (((c + 6) % 8) + 1) as number],
  );
  const colours = colourCells(wheel);
  wheel.forEach((list, c) => {
    for (const n of list) expect(colours[n]).not.toBe(colours[c]);
  });
  const { engine } = start();
  stepTo(engine, 7 * 3600 + 60);
  const cells = engine.snapshot({ cells: true }).debug!.cells!;
  const neighbours = cells.neighbours!;
  expect(neighbours.length).toBe(cells.cells.length);
  const town = colourCells(neighbours);
  let pairs = 0;
  neighbours.forEach((list, c) => {
    for (const n of list) {
      pairs++;
      expect(town[n]).not.toBe(town[c]);
    }
  });
  expect(pairs).toBeGreaterThan(0);
});

test(
  "the cells map's counts sum to every car on the road",
  () => {
    const { engine } = start();
    for (const untilS of [7.25 * 3600, 7.5 * 3600]) {
      stepTo(engine, untilS);
      const plain = engine.snapshot({ cells: true });
      const { summary, carTier } = plain.debug!.cells!;
      expect(summary.detailed + summary.queued + summary.records).toBe(summary.onRoad);
      expect(summary.bands.reduce((a, b) => a + b, 0)).toBe(summary.onRoad);
      expect(summary.records).toBe(engine.probe().recordCell!.filter((c) => c !== -1).length);
      expect(summary.records).toBeGreaterThan(0);
      // Without a view the snapshot holds every car on the road but the records.
      expect(plain.count + summary.records).toBe(summary.onRoad);
      expect([...carTier].filter((t) => t === 2)).toHaveLength(0);
      expect(summary.medianDelayS).not.toBeNull();
      expect(summary.p90DelayS!).toBeGreaterThanOrEqual(summary.medianDelayS!);
      // With the whole town in view: every record drawn, the view's counts complete.
      const whole = engine.snapshot({ cells: true }, { coarseView: WHOLE });
      const counts = cellsMapSummary(whole, WHOLE)!;
      expect(counts.coarseInView).toBe(summary.records);
      expect(counts.detailedInView).toBe(summary.detailed);
      expect(counts.detailedOutsideView).toBe(0);
      // Every cell counted once, by its tier.
      expect(counts.cellTiers.reduce((x, y) => x + y, 0)).toBe(whole.debug!.cells!.cells.length);
      whole.debug!.cells!.cells.forEach((cell) => expect([0, 1, 2]).toContain(cell.tier));
      // A view of nothing: every car on lanes outside it.
      const none = cellsMapSummary(whole, box(-9000, -9000, 10))!;
      expect(none.detailedOutsideView).toBe(summary.detailed);
      expect(none.coarseInView).toBe(0);
    }
  },
  limit(120_000),
);

test(
  'the cells map bands the roads of the cells simulated in detail, and only those',
  () => {
    const { engine, compiled } = start();
    stepTo(engine, 7 * 3600 + 60);
    const cells = engine.snapshot({ cells: true }).debug!.cells!;
    const items = cellsNetworkLayer(compiled, cells, flatHeights);
    const bands = items.filter(
      (item) => item.kind === 'line' && item.colour === cellsMapDetailBand,
    );
    const detailRoads = compiled.roads.filter((_, r) => {
      const c = cells.cellOfRoad![r]!;
      return c >= 0 && cells.cells[c]!.tier === 0;
    }).length;
    expect(bands).toHaveLength(detailRoads);
    expect(detailRoads).toBeGreaterThan(0);
    // The bands come first, beneath the roads.
    expect(items.slice(0, bands.length).every((item) => item.colour === cellsMapDetailBand)).toBe(
      true,
    );
  },
  limit(120_000),
);
