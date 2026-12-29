import { describe, expect, test } from 'vitest';
import { Occupancy } from '../../src/render/labels';
import {
  VehicleLabelLayout,
  vehicleLabelRules as rules,
  vehicleSlotBox,
  type PlacedVehicleLabel,
  type VehicleAnchor,
} from '../../src/render/vehicle-labels';
import {
  aircraftStatus,
  describeAircraft,
  describedTrain,
  describeFollowed,
  describeTrain,
  followEndWords,
  plainLabel,
} from '../../src/render/vehicle-describe';
import { badgeText, contrast, lineBadge } from '../../src/render/line-badges';
import { bareRegistration, flightIdentity } from '../../src/demand/flight-identity';
import { buildCity } from '../../src/fixtures/build-city';
import { compileRail } from '../../src/network/rail';
import { railTimetable } from '../../src/network/trams';
import { trainPoseAt } from '../../src/network/trains';

// TASK-711: vehicle labels laid out every frame: clear of what was placed before them and of each
// other, stable from frame to frame (a slot kept while free, a delay to show, a hold after hiding),
// capped by the view's area and by distance.

const view = { width: 1600, height: 900 };
const frameMs = 1000 / 60;

const train = (key: string, x: number, y: number, mpp = 1): VehicleAnchor => ({
  key,
  kind: 'sbahn',
  badge: lineBadge('sbahn', `S${key.length}`),
  text: 'Hauptbahnhof',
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

describe('T711 vehicle label layout', () => {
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

test('T711 a train is its line badge and destination, with no arrow', () => {
  const s8 = describedTrain('sbahn', 'S8', 'Wiesbaden Hbf', { region: 'rhein-main' });
  expect(plainLabel(s8)).toBe('[S8] Wiesbaden Hbf');
  expect(s8.badge).toMatchObject({ text: 'S8', background: '#7fc31c' });
  expect(plainLabel(describedTrain('tram', '17', 'Rebstockbad', { region: 'rhein-main' }))).toBe(
    '[T17] Rebstockbad',
  );
  expect(plainLabel(describedTrain('tram', null, 'Bertoldsbrunnen'))).toBe(
    '[Tram] Bertoldsbrunnen',
  );
  expect(plainLabel(describedTrain('metro', 'U4', null))).toBe('[U4] Metro');
  for (const words of [s8, describedTrain('train', 'RB61', 'Frankfurt (Main) Hbf')])
    expect(plainLabel(words)).not.toContain('→');
});

test('T711 line badges: the names, published colours, and readable text', () => {
  // The plan's generated names, a feed's tram number, and the operators' own names.
  expect(badgeText('tram', 'Tram 7')).toBe('T7');
  expect(badgeText('sbahn', 'Train 2')).toBe('S2');
  expect(badgeText('metro', 'Train 1')).toBe('M1');
  expect(badgeText('train', 'Train 12')).toBe('R12');
  expect(badgeText('tram', '12')).toBe('T12');
  expect(badgeText('train', 'RB18')).toBe('RB18');
  expect(badgeText('train', 'ICE  42')).toBe('ICE 42');
  const rm = { region: 'rhein-main' as const };
  expect(lineBadge('sbahn', 'S1', rm).background).toBe('#0480b7');
  expect(lineBadge('metro', 'U4', rm).background).toBe('#d669a5');
  expect(lineBadge('tram', '12', rm).background).toBe('#c73a17');
  expect(lineBadge('train', 'RB61', rm).background).toBe('#007dc5');
  expect(lineBadge('train', 'RE70', rm).background).toBe('#ec1d24');
  // Frankfurt's 19 is white, with its number and outline in red.
  expect(lineBadge('tram', '19', rm)).toMatchObject({
    background: '#ffffff',
    color: '#f1471d',
    border: '#f1471d',
  });
  // No published colour: DB red for long distance, grey for regional, the products' colours.
  expect(lineBadge('train', 'ICE 42', rm).background).toBe('#ec0016');
  expect(lineBadge('train', 'RE15A', rm).background).toBe('#646973');
  expect(lineBadge('sbahn', 'S10', rm).background).toBe('#358f3e');
  expect(lineBadge('tram', 'Tram 3').background).toBe('#c73a17');
  // A line's own colour wins; the plan's defaults for a mode are not a line's own.
  expect(lineBadge('tram', 'Tram 3', { colour: '#00ff00' }).background).toBe('#00ff00');
  expect(lineBadge('sbahn', 'Train 1', { colour: '#bc4647' }).background).toBe('#358f3e');
  // White text, as the operators letter their badges, where it reads at 3:1 (Frankfurt's red
  // trams); dark text on S4's and U9's yellow and S8's light green.
  expect(lineBadge('sbahn', 'S4', rm).color).toBe('#111111');
  expect(lineBadge('metro', 'U9', rm).color).toBe('#111111');
  expect(lineBadge('sbahn', 'S8', rm).color).toBe('#111111');
  expect(lineBadge('tram', '17', rm).color).toBe('#ffffff');
  for (const name of [
    'S1',
    'S2',
    'S3',
    'S4',
    'S5',
    'S6',
    'S7',
    'S8',
    'S9',
    'U1',
    'U5',
    '11',
    '15',
    '19',
    'RB22',
    'ICE 1',
  ]) {
    const badge = lineBadge(
      name.startsWith('S')
        ? 'sbahn'
        : name.startsWith('U')
          ? 'metro'
          : /^\d/.test(name)
            ? 'tram'
            : 'train',
      name,
      rm,
    );
    expect(contrast(badge.color, badge.background)).toBeGreaterThanOrEqual(3);
  }
});

test('T711 aircraft: a callsign, a registration of its airline, what it does, from or to where', () => {
  // Frankfurt: mostly Lufthansa, whose registrations are German; the same on every call.
  const fra = Array.from({ length: 400 }, (_, i) =>
    flightIdentity({ icao: 'EDDF', id: i + 1, typeId: i % 3 ? 'A20N' : 'A359', letters: 'ZZKT' }),
  );
  expect(fra[7]).toEqual(flightIdentity({ icao: 'EDDF', id: 8, typeId: 'A20N', letters: 'ZZKT' }));
  const dlh = fra.filter((f) => f.airline === 'DLH');
  expect(dlh.length / fra.length).toBeGreaterThan(0.45);
  for (const f of dlh) expect(f.registration).toMatch(/^D-A[A-Z]{3}$/);
  for (const f of fra.filter((f) => f.airline === 'BAW'))
    expect(f.registration).toMatch(/^G-[A-Z]{4}$/);
  for (const f of fra.filter((f) => f.airline === 'UAL'))
    expect(f.registration).toMatch(/^N[1-9]\d\dUA$/);
  for (const f of fra) {
    expect(f.arrival.callsign).toMatch(/^[A-Z]{3}\d{1,4}[A-Z]{0,2}$/);
    expect(f.departure.callsign).not.toBe(f.arrival.callsign);
    expect(f.arrival.airport).toMatch(/^[A-Z]{3}$/);
  }
  // A based airline departs on even numbers and arrives on odd ones; a long-haul one flies back.
  const long = dlh.find((f) => f.registration.startsWith('D-AIX'))!;
  expect(Number(long.departure.callsign!.slice(3)) % 2).toBe(0);
  expect(Number(long.arrival.callsign!.slice(3))).toBe(
    Number(long.departure.callsign!.slice(3)) + 1,
  );
  expect(long.arrival.airport).toBe(long.departure.airport);
  // The country prefix of each bundled airport's own registrations.
  const prefix = (icao: string, typeId: string) =>
    flightIdentity({ icao, id: 3, typeId, letters: 'ABCD' }).registration;
  expect(prefix('EDDF', 'EC45')).toMatch(/^D-H/);
  expect(prefix('EGLC', 'C25C')).toMatch(/^G-/);
  expect(prefix('LSZH', 'A139')).toMatch(/^HB-Z/);
  expect(prefix('KBOS', 'PC24')).toMatch(/^N[1-9]/);
  expect(bareRegistration('ZZKT')).toBe(true);
  expect(bareRegistration('D-AIZK')).toBe(false);

  // The label: a callsign and registration over the phase, the runway and the other end.
  const pose = { id: 8, typeId: 'A20N', registration: 'ZZKT' };
  const approach = describeAircraft(
    { ...pose, state: 'approach', movement: 'arrival', runwayEnd: '25R' },
    { icao: 'EDDF' },
  );
  expect(approach.text).toBe(fra[7]!.arrival.callsign);
  expect(approach.aside).toBe(fra[7]!.registration);
  expect(approach.detail).toBe(`On final RWY 25R · from ${fra[7]!.arrival.airport}`);
  const out = describeAircraft(
    { ...pose, state: 'taxi', movement: 'departure', runwayEnd: '18' },
    { icao: 'EDDF' },
  );
  expect(out.text).toBe(fra[7]!.departure.callsign);
  expect(out.detail).toBe(`Taxiing to RWY 18 · to ${fra[7]!.departure.airport}`);
  // Without a flight (a tow) it is its registration and phase, and says so (TASK-719).
  expect(plainLabel(describeAircraft({ registration: 'D-AIBA', state: 'tow' }))).toBe(
    'D-AIBA / Under tow · no flight',
  );
  // The runway is left out where the data has none, and the stand where it would not fit.
  expect(aircraftStatus({ state: 'takeoff-roll', movement: 'departure' })).toBe('Take-off roll');
  expect(aircraftStatus({ state: 'takeoff-roll', runwayEnd: '18' })).toBe('Take-off roll RWY 18');
  expect(aircraftStatus({ state: 'taxi', movement: 'arrival', stand: 'V155' })).toBe(
    'Taxiing to stand V155',
  );
  expect(aircraftStatus({ state: 'taxi', movement: 'arrival', stand: 'V155' }, 18)).toBe(
    'Taxiing to stand',
  );
  // A shorter word keeps the runway beside the other airport.
  expect(
    describeAircraft(
      { ...pose, state: 'landing-roll', movement: 'arrival', runwayEnd: '25C' },
      { icao: 'EDDF' },
    ).detail,
  ).toBe(`Rollout RWY 25C · from ${fra[7]!.arrival.airport}`);
  expect(aircraftStatus({ state: 'climb', movement: 'departure' })).toBe('Climbing out');
  expect(aircraftStatus({ state: 'pushback', movement: 'departure' })).toBe('Pushback');
});

/** A tram line of three stops' tracks to buffers: Central, then Loop at the buffers. */
function tramsToBuffers() {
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
  return { city, rail: compileRail(city)! };
}

test('T711 a tram to buffers goes to its last stop out, then back to its first', () => {
  const { rail } = tramsToBuffers();
  const table = railTimetable(rail),
    d = table.departures.findIndex((d) => table.routes[d.route]!.turnaroundS !== undefined),
    route = table.routes[table.departures[d]!.route]!;
  const at = (ageS: number) =>
    describeTrain(rail, undefined, trainPoseAt(rail, table, d, 0, ageS)!);
  expect(at(route.stops[0]!.arrivalS + 1)).toMatchObject({
    kind: 'tram',
    line: null,
    destination: 'Loop',
    text: 'Loop',
  });
  expect(plainLabel(at(route.turnaroundS! + 60))).toBe('[Tram] Central');
});

test('T711 the follow panel says of a vehicle what its label says (TASK-710)', () => {
  const { city, rail } = tramsToBuffers();
  const table = railTimetable(rail),
    d = table.departures.findIndex((d) => table.routes[d.route]!.turnaroundS !== undefined),
    route = table.routes[table.departures[d]!.route]!;
  const compiled = { rail, transit: undefined, airside: undefined };
  // A train in the snapshot: its label's words, on its way out and back.
  for (const ageS of [route.stops[0]!.arrivalS + 1, route.turnaroundS! + 60]) {
    const pose = trainPoseAt(rail, table, d, 0, ageS)!;
    const target = { kind: 'train' as const, id: pose.id, route: pose.route };
    const words = describeFollowed(target, compiled, city, {
      snapshot: { timeS: ageS, rail: { trains: [pose] } },
    });
    expect(plainLabel(words)).toBe(plainLabel(describeTrain(rail, undefined, pose)));
    expect(words.badge).toEqual(describeTrain(rail, undefined, pose).badge);
  }
  const out = trainPoseAt(rail, table, d, 0, route.stops[0]!.arrivalS + 1)!;
  const target = { kind: 'train' as const, id: out.id, route: out.route };
  expect(
    describeFollowed(target, compiled, city, {
      snapshot: { timeS: 0, rail: { trains: [out] } },
    }).name,
  ).toBe('Tram to Loop');
  // Gone from the snapshot: its route's words out; the note names it so.
  const gone = describeFollowed(target, compiled, city, { snapshot: { timeS: 0 } });
  expect(plainLabel(gone)).toBe('[Tram] Loop');
  expect(followEndWords(gone.name, target)).toBe('Tram to Loop left the city');

  // An aircraft: its callsign, registration and what it does, as its label; its type for room.
  const pose = {
    id: 8,
    typeId: 'A20N',
    registration: 'ZZKT',
    state: 'approach',
    movement: 'arrival' as const,
    runwayEnd: '25R',
    stand: null,
  };
  const airside = { icao: 'EDDF', stands: [] } as unknown as Parameters<
    typeof describeFollowed
  >[1]['airside'];
  const aircraft = describeFollowed(
    { kind: 'aircraft', id: 8 },
    { rail: undefined, transit: undefined, airside },
    city,
    { snapshot: { timeS: 0, aircraft: [pose] } },
  );
  const label = describeAircraft(pose, { icao: 'EDDF' });
  expect(plainLabel(aircraft)).toBe(plainLabel(label));
  expect(aircraft.text).toMatch(/^[A-Z]{3}\d/);
  expect(aircraft.aside).toBe(label.aside);
  expect(aircraft.more).toBe('A320neo');
  expect(aircraft.name).toBe(label.text);

  // A road vehicle (no label) as its inspector names it; before its inspection, by id.
  expect(describeFollowed({ kind: 'vehicle', id: 12 }, compiled, city).name).toBe('Vehicle 12');
});
