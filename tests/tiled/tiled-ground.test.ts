import { readFileSync } from 'node:fs';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { buildPlaces } from '../../src/render3d/geometry';
import { cityHeights } from '../../src/render3d/heights';
import { buildWalk } from '../../src/render3d/walk';
import { builders, wideGround } from '../../src/tiled/layers/ground/build';
import { cutSquare, soup } from '../../src/tiled/layers/ground/cut';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerTileContent } from '../../src/tiled/layers/types';
import { limit } from '../timeouts';

// Tiled region, phase D (ground): the ground's layers built on Lübeck's old town and cut into
// tiles (src/tiled/layers/ground).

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

/** The area of a geometry's triangles on x and z, m². */
function area(geometry: BufferGeometry) {
  if (geometry.index) throw new Error('area: indexed');
  const p = geometry.getAttribute('position').array;
  let sum = 0;
  for (let i = 0; i < p.length; i += 9)
    sum += Math.abs(
      (p[i + 3]! - p[i]!) * (p[i + 8]! - p[i + 2]!) - (p[i + 6]! - p[i]!) * (p[i + 5]! - p[i + 2]!),
    );
  return sum / 2;
}

/** A layer's tiles over the grid (its own size a tile), as the bench builds them. */
function tilesOf(name: string, ctx: LayerBuildContext) {
  const builder = builders.find((b) => b.name === name)!;
  builder.prepare?.(ctx);
  const sizeM = builder.grid === 'near' ? ctx.tileM : ctx.farM;
  const per = sizeM / ctx.tileM;
  const out: { i: number; j: number; content: LayerTileContent }[] = [];
  for (let j = 0; j < Math.ceil(ctx.rows / per); j++)
    for (let i = 0; i < Math.ceil(ctx.cols / per); i++) {
      const content = builder.tile(ctx, i, j);
      if (content) out.push({ i, j, content });
    }
  return { out, sizeM };
}

describe('tiled region, phase D: the ground layers', () => {
  it('TASK-D1 a cut square holds what lies in it, its pieces on the same edge points', () => {
    // Two triangles across x = 10, one across z = 10 too.
    const g = new BufferGeometry();
    g.setAttribute(
      'position',
      new Float32BufferAttribute([0, 0, 0, 20, 0, 0, 0, 0, 20, 5, 1, 5, 15, 1, 5, 15, 1, 8], 3),
    );
    g.setAttribute('surfaceIndex', new Float32BufferAttribute([1, 1, 1, 2, 4, 4], 1));
    const s = soup(g);
    const a = cutSquare(s, 0, 0, 10)!,
      b = cutSquare(s, 10, 0, 10)!,
      c = cutSquare(s, 0, 10, 10)!,
      d = cutSquare(s, 10, 10, 10);
    expect(d).toBeNull();
    expect(area(a) + area(b) + area(c)).toBeCloseTo(area(g), 6);
    for (const [cut, x0, z0] of [
      [a, 0, 0],
      [b, 10, 0],
      [c, 0, 10],
    ] as const) {
      const p = cut.getAttribute('position').array;
      for (let i = 0; i < p.length; i += 3) {
        expect(p[i]).toBeGreaterThanOrEqual(x0);
        expect(p[i]).toBeLessThanOrEqual(x0 + 10);
        expect(p[i + 2]).toBeGreaterThanOrEqual(z0);
        expect(p[i + 2]).toBeLessThanOrEqual(z0 + 10);
      }
    }
    // The attribute interpolated along the cut: the second triangle at x = 10 is 3 there.
    const pb = b.getAttribute('position').array,
      sb = b.getAttribute('surfaceIndex').array;
    for (let v = 0; v < pb.length / 3; v++)
      if (pb[3 * v + 1] === 1 && pb[3 * v] === 10) expect(sb[v]).toBeCloseTo(3, 6);
    // The points on x = 10 are the same from both sides.
    const edge = (cut: BufferGeometry) => {
      const p = cut.getAttribute('position').array;
      const out = new Set<string>();
      for (let i = 0; i < p.length; i += 3) if (p[i] === 10) out.add(`${p[i + 1]},${p[i + 2]}`);
      return [...out].sort();
    };
    expect(edge(b)).toEqual(edge(a).filter((k) => edge(b).includes(k)));
    expect(edge(b).length).toBeGreaterThan(0);
  });

  it(
    'TASK-D2 the surroundings and place tints cut into 2 km tiles cover the whole, once',
    () => {
      const ctx = context();
      const whole = wideGround(ctx);
      const places = buildPlaces(ctx.painted, ctx.source, ctx.heights, ctx.palette);
      const { out, sizeM } = tilesOf('ground', ctx);
      expect(out.length).toBeGreaterThan(0);
      let surroundings = 0,
        tints = 0;
      for (const { i, j, content } of out) {
        const origin = { x: ctx.origin.x + i * sizeM, z: ctx.origin.y + j * sizeM };
        const encoded = encodeLayerTile('ground', `${i}-${j}`, origin, content)!;
        const tile = decodeLayerTile(encoded.bytes);
        const s = tile.meshes.surroundings;
        expect(s).toBeDefined();
        expect(Object.keys(s!.attributes).sort()).toEqual([
          'color',
          'coverAxis',
          'coverEdge',
          'normal',
          'position',
          'surfaceIndex',
        ]);
        const geometry = content.meshes!.surroundings as BufferGeometry;
        surroundings += area(geometry);
        if (content.meshes!.places) tints += area(content.meshes!.places as BufferGeometry);
        const p = s!.attributes.position!.array;
        for (let v = 0; v < p.length; v += 3) {
          expect(p[v]).toBeGreaterThanOrEqual(-1e-3);
          expect(p[v]).toBeLessThanOrEqual(sizeM + 1e-3);
          expect(p[v + 2]).toBeGreaterThanOrEqual(-1e-3);
          expect(p[v + 2]).toBeLessThanOrEqual(sizeM + 1e-3);
        }
      }
      expect(surroundings / area(whole)).toBeCloseTo(1, 6);
      expect(tints / area(places)).toBeCloseTo(1, 6);
    },
    limit(120_000),
  );

  it(
    'TASK-D3 the walk, lots and strips by 500 m tile: each link once, the paving as the whole',
    () => {
      const ctx = context();
      const { out } = tilesOf('ground-near', ctx);
      let walk = 0;
      for (const { content } of out)
        for (const name of ['sidewalks', 'footways', 'steps'])
          if (content.meshes?.[name]) walk += area(content.meshes[name] as BufferGeometry);
      const whole = buildWalk(ctx.painted, ctx.source, ctx.heights);
      const wholeArea = area(whole.sidewalks) + area(whole.footways) + area(whole.steps);
      expect(walk).toBeGreaterThan(0);
      expect(walk / wholeArea).toBeCloseTo(1, 2);
      for (const { i, j, content } of out) {
        const origin = { x: ctx.origin.x + i * TILE_M, z: ctx.origin.y + j * TILE_M };
        const tile = decodeLayerTile(
          encodeLayerTile('ground-near', `${i}_${j}`, origin, content)!.bytes,
        );
        for (const name of Object.keys(tile.meshes))
          expect([
            'sidewalks',
            'footways',
            'steps',
            'lots',
            'stalls',
            'strips',
            'stripPaint',
            'pitchStripes',
            'pitchLines',
          ]).toContain(name);
      }
    },
    limit(120_000),
  );
});
