import { describe, expect, it } from 'vitest';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import type { City, ContextFeature } from '../../src/schema';
import { encodeLayerTile } from '../../src/tiled/layers/format';
import { builders, prepareAreaWater, terrainWaterLevels } from '../../src/tiled/layers/water/build';
import type { LayerBuildContext, LayerBuilder } from '../../src/tiled/layers/types';
import { builders as worksBuilders } from '../../src/tiled/layers/waterworks/build';

// Large regions, Stage 1, step 3: the water on terrain made by area (a shard's square and a
// margin) gives the whole place's tiles, byte for byte: a 4 km stream mapped as eight ways,
// falling along its valley, with a weir in the area, comes whole (its upstream ways lie past the
// margin, but its width, cells and levels are the whole stream's); a pond far off does not.

/** A valley falling 0.2% east (4 km by 200 m, 10 m cells). */
function valley(): NonNullable<City['terrain']> {
  const cellM = 10,
    cols = 401,
    rows = 21;
  const bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = c * cellM,
        y = r * cellM;
      const h = 130 - 0.002 * x + Math.abs(y - 100) * 0.05;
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
  ...Array.from({ length: 8 }, (_, k): ContextFeature => ({
    kind: 'line',
    class: 'waterway',
    sub: 'stream',
    widthM: 12,
    line: [
      { x: 5 + k * 498.75, y: 100 },
      { x: 5 + (k + 1) * 498.75, y: 100 },
    ],
  })),
  // A pond on its own, far from the area.
  {
    kind: 'area',
    class: 'water',
    sub: 'pond',
    rings: [
      [
        { x: 300, y: 150 },
        { x: 340, y: 150 },
        { x: 340, y: 190 },
        { x: 300, y: 190 },
        { x: 300, y: 150 },
      ],
    ],
  },
  {
    kind: 'line',
    class: 'weir',
    line: [
      { x: 2730, y: 92 },
      { x: 2730, y: 108 },
    ],
  },
];

function context(byArea: boolean): LayerBuildContext {
  const b = buildCity('Valley', 1);
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  b.city.context = { features };
  b.city.terrain = valley();
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const painted = paintedCity(result.compiled);
  return {
    place: 'valley',
    compiled: result.compiled,
    source: b.city,
    painted,
    heights: cityHeights(painted, b.city),
    origin: { x: 0, y: -500 },
    cols: 8,
    rows: 4,
    tileM: 500,
    farM: 2000,
    palette: mapPalettes.light,
    byArea,
  };
}

/** A layer's tile, encoded as the bench writes it (null when empty). */
function bytesOf(builder: LayerBuilder, ctx: LayerBuildContext, i: number, j: number) {
  const size = builder.grid === 'near' ? ctx.tileM : ctx.farM;
  const content = builder.tile(ctx, i, j);
  const origin = { x: ctx.origin.x + i * size, z: ctx.origin.y + j * size };
  return content && encodeLayerTile(builder.name, `${i}_${j}`, origin, content)!.bytes;
}

describe('tiled region: the water on terrain by area', () => {
  it("gives the whole place's tiles, the stream's network whole, the pond left out", () => {
    const near = builders.find((b) => b.name === 'water')!;
    const far = builders.find((b) => b.name === 'water-far')!;
    const works = worksBuilders[0]!;
    const whole = context(false);
    for (const b of [near, far, works]) b.prepare?.(whole);
    // The area: the far square east of x = 2,000, its near tiles 4 to 7 on the stream's row.
    const area = { minX: 2000, minY: -500, maxX: 4000, maxY: 1500 };
    const want = {
      near: [4, 5, 6, 7].map((i) => bytesOf(near, whole, i, 1)),
      far: bytesOf(far, whole, 1, 0),
      works: [4, 5, 6, 7].map((i) => bytesOf(works, whole, i, 1)),
    };
    expect(want.near.every((b) => b && b.length > 1000)).toBe(true);
    expect(want.works.filter(Boolean)).toHaveLength(1);

    const byArea = context(true);
    for (const b of [near, far, works]) b.prepare?.(byArea);
    // With a margin of 600 m: the stream's network whole, the pond left out.
    prepareAreaWater(byArea, area, 600);
    expect(terrainWaterLevels(whole)).toHaveLength(2);
    expect(terrainWaterLevels(byArea)).toHaveLength(1);
    expect([4, 5, 6, 7].map((i) => bytesOf(near, byArea, i, 1))).toEqual(want.near);
    expect(bytesOf(far, byArea, 1, 0)).toEqual(want.far);
    expect([4, 5, 6, 7].map((i) => bytesOf(works, byArea, i, 1))).toEqual(want.works);
    // The builders' own call, with the default margin, likewise.
    const again = context(true);
    near.prepareArea!(again, area);
    expect([4, 5, 6, 7].map((i) => bytesOf(near, again, i, 1))).toEqual(want.near);
  });
});
