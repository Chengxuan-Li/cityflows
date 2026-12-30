import { describe, expect, it } from 'vitest';
import { LOADS, LoadGuard, type Load } from '../../src/earth/page/load-guard';

function setUp(at = 0) {
  const loads: Load[] = [];
  const guard = new LoadGuard((load) => loads.push(load), at);
  let now = 0;
  const move = (frames: number, ms: number | ((i: number) => number), comparing = false) => {
    for (let i = 0; i < frames; i++) {
      now += typeof ms === 'number' ? ms : ms(i);
      guard.frame(now, comparing);
    }
  };
  return { guard, loads, move, now: () => now };
}

describe('the guard of a weak graphics card', () => {
  it('leaves a card alone that keeps up, some slow frames or not', () => {
    const { loads, move } = setUp();
    move(500, 17);
    move(500, (i) => (i % 3 ? 17 : 120));
    // Thirty a second is a browser that saves power.
    move(500, 33.4);
    expect(loads).toEqual([]);
  });

  it('takes away shadows, then windows, then tiles, and stops at the last step', () => {
    const { guard, loads, move } = setUp();
    move(3000, 60);
    expect(loads).toEqual(LOADS.slice(2));
    expect(loads.map(({ shadows }) => shadows)).not.toContain(true);
    expect(loads.map(({ townReachM }) => townReachM)).toEqual([1200, 600, -1, -1, -1]);
    expect(guard.step).toBe(LOADS.length - 1);
  });

  it('goes no further once the card keeps up, and gives nothing back', () => {
    const { guard, loads, move } = setUp();
    move(45, 60);
    expect(loads).toHaveLength(1);
    move(2000, 17);
    expect(loads).toHaveLength(1);
    expect(guard.step).toBe(2);
  });

  it('takes from the town before first, while the visitor compares', () => {
    const { guard, loads, move } = setUp();
    move(45, 60, true);
    expect(loads).toEqual([LOADS[1]]);
    expect(guard.load).toMatchObject({ beforeInFull: false, shadows: true });
  });

  it('counts neither pauses nor the moment after tiles came', () => {
    const { guard, loads, move, now } = setUp();
    for (let i = 0; i < 40; i++) {
      move(20, 60);
      guard.rest(now());
    }
    move(200, 5000);
    for (let i = 0; i < 200; i++) {
      move(1, 60);
      guard.still();
    }
    expect(loads).toEqual([]);
  });

  it('begins where the session was', () => {
    expect(setUp(3).guard.load).toBe(LOADS[3]);
    expect(setUp(NaN).guard.step).toBe(0);
    // What the last steps keep is told by what is there, so they are found anew.
    expect(setUp(99).guard.load).toMatchObject({ townReachM: -1, keep: 1 });
  });
});
