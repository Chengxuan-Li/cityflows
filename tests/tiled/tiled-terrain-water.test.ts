import type { BufferGeometry, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { buildWater, waterLevelAt } from '../../src/render3d/water';
import type { City, ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { openedTerrain } from '../../src/tiled/layers/ground/build';
import { builders } from '../../src/tiled/layers/water/build';
import type { FarWaterExtra, NearWaterExtra } from '../../src/tiled/layers/water/tile';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';

// Tiled region, step 3: the water on terrain by tile. A stream crosses a tile's edge (x = 60) and
// falls 4 m at a weir (x = 100) in the next tile; the near
// and far tiles hold the app's whole water (render3d/water.ts `buildWater` on terrain), cut on
// the same points: its banks, its sloping surface, the weir's falls and foam, the wet line.

/** Down 4 m from x = 100 to x = 140, a valley across (render3d/waterworks.test.ts's `ramp`). */
function ramp(): NonNullable<City['terrain']> {
  const cellM = 10,
    cols = 21,
    rows = 11;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = c * cellM,
        y = r * cellM;
      const h = 124 - Math.min(4, Math.max(0, (x - 100) / 10)) + Math.abs(y - 50) * 0.05;
      bytes.writeInt16LE(Math.round((h - 100) * 10), (r * cols + c) * 2);
    }
  return {
    source: 'Test elevations',
    originM: { x: 0, y: 0 },
    cellM,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}

const features: ContextFeature[] = [
  {
    kind: 'line',
    class: 'waterway',
    sub: 'stream',
    widthM: 8,
    line: [
      { x: 5, y: 50 },
      { x: 195, y: 50 },
    ],
  },
  {
    kind: 'line',
    class: 'weir',
    line: [
      { x: 100, y: 44 },
      { x: 100, y: 56 },
    ],
  },
];

function context(): LayerBuildContext {
  const b = buildCity('Stream', 1);
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  b.city.context = { features };
  b.city.terrain = ramp();
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const painted = paintedCity(result.compiled);
  return {
    place: 'stream',
    compiled: result.compiled,
    source: b.city,
    painted,
    heights: cityHeights(painted, b.city),
    // Near tiles' edges at x = 60 and y = 0; far squares' at x = -440 and 1,560.
    origin: { x: -440, y: -500 },
    cols: 4,
    rows: 2,
    tileM: 500,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** The area of a mesh's triangles in 3D (walls and falls upright count), m². */
function area(p: ArrayLike<number>, index?: ArrayLike<number>) {
  let sum = 0;
  const n = index ? index.length : p.length / 3;
  const at = (k: number) => (index ? index[k]! : k) * 3;
  for (let t = 0; t < n; t += 3) {
    const [a, b, c] = [at(t), at(t + 1), at(t + 2)];
    const ux = p[b]! - p[a]!,
      uy = p[b + 1]! - p[a + 1]!,
      uz = p[b + 2]! - p[a + 2]!,
      vx = p[c]! - p[a]!,
      vy = p[c + 1]! - p[a + 1]!,
      vz = p[c + 2]! - p[a + 2]!;
    sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return sum;
}
const geometryArea = (g: BufferGeometry, count?: number) =>
  area((g.getAttribute('position').array as Float32Array).subarray(0, (count ?? Infinity) * 3));

describe('tiled region: the water on terrain', () => {
  const ctx = context();
  const whole = buildWater(
    ctx.source.roads ?? {},
    features,
    ctx.palette,
    Object.values(ctx.source.walk?.links ?? {}),
    openedTerrain(ctx),
  );
  const near = builders.find((b) => b.name === 'water')!;
  const far = builders.find((b) => b.name === 'water-far')!;
  near.prepare?.(ctx);
  far.prepare?.(ctx);
  /** A layer's tiles through the tile format, as the page gets them. */
  const tilesOf = (builder: typeof near, sizeM: number, cols: number, rows: number) => {
    const out: LayerTile[] = [];
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const content = builder.tile(ctx, i, j);
        const sep = builder.grid === 'near' ? '_' : '-';
        const origin = { x: ctx.origin.x + i * sizeM, z: ctx.origin.y + j * sizeM };
        if (content)
          out.push(
            decodeLayerTile(
              encodeLayerTile(builder.name, `${i}${sep}${j}`, origin, content)!.bytes,
            ),
          );
      }
    return out;
  };
  const nearTiles = tilesOf(near, 500, 4, 2);
  const farTiles = tilesOf(far, 2000, 1, 1);
  /** A mesh's area summed over tiles (positions from each tile's corner: area is the same). */
  const sum = (tiles: LayerTile[], name: string) =>
    tiles.reduce((s, t) => {
      const m = t.meshes[name];
      return m ? s + area(m.attributes.position!.array, m.index) : s;
    }, 0);
  const falls = whole.body.getObjectByName('water falls') as Mesh;
  const wet = whole.surface.children[0] as Mesh;

  it('holds the whole water, its parts on either side of a tile edge', () => {
    // The stream lies in two near tiles, either side of x = 60.
    expect(nearTiles.map((t) => t.key)).toEqual(['0_1', '1_1']);
    expect(farTiles.map((t) => t.key)).toEqual(['0-0']);
    for (const tiles of [nearTiles, farTiles]) {
      expect(sum(tiles, 'surface')).toBeCloseTo(geometryArea(whole.surface.geometry), 1);
      expect(sum(tiles, 'banks')).toBeCloseTo(
        geometryArea(whole.body.geometry, whole.wallVertices),
        1,
      );
      expect(sum(tiles, 'falls')).toBeCloseTo(geometryArea(falls.geometry), 1);
      expect(sum(tiles, 'wet')).toBeCloseTo(geometryArea(wet.geometry), 1);
    }
    expect(sum(nearTiles, 'falls')).toBeGreaterThan(10);
    // Each part on its own side: the falls (upright at x = 100) in the tile east of the edge.
    const west = nearTiles[0]!;
    const p = west.meshes.surface!.attributes.position!.array;
    for (let k = 0; k < p.length; k += 3) expect(p[k]! + west.origin.x).toBeLessThanOrEqual(60);
    expect(west.meshes.falls).toBeUndefined();
    expect(nearTiles[1]!.meshes.falls).toBeDefined();
    // No footprint on terrain: the ground has the water's hole.
    for (const t of [...nearTiles, ...farTiles]) expect(t.meshes.footprint).toBeUndefined();
    expect((farTiles[0]!.extra as FarWaterExtra).terrain).toBe(true);
  });

  it("meets on the same surface points at the edge, at the water model's levels", () => {
    /** The surface's points on x = 60, from a tile, world, as strings. */
    const edge = (t: LayerTile) => {
      const p = t.meshes.surface!.attributes.position!.array;
      const out = new Set<string>();
      for (let k = 0; k < p.length; k += 3)
        if (p[k]! + t.origin.x === 60)
          out.add(`${p[k + 1]!.toFixed(3)},${(p[k + 2]! + t.origin.z).toFixed(3)}`);
      return [...out].sort();
    };
    const [west, east] = nearTiles as [LayerTile, LayerTile];
    expect(edge(west).length).toBeGreaterThan(2);
    expect(edge(east)).toEqual(edge(west));
    // The surface lies at the model's level either side of the step, as the app's.
    const levelAt = (x: number) => waterLevelAt(whole.levels, x, 50)!;
    expect(levelAt(99) - levelAt(101)).toBeGreaterThan(3.5);
    const heightIn = (t: LayerTile, x: number) => {
      const p = t.meshes.surface!.attributes.position!.array;
      let best = Infinity,
        h = NaN;
      for (let k = 0; k < p.length; k += 3) {
        const d = Math.hypot(p[k]! + t.origin.x - x, p[k + 2]! + t.origin.z - 50);
        if (d < best) [best, h] = [d, p[k + 1]!];
      }
      return h;
    };
    expect(heightIn(west, 40)).toBeCloseTo(levelAt(40), 1);
    expect(heightIn(east, 80)).toBeCloseTo(levelAt(80), 1);
    expect(heightIn(east, 160)).toBeCloseTo(levelAt(160), 1);
    // Each tile's reflection plane: its own part of the stream, at the level in its middle.
    const plane = (t: LayerTile) => (t.extra as NearWaterExtra).levels[0]!;
    const middle = (t: LayerTile) => (plane(t)[0] + plane(t)[2]) / 2;
    expect(plane(west)[2]).toBeCloseTo(60, 1);
    expect(plane(west)[4]).toBeCloseTo(levelAt(middle(west)), 2);
    expect(plane(east)[4]).toBeCloseTo(levelAt(middle(east)), 2);
    // The drawn styles' shore grid, metres to the bank: the stream is 8 m wide.
    expect((west.extra as NearWaterExtra).shore).toBe(250);
  });
});
