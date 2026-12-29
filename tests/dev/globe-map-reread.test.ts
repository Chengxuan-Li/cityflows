// Prototype (not for main): when the globe's map reads its archives anew (dev/globe/map-reread.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { themes } from '../../dev/globe/fetcher';
import { MapReread, REREAD_PAUSES_MS } from '../../dev/globe/map-reread';

describe('an archive that the globe’s map was refused', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** `refuses`: whether what the map asks for as it reads an archive anew is refused again. `asked`: the
   * archives that were looked for; `at`: when the map read one, and `read` which. */
  const rig = (isGone: (theme: string) => boolean, refuses = () => false) => {
    const at: number[] = [];
    const read: string[] = [];
    const asked: string[] = [];
    const began = Date.now();
    const map: MapReread = new MapReread(
      themes,
      (theme) => {
        asked.push(theme);
        return new Promise((done) => setTimeout(() => done(isGone(theme)), 500));
      },
      (theme) => {
        at.push(Date.now() - began);
        read.push(theme);
        if (refuses()) void map.refused(theme);
      },
    );
    return { map, at, read, asked };
  };

  it('is read anew at once after a stray answer, however often it was refused', async () => {
    const { map, at, read, asked } = rig(() => false);
    for (let i = 0; i < 5; i++) void map.refused('base');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at).toEqual([500]);
    expect([read, asked]).toEqual([['base'], ['base']]);
  });

  it('is read anew with growing pauses where it goes on, and not without end', async () => {
    const { map, at } = rig(
      () => false,
      () => true,
    );
    void map.refused('base');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(at).toHaveLength(REREAD_PAUSES_MS.length);
    const pauses = at.slice(1).map((ms, i) => ms - at[i]! - 500);
    expect(pauses).toEqual(REREAD_PAUSES_MS.slice(1));
    for (let i = 1; i < pauses.length; i++) expect(pauses[i]).toBeGreaterThan(pauses[i - 1]!);
  });

  it('is not read while it is gone', async () => {
    const { map, read } = rig(() => true);
    void map.refused('base');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toEqual([]);
    // The word is taken back.
    map.back('base');
    map.back('base');
    expect(read).toEqual(['base']);
  });

  it('is looked for once while it is gone, and the others that are there not at all', async () => {
    const { map, read, asked } = rig((theme) => theme === 'base');
    // The globe is moved for a minute, and each tile that it wants of the base is refused.
    for (let i = 0; i < 120; i++) {
      void map.refused('base');
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(asked).toEqual(['base']);
    expect(read).toEqual([]);
    // A stray answer for another is still seen to.
    void map.refused('buildings');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toEqual(['base', 'buildings']);
    expect(read).toEqual(['buildings']);
  });

  it('is told from another that was refused at the same time', async () => {
    const { map, read } = rig((theme) => theme === 'base');
    for (const theme of ['base', 'transportation']) void map.refused(theme);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toEqual(['transportation']);
  });

  it('is none of what else the map reads', async () => {
    const { map, asked } = rig(() => true);
    for (const source of ['terrain', undefined]) void map.refused(source);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toEqual([]);
  });

  it('is not read for one that is back where the map was never refused', () => {
    const { map, read } = rig(() => true);
    void map.refused('base');
    map.back('buildings');
    expect(read).toEqual([]);
  });
});
