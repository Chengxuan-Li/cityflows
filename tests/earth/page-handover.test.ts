import { describe, expect, it } from 'vitest';
import { Handover, blocksAt, parentOf, tintedAt } from '../../src/earth/page/handover';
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
    // They come themselves first.
    for (let i = 0; i < 10; i++) step(13.5);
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
    // What sank does not come up again for that.
    expect(state.risen).toBe(0);
    state.risen = 1;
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
    expect([12, 12.5, 13, 16].map((zoom) => blocksAt(zoom))).toEqual([0, 0, 1, 1]);
    expect(blocksAt(12.75)).toBeCloseTo(0.5);
  });

  it('puts single houses between the two, and never nothing', () => {
    const { handover, state, step, cover } = town(0);
    const houses = () => handover.covers(coarseKey(tile))[0]!;
    /** Every frame has one of the three in full. */
    const steps = (zoom: number, n = 20) => {
      for (let i = 0; i < n; i++) {
        step(zoom);
        expect(Math.max(cover(), houses(), state.risen)).toBe(1);
      }
    };
    handover.has(parent);
    for (let i = 0; i < 10; i++) step(14.1);
    handover.has(tile);
    steps(14.1);
    expect([cover(), houses(), state.risen]).toEqual([0, 1, 0]);
    expect(handover.spent).toEqual([]);
    steps(14.5);
    expect([cover(), houses(), state.risen]).toEqual([0, 0, 1]);
    expect(handover.spent).toEqual([tile]);
    // Those still there on the way out go when the coarse ones are.
    handover.has(tile, false);
    const other = town(0);
    other.handover.has(parent);
    other.handover.has(tile);
    for (let i = 0; i < 20; i++) other.step(14.1);
    for (let i = 0; i < 20; i++) {
      other.step(13.7);
      const there = other.handover.covers(coarseKey(tile))[0]!;
      expect(other.cover() === 1 || there === 1).toBe(true);
    }
    expect(other.cover()).toBe(1);
    expect(other.handover.covers(coarseKey(tile))[0]).toBe(0);
  });

  it('has coarser blocks further out, which go when all the finer ones stand, and never nothing', () => {
    const { handover, state, step } = town(0);
    const { parent: far, quarter } = parentOf(parent);
    const is = () => ({
      far: handover.covers(coarseKey(far))[quarter]!,
      finer: handover.covers(coarseKey(parent)),
    });
    const steps = (zoom: number, n = 20) => {
      for (let i = 0; i < n; i++) {
        step(zoom);
        const { far, finer } = is();
        expect(far === 1 || Math.min(...finer.slice(0, 3)) === 1).toBe(true);
      }
    };
    handover.has(far);
    for (let i = 0; i < 10; i++) step(12.4);
    handover.has(parent);
    steps(12.6);
    expect(is()).toEqual({ far: 1, finer: [0, 0, 0, 0] });
    steps(13.2);
    expect(is()).toEqual({ far: 0, finer: [1, 1, 1, 1] });
    // Between the two limits nothing is done to and fro.
    expect(step(12.8)).toBe(false);
    steps(14.5);
    expect([is().far, is().finer[3], state.risen]).toEqual([0, 0, 1]);
    steps(12.5, 40);
    expect(is()).toEqual({ far: 1, finer: [0, 0, 0, 0] });
    expect(state.risen).toBe(0);
    // The finer ones, where there are coarser ones, do not wait for the zoom.
    expect(handover.allows(parent, 12.5)).toBe(1);
    expect(blocksAt(12.5)).toBe(0);
    expect(handover.allows(far, 12)).toBe(0);
  });

  it('has blocks in the tone of the tint until that gives way', () => {
    expect([12, 12.35, 12.8].map(tintedAt)).toEqual([1, 1, 1]);
    expect(tintedAt(13)).toBeLessThan(1);
    expect(tintedAt(13.3)).toBeCloseTo(0);
  });

  it('has the buildings stand where a flight ends as soon as blocks stand round them', () => {
    const handover = new Handover();
    handover.has(parent);
    const up = new Map<string, boolean>();
    const other = { ...tile, x: tile.x - 1 };
    const step = (zoom: number, landing?: Set<string>) =>
      handover.step(
        zoom,
        50,
        [
          { key: 'here', tile, risen: 0 },
          { key: 'beside', tile: other, risen: 0 },
        ],
        (key, is) => void up.set(key, is),
        landing,
      );
    step(12.9, new Set(['here']));
    expect([...up.values()]).toEqual([false, false]);
    step(13.05, new Set(['here']));
    expect([up.get('here'), up.get('beside')]).toEqual([true, false]);
    // They are the only ones: what would show their edges, the trees, waits (town-layer.ts `woods`).
    expect(handover.near).toBe(false);
    step(13.05);
    expect(up.get('here')).toBe(false);
    step(14.2);
    expect(handover.near).toBe(true);
  });
});
