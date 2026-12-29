import { expect, test } from 'vitest';
import { aircraftStates } from '../../src/sim/aircraft';
import type { AircraftKey } from '../../src/tiled/layers/aircraft/format';
import { movementAt } from '../../src/tiled/layers/aircraft/flight-words';

// TASK-719: the FRA replay's flights read from an hour's track: an arrival taxiing in from the
// hour before, and a pushback for a tow (on no flight).

const key = (t: number, state: (typeof aircraftStates)[number]): AircraftKey => ({
  t,
  x: 0,
  y: 0,
  h: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  steering: 0,
  gear: 1,
  speed: 5,
  state: aircraftStates.indexOf(state),
  flags: 0,
});

test('T719 replay: a taxi at the file start that ends at the stand is an arrival', () => {
  // As FRA's 08 file has it for an A359 landed at 07:52: taxi, then the turnaround at the stand.
  const keys = [key(0, 'taxi'), key(30, 'ready-for-pushback'), key(990, 'pushback')];
  expect(movementAt(keys, 0)).toBe('arrival');
  expect(movementAt([key(0, 'holding'), key(9, 'taxi'), key(60, 'pushback')], 1)).toBe('arrival');
});

test('T719 replay: a pushback or its wait that ends in a tow is on no flight', () => {
  const keys = [
    key(0, 'parked'),
    key(2460, 'ready-for-pushback'),
    key(3480, 'pushback'),
    key(3540, 'tow'),
    key(4440, 'parked'),
    key(4740, 'ready-for-pushback'),
    key(4741, 'pushback'),
    key(4860, 'taxi'),
    key(5400, 'line-up'),
  ];
  expect(movementAt(keys, 0)).toBe('departure');
  expect(movementAt(keys, 1)).toBeUndefined();
  expect(movementAt(keys, 2)).toBeUndefined();
  expect(movementAt(keys, 3)).toBeUndefined();
  // The pushback before its take-off is the departure's.
  expect(movementAt(keys, 5)).toBe('departure');
  expect(movementAt(keys, 6)).toBe('departure');
  // At the file's end, still waiting: its departure, as before.
  expect(movementAt([key(0, 'ready-for-pushback')], 0)).toBe('departure');
});
