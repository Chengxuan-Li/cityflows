import { describe, expect, it, vi } from 'vitest';
import { Trouble, watchLoss } from '../../src/earth/fallback/trouble';

const able = { webgl2: true, gigabytes: 8 };
function tab() {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  let now = 1e12;
  return { trouble: new Trouble(store, () => now), pass: (ms: number) => void (now += ms) };
}

describe('the live preview or the recording', () => {
  it('is the live one where the device can', () => {
    const { trouble } = tab();
    expect(trouble.begin(able)).toBeUndefined();
    // Not every browser tells its memory.
    expect(trouble.begin({ webgl2: true })).toBeUndefined();
    expect(trouble.lighter).toBe(false);
  });

  it('is the recording without WebGL 2, and with little memory until the visitor insists', () => {
    const { trouble } = tab();
    expect(trouble.begin({ webgl2: false, gigabytes: 0.5 })).toBe('webgl');
    expect(trouble.begin({ webgl2: true, gigabytes: 1 })).toBe('small');
    trouble.forgive();
    expect(trouble.begin({ webgl2: true, gigabytes: 1 })).toBeUndefined();
    expect(trouble.begin({ webgl2: false })).toBe('webgl');
  });

  it('draws less after one bad end, and gives up after the second', () => {
    const { trouble } = tab();
    trouble.note();
    expect([trouble.begin(able), trouble.lighter]).toEqual([undefined, true]);
    trouble.note();
    expect(trouble.begin(able)).toBe('trouble');
    trouble.forgive();
    expect(trouble.begin(able)).toBeUndefined();
  });

  it('forgets a bad end after ten minutes', () => {
    const { trouble, pass } = tab();
    trouble.note();
    pass(11 * 60_000);
    trouble.note();
    expect([trouble.begin(able), trouble.lighter]).toEqual([undefined, true]);
    pass(11 * 60_000);
    expect(trouble.lighter).toBe(false);
  });

  it('takes a page that was open and never closed for a bad end', () => {
    const { trouble } = tab();
    for (const end of [undefined, 'trouble']) {
      trouble.seen(true);
      expect(trouble.begin(able)).toBe(end);
    }
    const good = tab().trouble;
    for (let i = 0; i < 4; i++) {
      good.seen(true);
      // Closed, or in the background where the browser may end it.
      good.seen(false);
      expect([good.begin(able), good.lighter]).toEqual([undefined, false]);
    }
  });
});

it('opens the page again where it was when the graphics card gives it up, once it is seen', () => {
  const heard = new Map<string, () => void>();
  const page = {
    hidden: true,
    addEventListener: (type: string, listener: () => void) => void heard.set(type, listener),
    removeEventListener: (type: string) => void heard.delete(type),
  };
  const [reload, keep] = [vi.fn(), vi.fn()];
  vi.stubGlobal('document', page);
  vi.stubGlobal('location', { reload });
  let lose = () => {};
  const map = { once: (_: string, listener: () => void) => void (lose = listener) };
  watchLoss(map as unknown as Parameters<typeof watchLoss>[0], keep);
  lose();
  expect([keep.mock.calls.length, reload.mock.calls.length]).toEqual([1, 0]);
  page.hidden = false;
  heard.get('visibilitychange')!();
  expect([reload.mock.calls.length, heard.size]).toEqual([1, 0]);
  vi.unstubAllGlobals();
});
