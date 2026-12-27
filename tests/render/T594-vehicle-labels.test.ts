import { describe, expect, test } from 'vitest';
import { Occupancy } from '../../src/render/labels';
import {
  VehicleLabelLayout,
  vehicleLabelRules as rules,
  vehicleSlotBox,
  type PlacedVehicleLabel,
  type VehicleAnchor,
} from '../../src/render/vehicle-labels';
import { describedText, describeAircraft, describeTrain } from '../../src/render/vehicle-describe';
import { buildCity } from '../../src/fixtures/build-city';
import { compileRail } from '../../src/network/rail';
import { railTimetable } from '../../src/network/trams';
import { trainPoseAt } from '../../src/network/trains';

// TASK-594: vehicle labels laid out every frame: clear of what was placed before them and of each
// other, stable from frame to frame (a slot kept while free, a delay to show, a hold after hiding),
// capped by the view's area and by distance.

const view = { width: 1600, height: 900 };
const frameMs = 1000 / 60;

const train = (key: string, x: number, y: number, mpp = 1): VehicleAnchor => ({
  key,
  kind: 'sbahn',
  text: `Train ${key} → Hauptbahnhof`,
  x,
  y,
  mpp,
});

const boxOf = (label: PlacedVehicleLabel) =>
  vehicleSlotBox(label.x, label.y, label.width, label.slot);
const overlaps = (a: number[], b: number[]) =>
  a[0]! < b[2]! && b[0]! < a[2]! && a[1]! < b[3]! && b[1]! < a[3]!;

/** Runs the layout over frames from `startMs`, each frame's anchors from `at`. */
function run(
  layout: VehicleLabelLayout,
  frames: number,
  at: (frame: number) => VehicleAnchor[],
  startMs = 0,
  occupied: () => Occupancy = () => new Occupancy(),
) {
  const placed: PlacedVehicleLabel[][] = [];
  for (let i = 0; i < frames; i++)
    placed.push(layout.place(at(i), occupied(), view, startMs + i * frameMs));
  return placed;
}

describe('T594 vehicle label layout', () => {
  test('a label shows once its vehicle has had a free slot for showMs, then follows it', () => {
    const layout = new VehicleLabelLayout();
    const frames = run(layout, 40, (i) => [train('a', 400 + 3 * i, 500)]);
    const first = frames.findIndex((f) => f.length > 0);
    expect(first * frameMs).toBeGreaterThanOrEqual(rules.showMs);
    expect(first * frameMs).toBeLessThan(rules.showMs + 2 * frameMs);
    expect(layout.pending).toBe(false);
    // Every frame after, at the vehicle's point this frame, in the same slot.
    for (let i = first; i < frames.length; i++) {
      const [label] = frames[i]!;
      expect(label!.x).toBe(400 + 3 * i);
      expect(label!.slot).toEqual(frames[first]![0]!.slot);
      expect(label!.dx).toBe(frames[first]![0]!.dx);
    }
  });

  test('labels never overlap each other or what was placed before them', () => {
    const layout = new VehicleLabelLayout();
    // Twelve trams on crossing paths, through a box taken by a station's name.
    const station = [700, 380, 900, 410];
    const frames = run(
      layout,
      600,
      (i) =>
        Array.from({ length: 12 }, (_, k) => {
          const t = i / 60 + k;
          return train(
            String(k),
            800 + 300 * Math.cos(t * 0.7 + k),
            450 + 200 * Math.sin(t * (0.5 + k / 20)),
          );
        }),
      0,
      () => {
        const occupied = new Occupancy();
        occupied.add(station);
        return occupied;
      },
    );
    let shown = 0;
    for (const placed of frames) {
      shown = Math.max(shown, placed.length);
      const boxes = placed.map(boxOf);
      for (let a = 0; a < boxes.length; a++) {
        expect(overlaps(boxes[a]!, station)).toBe(false);
        for (let b = a + 1; b < boxes.length; b++)
          expect(overlaps(boxes[a]!, boxes[b]!)).toBe(false);
      }
    }
    expect(shown).toBeGreaterThan(4);
  });

  test('a label keeps its slot while free and takes another before it hides', () => {
    const layout = new VehicleLabelLayout();
    run(layout, 30, () => [train('a', 500, 500)]);
    const [before] = layout.place([train('a', 500, 500)], new Occupancy(), view, 30 * frameMs);
    expect(before!.slot).toEqual({ leaderPx: rules.leaders[0], side: 'centre' });
    // Something placed over the left of its slot: it moves to the next free one at once, not
    // hiding.
    const occupied = new Occupancy();
    const [minX, minY, , maxY] = vehicleSlotBox(500, 500, before!.width, before!.slot);
    occupied.add([minX!, minY!, 490, maxY!]);
    const [moved] = layout.place([train('a', 500, 500)], occupied, view, 31 * frameMs);
    expect(moved).toBeDefined();
    expect(moved!.slot).not.toEqual(before!.slot);
    // Free again, it stays in the slot it has.
    const [kept] = layout.place([train('a', 500, 500)], new Occupancy(), view, 32 * frameMs);
    expect(kept!.slot).toEqual(moved!.slot);
  });

  test('two vehicles passing: the label shown stays, the other hides and holds before it returns', () => {
    const layout = new VehicleLabelLayout();
    // A stands; B is far off, then drives through A's point and on.
    const b = (i: number) => (i < 40 ? 1400 : i < 140 ? 1400 - (i - 40) * 9 : 500 - (i - 140) * 9);
    const frames = run(layout, 260, (i) => [train('a', 500, 500), train('b', b(i), 505)]);
    // A was shown first and never blinks.
    const aFrom = frames.findIndex((f) => f.some((l) => l.key === 'a'));
    for (const f of frames.slice(aFrom)) expect(f.some((l) => l.key === 'a')).toBe(true);
    // B blinks off at most a few times, and each time stays off at least holdMs.
    const on = frames.map((f) => f.some((l) => l.key === 'b'));
    const offRuns: number[] = [];
    let start = -1;
    on.forEach((v, i) => {
      if (!v && start < 0 && i > 0 && on[i - 1]) start = i;
      if (v && start >= 0) {
        offRuns.push(i - start);
        start = -1;
      }
    });
    for (const length of offRuns) expect(length * frameMs).toBeGreaterThanOrEqual(rules.holdMs);
    expect(offRuns.length).toBeLessThanOrEqual(2);
  });

  test('nearer vehicles come first, the count is capped by the view, and distance has hysteresis', () => {
    const layout = new VehicleLabelLayout();
    const small = { width: 480, height: 280 };
    const cap = Math.floor((small.width * small.height) / rules.areaPx);
    // Far enough apart that none is in another's way, the farther ones first in the list.
    const anchors = Array.from({ length: 12 }, (_, k) =>
      train(String(k), 80 + 160 * (k % 3), 60 + 65 * Math.floor(k / 3), 0.2 + k / 10),
    ).reverse();
    let placed: PlacedVehicleLabel[] = [];
    for (let i = 0; i < 30; i++)
      placed = layout.place(anchors, new Occupancy(), small, i * frameMs);
    expect(placed.length).toBe(cap);
    expect(placed.map((l) => l.key)).toEqual(['0', '1', '2', '3'].slice(0, cap));

    const far = new VehicleLabelLayout();
    const at = (mpp: number, i: number) =>
      far.place([train('a', 500, 500, mpp)], new Occupancy(), view, i * frameMs);
    // Too far to show; once shown, kept up to hideFactor times the limit.
    for (let i = 0; i < 30; i++) expect(at(rules.maxMpp.sbahn * 1.1, i)).toHaveLength(0);
    for (let i = 30; i < 60; i++) at(rules.maxMpp.sbahn * 0.9, i);
    expect(at(rules.maxMpp.sbahn * 1.2, 60)).toHaveLength(1);
    expect(at(rules.maxMpp.sbahn * 1.3, 61)).toHaveLength(0);
  });

  test('while the camera is held no new label shows; the shown ones go on', () => {
    const layout = new VehicleLabelLayout();
    run(layout, 30, () => [train('a', 400, 400)]);
    for (let i = 30; i < 90; i++) {
      const placed = layout.place(
        [train('a', 400 + i, 400), train('b', 1000, 600)],
        new Occupancy(),
        view,
        i * frameMs,
        true,
      );
      expect(placed.map((l) => l.key)).toEqual(['a']);
    }
    const after = run(
      layout,
      30,
      () => [train('a', 490, 400), train('b', 1000, 600)],
      90 * frameMs,
    );
    expect(after.at(-1)!.map((l) => l.key)).toEqual(['a', 'b']);
  });
});

test('T594 vehicle words', () => {
  expect(describedText('sbahn', 'S8', 'Wiesbaden Hbf')).toBe('S8 → Wiesbaden Hbf');
  expect(describedText('tram', null, 'Bertoldsbrunnen')).toBe('Tram → Bertoldsbrunnen');
  expect(describedText('metro', 'U4', null)).toBe('U4');
  expect(describeAircraft({ registration: 'D-AIBA', state: 'taxi' }).text).toBe('D-AIBA · Taxiing');
});

test('T594 a tram to buffers goes to its last stop out, then back to its first', () => {
  const { city } = buildCity('Trams', 1);
  city.rail = { nodes: {}, tracks: {}, platforms: {}, tramStops: {} };
  for (let i = 0; i < 4; i++) {
    const id = `rn:${i}`;
    city.rail.nodes[id] = { id, pos: { x: i * 200, y: 0 }, layer: 0, kind: 'plain' };
    if (i)
      city.rail.tracks[`rt:${i}`] = {
        id: `rt:${i}`,
        from: `rn:${i - 1}`,
        to: id,
        line: [city.rail.nodes[`rn:${i - 1}`]!.pos, city.rail.nodes[id]!.pos],
        kind: 'tram',
        layer: 0,
      };
  }
  city.rail.nodes['rn:3']!.kind = 'buffer_stop';
  const stop = (id: string, name: string, track: string, x: number) => {
    city.rail!.tramStops![id] = {
      id,
      name,
      lines: ['1'],
      layer: 0,
      tracks: [track],
      halts: [{ track, pos: { x, y: 0 } }],
      platform: null,
      osmIds: [],
    };
  };
  stop('ts:1', 'Central', 'rt:2', 300);
  stop('ts:2', 'Loop', 'rt:3', 520);
  const rail = compileRail(city)!;
  const table = railTimetable(rail),
    d = table.departures.findIndex((d) => table.routes[d.route]!.turnaroundS !== undefined),
    route = table.routes[table.departures[d]!.route]!;
  const at = (ageS: number) =>
    describeTrain(rail, undefined, trainPoseAt(rail, table, d, 0, ageS)!);
  expect(at(route.stops[0]!.arrivalS + 1)).toMatchObject({
    kind: 'tram',
    line: null,
    destination: 'Loop',
    text: 'Tram → Loop',
  });
  expect(at(route.turnaroundS! + 60).text).toBe('Tram → Central');
});
