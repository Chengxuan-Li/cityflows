// Prototype (not for main): which tiles are wanted round a target (dev/globe/select.ts).
import { describe, expect, it } from 'vitest';
import { EXTENT, tileKey } from '../../dev/globe/overture';
import { select, zoomOf, type Level, type Wanted } from '../../dev/globe/select';

/** The middle of tile 14/8549/5695. */
const middle = { ux: 8549.5 * EXTENT, uy: 5695.5 * EXTENT };
const keys = (wanted: Wanted[], level: Level) =>
  wanted.filter((w) => w.level === level).map((w) => tileKey(w.tile));

describe('select', () => {
  it('wants the near ring in full, one more ring plain and the nearest tiles in near detail', () => {
    const wanted = select({ ...middle, near: 1, far: 2, detail: 5 });
    const full = keys(wanted, 'L1'),
      plain = keys(wanted, 'L1-plain');
    expect(full).toHaveLength(9);
    expect(plain).toHaveLength(16);
    expect(new Set([...full, ...plain]).size).toBe(25);
    // The tile under the target, then the four that share an edge with it. They are wanted at L1
    // too: the near detail is drawn over a tile's own view.
    const near = keys(wanted, 'N');
    expect(near[0]).toBe('14/8549/5695');
    expect([...near].sort()).toEqual([
      '14/8548/5695',
      '14/8549/5694',
      '14/8549/5695',
      '14/8549/5696',
      '14/8550/5695',
    ]);
    expect(near.every((key) => full.includes(key))).toBe(true);
  });

  it('names the tile under the target first, then ring by ring', () => {
    const wanted = select({ ...middle, near: 1, far: 2, detail: 0 });
    expect(keys(wanted, 'N')).toEqual([]);
    expect(wanted[0]).toEqual({ tile: { z: 14, x: 8549, y: 5695 }, level: 'L1' });
    const rings = wanted.map((w) => Math.max(Math.abs(w.tile.x - 8549), Math.abs(w.tile.y - 5695)));
    expect(rings).toEqual([...rings].sort((a, b) => a - b));
  });

  it('chooses the near detail by the distance to the target, not to its tile', () => {
    // Near the south-east corner of the tile, the neighbours there are the nearest.
    const corner = { ux: 8549.9 * EXTENT, uy: 5695.8 * EXTENT };
    expect(keys(select({ ...corner, near: 1, far: 2, detail: 4 }), 'N')).toEqual([
      '14/8549/5695',
      '14/8550/5695',
      '14/8549/5696',
      '14/8550/5696',
    ]);
  });

  it('lets a tile already drawn in full have the near detail outside the near ring', () => {
    // From the west edge of its tile, the tile two to the west is nearer than the corners to the east.
    const west = { ux: 8549.05 * EXTENT, uy: 5695.5 * EXTENT, near: 1, far: 2, detail: 8 };
    const held = { z: 14, x: 8547, y: 5695 };
    expect(keys(select(west), 'N')).not.toContain(tileKey(held));
    const wanted = select({ ...west, full: [held] });
    expect(keys(wanted, 'N')).toContain(tileKey(held));
    expect(keys(wanted, 'N')).toHaveLength(8);
    // It is still only wanted plain by the rings.
    expect(keys(wanted, 'L1-plain')).toContain(tileKey(held));
  });

  it('goes round the antimeridian and stops at the poles', () => {
    const wanted = select({ ux: 0.5 * EXTENT, uy: 0.5 * EXTENT, near: 1, far: 1, detail: 0 });
    expect(wanted.map((w) => tileKey(w.tile)).sort()).toEqual(
      ['14/0/0', '14/0/1', '14/1/0', '14/1/1', '14/16383/0', '14/16383/1'].sort(),
    );
  });
});

describe('zoomOf', () => {
  it('gives the zoom of the tiles a level is made of', () => {
    const levels: Level[] = ['N', 'L1', 'L1-plain', 'L2', 'L3', 'L4', 'L5'];
    expect(levels.map(zoomOf)).toEqual([14, 14, 14, 12, 10, 8, 6]);
  });
});
