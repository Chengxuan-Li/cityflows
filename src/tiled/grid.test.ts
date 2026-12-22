import { describe, expect, it } from 'vitest';
import { createGeoReference, lonLatToLocal, localToLonLat } from '../geo/projection';
import {
  globalGrid,
  LATTICE,
  parentAt,
  shardOf,
  shardsOf,
  sizeAt,
  tileAt,
  tileRange,
  tileSquare,
} from './grid';

// The Lübeck region's frame (its geo origin), and Frankfurt's.
const luebeck = createGeoReference({ lon: 10.7, lat: 53.868 });
const frankfurt = createGeoReference({ lon: 8.68, lat: 50.11 });

/** The standard Web Mercator tile of a point. */
function slippy(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n),
  };
}

const onLattice = (v: number) => Number.isInteger(v * LATTICE);

describe('the global grid', () => {
  it('lays z16 tiles of the true size, on the lattice', () => {
    for (const geo of [luebeck, frankfurt]) {
      const grid = globalGrid(geo);
      expect(Math.abs(grid.tileM - 611.4962 * geo.scale)).toBeLessThan(1e-3);
      expect(onLattice(grid.tileM)).toBe(true);
      expect(onLattice(grid.origin.x) && onLattice(grid.origin.y)).toBe(true);
    }
    expect(globalGrid(luebeck).tileM).toBeCloseTo(360.6, 1);
    expect(globalGrid(frankfurt).tileM).toBeCloseTo(392.2, 1);
  });

  it('puts a point in its Web Mercator tile at every level', () => {
    for (const geo of [luebeck, frankfurt]) {
      const grid = globalGrid(geo);
      for (let k = 0; k < 400; k++) {
        // Points across 60 km round the origin, kept a few centimetres off the tiles' edges.
        const local = { x: ((k * 7919) % 60_000) - 30_000, y: ((k * 104_729) % 60_000) - 30_000 };
        const { lon, lat } = localToLonLat(geo, local);
        for (const z of [16, 14, 12, 10, 8]) {
          const t = tileAt(grid, z, local.x, local.y);
          const s = tileSquare(grid, z, t.x, t.y);
          const edge = Math.min(
            local.x - s.minX,
            s.maxX - local.x,
            local.y - s.minY,
            s.maxY - local.y,
          );
          if (edge < 0.05) continue;
          expect(t).toEqual(slippy(lon, lat, z));
        }
      }
      // A tile's corner lies within a centimetre of its true place near the frame's origin.
      const t = slippy(geo.origin.lon, geo.origin.lat, 16);
      const corner = lonLatToLocal(geo, {
        lon: (t.x / 2 ** 16) * 360 - 180,
        lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * t.y) / 2 ** 16))) * 180) / Math.PI,
      });
      const s = tileSquare(grid, 16, t.x, t.y);
      expect(Math.abs(s.minX - corner.x)).toBeLessThan(0.01);
      expect(Math.abs(s.minY - corner.y)).toBeLessThan(0.01);
    }
  });

  it('nests the levels exactly: four by four tiles a level up, corners on the lattice', () => {
    const grid = globalGrid(luebeck);
    for (const [x, y] of [
      [34716, 20930],
      [34720, 20944],
    ] as const) {
      const far = tileSquare(grid, 14, x / 4, y / 4);
      expect(tileSquare(grid, 16, x, y).minX).toBe(far.minX);
      expect(tileSquare(grid, 16, x + 3, y + 3).maxY).toBe(far.maxY);
      expect(tileSquare(grid, 16, x, y).maxX).toBe(tileSquare(grid, 16, x + 1, y).minX);
      for (const v of Object.values(far)) expect(onLattice(v)).toBe(true);
    }
    expect(sizeAt(grid, 14)).toBe(4 * grid.tileM);
    expect(sizeAt(grid, 10)).toBe(64 * grid.tileM);
  });

  it('keys shards by z10, splitting the dense into their z11 children', () => {
    const grid = globalGrid(luebeck);
    const range = tileRange(grid, 16, { minX: -12_000, minY: -12_000, maxX: 12_000, maxY: 12_000 });
    const whole = shardsOf(range, () => false);
    expect(whole.every((s) => s.z === 10)).toBe(true);
    const a = parentAt({ z: 16, ...range, x: range.x0, y: range.y0 }, 10);
    const b = parentAt({ z: 16, x: range.x1, y: range.y1 }, 10);
    expect(whole.length).toBe((b.x - a.x + 1) * (b.y - a.y + 1));
    const dense = whole[0]!;
    const split = shardsOf(range, (s) => s.x === dense.x && s.y === dense.y);
    expect(split.length).toBe(whole.length + 3);
    // Every z16 and z14 tile has one owner; in the split shard a z11 child.
    for (let y = range.y0; y <= range.y1; y += 7)
      for (let x = range.x0; x <= range.x1; x += 5) {
        const t = { z: 16, x, y };
        const owners = split.filter((s) => shardOf([s], t));
        expect(owners.length).toBe(1);
        expect(shardOf(split, parentAt(t, 14))).toEqual(owners[0]);
      }
    expect(shardOf(split, dense)).toBeNull();
  });
});
