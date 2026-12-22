import { readFileSync } from 'node:fs';
import { InstancedMesh, MeshBasicMaterial, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { ownsFeature, TILE_M, tileFocus } from '../../src/render/focus';
import { withoutStructureOutlines } from '../../src/render/structures';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { buildMapContext } from '../../src/render3d/geometry';
import { guessedRoofs } from '../../src/render3d/guessed-roofs';
import { cityHeights } from '../../src/render3d/heights';
import { roofRegion } from '../../src/render3d/roof-finish';
import { rooftopProps } from '../../src/render3d/rooftops';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { roofs, roofsTile, withoutCanvas } from '../../src/tiled/layers/roofs/build';
import { PROP_SETS, propGeometry, propSetOf } from '../../src/tiled/layers/roofs/props';
import type { LayerBuildContext } from '../../src/tiled/layers/types';
import { limit } from '../timeouts';

// Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the Model style's guessed
// roofs and roof props by near tile, on Lübeck's old town.

function oldTownContext(): LayerBuildContext {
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

const context = (() => {
  let cached: LayerBuildContext | undefined;
  return () => (cached ??= oldTownContext());
})();

/** Every tile's build, and the whole place's as the app builds round one centre. */
const built = (() => {
  let cached: ReturnType<typeof build> | undefined;
  return () => (cached ??= build());
})();
function build() {
  const ctx = context();
  const tiles = [];
  for (let j = 0; j < ctx.rows; j++)
    for (let i = 0; i < ctx.cols; i++) {
      const tile = roofsTile(ctx, i, j);
      if (tile) tiles.push({ i, j, ...tile });
    }
  const whole = buildMapContext(ctx.painted, ctx.source, ctx.heights, true, ctx.palette);
  const region = roofRegion(ctx.source.country, ctx.source.geo?.origin);
  const features = ctx.source.context!.features;
  const guessed = guessedRoofs(
    whole.roofs,
    features,
    { x: 0, y: 0 },
    Infinity,
    new MeshBasicMaterial(),
    region,
    1,
  );
  // TASK-543/546: a flat roof's kit and low-roof props stand within `accessoryRadiusM` of the
  // build's focus, and a tile's focus is its middle: the whole build's buildings take theirs round
  // the middle of the tile that owns each, as the 3D view builds them near the camera.
  const kept = withoutStructureOutlines(guessed.kept, features);
  const counts: Record<string, number> = {};
  for (let j = 0; j < ctx.rows; j++)
    for (let i = 0; i < ctx.cols; i++) {
      const focus = tileFocus(ctx.origin, i, j);
      const own = kept.filter((f) => ownsFeature(focus, f));
      if (!own.length) continue;
      const built = withoutCanvas(() =>
        rooftopProps(own, () => 0, focus.centre, Infinity, false, {
          region,
          sun: 1,
          roofs: guessed.roofInfo,
        }),
      );
      for (const m of built.group.children as InstancedMesh[])
        if (m.count)
          counts[propSetOf(m.geometry)!] = (counts[propSetOf(m.geometry)!] ?? 0) + m.count;
      built.dispose();
    }
  // The props' shapes, from one build of them all.
  const props = withoutCanvas(() =>
    rooftopProps(kept, () => 0, { x: 0, y: 0 }, Infinity, false, { region, sun: 1 }),
  );
  return { ctx, tiles, guessed, props, counts, region };
}

describe('tiled region, phase D: roofs', () => {
  it(
    'TASK-D-roofs-1 the tiles carry the guessed roofs and props the whole build has, each once',
    () => {
      const { tiles, guessed, counts, region } = built();
      expect(region).toBe('tile');
      const count = tiles.reduce((s, t) => s + t.guessed.count, 0);
      expect(guessed.count).toBeGreaterThan(500);
      expect(count).toBe(guessed.count);
      const triangles = (g: BufferGeometry | undefined) =>
        g ? g.getAttribute('position').count / 3 : 0;
      const tileTriangles = tiles.reduce((s, t) => s + triangles(t.roofMesh?.geometry), 0);
      const wholeMesh = guessed.group.children[0] as { geometry: BufferGeometry } | undefined;
      // The accessories within 800 m of each tile's middle are all of them; within 800 m of the
      // whole build's one centre, most.
      expect(tileTriangles).toBeGreaterThanOrEqual(triangles(wholeMesh?.geometry));
      const tileProps: Record<string, number> = {};
      for (const t of tiles)
        for (const [set, n] of Object.entries(
          (t.content.extra as { props: Record<string, number> }).props,
        ))
          if (n) tileProps[set] = (tileProps[set] ?? 0) + n;
      expect(tileProps).toEqual(counts);
      expect(tileProps.blocks).toBeGreaterThan(1000);
    },
    limit(240_000),
  );

  it('TASK-D-roofs-2 a tile reads back its roofs and props, placed from its corner', () => {
    const { ctx, tiles } = built();
    const tile = [...tiles].sort((a, b) => b.guessed.count - a.guessed.count)[0]!;
    const origin = { x: ctx.origin.x + tile.i * TILE_M, z: ctx.origin.y + tile.j * TILE_M };
    const content = roofs.tile(ctx, tile.i, tile.j)!;
    const encoded = encodeLayerTile('roofs', `${tile.i}_${tile.j}`, origin, content)!;
    const decoded = decodeLayerTile(encoded.bytes);
    const mesh = decoded.meshes.roofs!;
    // `uv`: the Model city's wall style (facade-style.ts, TASK-543), which the building shader reads.
    expect(Object.keys(mesh.attributes).sort()).toEqual([
      'color',
      'facade',
      'normal',
      'position',
      'smoothNormal',
      'uv',
      'windowInfo',
      'windowSeed',
    ]);
    // Positions from the tile's corner: the roofs stand within its focus.
    const p = mesh.attributes.position!.array;
    for (let i = 0; i < p.length; i += 3) {
      expect(p[i]).toBeGreaterThan(-300);
      expect(p[i]).toBeLessThan(TILE_M + 300);
      expect(p[i + 1]).toBeGreaterThan(0);
    }
    const blocks = decoded.instances.blocks!;
    expect(blocks.matrix!.itemSize).toBe(12);
    const m = blocks.matrix!.array;
    for (let i = 0; i < m.length; i += 12) {
      expect(m[i + 9]).toBeGreaterThan(-300);
      expect(m[i + 9]).toBeLessThan(TILE_M + 300);
    }
    expect(blocks.colour!.array.length).toBe((m.length / 12) * 3);
  });

  it('TASK-D-roofs-3 the view makes the props of the app shapes', () => {
    const { props } = built();
    for (const mesh of props.group.children as InstancedMesh[]) {
      const set = propSetOf(mesh.geometry)!;
      const ours = propGeometry(set);
      expect([...ours.getAttribute('position').array]).toEqual([
        ...mesh.geometry.getAttribute('position').array,
      ]);
      expect([...ours.index!.array]).toEqual([...mesh.geometry.index!.array]);
    }
    expect(PROP_SETS).toContain('blocks');
  });
});
