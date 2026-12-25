import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { builtDensity } from '../../src/render3d/built-density';
import { cityHeights, heightAt, raisedRoad } from '../../src/render3d/heights';
import { builders } from '../../src/tiled/layers/decks/build';
import { views, type DensityView, type RoadHeightsView } from '../../src/tiled/layers/decks/view';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerViewContext } from '../../src/tiled/layers/types';
import { placeCars, shareOnLine } from '../../src/tiled/stream3d';
import { limit } from '../timeouts';

// Tiled region, phase D (look): the look's data layers (src/tiled/layers/decks) built on Lübeck's
// old town, read back by their views as the 3D view reads them: the raised roads' heights for the
// cars, the built density for the model city's lawns.

const context = (() => {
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
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** A layer built over its grid, each tile through its file, into its view. */
function viewOf(name: string, ctx: LayerBuildContext) {
  const builder = builders.find((b) => b.name === name)!;
  const module = views.find((v) => v.name === name)!;
  expect(builder.grid).toBe('ground');
  expect(module.grid).toBe('ground');
  builder.prepare?.(ctx);
  const view = module.create({} as LayerViewContext);
  const per = ctx.farM / ctx.tileM;
  let tiles = 0;
  for (let r = 0; r < Math.ceil(ctx.rows / per); r++)
    for (let c = 0; c < Math.ceil(ctx.cols / per); c++) {
      const content = builder.tile(ctx, c, r);
      if (!content) continue;
      const origin = { x: ctx.origin.x + c * ctx.farM, z: ctx.origin.y + r * ctx.farM };
      const encoded = encodeLayerTile(name, `${c}-${r}`, origin, content);
      expect(encoded).not.toBeNull();
      // Data only: nothing to draw.
      expect(view.objects(decodeLayerTile(encoded!.bytes))).toEqual([]);
      tiles++;
    }
  return { view, tiles };
}

describe('tiled region, phase D: the look', () => {
  it(
    'TASK-D-look the raised roads read back at the heights the app stands its vehicles on',
    () => {
      const ctx = context();
      const { view, tiles } = viewOf('road-heights', ctx) as {
        view: RoadHeightsView;
        tiles: number;
      };
      expect(tiles).toBeGreaterThan(0);
      let raised = 0,
        lifted = 0,
        worst = 0;
      for (const road of ctx.compiled.roads) {
        const height = ctx.heights.roads[road.idx]!;
        if (!raisedRoad(height)) {
          // A road at grade is not in the layer: its surface is at 0.
          expect(view.has(road.idx)).toBe(false);
          expect(view.heightAt(road.idx, 0.5)).toBe(0);
          continue;
        }
        raised++;
        if (height.lift) lifted++;
        expect(view.has(road.idx)).toBe(true);
        for (let k = 0; k <= 20; k++) {
          const share = k / 20;
          // vehicles.ts: `heightAt(heights.roads[road], station)`, the station along the road.
          const app = heightAt(height, share * height.lengthM);
          worst = Math.max(worst, Math.abs(view.heightAt(road.idx, share) - app));
        }
      }
      expect(raised).toBeGreaterThan(0);
      expect(view.roads).toBe(raised);
      // Float32 in the file: within a millimetre.
      expect(worst).toBeLessThan(1e-3);
      // The fixture's bridges over the Trave and its canal carry a lift profile.
      expect(lifted).toBeGreaterThan(0);
    },
    limit(120_000),
  );

  it(
    'TASK-D-look the built density reads back texel for texel as the app makes it',
    () => {
      const ctx = context();
      const { view, tiles } = viewOf('built-density', ctx) as { view: DensityView; tiles: number };
      expect(tiles).toBeGreaterThan(0);
      const app = builtDensity(ctx.source.context?.features ?? [])!;
      const texture = view.texture!;
      expect(texture).not.toBeNull();
      expect(view.rect).toEqual(app.rect);
      const a = app.texture.image as { data: Uint8Array; width: number; height: number };
      const b = texture.image as { data: Uint8Array; width: number; height: number };
      expect([b.width, b.height]).toEqual([a.width, a.height]);
      expect(Buffer.from(b.data).equals(Buffer.from(a.data))).toBe(true);
      // Uploaded once the tiles are in, at most every 300 ms.
      const version = texture.version;
      view.frame!({ nowMs: 1000, target: undefined!, distance: 0, simTimeS: null });
      expect(texture.version).toBe(version + 1);
      view.frame!({ nowMs: 1100, target: undefined!, distance: 0, simTimeS: null });
      expect(texture.version).toBe(version + 1);
    },
    limit(120_000),
  );

  it('large regions: the built density of two grids (two units) in one window round the target', () => {
    const view = views
      .find((v) => v.name === 'built-density')!
      .create({} as LayerViewContext) as DensityView;
    // Two grids of 100 by 100 cells of 10 m: one from (0, 0), one from (1000, 0); a tile's block of
    // each, all 200 and all 100.
    const tile = (x0: number, value: number) =>
      ({
        extra: {
          w: 100,
          h: 100,
          rect: [x0, 0, 1 / 1000, 1 / 1000],
          i0: 0,
          j0: 0,
          bw: 100,
          bh: 100,
        },
        instances: { texels: { v: { array: new Uint8Array(100 * 100).fill(value), itemSize: 1 } } },
      }) as unknown as Parameters<typeof view.objects>[0];
    view.objects(tile(0, 200));
    expect(view.rect).toEqual([0, 0, 1 / 1000, 1 / 1000]);
    view.objects(tile(1000, 100));
    view.frame!({ nowMs: 1000, target: { x: 1000, z: 500 } as never, distance: 0, simTimeS: null });
    const [x, z, sx] = view.rect;
    const image = view.texture!.image as { data: Uint8Array; width: number };
    const at = (wx: number, wz: number) =>
      image.data[
        Math.floor((wz - z) * sx * image.width) * image.width +
          Math.floor((wx - x) * sx * image.width)
      ];
    expect(image.width).toBe(2048);
    expect(at(500, 500)).toBe(200);
    expect(at(1500, 500)).toBe(100);
    expect(at(2500, 500)).toBe(0);
  });

  it('TASK-D-look a car stands on its road at its height there', () => {
    // A line from (0, 0) to (100, 0): one road, one car halfway.
    const tile = {
      offsets: Uint32Array.from([0, 2]),
      xy: Float32Array.from([0, 0, 100, 0]),
      cum: Float32Array.from([0, 100]),
    };
    const records = {
      count: 2,
      road: Int32Array.from([7, 8]),
      along: Float32Array.from([0.5, 0.25]),
    };
    const roadTile = [];
    roadTile[7] = tile;
    roadTile[8] = tile;
    const roadLine = new Map([
      [7, 0],
      [8, 0],
    ]);
    const matrix = new Float32Array(32),
      record = new Int32Array(2);
    const deck = (road: number, share: number) => (road === 7 ? 6 + share : 0);
    expect(placeCars(records, roadTile, roadLine, null, 0.12, matrix, record, deck)).toBe(2);
    expect(matrix[12]).toBeCloseTo(50);
    expect(matrix[13]).toBeCloseTo(6.62);
    expect(matrix[16 + 13]).toBeCloseTo(0.12);
    // Without heights, on flat ground as before.
    placeCars(records, roadTile, roadLine, null, 0.12, matrix, record);
    expect(matrix[13]).toBeCloseTo(0.12);
    // A puppet's share of its road's line: its nearest point's.
    expect(shareOnLine(tile.offsets, tile.xy, tile.cum, 0, 30, 4)).toBeCloseTo(0.3);
    expect(shareOnLine(tile.offsets, tile.xy, tile.cum, 0, 130, 0)).toBeCloseTo(1);
  });
});
