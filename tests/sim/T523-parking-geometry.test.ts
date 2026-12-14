import { expect, test } from 'vitest';
import { compile } from '../../src/network';
import { parkingGeometryKey, sameParkingGeometry } from '../../src/sim/parking';
import { parkingWorld } from '../parking-world';

// TASK-523: a patch keeps the parking work only when the lots, bays, lanes and connectors are the
// same arrays; test builds also check their content, so arrays changed in place cannot pass.
test('T523 parking geometry: the same arrays, copies, and the same arrays changed in place', () => {
  const { city } = parkingWorld();
  const result = compile(city);
  if (!result.ok) throw new Error('compile');
  const before = result.compiled;
  expect(before.parkingSpaces?.length).toBeGreaterThan(0);
  expect(sameParkingGeometry(before, { ...before, walk: before.walk })).toBe(true);
  // Copies with the same content take the full patch.
  expect(sameParkingGeometry(before, { ...before, lanes: [...before.lanes] })).toBe(false);
  // The same arrays changed in place since they were taken: an error, not the kept work.
  const key = parkingGeometryKey(before);
  expect(sameParkingGeometry(before, { ...before }, key)).toBe(true);
  const lane = before.lanes.pop()!;
  expect(() => sameParkingGeometry(before, { ...before }, key)).toThrow(/other content/);
  before.lanes.push(lane);
  expect(sameParkingGeometry(before, { ...before }, key)).toBe(true);
});
