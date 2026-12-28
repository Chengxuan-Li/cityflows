import { describe, expect, it } from 'vitest';
import { createGeoReference, lonLatToLocal, localToLonLat } from '../geo/projection';
import {
  frameOf,
  globalGrid,
  LATTICE,
  localFrame,
  parentAt,
  shardOf,
  shardsOf,
  sizeAt,
  tileAt,
  tileRange,
  tileSquare,
  toScene,
  WORLD_UNITS,
  worldFrame,
  type FrameId,
  type TileKey,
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

// Frankfurt's frame as claude/a2-round2's grid.ts (2fcfa04f) lays it, which every A2 tile key and
// byte depends on: the values it gives, to the bit (the origin in 1/1024 m, as it is exact).
const A2_GRID = {
  tileM: 392.162109375,
  origin: { x: -13_793_322_293 / LATTICE, y: -8_912_936_151 / LATTICE },
};
const A2_SQUARES: [string, [number, number, number, number]][] = [
  ['16/34348/22195', [-57.1689453125, -1.1923828125, 334.9931640625, 390.9697265625]],
  ['16/34353/22188', [1903.6416015625, -2746.3271484375, 2295.8037109375, -2354.1650390625]],
  ['15/17179/11090', [3864.4521484375, -5883.6240234375, 4648.7763671875, -5099.2998046875]],
  ['14/8584/5550', [-4763.1142578125, 1959.6181640625, -3194.4658203125, 3528.2666015625]],
  ['12/2151/1380', [26609.8544921875, -45099.8349609375, 32884.4482421875, -38825.2412109375]],
  ['11/1070/695', [-42410.6767578125, 17646.1025390625, -29861.4892578125, 30195.2900390625]],
  ['10/541/339', [108179.5732421875, -195690.0849609375, 133277.9482421875, -170591.7099609375]],
  ['8/131/88', [-318492.8017578125, 130588.7900390625, -218099.3017578125, 230982.2900390625]],
];
const A2_AT: [number, number, number, number, number][] = [
  [16, 0, 0, 34348, 22195],
  [10, 0, 0, 536, 346],
  [16, 12345.678, -9876.543, 34379, 22169],
  [14, 12345.678, -9876.543, 8594, 5542],
  [14, -40000, 35000, 8561, 5571],
  [16, 80000, -60000, 34552, 22042],
  [10, 80000, -60000, 539, 344],
  [16, -0.001, 0.001, 34348, 22195],
];
const tile = (key: string): TileKey => {
  const [z, x, y] = key.split('/').map(Number) as [number, number, number];
  return { z, x, y };
};

describe('the local frame (Frankfurt)', () => {
  const frame = localFrame(frankfurt);

  it("lays Frankfurt's grid as the A2 line does, to the bit", () => {
    expect(globalGrid(frankfurt)).toEqual(A2_GRID);
    expect(frame.grid).toEqual(A2_GRID);
    for (const [key, [minX, minY, maxX, maxY]] of A2_SQUARES) {
      const t = tile(key);
      expect(tileSquare(frame.grid, t.z, t.x, t.y)).toEqual({ minX, minY, maxX, maxY });
    }
    for (const [z, px, py, x, y] of A2_AT) expect(tileAt(frame.grid, z, px, py)).toEqual({ x, y });
  });

  it('places a tile at its corner, the scene being the frame', () => {
    const scene = frame.scene(frankfurt.origin);
    expect(scene).toEqual({ origin: { x: 0, y: 0 }, mPerUnit: 1 });
    expect(frame.from).toBe('corner');
    expect(frame.quantum).toBe(1 / LATTICE);
    for (const [key, [minX, minY]] of A2_SQUARES)
      expect(frame.place(tile(key), scene)).toEqual({ x: minX, y: minY, scale: 1 });
    // Neighbours meet exactly: one's corner plus its side is the next one's corner.
    const a = frame.place({ z: 16, x: 34348, y: 22195 }, scene);
    const b = frame.place({ z: 16, x: 34349, y: 22196 }, scene);
    expect(a.x + sizeAt(frame.grid, 16)).toBe(b.x);
    expect(a.y + sizeAt(frame.grid, 16)).toBe(b.y);
  });

  it('converts lon/lat as geo/projection does, to the bit', () => {
    for (let k = 0; k < 50; k++) {
      const p = { lon: 7.5 + ((k * 0.0731) % 2.5), lat: 49.5 + ((k * 0.0457) % 1.5) };
      expect(frame.fromLonLat(p)).toEqual(lonLatToLocal(frankfurt, p));
      const local = { x: ((k * 7919) % 60_000) - 30_000, y: ((k * 104_729) % 60_000) - 30_000 };
      expect(frame.toLonLat(local)).toEqual(localToLonLat(frankfurt, local));
    }
  });
});

/** The globe's own arithmetic (dev/globe/overture.ts `tileFrame`, tiles.ts `enter`, `toScene` and
 * a tile's group, origin/prototype/globe 616f4020), to check the world frame against. */
const EARTH_M = 2 * Math.PI * 6378137;
function globeTileFrame(t: TileKey) {
  const span = WORLD_UNITS / 2 ** t.z;
  const cx = (t.x + 0.5) * span,
    cy = (t.y + 0.5) * span;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * cy) / WORLD_UNITS))) * 180) / Math.PI;
  return { cx, cy, mPerUnit: (EARTH_M / WORLD_UNITS) * Math.cos((lat * Math.PI) / 180) };
}
function globeSession(lon: number, lat: number) {
  const s = Math.sin((lat * Math.PI) / 180);
  const ox = ((lon + 180) / 360) * WORLD_UNITS;
  const oy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD_UNITS;
  return { ox, oy, m0: (EARTH_M / WORLD_UNITS) * Math.cos((lat * Math.PI) / 180) };
}

describe('the world frame (the globe)', () => {
  const frame = worldFrame();

  it('lays tiles of 4,096 units at z14, every corner an integer, nested exactly', () => {
    expect(WORLD_UNITS).toBe(2 ** 26);
    expect(sizeAt(frame.grid, 14)).toBe(4096);
    expect(sizeAt(frame.grid, 16)).toBe(1024);
    expect(sizeAt(frame.grid, 8)).toBe(4096 * 64);
    for (const [z, x, y] of [
      [14, 8587, 5548],
      [16, 34348, 22195],
      [10, 536, 346],
      [8, 134, 86],
    ] as const) {
      const s = tileSquare(frame.grid, z, x, y);
      for (const v of Object.values(s)) expect(Number.isInteger(v)).toBe(true);
      expect(s.minX).toBe(x * 4096 * 2 ** (14 - z));
      expect(s.maxY).toBe((y + 1) * 4096 * 2 ** (14 - z));
    }
    const far = tileSquare(frame.grid, 14, 8587, 5548);
    expect(tileSquare(frame.grid, 16, 4 * 8587, 4 * 5548).minX).toBe(far.minX);
    expect(tileSquare(frame.grid, 16, 4 * 8587 + 3, 4 * 5548 + 3).maxY).toBe(far.maxY);
  });

  it("finds a point's tile: the slippy tile of its lon/lat, the globe's tile of its unit", () => {
    for (let k = 0; k < 400; k++) {
      const p = { lon: -170 + ((k * 37.31) % 340), lat: -80 + ((k * 23.17) % 160) };
      const u = frame.fromLonLat(p);
      for (const z of [16, 14, 12, 10, 8]) {
        const t = tileAt(frame.grid, z, u.x, u.y);
        const s = tileSquare(frame.grid, z, t.x, t.y);
        const edge = Math.min(u.x - s.minX, s.maxX - u.x, u.y - s.minY, s.maxY - u.y);
        if (edge < 1e-3) continue;
        expect(t).toEqual(slippy(p.lon, p.lat, z));
      }
      // dev/globe/overture.ts tileOfUnit.
      expect(tileAt(frame.grid, 14, u.x, u.y)).toEqual({
        x: Math.floor(u.x / 4096),
        y: Math.floor(u.y / 4096),
      });
      const back = frame.toLonLat(u);
      expect(back.lon).toBeCloseTo(p.lon, 9);
      expect(back.lat).toBeCloseTo(p.lat, 9);
    }
  });

  it('places a tile into a session as the globe does, to the bit', () => {
    const at = { lon: 8.68, lat: 50.11 };
    const scene = frame.scene(at);
    const g = globeSession(at.lon, at.lat);
    expect(scene).toEqual({ origin: { x: g.ox, y: g.oy }, mPerUnit: g.m0 });
    expect(frame.from).toBe('middle');
    expect(frame.quantum).toBe(1);
    for (const t of [
      { z: 14, x: 8587, y: 5548 },
      { z: 14, x: 8600, y: 5530 },
      { z: 12, x: 2146, y: 1387 },
    ]) {
      const f = globeTileFrame(t);
      expect(frame.storedPerUnit(t)).toBe(f.mPerUnit);
      // tiles.ts: the group at the scene's point of the tile's centre, scaled by m0 / mPerUnit.
      expect(frame.place(t, scene)).toEqual({
        x: (f.cx - g.ox) * g.m0,
        y: (f.cy - g.oy) * g.m0,
        scale: g.m0 / f.mPerUnit,
      });
    }
  });

  it('meets exactly at a seam in units, and within a micrometre in the scene', () => {
    const scene = frame.scene({ lon: 8.68, lat: 50.11 });
    const a = { z: 14, x: 8587, y: 5548 },
      b = { z: 14, x: 8588, y: 5548 };
    const sa = tileSquare(frame.grid, a.z, a.x, a.y),
      sb = tileSquare(frame.grid, b.z, b.x, b.y);
    expect(sa.maxX).toBe(sb.minX);
    for (const v of [0, 1, 1234, 4095, 4096]) {
      // A point of the seam: an integer unit, the same in both tiles' frame coordinates, from
      // each tile's middle an integer too.
      const p = { x: sa.maxX, y: sa.minY + v };
      const fromA = { x: p.x - (sa.minX + sa.maxX) / 2, y: p.y - (sa.minY + sa.maxY) / 2 };
      const fromB = { x: p.x - (sb.minX + sb.maxX) / 2, y: p.y - (sb.minY + sb.maxY) / 2 };
      for (const q of [fromA, fromB])
        expect(Number.isInteger(q.x) && Number.isInteger(q.y)).toBe(true);
      // Back in frame coordinates from either tile: the same unit, the same scene point.
      const backA = { x: (sa.minX + sa.maxX) / 2 + fromA.x, y: (sa.minY + sa.maxY) / 2 + fromA.y };
      const backB = { x: (sb.minX + sb.maxX) / 2 + fromB.x, y: (sb.minY + sb.maxY) / 2 + fromB.y };
      expect(backA).toEqual(p);
      expect(backB).toEqual(p);
      expect(toScene(scene, backA)).toEqual(toScene(scene, backB));
      // Stored in each tile's metres and placed: the same scene point to well under a micrometre.
      const placed = (t: TileKey, q: { x: number; y: number }) => {
        const m = frame.storedPerUnit(t),
          at = frame.place(t, scene);
        return { x: at.x + q.x * m * at.scale, y: at.y + q.y * m * at.scale };
      };
      const pa = placed(a, fromA),
        pb = placed(b, fromB);
      expect(Math.abs(pa.x - pb.x)).toBeLessThan(1e-6);
      expect(Math.abs(pa.y - pb.y)).toBeLessThan(1e-6);
    }
  });
});

describe('frame ids', () => {
  it('names each frame and gives it back from its id, through JSON', () => {
    const local = localFrame(frankfurt);
    expect(local.id).toEqual({
      kind: 'local-mercator',
      origin: { lon: 8.68, lat: 50.11 },
      scale: frankfurt.scale,
      lattice: 1024,
    });
    for (const frame of [local, worldFrame()]) {
      const again = frameOf(JSON.parse(JSON.stringify(frame.id)) as FrameId);
      expect(again.id).toEqual(frame.id);
      expect(again.grid).toEqual(frame.grid);
    }
  });

  it('refuses a frame it does not know', () => {
    expect(() => frameOf({ kind: 'world-units', extent: 512, zoom: 14 })).toThrow(/does not know/);
    expect(() => frameOf({ ...localFrame(frankfurt).id, lattice: 100 } as FrameId)).toThrow(
      /does not know/,
    );
    expect(() => frameOf({ kind: 'utm' } as unknown as FrameId)).toThrow(/does not know/);
  });
});
