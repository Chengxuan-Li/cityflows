// Prototype (not for main): waiting no longer than it is worth (dev/globe/in-time.ts), and what the
// browser's store does about it (dev/globe/cache.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inTime } from '../../dev/globe/in-time';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('gives what came in time, and goes on without what did not or failed', async () => {
  expect(await inTime(() => Promise.resolve('stored'), 100, 'none')).toBe('stored');
  let aborted = false;
  const locked = inTime<string>(
    (signal) => {
      signal.addEventListener('abort', () => (aborted = true));
      return new Promise(() => {});
    },
    100,
    'none',
  );
  await vi.advanceTimersByTimeAsync(99);
  expect(aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await locked).toBe('none');
  expect(aborted).toBe(true);
  expect(await inTime(() => Promise.reject(new Error('no')), 100, 'none')).toBe('none');
  expect(vi.getTimerCount()).toBe(0);
});

describe('a store that another worker holds', () => {
  /** A database whose requests are never answered. */
  const locked = () => {
    const begun: { aborted: boolean }[] = [];
    const request = () => ({});
    const transaction = () => {
      const tx = { aborted: false };
      begun.push(tx);
      return {
        abort: () => (tx.aborted = true),
        objectStore: () => ({ get: request, put: request, count: request, delete: request }),
      };
    };
    vi.stubGlobal('indexedDB', {
      open: () => {
        const opening = { result: { transaction }, onsuccess: () => {} };
        queueMicrotask(() => opening.onsuccess());
        return opening;
      },
    });
    return begun;
  };

  it('has none of our transactions left open once we stop waiting', async () => {
    const begun = locked();
    const { cacheDrop, cacheGet, cacheHas, cachePut, touch } =
      await import('../../dev/globe/cache');
    const asks = [
      inTime<unknown>((signal) => cacheGet('a', signal), 100, 'none'),
      inTime<unknown>((signal) => cacheHas('a', signal), 100, 'none'),
      inTime<unknown>((signal) => cachePut('a', {}, 1, undefined, signal), 100, 'none'),
      inTime<unknown>((signal) => touch('a', signal), 100, 'none'),
      inTime<unknown>((signal) => cacheDrop('a', signal), 100, 'none'),
    ];
    await vi.advanceTimersByTimeAsync(50);
    expect(begun.map(({ aborted }) => aborted)).toEqual(asks.map(() => false));
    await vi.advanceTimersByTimeAsync(50);
    expect(await Promise.all(asks)).toEqual(asks.map(() => 'none'));
    expect(begun.map(({ aborted }) => aborted)).toEqual(asks.map(() => true));
  });

  it('is not written to after that', async () => {
    const begun = locked();
    const { cacheDrop, cachePut, tilePut, touch } = await import('../../dev/globe/cache');
    const over = AbortSignal.abort();
    await cachePut('a', {}, 1, undefined, over);
    await tilePut('a', { z: 14, x: 8549, y: 5695 }, {}, undefined, over);
    await expect(touch('a', over)).rejects.toThrow();
    await expect(cacheDrop('a', over)).rejects.toThrow();
    expect(begun).toEqual([]);
  });
});
