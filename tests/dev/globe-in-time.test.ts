// Prototype (not for main): waiting no longer than it is worth (dev/globe/in-time.ts).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inTime } from '../../dev/globe/in-time';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('gives what came in time, and goes on without what did not', async () => {
  expect(await inTime(Promise.resolve('stored'), 100, 'none')).toBe('stored');
  const locked = inTime(new Promise<string>(() => {}), 100, 'none');
  await vi.advanceTimersByTimeAsync(100);
  expect(await locked).toBe('none');
  await expect(inTime(Promise.reject(new Error('no')), 100, 'none')).rejects.toThrow('no');
  expect(vi.getTimerCount()).toBe(0);
});
