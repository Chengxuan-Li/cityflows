import { readFileSync } from 'node:fs';
import { InstancedMesh, PerspectiveCamera, Scene, Vector3, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { focusAround, focusSource, TILE_M, tileFocus } from '../../src/render/focus';
import { treeContext } from '../../src/render/street';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { groundCover } from '../../src/render3d/ground-cover';
import { treeDetailM } from '../../src/render3d/vegetation';
import { hedgeStepOf, placeTreesSteps, vegetationClearance } from '../../src/render/vegetation';
import { finish } from '../../src/render3d/steps';
import type { CityGeometry } from '../../src/render/types';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import type { LayerBuildContext, LayerTile, LayerViewContext } from '../../src/tiled/layers/types';
import {
  builders,
  lastCounts,
  lastGroves,
  lastTrees,
} from '../../src/tiled/layers/vegetation/build';
import { SEASON, ZONE } from '../../src/tiled/layers/vegetation/look';
import { COVER_M } from '../../src/tiled/layers/vegetation/tufts';
import { unpackTrees } from '../../src/tiled/layers/vegetation/pack';
import { tileTrees, views } from '../../src/tiled/layers/vegetation/view';
import type { Tree } from '../../src/render/vegetation';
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
  ground: { at: () => 0, version: 0 },
});

const meshes = (roots: Object3D[]) => {
  const out: InstancedMesh[] = [];
  for (const r of roots) r.traverse((o) => o instanceof InstancedMesh && out.push(o));
  return out;
};

/** TASK-706: the trees `placeTreesSteps` places round tile (i, j) of `source`, as the vegetation
 * layer's builder asks for them (build.ts `placedTrees`): the tile's focus, each feature's index in
 * the place's list, the place's hedge spacing, and the tile's square with 100 m round it. */
function placedRound(source: CityGeometry, i: number, j: number) {
  const ctx = context();
  const { own, ...focus } = tileFocus(ctx.origin, i, j, TILE_M) as ReturnType<typeof tileFocus> & {
    own: { minX: number; minY: number; maxX: number; maxY: number };
  };
  const index = new Map((source.context?.features ?? []).map((f, k) => [f, k]));
  const list = treeContext(focusSource(source, focus));
  const wide = focusSource(source, focusAround(focus.centre)).context?.features ?? [];
  const within = {
    minX: own.minX - 100,
    minY: own.minY - 100,
    maxX: own.maxX + 100,
    maxY: own.maxY + 100,
  };
  const placed = finish(
    placeTreesSteps(ctx.painted, list, focus, {
      index: (list.context?.features ?? []).map((f) => index.get(f) ?? -1),
      hedgeStep: hedgeStepOf(
        treeContext({ ...source, context: { features: wide } }).context!.features,
      ),
      within,
    }),
  );
  return { own, trees: placed.trees };
}

describe('tiled region, phase D: vegetation', () => {
  it(
    'TASK-706 vegetation: two tiles place the same trees along their shared edge, seeded by ref or by ring',
    () => {
      const ctx = context();
      const { i, j } = middle();
      const stripped: CityGeometry = {
        ...ctx.source,
        context: {
          ...ctx.source.context!,
          features: ctx.source.context!.features.map((f) => ({ ...f, ref: undefined })),
        },
      };
      expect(ctx.source.context!.features.filter((f) => f.ref).length).toBeGreaterThan(1000);
      for (const source of [ctx.source, stripped]) {
        const a = placedRound(source, i, j),
          b = placedRound(source, i + 1, j);
        const edge = a.own.maxX;
        // Clear of either placement's own bounds (100 m past its square), by more than a tree's
        // reach on the others (8 m).
        const strip = (t: Tree) => Math.abs(t.pos.x - edge) < 80;
        const key = (t: Tree) =>
          [t.pos.x, t.pos.y, t.heightM, t.crownM, t.leafType, t.source].join(',');
        const left = a.trees.filter(strip).map(key).sort(),
          right = b.trees.filter(strip).map(key).sort();
        expect(left.length).toBeGreaterThan(20);
        expect(right).toEqual(left);
      }
    },
    limit(120_000),
  );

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
      view.frame!({ nowMs: 0, target, distance: 200, simTimeS: null });
      const branched = meshes([roots[0]!]).filter((m) => m.name.startsWith('branched-'));
      expect(branched.reduce((n, m) => n + m.count, 0)).toBeGreaterThan(0);
      for (const m of kits) expect(m.parent!.visible).toBe(true);
      view.frame!({ nowMs: 0, target, distance: treeDetailM + 100, simTimeS: null });
      for (const m of kits) expect(m.parent!.visible).toBe(false);
      // Its drop (the host disposes its geometries) lets its trees go from the frame.
      roots.forEach((r) => r.traverse((o) => (o as InstancedMesh).geometry?.dispose()));
      view.frame!({ nowMs: 0, target, distance: 200, simTimeS: null });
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
      // The groves' trees in the square, as the trees are.
      const p = a.instances.groves!.p!.array;
      for (let k = 0; k < p.length; k += 3) {
        expect(p[k]).toBeGreaterThanOrEqual(0);
        expect(p[k]).toBeLessThan(TILE_M);
        expect(p[k + 2]).toBeGreaterThanOrEqual(0);
        expect(p[k + 2]).toBeLessThan(TILE_M);
      }
      expect(Object.keys(a.instances).some((k) => k.startsWith('shrub-'))).toBe(true);
    },
    limit(120_000),
  );

  it(
    'vegetation-lite: the page places the trees the builder made; its records are the full layer trees',
    () => {
      const { i, j } = middle();
      const full = built('vegetation', i, j)!;
      const fullTrees = unpackTrees(full.instances.trees!, full.origin).trees;
      const lite = built('vegetation-lite', i, j)!;
      const made = lastTrees,
        madeGroves = lastGroves,
        covered = lastCounts.covered!,
        records = lastCounts.trees!;
      expect(lastCounts.forest).toBeGreaterThan(50);
      // The builder's trees, as the page places them from the tile: the forests' to the bit.
      const page = tileTrees(lite, 'trees', () => 0)!.trees;
      expect(page).toHaveLength(made.length);
      expect(page.slice(records)).toEqual(made.slice(records));
      // The groves from their cells, as the builder grew them (in another order).
      const order = (list: readonly Tree[]) =>
        [...list].sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);
      const groves = tileTrees(lite, 'groves', () => 0)!.trees;
      expect(madeGroves.length).toBeGreaterThan(20);
      expect(order(groves)).toEqual(order(madeGroves));
      expect(groves).toHaveLength(unpackTrees(full.instances.groves!, full.origin).trees.length);
      // The records within the compact steps of the builder's, in the decimetre its hashes read.
      page.slice(0, records).forEach((t, k) => {
        const b = made[k]!;
        expect(Math.abs(t.pos.x - b.pos.x)).toBeLessThan(0.02);
        expect(Math.abs(t.pos.y - b.pos.y)).toBeLessThan(0.02);
        expect(Math.round(t.pos.x * 10)).toBe(Math.round(b.pos.x * 10));
        expect(Math.abs(t.heightM / b.heightM - 1)).toBeLessThan(0.01);
        expect(Math.abs(t.crownM / b.crownM - 1)).toBeLessThan(0.013);
        expect([t.source, t.leafType]).toEqual([b.source, b.leafType]);
      });
      // The full layer's trees are the records and those the covers placed; the forests stand
      // in for these with about as many.
      expect(records + covered).toBe(fullTrees.length);
      expect(Math.abs(lastCounts.forest! - covered)).toBeLessThan(covered * 0.1 + 10);
      // The shrubs and beds as the full layer's, their heights in centimetres over the terrain's
      // (a flat place here).
      const placed = Object.keys(full.instances).filter((k) => full.instances[k]!.y);
      expect(placed.length).toBeGreaterThan(0);
      for (const name of placed) {
        const a = full.instances[name]!,
          b = lite.instances[name]!;
        expect([...b.q!.array]).toEqual([...a.q!.array]);
        a.y!.array.forEach((y, k) =>
          expect(Math.abs(b.g!.array[k]! / 100 - y)).toBeLessThan(0.0051),
        );
      }
      // Built twice, the same.
      const again = built('vegetation-lite', i, j)!;
      for (const set of Object.keys(lite.instances))
        for (const name of Object.keys(lite.instances[set]!))
          expect([...again.instances[set]![name]!.array]).toEqual([
            ...lite.instances[set]![name]!.array,
          ]);
      // Drawn: every tree once among the kit meshes.
      const view = views.find((v) => v.name === 'vegetation-lite')!.create(viewContext());
      const roots = view.objects(lite);
      const kits = meshes([roots[0]!]).filter((m) => m.name.startsWith('tree-'));
      expect(kits.reduce((n, m) => n + m.count, 0)).toBe(page.length);
      view.dispose!();
    },
    limit(120_000),
  );

  it(
    'TASK-D vegetation: the tufts round the target are the app tufts, made from the tile masks',
    () => {
      const ctx = context();
      const { i, j } = middle();
      const view = views.find((v) => v.name === 'ground-cover')!.create(viewContext());
      const roots: Object3D[] = [];
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const tile = built('ground-cover', i + di, j + dj);
          if (tile) roots.push(...view.objects(tile));
        }
      expect(roots.map((r) => r.userData.styleRole)).toContain('surroundings');
      const centre = new Vector3(
        ctx.origin.x + (i + 0.5) * TILE_M,
        0,
        ctx.origin.y + (j + 0.5) * TILE_M,
      );
      for (let k = 0; k < 400; k++)
        view.frame!({ nowMs: 0, target: centre, distance: 300, simTimeS: null });
      const mine = meshes(roots).filter((m) => m.name === 'tufts');
      const count = mine.reduce((n, m) => n + m.count, 0);
      // The scene's own, round the same target.
      const clearance = vegetationClearance(ctx.compiled, ctx.source, true);
      const clear = (q: { x: number; y: number }, r: number) => clearance(q, r, false);
      const app = groundCover(
        ctx.source.context!.features,
        () => 0,
        { x: centre.x, y: centre.z },
        COVER_M,
        ZONE,
        SEASON,
        clear,
      );
      const theirs = app.parts.tufts!;
      expect(count).toBeGreaterThan(1000);
      // Where green areas overlap, the app lays a tuft twice on the same spot; a mask holds it once.
      const at = new Set<string>();
      const key = (x: number, z: number) => `${Math.round(x * 20)},${Math.round(z * 20)}`;
      for (let k = 0; k < theirs.count; k++) {
        const m = theirs.instanceMatrix.array;
        at.add(key(m[k * 16 + 12]!, m[k * 16 + 14]!));
      }
      expect(Math.abs(count - at.size)).toBeLessThan(at.size * 0.01);
      let same = 0;
      for (const mesh of mine)
        for (let k = 0; k < mesh.count; k++) {
          const m = mesh.instanceMatrix.array;
          if (at.has(key(m[k * 16 + 12]!, m[k * 16 + 14]!))) same++;
        }
      expect(same / count).toBeGreaterThan(0.97);
      app.dispose();
      // Away from the target, none: the shrubs hide and the tufts are built where it is.
      for (let k = 0; k < 50; k++)
        view.frame!({
          nowMs: 0,
          target: centre.clone().add(new Vector3(5000, 0, 0)),
          distance: 300,
          simTimeS: null,
        });
      expect(meshes(roots).filter((m) => m.name === 'tufts')).toHaveLength(0);
      view.dispose!();
    },
    limit(120_000),
  );
});
