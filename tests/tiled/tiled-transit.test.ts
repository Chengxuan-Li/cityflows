import { readFileSync } from 'node:fs';
import { Group, InstancedMesh, LineSegments, Mesh, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { grid3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { TILE_M } from '../../src/render/focus';
import { paintedCity } from '../../src/render/road-paint';
import { mapPalettes } from '../../src/render/style';
import { cityHeights } from '../../src/render3d/heights';
import { decodeLayerTile, encodeLayerTile } from '../../src/tiled/layers/format';
import { builders } from '../../src/tiled/layers/transit/build';
import type { TransitExtra } from '../../src/tiled/layers/transit/parts';
import { Materials, partObjects } from '../../src/tiled/layers/transit/parts-view';
import { transitOf } from '../../src/tiled/layers/transit/prepare';
import type { LayerBuildContext, LayerTile } from '../../src/tiled/layers/types';
import { limit } from '../timeouts';

// Tiled region, phase D (transit): Lübeck's old town (the fixture, with the main station and the
// lines into it) built into the transit layers' tiles, their files read back and made again.

const place = (() => {
  let cached: ReturnType<typeof load> | undefined;
  return () => (cached ??= load());
})();

function load() {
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
  const ctx: LayerBuildContext = {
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
  const tiles: Record<string, LayerTile[]> = {};
  for (const builder of builders) {
    void builder.prepare?.(ctx);
    const near = builder.grid === 'near';
    const per = near ? 1 : 4;
    tiles[builder.name] = [];
    for (let j = 0; j < Math.ceil(rows / per); j++)
      for (let i = 0; i < Math.ceil(cols / per); i++) {
        const content = builder.tile(ctx, i, j);
        const m = near ? TILE_M : 2000;
        const key = near ? `${i}_${j}` : `${i}-${j}`;
        const encoded =
          content &&
          encodeLayerTile(builder.name, key, { x: origin.x + i * m, z: origin.y + j * m }, content);
        if (encoded) tiles[builder.name]!.push(decodeLayerTile(encoded.bytes));
      }
  }
  return { ctx, transit: transitOf(ctx), tiles };
}

const extraOf = (t: LayerTile) => (t.extra ?? {}) as TransitExtra;
const triangles = (tiles: LayerTile[], name: string) =>
  tiles.flatMap((t) => extraOf(t).parts?.filter((p) => p.name === name) ?? []).length;

describe('tiled region, phase D: transit layers', () => {
  it(
    'TASK-D-transit every rail paint triangle and catenary mast lands in exactly one tile',
    () => {
      const { transit, tiles } = place();
      const paint = transit.rail.paint.geometry.getAttribute('position').count / 3;
      expect(paint).toBeGreaterThan(1000);
      let tiled = 0;
      for (const t of tiles.rail!)
        for (const p of extraOf(t).parts ?? [])
          if (p.name === transit.rail.paint.name && p.material.hook === 'paint-fade')
            tiled += t.meshes[p.key]!.index.length / 3;
      expect(tiled).toBe(paint);
      expect(triangles(tiles.rail!, transit.rail.paint.name)).toBeGreaterThan(0);
      const masts = transit.catenary.group.getObjectByName('catenary-masts') as InstancedMesh;
      let tiledMasts = 0;
      for (const t of tiles['rail-near']!)
        for (const p of extraOf(t).parts ?? [])
          if (p.name === 'catenary-masts') tiledMasts += t.instances[p.key]!.m!.array.length / 12;
      expect(tiledMasts).toBe(masts.count);
    },
    limit(120_000),
  );

  it(
    'TASK-D-transit the stations, track detail and crossings are cut by tile and made again',
    () => {
      const { transit, tiles } = place();
      const near = tiles['rail-near']!;
      const platforms = near.flatMap((t) => extraOf(t).stations?.furniture.platforms ?? []);
      expect(platforms.length).toBeGreaterThan(0);
      expect(platforms.length).toBeLessThanOrEqual(transit.stations!.platforms.length);
      const boards = near.flatMap((t) => Object.values(extraOf(t).stations?.boards ?? {}));
      for (const b of boards) expect(b.rows.length).toBe(3);
      const chunks = near.flatMap((t) => extraOf(t).chunks ?? []);
      const detail = transit.trackDetail as unknown as { chunks: unknown[] };
      expect(chunks.length).toBe(detail.chunks.length);
      expect(chunks.reduce((n, c) => n + c.sleepers, 0)).toBeGreaterThan(1000);
      // A tile's parts made again: groups by role, meshes at the tile's corner.
      const materials = new Materials();
      const scene = new Scene();
      let meshes = 0,
        lines = 0,
        instanced = 0;
      for (const t of [...near, ...tiles.rail!])
        for (const root of partObjects(t, extraOf(t).parts ?? [], materials)) {
          expect(root).toBeInstanceOf(Group);
          expect(root.userData.styleRole).toBeTruthy();
          scene.add(root);
          for (const o of root.children) {
            expect(o.position.x).toBe(t.origin.x);
            if (o instanceof InstancedMesh) instanced++;
            else if (o instanceof LineSegments) lines++;
            else if (o instanceof Mesh) meshes++;
          }
        }
      expect(meshes).toBeGreaterThan(0);
      expect(lines).toBeGreaterThan(0);
      expect(instanced).toBeGreaterThan(0);
      materials.dispose();
    },
    limit(120_000),
  );
});
