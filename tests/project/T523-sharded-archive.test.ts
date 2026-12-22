import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readArchive } from '../../bench/bundled-cities';
import { boundsOf } from '../../src/render/camera';
import { openProject } from '../../src/project/open';
import { shardProject } from '../../src/project/shards';
import { manifestSchema } from '../../src/project/manifest';
import type { Project } from '../../src/project/types';

// TASK-523: a place too large for one archive file is stored as a core (the network, demand and
// scenarios) and 2 km tiles of context (docs/superpowers/plans/2026-12-11-luebeck-region-lod.md,
// Task 2). Opening it gives the same city as the unsharded archive; other places are untouched.

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function opened(text: string) {
  const result = await openProject(text);
  if (!result.ok) throw new Error(`${result.file}: ${result.error}`);
  return result.project;
}

describe('a sharded place', () => {
  it('round-trips a sharded place to an equal city', async () => {
    const project: Project = await opened(
      readFileSync('fixtures/projects/luebeck.cityflows.json', 'utf8'),
    );
    const features = project.city.context!.features.length;
    const { core, tiles } = await shardProject(
      project,
      { savedAt: '2026-12-11T00:00:00.000Z' },
      500,
    );
    const manifest = manifestSchema.parse(JSON.parse(core).manifest);
    expect(manifest.shards!.tiles.length).toBeGreaterThan(4);
    expect(
      manifest.shards!.tiles.reduce((sum, t) => sum + t.features, manifest.shards!.base!.features),
    ).toBe(features);
    expect(JSON.parse(core).city.context.features).toEqual([]);
    const reopened = await openProject(core, { tile: async (file) => tiles[file]! });
    if (!reopened.ok) throw new Error(reopened.error);
    expect(hash(reopened.project.city)).toBe(hash(project.city));
    expect(reopened.project).toEqual(project);
    // Traffic cells, phase 4: opened with the base member alone, then the tiles put in place, the
    // same city; before the tiles, the features the compile reads and every car park's shape.
    let tilesLater: (() => Promise<void>) | undefined;
    const read: string[] = [];
    const based = await openProject(core, {
      tile: async (file) => {
        read.push(file);
        return tiles[file]!;
      },
      later: (join) => (tilesLater = join),
    });
    if (!based.ok) throw new Error(based.error);
    expect(read).toEqual(['tiles/base.json']);
    const early = based.project.city;
    expect(early.context!.features.length).toBe(manifest.shards!.base!.features);
    expect(early.context!.features.every((f) => f.kind === 'line' && f.class === 'waterway')).toBe(
      true,
    );
    for (const [id, facility] of Object.entries(early.parking ?? {})) {
      expect(facility.shape).toEqual(project.city.parking![id]!.shape);
      if (facility.kind !== 'roadside')
        expect(facility.exclusions).toEqual(project.city.parking![id]!.exclusions);
    }
    await tilesLater!();
    expect(read.length).toBe(Object.keys(tiles).length);
    expect(hash(early)).toBe(hash(project.city));
    expect(based.project).toEqual(project);
    // A tile whose bytes changed is refused, and a core without a tile loader.
    const [first] = Object.keys(tiles);
    const bad = await openProject(core, {
      tile: async (file) =>
        file === first ? tiles[file]!.replace('"features":[', '"features":[ ') : tiles[file]!,
    });
    expect(bad).toMatchObject({ ok: false, file: first, error: 'SHA-256 hash mismatch' });
    expect(await openProject(core)).toMatchObject({ ok: false, error: 'Missing tile loader' });
  });

  it('round-trips a place whose records are in parts (a joined region)', async () => {
    const project: Project = await opened(
      readFileSync('fixtures/projects/luebeck.cityflows.json', 'utf8'),
    );
    const { core, tiles } = await shardProject(
      project,
      { savedAt: '2026-12-11T00:00:00.000Z' },
      500,
      200,
    );
    const { parts } = manifestSchema.parse(JSON.parse(core).manifest).shards!;
    expect(parts!.filter((p) => p.key === 'roads').length).toBeGreaterThan(1);
    expect(JSON.parse(core).city.roads).toEqual({});
    const reopened = await openProject(core, { tile: async (file) => tiles[file]! });
    if (!reopened.ok) throw new Error(reopened.error);
    expect(hash(reopened.project.city)).toBe(hash(project.city));
    const bad = await openProject(core, {
      tile: async (file) =>
        file === parts![0]!.file ? tiles[file]!.replace('{', '{ ') : tiles[file]!,
    });
    expect(bad).toMatchObject({ ok: false, file: parts![0]!.file, error: 'SHA-256 hash mismatch' });
  });

  it.for(['luebeck', 'freiburg', 'munich', 'london-city-airport'])(
    'opens %s exactly as before',
    async (id) => {
      const text = readFileSync(`fixtures/projects/${id}.cityflows.json`, 'utf8');
      expect(JSON.parse(text).manifest.shards).toBeUndefined();
      const plain = await opened(text);
      const archive = await readArchive(id);
      expect(archive.core).toBe(text);
      const withLoader = await openProject(archive.core, { tile: archive.tile });
      if (!withLoader.ok) throw new Error(withLoader.error);
      expect(hash(withLoader.project.city)).toBe(hash(plain.city));
    },
  );

  it.skipIf(!existsSync('fixtures/projects/luebeck-region/core.cityflows.json.gz'))(
    'no shard over 95 MB and tiles cover the square without overlap',
    async () => {
      const dir = 'fixtures/projects/luebeck-region';
      const core = readFileSync(`${dir}/core.cityflows.json.gz`);
      expect(core.length).toBeLessThan(95e6);
      const manifest = manifestSchema.parse(JSON.parse(gunzipSync(core).toString('utf8')).manifest);
      const { tileM, tiles } = manifest.shards!;
      const square = boundsOf(
        tiles.flatMap(({ bounds: [minX, minY, maxX, maxY] }) => [
          { x: minX, y: minY },
          { x: maxX, y: maxY },
        ]),
      );
      // Cells of one grid: each tileM wide, none twice.
      expect(new Set(tiles.map((t) => t.id)).size).toBe(tiles.length);
      let area = 0;
      for (const tile of tiles) {
        const [minX, minY, maxX, maxY] = tile.bounds;
        expect(maxX - minX).toBeCloseTo(tileM, 6);
        expect(maxY - minY).toBeCloseTo(tileM, 6);
        area += (maxX - minX) * (maxY - minY);
        expect(readFileSync(`${dir}/${tile.file}.gz`).length).toBeLessThan(95e6);
      }
      // The cells cover the square (22 km) without overlap.
      expect(square.maxX - square.minX).toBeGreaterThanOrEqual(22000 - 1);
      expect(square.maxY - square.minY).toBeGreaterThanOrEqual(22000 - 1);
      expect(area).toBeCloseTo((square.maxX - square.minX) * (square.maxY - square.minY), -3);
      expect(tiles).toHaveLength(Math.ceil(22000 / tileM) ** 2);
    },
  );
});
