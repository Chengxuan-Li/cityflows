import { describe, expect, it } from 'vitest';
import { buildTile } from '../../src/earth/build';
import { changedBetween } from '../../src/earth/contract';
import { mapStyle } from '../../src/earth/page/map-style';
import { current } from '../../src/earth/rules';
import type { ContextAreaFeature } from '../../src/schema/city';
import { building, street, tile } from './made-up';

const square = (x: number, y: number, side: number) => [
  { x, y },
  { x: x + side, y },
  { x: x + side, y: y + side },
  { x, y: y + side },
  { x, y },
];
const wood = (sub: string): ContextAreaFeature => ({
  kind: 'area',
  class: 'green',
  sub,
  rings: [square(-500, -500, 300), square(-420, -420, 100)],
});

describe('trees', () => {
  it('stand in the woods, not in a clearing nor in a building', () => {
    const hut = building('hut', -300, -300, 30, 30);
    const built = buildTile(tile([...street, hut, wood('wood')]), current);
    const { positions, normals, index, colours, owner } = built.meshes.find(
      ({ material }) => material === 'trees',
    )!;
    expect(owner).toBeUndefined();
    expect(colours!.length).toBe(positions.length);
    expect(index.length).toBeGreaterThan(3 * 25 * 300);
    expect(Math.max(...index)).toBe(positions.length / 3 - 1);
    // No part of a crown is over the building.
    for (let i = 0; i < positions.length; i += 3) {
      const [x, z] = [positions[i]!, positions[i + 2]!];
      expect(x > -300 && x < -270 && z > -300 && z < -270).toBe(false);
    }
    // The tips, over the middles of the crowns.
    for (let i = 0; i < positions.length; i += 3) {
      if (normals[i + 1] !== 1) continue;
      const [x, z] = [positions[i]!, positions[i + 2]!];
      const within = (from: number, side: number) =>
        x >= from && x <= from + side && z >= from && z <= from + side;
      expect(within(-500, 300)).toBe(true);
      expect(within(-420, 100)).toBe(false);
      expect(within(-300, 30)).toBe(false);
    }
    // Each triangle faces out.
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index[t + k]! * 3) as [number, number, number];
      const side = (p: number, k: number) => positions[p + k]! - positions[a + k]!;
      const up = side(b, 2) * side(c, 0) - side(b, 0) * side(c, 2),
        x = side(b, 1) * side(c, 2) - side(b, 2) * side(c, 1),
        z = side(b, 0) * side(c, 1) - side(b, 1) * side(c, 0);
      const normal = (k: number) => normals[a + k]! + normals[b + k]! + normals[c + k]!;
      expect(x * normal(0) + up * normal(1) + z * normal(2)).toBeGreaterThan(0);
    }
  });

  it('are in the green of the map’s woods, which stand for them from afar', () => {
    const { colours } = buildTile(tile([wood('wood')]), current).meshes.find(
      ({ material }) => material === 'trees',
    )!;
    const mean = [0, 1, 2].map((k) => colours!.reduce((n, c, i) => (i % 3 === k ? n + c : n), 0));
    const { paint } = mapStyle().layers.find(({ id }) => id === 'cover-wood')!;
    const hex = ((paint as { 'fill-color': unknown[] })['fill-color'].at(-1) as string).slice(1);
    const wooded = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
    for (const k of [0, 2])
      expect(Math.abs(mean[k]! / mean[1]! - wooded[k]! / wooded[1]!)).toBeLessThan(0.06);
  });

  it('are the same each time, fewer at `light`, and change no building', () => {
    const features = tile([...street, wood('forest')]);
    const built = buildTile(features, current);
    expect(buildTile(features, current)).toEqual(built);
    expect(changedBetween(built, buildTile(tile(street), current))).toBe(0);
    const count = (detail: 'town' | 'light') =>
      buildTile(features, current, { detail }).meshes.at(-1)!.index.length;
    expect(count('light')).toBeLessThan(0.6 * count('town'));
  });

  it('thin out evenly where the woods are large', () => {
    const whole: ContextAreaFeature = { ...wood('wood'), rings: [square(-750, -750, 1500)] };
    for (const [detail, most] of [
      ['town', 5000],
      ['light', 4000],
    ] as const) {
      const { positions, normals } = buildTile(tile([whole]), current, { detail }).meshes[0]!;
      const quarters = [0, 0, 0, 0];
      for (let i = 0; i < positions.length; i += 3)
        if (normals[i + 1] === 1) quarters[+(positions[i]! > 0) + 2 * +(positions[i + 2]! > 0)]!++;
      const crowns = quarters.reduce((a, b) => a + b);
      expect(crowns).toBeGreaterThan(0.9 * most);
      expect(crowns).toBeLessThan(1.1 * most);
      for (const quarter of quarters) expect(quarter / crowns).toBeCloseTo(0.25, 1);
    }
  });
});
