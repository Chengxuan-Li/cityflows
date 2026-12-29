// Prototype (not for main): when the globe's map reads its archives anew (dev/globe/map-reread.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapReread, REREAD_PAUSES_MS } from '../../dev/globe/map-reread';

describe('an archive that the globe’s map was refused', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** `refuses`: whether what the map asks for as it reads anew is refused again. */
  const rig = (isGone: () => boolean, refuses = () => false) => {
    const at: number[] = [];
    const began = Date.now();
    const map: MapReread = new MapReread(
      () => new Promise((done) => setTimeout(() => done(isGone()), 500)),
      () => {
        at.push(Date.now() - began);
        if (refuses()) void map.refused();
      },
    );
    return { map, at };
  };

  it('is read anew at once after a stray answer, however often it was refused', async () => {
    const { map, at } = rig(() => false);
    for (let i = 0; i < 5; i++) void map.refused();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at).toEqual([500]);
  });

  it('is read anew with growing pauses where it goes on, and not without end', async () => {
    const { map, at } = rig(
      () => false,
      () => true,
    );
    void map.refused();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(at).toHaveLength(REREAD_PAUSES_MS.length);
    const pauses = at.slice(1).map((ms, i) => ms - at[i]! - 500);
    expect(pauses).toEqual(REREAD_PAUSES_MS.slice(1));
    for (let i = 1; i < pauses.length; i++) expect(pauses[i]).toBeGreaterThan(pauses[i - 1]!);
  });

  it('is not read while it is gone', async () => {
    const { map, at } = rig(() => true);
    void map.refused();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at).toEqual([]);
    // The word is taken back.
    map.back();
    map.back();
    expect(at).toHaveLength(1);
  });

  it('is not read for one that is back where the map was never refused', () => {
    const { map, at } = rig(() => true);
    map.back();
    expect(at).toEqual([]);
  });
});
