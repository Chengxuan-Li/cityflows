import { describe, expect, it } from 'vitest';
import { Handover, blocksAt, parentOf } from '../../src/earth/page/handover';
import { coarseKey } from '../../src/earth/page/footprint';

const tile = { z: 14, x: 8549, y: 5695 } as const;
const { parent, quarter } = parentOf(tile);

/** A town of one tile, whose buildings rise and sink in so many steps. */
function town(risen: number) {
  const state = { risen, up: true };
  const handover = new Handover();
  const step = (zoom: number, ms = 50) => {
    const changes = handover.step(zoom, ms, [{ key: 'a', tile, risen: state.risen }], (_, up) => {
      state.up = up;
    });
    state.risen = Math.max(0, Math.min(1, state.risen + (state.up ? 0.25 : -0.25)));
    return changes;
  };
  const cover = () => handover.covers(coarseKey(parent))[quarter]!;
  return { handover, state, step, cover };
}

describe('the hand-over between blocks and buildings', () => {
  it('names the quarter of the coarse tile', () => {
    expect(parentOf(tile)).toEqual({ parent: { z: 13, x: 4274, y: 2847 }, quarter: 3 });
    expect(parentOf({ z: 14, x: 8548, y: 5695 }).quarter).toBe(2);
  });

  it('takes the blocks away once the buildings stand, and only in their quarter', () => {
    const { handover, state, step, cover } = town(0);
    handover.has(parent);
    while (state.risen < 1) {
      step(14.5);
      expect(cover()).toBe(1);
    }
    for (let i = 0; i < 10; i++) step(14.5);
    expect(cover()).toBe(0);
    expect(handover.covers(coarseKey(parent)).filter((there) => there === 1)).toHaveLength(3);
    expect(step(14.5)).toBe(false);
  });

  it('leaves no frame without either on the way out', () => {
    const { handover, state, step, cover } = town(1);
    handover.has(parent);
    for (let i = 0; i < 10; i++) step(15);
    expect(cover()).toBe(0);
    // Between the two limits nothing is done to and fro.
    for (let i = 0; i < 10; i++) step(14.1);
    expect([cover(), state.risen]).toEqual([0, 1]);
    for (let i = 0; i < 30; i++) {
      step(13.8);
      expect(cover() === 1 || state.risen === 1).toBe(true);
    }
    expect([cover(), state.risen]).toEqual([1, 0]);
  });

  it('keeps the buildings where there are no blocks', () => {
    const { handover, state, step } = town(1);
    for (let i = 0; i < 20; i++) step(13);
    expect(state.risen).toBe(1);
    handover.has(parent);
    for (let i = 0; i < 20; i++) step(13);
    expect(state.risen).toBe(0);
    handover.has(parent, false);
    for (let i = 0; i < 20; i++) step(13);
    expect(state.risen).toBe(1);
    // Too far for buildings and blocks both.
    for (let i = 0; i < 20; i++) step(12.9);
    expect(state.risen).toBe(0);
  });

  it('shows no buildings that come while the view is too far for them', () => {
    const { handover, state, step } = town(0);
    handover.has(parent);
    step(13.8);
    expect([state.up, state.risen]).toEqual([false, 0]);
  });

  it('has the blocks come by zoom', () => {
    expect([12, 12.7, 13, 16].map(blocksAt)).toEqual([0, 0, 1, 1]);
    expect(blocksAt(12.85)).toBeCloseTo(0.5);
  });
});
