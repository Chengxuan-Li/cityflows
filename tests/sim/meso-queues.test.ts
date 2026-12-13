import { expect, test } from 'vitest';
import { createMesoQueues, MESO_SPACING_M } from '../../src/sim/meso';

// TASK-523 (sim speed): the far field's point queues on their own.

const road = (lanes: number, lengthM: number, greenShare = 1) => ({ lanes, lengthM, greenShare });

test('a car leaves after its free-flow time, first in first out, at the road capacity', () => {
  const queues = createMesoQueues(4, [road(1, 75)]);
  for (let id = 0; id < 3; id++) queues.enter(id, 0, 0, 5);
  const left: [number, number][] = [];
  for (let t = 0.1; t <= 20; t = Math.round((t + 0.1) * 10) / 10)
    queues.step(t, 0.1, (id) => (left.push([id, t]), true));
  // One lane: 0.5 cars a second, the first as soon as it is ready.
  expect(left).toEqual([
    [0, 5],
    [1, 7],
    [2, 9],
  ]);
  expect(queues.active).toEqual([]);
});

test('a full road holds its feeder, which moves on once the road has room', () => {
  const queues = createMesoQueues(20, [road(1, 75), road(1, 15)]);
  // Road 1 stores two cars.
  queues.enter(10, 1, 0, 1);
  queues.enter(11, 1, 0, 1);
  expect(queues.hasRoom(1)).toBe(false);
  queues.enter(0, 0, 0, 1);
  let downstreamOpen = false;
  for (let t = 0.1; t <= 30; t = Math.round((t + 0.1) * 10) / 10) {
    queues.step(t, 0.1, (id, at) => {
      if (at === 1) return downstreamOpen;
      if (!queues.hasRoom(1)) return false;
      queues.enter(id, 1, t, 1);
      return true;
    });
    if (t === 10) {
      expect(queues.road[0]).toBe(0);
      downstreamOpen = true;
    }
  }
  expect([...queues.road.slice(0, 1), ...queues.road.slice(10, 12)]).toEqual([-1, -1, -1]);
});

test('queued cars are drawn at queue spacing behind the front', () => {
  const queues = createMesoQueues(3, [road(1, 100)]);
  for (let id = 0; id < 3; id++) queues.enter(id, 0, 0, 10);
  queues.step(20, 0.1, () => false);
  expect([0, 1, 2].map((id) => queues.positionM(id, 20))).toEqual([
    100,
    100 - MESO_SPACING_M,
    100 - 2 * MESO_SPACING_M,
  ]);
  expect(queues.positionM(0, 5)).toBe(50);
});

test('each car takes its own discharge time of the exit', () => {
  const queues = createMesoQueues(4, [road(2, 75)]);
  // A slow movement (4 s a car) ahead of two at the road's own flow (1 s on two lanes).
  queues.enter(0, 0, 0, 1, 0, 75, 4);
  queues.enter(1, 0, 0, 1);
  queues.enter(2, 0, 0, 1);
  const left: [number, number][] = [];
  for (let t = 0.1; t <= 20; t = Math.round((t + 0.1) * 10) / 10)
    queues.step(t, 0.1, (id) => (left.push([id, t]), true));
  expect(left).toEqual([
    [0, 4],
    [1, 5],
    [2, 6],
  ]);
});
