import { describe, expect, it } from 'vitest';
import { rulesFor } from '../../src/earth/rules/regional';
import { draped, groundMesh, sloped } from '../../src/earth/scene/laid';
import {
  EDGE_M,
  pieceLand,
  readFarLand,
  readTown,
  tileLand,
  townGround,
} from '../../src/earth/scene/land';
import { sourceOf } from '../../src/earth/scene/meshes';
import { extentOf, groundOf, pieceOf } from '../../src/earth/scene/piece';
import { plainTile } from '../../src/earth/scene/plain';
import { SPECIMEN_AT, specimenHouses, specimenStreets } from '../../src/earth/scene/specimen';
import {
  EXTENT,
  lonLatToUnit,
  tileFrame,
  tilesOn,
  unitToLonLat,
  WORLD,
} from '../../src/earth/scene/streets/facts';
import type { OsmData } from '../../src/importers/osm/parse';
import type { Elevation, Heights } from '../../src/earth/tiles/elevation';
import { cityHeights } from '../../src/render3d/heights';
import { createTerrain } from '../../src/render3d/terrain';

/** Elevation tiles of a made-up land: its height at a place in units. */
const landOf = (height: (x: number, y: number) => number) =>
  ({
    heightsIn: ({ z, x, y }: { z: number; x: number; y: number }): Promise<Heights> => {
      const span = WORLD / 2 ** z;
      const heights = Float32Array.from({ length: 512 * 512 }, (_, i) =>
        height((x + (i % 512) / 512) * span, (y + Math.floor(i / 512) / 512) * span),
      );
      return Promise.resolve({ heights, side: 512 });
    },
  }) as unknown as Elevation;

const [cx, cy] = lonLatToUnit(SPECIMEN_AT.lon, SPECIMEN_AT.lat);
/** Hills of 60 m, a kilometre and a half from one to the next. */
const hills = landOf((x, y) => 500 + 30 * Math.sin((x - cx) / 400) + 30 * Math.cos((y - cy) / 350));
const tile = { z: 14 as const, x: Math.floor(cx / EXTENT), y: Math.floor(cy / EXTENT) };
const boxOf = ({ x, y }: { x: number; y: number }) => ({
  ...{ minX: x * EXTENT, minY: y * EXTENT },
  ...{ maxX: (x + 1) * EXTENT, maxY: (y + 1) * EXTENT },
});

describe('the ground of the plain town', () => {
  it('is the same on both sides of the edge of two tiles', async () => {
    const east = { ...tile, x: tile.x + 1 };
    const [here, there] = await Promise.all(
      [tile, east].map(async (one) =>
        createTerrain(tileLand(one, await readTown(hills, boxOf(one)))),
      ),
    );
    const half = tileFrame(tile).sideM / 2;
    for (let y = -half; y <= half; y += 13)
      expect(here!.surfaceAt(half, y)).toBeCloseTo(there!.surfaceAt(-half, y), 6);
  });

  it('is the one that the piece is told of', async () => {
    const raw = await readTown(hills, boxOf(tile));
    const terrain = createTerrain(tileLand(tile, raw));
    const town = townGround(raw);
    const { sideM, mPerUnit, cx: middleX, cy: middleY } = tileFrame(tile);
    for (let i = 0; i < 200; i++) {
      const [x, y] = [((i * 37) % 100) / 100 - 0.5, ((i * 61) % 100) / 100 - 0.5];
      const told = town(middleX + (x * sideM) / mPerUnit, middleY + (y * sideM) / mPerUnit);
      // A height between two decimetres may go either way.
      expect(Math.abs(terrain.surfaceAt(x * sideM, y * sideM) - told)).toBeLessThan(0.11);
    }
  });

  it('is read over the line at 180 degrees', async () => {
    const level = landOf((x) => (x < WORLD / 2 ? 7 : 9));
    const raw = await readTown(level, { minX: -EXTENT, minY: cy, maxX: EXTENT, maxY: cy + 1 });
    expect([raw(-100, cy), raw(100, cy)]).toEqual([9, 7]);
  });
});

describe('the ground of the full piece', () => {
  const { box, mPerUnit } = groundOf(SPECIMEN_AT, 400);
  const extent = { min: { x: -200.013, y: -199.98 }, max: { x: 200.013, y: 200.046 } };

  it('has its edge on lines of its grid, where it is the plain town’s, and its own inside', async () => {
    // A ditch that the plain town's points miss.
    const step = EXTENT / 80;
    const land = landOf((_, y) => 100 + (Math.floor(y / (step / 8)) % 8 === 4 ? -8 : 0));
    const raw = await readTown(land, box);
    const grid = pieceLand(SPECIMEN_AT, extent, raw);
    const at = (v: number, origin: number) => (v - origin) / grid.cellM;
    for (const [v, origin] of [
      [extent.min.x, grid.originM.x],
      [extent.max.y, grid.originM.y],
    ] as const)
      expect(Math.abs(at(v, origin) - Math.round(at(v, origin))) * grid.cellM).toBeLessThan(0.1);
    const line = grid.originM.x + 10 * grid.cellM;
    expect(Number.isInteger(at(line, grid.originM.x))).toBe(true);
    const terrain = createTerrain(grid);
    const town = townGround(raw);
    for (let i = 0; i <= 40; i++) {
      const y = grid.originM.y + (10 + i) * grid.cellM;
      const told = town(cx + line / mPerUnit, cy + y / mPerUnit);
      expect(Math.abs(terrain.surfaceAt(line, y) - told)).toBeLessThan(0.11);
    }
    const inside = Array.from({ length: 200 }, (_, i) => terrain.surfaceAt(3, -100 + i));
    expect(Math.min(...inside)).toBeLessThan(97);
  });

  it('is read as far as its cells reach, also where a tile of the ground ends beside it', async () => {
    // At 52 degrees north its cells lie twice as many units out as at the equator.
    const span = WORLD / 2 ** 13;
    const [x, y] = lonLatToUnit(4.895, 52.38);
    const reads: string[] = [];
    const level = landOf(() => 3);
    const counted = {
      heightsIn: (id: { z: number; x: number; y: number }) => {
        reads.push(`${id.x}/${id.y}`);
        return level.heightsIn(id);
      },
    } as unknown as Elevation;
    // The piece ends 180 units from the edge of a tile: more than a plain tile reads over its own.
    const at = { lat: 52.38, lon: unitToLonLat(Math.ceil(x / span) * span - 3000, y).lon };
    const own = groundOf(at, 2 * 2700 * groundOf(at).mPerUnit);
    const raw = await readTown(counted, own.box);
    const half = 2700 * own.mPerUnit;
    const all = { min: { x: -half, y: -half }, max: { x: half, y: half } };
    expect(pieceLand(at, all, raw).cols).toBeGreaterThan(100);
    expect(new Set(reads.map((id) => id.split('/')[0])).size).toBeGreaterThan(1);
  });

  it('is not levelled for the streets at its edge', async () => {
    const raw = await readTown(hills, box);
    const { city, compiled } = pieceOf({
      ...{ box, streets: specimenStreets(box, mPerUnit), tiles: [], rules: rulesFor('DE') },
      heights: raw,
    });
    const { min, max } = extentOf(city);
    const own = createTerrain(city.terrain);
    const source = sourceOf(city, rulesFor('DE'));
    const { terrain } = cityHeights(compiled, source);
    const levelled = cityHeights(compiled, { ...source, groundMeets: undefined }).terrain;
    const off = (one: typeof own, x: number) => {
      let most = 0;
      for (let y = min.y; y < max.y; y += 5)
        most = Math.max(most, Math.abs(one.groundAt(x, y) - own.groundAt(x, y)));
      return most;
    };
    expect(off(levelled, min.x)).toBeGreaterThan(0.05);
    expect(off(terrain, min.x)).toBeLessThan(0.02);
    const middle = min.x + EDGE_M + 60;
    expect(off(terrain, middle)).toBeCloseTo(off(levelled, middle), 6);
  });
});

describe('a tile of the plain town on ground with heights', () => {
  it('lies and stands on it', async () => {
    const houses = specimenHouses();
    const raw = await readTown(hills, boxOf(houses.tile));
    const { box, mPerUnit } = groundOf(SPECIMEN_AT, 300);
    const grid = tileLand(houses.tile, raw);
    const terrain = createTerrain(grid);
    const flat = plainTile(houses, specimenStreets(box, mPerUnit), rulesFor('DE'));
    const made = plainTile(
      ...([houses, specimenStreets(box, mPerUnit), rulesFor('DE'), undefined, true, grid] as const),
    );
    expect(flat.land).toBeUndefined();
    for (const [mesh, offM] of [
      [made.land!.roads, 0],
      [made.land!.walks, 0],
      [made.ground, 0.025],
    ] as const) {
      const { array } = mesh.position!;
      expect(array.length).toBeGreaterThan(100);
      for (let i = 0; i < array.length; i += 3)
        expect(
          Math.abs(array[i + 1]! + offM - terrain.surfaceAt(array[i]!, array[i + 2]!)),
        ).toBeLessThan(0.01);
    }
    expect(made.trees.length).toBe(flat.trees.length);
    made.trees.forEach(({ matrices }, kit) => {
      const level = flat.trees[kit]!.matrices;
      expect(matrices.length).toBe(level.length);
      for (let i = 0; i < matrices.length; i += 16)
        expect(matrices[i + 13]).toBeCloseTo(
          level[i + 13]! + terrain.surfaceAt(matrices[i + 12]!, matrices[i + 14]!),
          1,
        );
    });
    const [low, high] = made.land!.range;
    const { array } = made.buildings.position!;
    for (let i = 1; i < array.length; i += 3) {
      expect(array[i]).toBeGreaterThan(low - 1);
      expect(array[i]).toBeLessThan(high + 40);
    }
    // What stands on a roof is higher by what its building is.
    const props = made.roofs.props.flatMap(({ matrices, middles }, n) =>
      Array.from({ length: middles.length / 2 }, (_, i) => ({
        up: matrices[16 * i + 13]! - flat.roofs.props[n]!.matrices[16 * i + 13]!,
        ground: terrain.groundAt(middles[2 * i]!, middles[2 * i + 1]!),
      })),
    );
    expect(props.length).toBeGreaterThan(10);
    for (const { up, ground } of props) expect(Math.abs(up - ground)).toBeLessThan(6);
    // The plinths are the buildings' too, and go with them where the piece stands.
    let corners = 0;
    for (let i = 1; i < made.stretches.length; i += 4) corners += made.stretches[i]!;
    expect(corners).toBe(array.length / 3);
  });

  it('has its pitches a little over the grass everywhere', async () => {
    const houses = { ...specimenHouses(), features: [] };
    const raw = await readTown(hills, boxOf(houses.tile));
    const grid = tileLand(houses.tile, raw);
    const terrain = createTerrain(grid);
    const { lon, lat } = houses.frame;
    const node = [
      [-0.0007, -0.0003],
      [0.0007, -0.0003],
      [0.0007, 0.0003],
      [-0.0007, 0.0003],
    ].map(([x, y], i) => ({ id: i + 1, lon: lon + x!, lat: lat + y!, tag: {} }));
    const osm = {
      ...{ node, relation: [] },
      way: [{ id: 9, nd: [1, 2, 3, 4, 1], tag: { leisure: 'pitch', sport: 'soccer' } }],
    } as unknown as OsmData;
    const { pitches } = plainTile(houses, osm, rulesFor('DE'), undefined, true, grid);
    const { array } = pitches!.position!;
    const over = Array.from(
      { length: array.length / 3 },
      (_, i) => array[3 * i + 1]! - terrain.surfaceAt(array[3 * i]!, array[3 * i + 2]!),
    );
    expect(Math.min(...over)).toBeGreaterThan(0.06);
    expect(Math.max(...over)).toBeLessThan(0.11);
  });

  it('is cut at the folds and keeps each corner once', () => {
    const grid = tileLand(tile, (x) => x / 100);
    const terrain = createTerrain(grid);
    const corners = draped(Float32Array.from([0, 0, 0, 0, 0, 90, 90, 0, 0]), terrain);
    expect(corners.length / 9).toBeGreaterThan(20);
    const mesh = sloped({ position: { array: corners, itemSize: 3 } }, terrain);
    expect(mesh.index!.array.length).toBe(corners.length / 3);
    expect(mesh.position!.array.length).toBeLessThan(corners.length / 2);
    // It rises to the east: the light comes from the west side.
    expect(mesh.normal!.array[0]).toBeLessThan(0);
  });
});

describe('the land far off', () => {
  it('has the cells of the tiles that stand before it', async () => {
    const land = await readFarLand(hills, { ...SPECIMEN_AT, reachM: 3000 });
    expect(land.heights.length).toBe((land.tiles * land.cells + 1) ** 2);
    const middle = (land.tiles - 1) / 2;
    expect([land.x + middle, land.y + middle]).toEqual([tile.x, tile.y]);
    expect(tilesOn(boxOf(tile))).toContainEqual({ z: 14, x: land.x + middle, y: land.y + middle });
    const { sideM } = tileFrame(tile);
    expect(land.sideM / land.tiles / sideM).toBeCloseTo(1, 2);
  });
  it('goes down at its edges, so that nothing shows between it and a tile', () => {
    const { corners, index } = groundMesh(3, (col, row) => [col, 10, row], 4);
    expect(new Set(corners.filter((_, i) => i % 3 === 1))).toEqual(
      new Set([10, Math.fround(10 - 4 / 150), 6]),
    );
    expect(index.length).toBe(3 * (8 + 4 * 4));
    expect(Math.max(...index)).toBe(corners.length / 3 - 1);
  });
});
