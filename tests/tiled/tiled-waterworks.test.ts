import type { BufferGeometry, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { buildWater, waterLevelAt } from '../../src/render3d/water';
import type { City, ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { waterworksBuilder } from '../../src/tiled/layers/waterworks/build';
import { WORKS_MESHES, type WorksMesh } from '../../src/tiled/layers/waterworks/tile';
import type { LayerBuildContext } from '../../src/tiled/layers/types';

// Tiled region, step 3: weirs, dams and lock gates by 500 m tile. A weir on a tile's edge, with
// the level step in the water at it, is built whole in one tile from the whole place's levels:
// the tiles hold the app's waterworks, each triangle once.

const line = (cls: 'weir' | 'lock_gate', points: Vec2[], extra = {}): ContextFeature => ({
  kind: 'line',
  class: cls,
  line: points,
  ...extra,
});

/** Down 4 m from x = 100 to x = 140 (a weir's step smeared in the ground model), a valley across:
 * render3d/waterworks.test.ts's `ramp`. */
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

function context(features: ContextFeature[], terrain?: City['terrain']): LayerBuildContext {
  const b = buildCity('Weir', 1);
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  b.city.context = { features };
  if (terrain) b.city.terrain = terrain;
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const painted = paintedCity(result.compiled);
  return {
    place: 'weir',
    compiled: result.compiled,
    source: b.city,
    painted,
    heights: cityHeights(painted, b.city),
    // Tiles' edges at x = 100 (the weir) and y = 0.
    origin: { x: -400, y: -500 },
    cols: 2,
    rows: 2,
    tileM: 500,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** A mesh's triangles as strings of their corners (to 0.1 mm). */
function triangles(geometry: BufferGeometry, at = { x: 0, z: 0 }) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.getAttribute('position');
  const out: string[] = [];
  for (let v = 0; v < p.count; v += 3)
    out.push(
      [0, 1, 2]
        .map((k) =>
          [p.getX(v + k) + at.x, p.getY(v + k), p.getZ(v + k) + at.z]
            .map((c) => c.toFixed(3))
            .join(','),
        )
        .join(' '),
    );
  return out.sort();
}

/** The tiles' meshes by name (through the tile format: positions from the tile's corner), the
 * keys of the tiles that have any. */
function tiles(ctx: LayerBuildContext) {
  const out = new Map<WorksMesh, string[]>();
  const keys: string[] = [];
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const content = waterworksBuilder.tile(ctx, i, j);
      if (!content) continue;
      keys.push(`${i}_${j}`);
      const origin = { x: ctx.origin.x + i * 500, z: ctx.origin.y + j * 500 };
      const tile = decodeLayerTile(
        encodeLayerTile('waterworks', `${i}_${j}`, origin, content)!.bytes,
      );
      for (const [name, mesh] of Object.entries(tile.meshes)) {
        const raw = content.meshes![name] as BufferGeometry;
        expect(mesh.index.length).toBe(raw.getAttribute('position').count);
        out.set(name as WorksMesh, [...(out.get(name as WorksMesh) ?? []), ...triangles(raw)]);
      }
    }
  return { meshes: out, keys };
}

describe('tiled region: the waterworks', () => {
  it("on terrain: the weir on a tile edge whole in one tile, on the water model's two levels", () => {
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
      line('weir', [
        { x: 100, y: 44 },
        { x: 100, y: 56 },
      ]),
      line('lock_gate', [
        { x: 60, y: 45 },
        { x: 60, y: 55 },
      ]),
    ];
    const ctx = context(features, ramp());
    const water = buildWater({}, features, mapPalettes.light, [], ctx.heights.terrain);
    // The step: over 3.5 m down across the weir's line.
    const upper = waterLevelAt(water.levels, 99, 50)!,
      lower = waterLevelAt(water.levels, 101, 50)!;
    expect(upper - lower).toBeGreaterThan(3.5);
    const { meshes, keys } = tiles(ctx);
    // The lock gate's tile (x < 100) and the weir's (its middle on the edge, the tile east).
    expect(keys).toEqual(['0_1', '1_1']);
    let compared = 0;
    for (const [name, mesh] of Object.entries(WORKS_MESHES) as [WorksMesh, string][]) {
      const app = water.body.getObjectByName(mesh) as Mesh | undefined;
      expect(meshes.has(name)).toBe(!!app);
      if (!app) continue;
      expect(meshes.get(name)!.sort()).toEqual(triangles(app.geometry));
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(4);
  });

  it('on flat ground: the weir whole, the way the river runs deciding its fall', () => {
    const features: ContextFeature[] = [
      {
        kind: 'area',
        class: 'water',
        sub: 'river',
        rings: [
          [
            { x: 0, y: 0 },
            { x: 200, y: 0 },
            { x: 200, y: 40 },
            { x: 0, y: 40 },
            { x: 0, y: 0 },
          ],
        ],
      },
      {
        kind: 'line',
        class: 'waterway',
        sub: 'river',
        line: [
          { x: 0, y: 20 },
          { x: 200, y: 20 },
        ],
      },
      line('weir', [
        { x: 100, y: 3 },
        { x: 100, y: 37 },
      ]),
    ];
    const ctx = context(features);
    const water = buildWater({}, features, mapPalettes.light);
    const { meshes, keys } = tiles(ctx);
    expect(keys).toEqual(['1_1']);
    // The square river's rounding does not move its banks at the weir: the app's exactly.
    for (const [name, mesh] of Object.entries(WORKS_MESHES) as [WorksMesh, string][]) {
      const app = water.body.getObjectByName(mesh) as Mesh | undefined;
      expect(meshes.has(name)).toBe(!!app);
      if (app) expect(meshes.get(name)!.sort()).toEqual(triangles(app.geometry));
    }
    expect(meshes.get('foam')?.length).toBeGreaterThan(0);
  });
});
