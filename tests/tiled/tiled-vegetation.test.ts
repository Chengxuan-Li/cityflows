import { readFileSync } from 'node:fs';
import { InstancedMesh, PerspectiveCamera, Scene, Vector3, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { treeDetailM } from '../../src/render3d/vegetation';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerTile, LayerViewContext } from '../../src/tiled/layers/types';
import { builders } from '../../src/tiled/layers/vegetation/build';
import { SEASON } from '../../src/tiled/layers/vegetation/look';
import { unpackTrees } from '../../src/tiled/layers/vegetation/pack';
import { views } from '../../src/tiled/layers/vegetation/view';
import { limit } from '../timeouts';

// Tiled region, phase D (docs/decisions/2026-12-20-tiled-region.md): the vegetation layers on
// Lübeck's old town fixture, a few tiles built as bench/tiles-build-layers.ts builds them, read
// back and drawn by their views.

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
  const { origin, cols, rows } = grid3d(compiled, source);
  return {
    place: 'luebeck-altstadt',
    compiled,
    source,
    painted,
    heights: cityHeights(painted, source),
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: 2000,
    palette: mapPalettes.light,
  };
}

/** Tile (i, j) of `layer` as the page reads it, or null. */
function built(layer: string, i: number, j: number): LayerTile | null {
  const ctx = context();
  const builder = builders.find((b) => b.name === layer)!;
  builder.prepare?.(ctx);
  const content = builder.tile(ctx, i, j);
  const origin = { x: ctx.origin.x + i * TILE_M, z: ctx.origin.y + j * TILE_M };
  const encoded = content && encodeLayerTile(layer, `${i}_${j}`, origin, content);
  return encoded ? decodeLayerTile(encoded.bytes) : null;
}

/** The tile in the middle of the fixture's grid. */
function middle() {
  const ctx = context();
  return { i: Math.floor(ctx.cols / 2), j: Math.floor(ctx.rows / 2) };
}

const viewContext = (): LayerViewContext => ({
  scene: new Scene(),
  renderer: undefined as never,
  camera: new PerspectiveCamera(),
  look: { style: 'model', palette: mapPalettes.light, sunDirection: new Vector3(0, 1, 0) },
  time: { value: 0 },
});

const meshes = (roots: Object3D[]) => {
  const out: InstancedMesh[] = [];
  for (const r of roots) r.traverse((o) => o instanceof InstancedMesh && out.push(o));
  return out;
};

describe('tiled region, phase D: vegetation', () => {
  it(
    'TASK-D vegetation: a tile keeps the trees in its square and draws them as the app does',
    () => {
      const { i, j } = middle();
      const tile = built('vegetation', i, j);
      expect(tile).not.toBeNull();
      const set = tile!.instances.trees!;
      const { trees } = unpackTrees(set, tile!.origin);
      expect(trees.length).toBeGreaterThan(50);
      for (const t of trees) {
        expect(t.pos.x).toBeGreaterThanOrEqual(tile!.origin.x);
        expect(t.pos.x).toBeLessThan(tile!.origin.x + TILE_M);
        expect(t.pos.y).toBeGreaterThanOrEqual(tile!.origin.z);
        expect(t.pos.y).toBeLessThan(tile!.origin.z + TILE_M);
      }
      expect(new Set(trees.map((t) => t.source)).has('street')).toBe(true);

      const view = views.find((v) => v.name === 'vegetation')!.create(viewContext());
      const roots = view.objects(tile!);
      expect(roots[0]!.userData.styleRole).toBe('tree');
      // Every tree once among the kit meshes, once among the far blobs.
      const kits = meshes([roots[0]!]).filter((m) => m.name.startsWith('tree-'));
      expect(kits.reduce((n, m) => n + m.count, 0)).toBe(trees.length);
      // In the app's default season the broadleaves are bare: no puffy twins, but branched trees
      // round the target up close.
      expect(SEASON).toBe('winter');
      const target = new Vector3(tile!.origin.x + 250, 0, tile!.origin.z + 250);
      view.frame!({ nowMs: 0, target, distance: 200 });
      const branched = meshes([roots[0]!]).filter((m) => m.name.startsWith('branched-'));
      expect(branched.reduce((n, m) => n + m.count, 0)).toBeGreaterThan(0);
      for (const m of kits) expect(m.parent!.visible).toBe(true);
      view.frame!({ nowMs: 0, target, distance: treeDetailM + 100 });
      for (const m of kits) expect(m.parent!.visible).toBe(false);
      // Its drop (the host disposes its geometries) lets its trees go from the frame.
      roots.forEach((r) => r.traverse((o) => (o as InstancedMesh).geometry?.dispose()));
      view.frame!({ nowMs: 0, target, distance: 200 });
      view.dispose!();
    },
    limit(120_000),
  );

  it(
    'TASK-D vegetation: the same tile built twice is the same; shrubs and groves stand in it',
    () => {
      const { i, j } = middle();
      const a = built('vegetation', i, j)!,
        b = built('vegetation', i, j)!;
      for (const set of Object.keys(a.instances))
        for (const name of Object.keys(a.instances[set]!))
          expect([...b.instances[set]![name]!.array]).toEqual([...a.instances[set]![name]!.array]);
      const inside = (p: ArrayLike<number>) => {
        for (let k = 0; k < p.length; k += 3) {
          expect(p[k]).toBeGreaterThanOrEqual(0);
          expect(p[k]).toBeLessThan(TILE_M);
          expect(p[k + 2]).toBeGreaterThanOrEqual(0);
          expect(p[k + 2]).toBeLessThan(TILE_M);
        }
      };
      for (const set of Object.values(a.instances)) inside(set.p!.array);
    },
    limit(120_000),
  );

  it(
    'TASK-D vegetation: ground cover near the target only, crops from the fields',
    () => {
      const { i, j } = middle();
      const tile = built('ground-cover', i, j);
      expect(tile).not.toBeNull();
      expect(Object.keys(tile!.instances)).toContain('tufts');
      const ctx = viewContext();
      const view = views.find((v) => v.name === 'ground-cover')!.create(ctx);
      const roots = view.objects(tile!);
      const roles = roots.map((r) => r.userData.styleRole);
      expect(roles).toContain('surroundings');
      const tufts = meshes(roots).find((m) => m.geometry.getAttribute('position').count > 0)!;
      expect(tufts.count).toBe(tile!.instances.tufts!.p!.array.length / 3);
      const centre = new Vector3(tile!.origin.x + 250, 0, tile!.origin.z + 250);
      view.frame!({ nowMs: 0, target: centre, distance: 300 });
      expect(roots[0]!.children[0]!.visible).toBe(true);
      view.frame!({
        nowMs: 0,
        target: centre.clone().add(new Vector3(3000, 0, 0)),
        distance: 300,
      });
      expect(roots[0]!.children[0]!.visible).toBe(false);
      view.dispose!();
    },
    limit(120_000),
  );
});
