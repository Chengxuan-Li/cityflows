import { describe, expect, it } from 'vitest';
import {
  calloutRules,
  calloutText,
  calloutWidth,
  layoutCallouts,
  type CalloutAnchor,
} from './callout-layout';
import { Occupancy } from './labels';

const anchor = (key: string, x: number, y: number, text = key): CalloutAnchor => ({
  key,
  text,
  x,
  y,
  baseLiftPx: 0,
});

describe('callout layout', () => {
  it('holds a chip centred over its anchor on the shortest leader', () => {
    const [placed] = layoutCallouts([anchor('Haerder Center', 400, 300)], new Occupancy());
    expect(placed!.slot).toEqual({ leaderPx: calloutRules.leaders[0], side: 'centre' });
    expect(placed!.width).toBe(calloutWidth('Haerder Center'));
    expect(placed!.dx).toBe(-placed!.width / 2);
    expect(placed!.dy).toBe(-calloutRules.leaders[0]! - calloutRules.heightPx);
  });

  it('moves a second chip aside or up rather than overlap the first, and drops one with no room', () => {
    const occupied = new Occupancy();
    // The second name, centred, would cover the first: it runs off to the right instead.
    const placed = layoutCallouts(
      [anchor('A', 400, 300), anchor('Haerder Center', 430, 300)],
      occupied,
    );
    expect(placed.map((p) => p.slot)).toEqual([
      { leaderPx: calloutRules.leaders[0], side: 'centre' },
      { leaderPx: calloutRules.leaders[0], side: 'right' },
    ]);
    // Right over the first anchor, no slot keeps its leader clear of the first chip.
    expect(layoutCallouts([anchor('B', 401, 300)], occupied)).toEqual([]);
    // A screen full of boxes leaves no slot.
    const full = new Occupancy();
    full.add([0, 0, 2000, 2000]);
    expect(layoutCallouts([anchor('C', 400, 300)], full)).toEqual([]);
  });

  it('keeps the slot it had before while that is free', () => {
    const before = new Map([['A', { leaderPx: 60, side: 'left' as const }]]);
    const [placed] = layoutCallouts([anchor('A', 400, 300)], new Occupancy(), before);
    expect(placed!.slot).toEqual({ leaderPx: 60, side: 'left' });
  });

  it('shortens a long name with an ellipsis', () => {
    const text = calloutText('A very long name for a shopping centre in the old town');
    expect(Array.from(text)).toHaveLength(calloutRules.maxChars);
    expect(text.endsWith('…')).toBe(true);
  });
});
