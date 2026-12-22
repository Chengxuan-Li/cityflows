import type { BufferGeometry, Mesh } from 'three';
import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { buildCity } from '../../src/fixtures/build-city';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { buildMonorail } from '../../src/render3d/monorail';
import type { ContextFeature } from '../../src/schema';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { monorailBuilder, MONORAIL_MARGIN_M } from '../../src/tiled/layers/monorail/build';
import { MONORAIL_MESHES } from '../../src/tiled/layers/monorail/tile';
import type { LayerBuildContext } from '../../src/tiled/layers/types';

// Tiled region, step 3: the people mover's guideways by 500 m tile, each built from the lines
// within 200 m of it, are the whole place's guideways, every triangle in one tile.

const straight = (x0: number, x1: number, y = 0): Vec2[] => [
  { x: x0, y },
  { x: x1, y },
];

function context(): LayerBuildContext {
  const b = buildCity('Guideway', 1);
  b.road(b.node(-2000, -2000), b.node(-1900, -2000));
  // A road the bridge rises to clear, on a tile's edge.
  b.road(b.node(500, -300), b.node(500, 300), { roadClass: 'primary', lanes: 2 });
  const line = (l: Vec2[], extra: object = {}): ContextFeature => ({
    kind: 'line',
    class: 'monorail',
    line: l,
    ...extra,
  });
  b.city.context = {
    features: [
      // A layer-2 bridge across three tiles that falls at 6% to meet a line at grade, and a
      // parallel deck sharing its piers; a branch leaving it at a switch.
      line(straight(-400, 1100), { bridge: true, layer: 2 }),
      line(straight(-400, 1100, 4.5), { bridge: true, layer: 2 }),
      line(straight(1100, 1450)),
      line(
        [
          { x: 200, y: 4.5 },
          { x: 420, y: 120 },
          { x: 700, y: 420 },
        ],
        { bridge: true, layer: 1 },
      ),
    ],
  };
  const result = compile(b.city);
  if (!result.ok) throw Error('compile');
  const compiled = result.compiled;
  const painted = paintedCity(compiled);
  return {
    place: 'guideway',
    compiled,
    source: b.city,
    painted,
    heights: cityHeights(painted, b.city),
    origin: { x: -500, y: -500 },
    cols: 4,
    rows: 2,
    tileM: 500,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** A mesh's triangles as sorted strings of their corners (to 0.1 mm). */
function triangles(geometry: BufferGeometry, at = { x: 0, z: 0 }) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.getAttribute('position');
  const out: string[] = [];
  for (let v = 0; v < p.count; v += 3)
    out.push(
      [0, 1, 2]
        .map((k) =>
          [p.getX(v + k) + at.x, p.getY(v + k), p.getZ(v + k) + at.z]
            .map((c) => c.toFixed(4))
            .join(','),
        )
        .join(' '),
    );
  return out;
}

test("the guideways by tile are the whole place's, each triangle in one tile", () => {
  const ctx = context();
  expect(MONORAIL_MARGIN_M).toBe(200);
  const whole = buildMonorail(ctx.compiled, ctx.source, ctx.heights)!;
  const tiles = new Map<string, string[]>(MONORAIL_MESHES.map((name) => [name, []]));
  let built = 0;
  for (let j = -1; j < 3; j++)
    for (let i = -1; i < 5; i++) {
      const content = monorailBuilder.tile(ctx, i, j);
      if (!content) continue;
      built++;
      // Through the tile format, as the page gets it (positions from the tile's corner).
      const origin = { x: ctx.origin.x + i * 500, z: ctx.origin.y + j * 500 };
      const tile = decodeLayerTile(
        encodeLayerTile('monorail', `${i}_${j}`, origin, content)!.bytes,
      );
      for (const name of MONORAIL_MESHES) {
        const raw = content.meshes![name] as BufferGeometry | undefined;
        if (raw) tiles.get(name)!.push(...triangles(raw));
        if (raw) expect(tile.meshes[name]!.index.length).toBe(raw.getAttribute('position').count);
      }
    }
  expect(built).toBeGreaterThanOrEqual(4);
  whole.group.children.forEach((child, k) => {
    const name = MONORAIL_MESHES[k]!;
    const want = triangles((child as Mesh).geometry).sort();
    expect(want.length).toBeGreaterThan(100);
    expect(tiles.get(name)!.sort()).toEqual(want);
  });
});
