import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { finish } from '../../src/render3d/steps';
import { buildFarWaterSteps } from '../../src/render3d/water';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerTileContent } from '../../src/tiled/layers/types';
import {
  farWaterTile,
  nearWaterTile,
  type NearWaterExtra,
} from '../../src/tiled/layers/water/build';
import { TriangleCut } from '../../src/tiled/layers/water/cut';
import { limit } from '../timeouts';

// Tiled region, phase D (water): Lübeck's old town's water built a tile at a time, near (500 m)
// and far (2 km), and read back.

const FAR_M = 2000;

const place = (() => {
  let cached: LayerBuildContext | undefined;
  return () => (cached ??= load());
})();

function load(): LayerBuildContext {
  const imported = importOsmCached(readFileSync('fixtures/osm/luebeck-altstadt.osm', 'utf8'), {
    importerVersion: 'test',
  });
  if (!imported.ok) throw new Error('Import failed');
  const result = compile(imported.city);
  if (!result.ok) throw new Error('Compile failed');
  const compiled = result.compiled,
    source = imported.city;
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const { origin, cols, rows } = grid3d(compiled, source);
  return {
    place: 'luebeck-altstadt',
    compiled,
    source,
    painted,
    heights,
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: FAR_M,
    palette: mapPalettes.light,
  };
}

type Source = { attributes: Record<string, { array: ArrayLike<number> }>; index: null };

/** The plan area of a non-indexed mesh's triangles, m². */
function planArea(mesh: unknown) {
  const p = (mesh as Source).attributes.position!.array;
  let s = 0;
  for (let i = 0; i + 8 < p.length; i += 9)
    s +=
      Math.abs(
        (p[i + 3]! - p[i]!) * (p[i + 8]! - p[i + 2]!) -
          (p[i + 6]! - p[i]!) * (p[i + 5]! - p[i + 2]!),
      ) / 2;
  return s;
}

/** Whether every position of a mesh lies within the square (to a millimetre). */
function within(mesh: unknown, minX: number, minZ: number, size: number) {
  const p =
    (mesh as Source).attributes?.position?.array ??
    (mesh as { getAttribute(n: string): { array: ArrayLike<number> } }).getAttribute('position')
      .array;
  for (let i = 0; i < p.length; i += 3)
    if (
      p[i]! < minX - 1e-3 ||
      p[i]! > minX + size + 1e-3 ||
      p[i + 2]! < minZ - 1e-3 ||
      p[i + 2]! > minZ + size + 1e-3
    )
      return false;
  return true;
}

describe('tiled region, phase D: water', () => {
  it(
    'TASK-D-water near tiles: the water cut to each tile, nothing over its edge',
    () => {
      const ctx = place();
      const tiles: { i: number; j: number; content: LayerTileContent }[] = [];
      for (let j = 0; j < ctx.rows; j++)
        for (let i = 0; i < ctx.cols; i++) {
          const content = nearWaterTile(ctx, i, j);
          if (content) tiles.push({ i, j, content });
        }
      expect(tiles.length).toBeGreaterThan(2);
      let near = 0;
      for (const { i, j, content } of tiles) {
        const x0 = ctx.origin.x + i * TILE_M,
          z0 = ctx.origin.y + j * TILE_M;
        const surface = content.meshes!.surface!;
        expect(within(surface, x0, z0, TILE_M)).toBe(true);
        expect(within(content.meshes!.footprint!, x0, z0, TILE_M)).toBe(true);
        near += planArea(surface);
        const extra = content.extra as NearWaterExtra;
        expect(extra.levels.length).toBeGreaterThan(0);
        for (const level of extra.levels) expect(level[4]).toBeLessThan(-0.25);
        if (extra.shore) expect(content.instances!.shore!.metres!.array.length).toBe(250 * 250);
        // The file reads back.
        const encoded = encodeLayerTile('water', `${i}_${j}`, { x: x0, z: z0 }, content);
        const tile = decodeLayerTile(encoded!.bytes);
        expect(Object.keys(tile.meshes)).toContain('surface');
        expect(tile.meshes.surface!.attributes.fetch!.itemSize).toBe(1);
      }
      // As much water as the whole place's outline has (the plan's rounding moves its edge by a
      // few decimetres at most).
      const far = finish(buildFarWaterSteps(ctx.source.context?.features ?? [], ctx.palette));
      const whole = planArea({
        attributes: { position: far.surface.geometry.getAttribute('position') },
        index: null,
      });
      expect(near / whole).toBeGreaterThan(0.97);
      expect(near / whole).toBeLessThan(1.03);
    },
    limit(240_000),
  );

  it(
    'TASK-D-water far squares: the far water cut into 2 km squares without a gap or an overlap',
    () => {
      const ctx = place();
      const far = finish(buildFarWaterSteps(ctx.source.context?.features ?? [], ctx.palette));
      const whole = planArea({
        attributes: { position: far.surface.geometry.getAttribute('position') },
        index: null,
      });
      let cut = 0,
        squares = 0;
      for (let r = 0; r < Math.ceil(ctx.rows / 4); r++)
        for (let c = 0; c < Math.ceil(ctx.cols / 4); c++) {
          const content = farWaterTile(ctx, c, r);
          if (!content?.meshes?.surface) continue;
          squares++;
          const x0 = ctx.origin.x + c * FAR_M,
            z0 = ctx.origin.y + r * FAR_M;
          expect(within(content.meshes.surface, x0, z0, FAR_M)).toBe(true);
          cut += planArea(content.meshes.surface);
        }
      expect(squares).toBeGreaterThan(0);
      expect(Math.abs(cut - whole) / whole).toBeLessThan(1e-4);
    },
    limit(240_000),
  );

  it('TASK-D-water a triangle across squares is clipped, its attributes interpolated', () => {
    // One triangle over four squares of 10 m, with a value equal to x.
    const cut = new TriangleCut({
      position: { array: [0, 0, 0, 20, 0, 0, 0, 0, 20], itemSize: 3 },
      value: { array: [0, 20, 0], itemSize: 1 },
    });
    let area = 0;
    for (const [x, z] of [
      [0, 0],
      [10, 0],
      [0, 10],
      [10, 10],
    ] as const) {
      const part = cut.cut({ minX: x, minZ: z, maxX: x + 10, maxZ: z + 10 });
      if (!part) continue;
      const p = part.position!.array,
        v = part.value!.array;
      for (let k = 0; k < v.length; k++) expect(v[k]).toBeCloseTo(p[k * 3]!, 5);
      area += planArea({ attributes: { position: { array: p } }, index: null });
    }
    expect(area).toBeCloseTo(200, 6);
  });
});
