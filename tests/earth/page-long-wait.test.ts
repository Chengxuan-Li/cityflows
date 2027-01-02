import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LongWait } from '../../src/earth/page/long-wait';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('says after 15 s without a building that it takes long, until one comes', () => {
  const told = vi.fn();
  const wait = new LongWait(told);
  // The page tells it at each change.
  for (let s = 0; s < 14; s++) {
    wait.waiting = true;
    vi.advanceTimersByTime(1000);
  }
  expect([wait.isLong, told.mock.calls.length]).toEqual([false, 0]);
  vi.advanceTimersByTime(1000);
  expect([wait.isLong, told.mock.calls.length]).toEqual([true, 1]);
  wait.waiting = true;
  vi.advanceTimersByTime(60_000);
  expect([wait.isLong, told.mock.calls.length]).toEqual([true, 1]);
  wait.end();
  expect(wait.isLong).toBe(false);
});

it('goes on through a pause: the map has opened and its first buildings are not asked for yet', () => {
  const told = vi.fn();
  const wait = new LongWait(told);
  wait.waiting = true;
  vi.advanceTimersByTime(14_000);
  wait.waiting = false;
  vi.advanceTimersByTime(600);
  wait.waiting = true;
  vi.advanceTimersByTime(400);
  expect([wait.isLong, told.mock.calls.length]).toEqual([true, 1]);
  // Long already: the same pause does not take the line away.
  wait.waiting = false;
  vi.advanceTimersByTime(600);
  wait.waiting = true;
  vi.advanceTimersByTime(10_000);
  expect([wait.isLong, told.mock.calls.length]).toEqual([true, 1]);
  // Nothing on its way for longer than a pause: the wait is over, and the page is told.
  wait.waiting = false;
  vi.advanceTimersByTime(2900);
  expect(wait.isLong).toBe(true);
  vi.advanceTimersByTime(100);
  expect([wait.isLong, told.mock.calls.length]).toEqual([false, 2]);
});

it('counts what the visitor waited for the page itself, in the first wait only', () => {
  const told = vi.fn();
  const wait = new LongWait(told, 12_000);
  wait.waiting = true;
  vi.advanceTimersByTime(2900);
  expect(told).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect([wait.isLong, told.mock.calls.length]).toEqual([true, 1]);
  wait.end();
  wait.waiting = true;
  vi.advanceTimersByTime(14_900);
  expect(told).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  expect(told).toHaveBeenCalledTimes(2);
});

it('says nothing where buildings come in time, and counts anew for another place', () => {
  const told = vi.fn();
  const wait = new LongWait(told);
  wait.waiting = true;
  vi.advanceTimersByTime(10_000);
  wait.waiting = false;
  vi.advanceTimersByTime(60_000);
  wait.waiting = true;
  vi.advanceTimersByTime(10_000);
  wait.end();
  wait.waiting = true;
  vi.advanceTimersByTime(14_000);
  expect(told).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(told).toHaveBeenCalledTimes(1);
});
