import { expect, test } from 'vitest';
import { aircraftStates } from '../../src/sim/aircraft';
import type { AircraftKey } from '../../src/tiled/layers/aircraft/format';
import {
  keyIndex,
  movementAt,
  runwayAlong,
  runwayAt,
  type ReplayRunway,
} from '../../src/tiled/layers/aircraft/flight-words';
import { describeAircraft } from '../../src/render/vehicle-describe';
import { describedTrain, plainLabel } from '../../src/render/vehicle-describe';

// TASK-711: the FRA replay's aircraft labels read their flight and runway from the track, and the
// A2 trains' labels are a Rhine-Main line badge and the destination.

const st = (name: (typeof aircraftStates)[number]) => aircraftStates.indexOf(name);
const key = (t: number, state: string, x = 0, y = 0, heading = 0): AircraftKey => ({
  t,
  x,
  y,
  h: 0,
  heading,
  pitch: 0,
  roll: 0,
  steering: 0,
  gear: 1,
  speed: 10,
  state: st(state as (typeof aircraftStates)[number]),
  flags: 0,
});

// A runway along x from 0 to 4000 m: 07 from its west end, 25 from its east end.
const runways: ReplayRunway[] = [
  { ax: 0, ay: 0, bx: 4000, by: 0, widthM: 60, ends: ['07C', '25C'] },
  // 18 from its north end (y grows south), 36 from its south end at a.
  { ax: 0, ay: 500, bx: 0, by: -3500, widthM: 45, ends: ['36', '18'] },
];

test('T711 replay: the flight of a taxi by what came before or follows it', () => {
  const landed = [
    key(0, 'approach'),
    key(60, 'landing-roll'),
    key(120, 'taxi'),
    key(400, 'parked'),
  ];
  expect(movementAt(landed, keyIndex(landed, 200))).toBe('arrival');
  const out = [key(0, 'parked'), key(60, 'pushback'), key(120, 'taxi'), key(300, 'holding')];
  expect(movementAt(out, keyIndex(out, 310))).toBe('departure');
  // Only a taxi in the file: by what follows.
  expect(movementAt([key(0, 'taxi'), key(90, 'line-up')], 0)).toBe('departure');
  expect(movementAt([key(0, 'taxi'), key(90, 'parked')], 0)).toBe('arrival');
  expect(movementAt([key(0, 'taxi')], 0)).toBeUndefined();
  expect(movementAt([key(0, 'tow')], 0)).toBeUndefined();
});

test('T711 replay: the runway rolled or flown along, by its heading; none where none fits', () => {
  expect(runwayAlong(runways, 1000, 5, 0, false)).toBe('07C');
  expect(runwayAlong(runways, 1000, 5, Math.PI, false)).toBe('25C');
  // On final for 25C, 8 km east of its threshold and 100 m off the line.
  expect(runwayAlong(runways, 12_000, 100, Math.PI, true)).toBe('25C');
  // Heading south on 18 (y grows south).
  expect(runwayAlong(runways, 0, -2000, Math.PI / 2, false)).toBe('18');
  // Across the runway, or far off its line: none.
  expect(runwayAlong(runways, 1000, 0, Math.PI / 4, false)).toBeNull();
  expect(runwayAlong(runways, 12_000, 900, Math.PI, true)).toBeNull();
  // Taxiing out: the runway its later take-off roll uses.
  const keys = [key(0, 'taxi', 3000, 400, 2), key(200, 'takeoff-roll', 600, 0, Math.PI / 2)];
  keys[1]!.x = 0;
  keys[1]!.y = -1000;
  expect(runwayAt(runways, keys, 0, keys[0]!, 'departure')).toBe('18');
  expect(runwayAt([], keys, 0, keys[0]!, 'departure')).toBeNull();
});

test('T711 replay words: FRA aircraft and the A2 trains', () => {
  const words = describeAircraft(
    {
      id: 41,
      typeId: 'A359',
      registration: 'ZZKT',
      state: 'approach',
      movement: 'arrival',
      runwayEnd: '25R',
    },
    { icao: 'EDDF' },
  );
  // The replay's bare letters get the airline's series; the callsign leads.
  expect(words.aside).toMatch(/^[A-Z0-9]{1,2}-?[A-Z0-9]{3,5}$/);
  expect(words.aside).not.toBe('ZZKT');
  expect(words.text).toMatch(/^[A-Z]{3}\d+/);
  expect(words.detail).toMatch(/^On final RWY 25R · from [A-Z]{3}$/);
  const rm = { region: 'rhein-main' as const };
  expect(plainLabel(describedTrain('sbahn', 'S8', 'Wiesbaden Hbf', rm))).toBe('[S8] Wiesbaden Hbf');
  expect(plainLabel(describedTrain('tram', '17', 'Rebstockbad', rm))).toBe('[T17] Rebstockbad');
  expect(plainLabel(describedTrain('metro', 'U4', 'Bockenheimer Warte', rm))).toBe(
    '[U4] Bockenheimer Warte',
  );
  expect(describedTrain('train', 'ICE 42', 'München Hbf', rm).badge!.background).toBe('#ec0016');
});
