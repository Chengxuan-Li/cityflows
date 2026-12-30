import { describe, expect, it, vi } from 'vitest';
import type { Map as GlMap } from 'maplibre-gl';
import { hazeOf } from '../../src/earth/page/light';
import { turnGlobe } from '../../src/earth/page/idle-turn';

describe('the haze', () => {
  it('begins beyond the middle of the view and is full where the tiles end', () => {
    const { near, far } = hazeOf(660, 1320);
    expect(near).toBeGreaterThan(1320);
    // 4500 m past the middle, seen at 60 degrees.
    expect(far).toBeCloseTo(1320 + 4500 * Math.sin(Math.PI / 3), -2);
  });
  it('is none in a view straight down, at any height', () => {
    for (const high of [100, 5000, 50_000]) expect(hazeOf(high, high).near).toBeGreaterThan(high);
  });
  it('leaves the middle of the view clear from afar and in a street', () => {
    for (const [high, away] of [
      [12_000, 17_000],
      [6, 40],
    ] as const)
      expect(hazeOf(high, away).near).toBeGreaterThan(away * 1.1);
  });
});

describe('the globe’s own turn', () => {
  const globe = () => {
    const ends = new Set<() => void>();
    const map = {
      getCenter: () => ({ lng: 12, lat: 28 }),
      easeTo: vi.fn(),
      stop: vi.fn(),
      on: (_: string, f: () => void) => ends.add(f),
      off: (_: string, f: () => void) => ends.delete(f),
    };
    return { map, ended: () => [...ends].forEach((f) => f()) };
  };
  it('ends at the first input, for good', () => {
    const { map, ended } = globe();
    const input = new EventTarget();
    const turning = turnGlobe(map as unknown as GlMap, input);
    expect(turning.on).toBe(true);
    input.dispatchEvent(new Event('pointerdown'));
    expect(turning.on).toBe(false);
    expect(map.stop).toHaveBeenCalledOnce();
    ended();
    expect(map.easeTo).toHaveBeenCalledOnce();
  });
  it('goes round once', () => {
    const { map, ended } = globe();
    const turning = turnGlobe(map as unknown as GlMap, new EventTarget());
    for (let i = 0; i < 6; i++) ended();
    expect(map.easeTo).toHaveBeenCalledTimes(3);
    expect(turning.on).toBe(false);
  });
});
