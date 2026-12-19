import { describe, expect, it } from 'vitest';
import { parkingColor } from '../render/parking';
import { parkingChipsAt, type ParkingSpot } from './parking-chips';

const spot = (idx: number, x: number, capacity: number): ParkingSpot => ({
  idx,
  x,
  y: 0,
  h: 0,
  capacity,
});
// A top-down view: `mpp` metres a pixel, x to the right.
const view = (mpp: number) => (p: { x: number; y: number }) => ({ x: p.x / mpp, y: p.y / mpp });

describe('parking chips', () => {
  it('show taken over total, larger facilities from further off', () => {
    const spots = [spot(0, 0, 1200), spot(1, 400, 40)];
    const counts = [300, 55];
    const near = parkingChipsAt(spots, counts, view(0.5));
    expect(near.map((c) => c.text)).toEqual(['300/1200', '40/40']);
    expect(near.every((c) => c.at)).toBe(true);
    // The icon's ground: green for a quarter full, red for full.
    expect(near.map((c) => c.fill)).toEqual([
      `#${parkingColor(300, 1200).toString(16).padStart(6, '0')}`,
      `#${parkingColor(1, 1).toString(16).padStart(6, '0')}`,
    ]);
    const far = parkingChipsAt(spots, counts, view(2));
    expect(far.map((c) => Boolean(c.at))).toEqual([true, false]);
    expect(parkingChipsAt(spots, counts, view(4)).some((c) => c.at)).toBe(false);
  });

  it('give way to a larger facility next to them', () => {
    const spots = [spot(0, 0, 900), spot(1, 5, 800)];
    expect(parkingChipsAt(spots, null, view(0.5)).map((c) => Boolean(c.at))).toEqual([true, false]);
  });
});
