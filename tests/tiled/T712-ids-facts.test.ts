import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { blockFacts, buildTile3d } from '../../bench/tiles-build-3d';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { paintedCity } from '../../src/render/road-paint';
import { cityHeights } from '../../src/render3d/heights';
import { checkFacts, checkFootprints, type FactsFile } from '../../src/tiled/facts';
import {
  decodeTile3d,
  encodeTile3d,
  refAt,
  TILE3D_KIND,
  type MeshKind,
} from '../../src/tiled/geometry3d';
import { BLOCK_ZOOM, globalGrid, localFrame, sizeAt, tileAt } from '../../src/tiled/grid';
import { limit } from '../timeouts';

// TASK-712: the near 3D build writes which building drew which triangles (the tile's ref table,
// geometry3d.ts) and, for each z16 tile of the block, the facts and footprints of the buildings it
// owns (bench/tiles-build-3d.ts `blockFacts`). Lübeck's old town on the global grid (as the A2
// units are built), the blocks round its middle.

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
  const city = result.compiled,
    source = imported.city;
  const heights = cityHeights(paintedCity(city), source);
  const grid = globalGrid(source.geo!);
  const sizeM = sizeAt(grid, BLOCK_ZOOM);
  // The Marienkirche's block and its neighbours east and south.
  const middle = tileAt(grid, BLOCK_ZOOM, 0, 0);
  const facts = { grid, frame: JSON.stringify(localFrame(source.geo!).id) };
  const blocks = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].map(([di, dj]) => {
    const i = middle.x + di!,
      j = middle.y + dj!;
    const built = buildTile3d(city, source, heights, grid.origin, i, j, sizeM);
    const corner = { x: grid.origin.x + i * sizeM, z: grid.origin.y + j * sizeM };
    const encoded = encodeTile3d(TILE3D_KIND, [i, j], corner, built.meshes, built.piers, built.ids);
    const files = blockFacts(source, facts, grid.origin, i, j, sizeM);
    return { i, j, built, tile: decodeTile3d(encoded.bytes), files };
  });
  return { source, grid, blocks };
}

const text = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as unknown;

test(
  'the facts files check, a z16 tile of the block each, and hold every ref the table names',
  () => {
    const { blocks } = place();
    let refs = 0,
      objects = 0;
    for (const { i, j, tile, files } of blocks) {
      const facts = new Map<string, FactsFile>();
      for (const [name, bytes] of Object.entries(files)) {
        const [kind, x, y] = name.split('-');
        // A z16 tile of this block.
        expect([Number(x) >> 1, Number(y) >> 1]).toEqual([i, j]);
        if (kind !== 'facts') continue;
        const checked = checkFacts(text(bytes));
        if (!checked.ok) throw new Error(checked.issues.join('; '));
        expect(checked.file.tile).toMatchObject({ z: 16, x: Number(x), y: Number(y) });
        facts.set(`${x}-${y}`, checked.file);
        const prints = checkFootprints(text(files[`footprints-${x}-${y}`]!), checked.file);
        if (!prints.ok) throw new Error(prints.issues.join('; '));
      }
      const known = new Set([...facts.values()].flatMap((f) => f.objects.map((o) => o.ref)));
      objects += known.size;
      // Every ref the table names is a building or part of one of the block's facts files.
      for (const ref of tile.ids?.refs ?? []) expect(known.has(ref), ref).toBe(true);
      refs += tile.ids?.refs.length ?? 0;
    }
    expect(refs).toBeGreaterThan(300);
    // The facts also hold what the layer draws elsewhere (round outlines drawn as structures).
    expect(objects).toBeGreaterThanOrEqual(refs);
  },
  limit(240_000),
);

test('a ref drew triangles inside its own box, and most building triangles have a ref', () => {
  const { blocks } = place();
  for (const { built, tile, files } of blocks) {
    const boxes = new Map<string, [number, number, number, number]>();
    for (const [name, bytes] of Object.entries(files))
      if (name.startsWith('facts-'))
        for (const o of (text(bytes) as FactsFile).objects) boxes.set(o.ref, o.box);
    for (const mesh of ['detailedBuildings', 'buildings'] as MeshKind[]) {
      const geometry = built.meshes[mesh as 'buildings'];
      const position = geometry.getAttribute('position');
      const index = geometry.index?.array;
      const triangles = (index ? index.length : position.count) / 3;
      expect(tile.meta.meshes[mesh]?.triangles ?? 0).toBe(triangles);
      let named = 0;
      for (let t = 0; t < triangles; t++) {
        const ref = refAt(tile.ids, mesh, t);
        if (!ref) continue;
        named++;
        const box = boxes.get(ref)!;
        for (let k = 0; k < 3; k++) {
          const v = index ? index[3 * t + k]! : 3 * t + k;
          // Within the box of its rings (a plinth or a roof's eaves a little past them).
          expect(position.getX(v)).toBeGreaterThan(box[0] - 2);
          expect(position.getX(v)).toBeLessThan(box[2] + 2);
          expect(position.getZ(v)).toBeGreaterThan(box[1] - 2);
          expect(position.getZ(v)).toBeLessThan(box[3] + 2);
        }
      }
      // The rest are walls, shafts and such without a ref of a building.
      if (triangles) expect(named / triangles).toBeGreaterThan(0.95);
    }
  }
});

test('the table adds little to a tile, and none of its meshes change', () => {
  const { blocks, grid } = place();
  const sizeM = sizeAt(grid, BLOCK_ZOOM);
  for (const { i, j, built } of blocks.slice(0, 2)) {
    const corner = { x: grid.origin.x + i * sizeM, z: grid.origin.y + j * sizeM };
    const plain = encodeTile3d(TILE3D_KIND, [i, j], corner, built.meshes, built.piers);
    const withIds = encodeTile3d(TILE3D_KIND, [i, j], corner, built.meshes, built.piers, built.ids);
    const gz = (b: Uint8Array) => gzipSync(b, { level: 9 }).length;
    expect(gz(withIds.bytes) / gz(plain.bytes)).toBeLessThan(1.05);
    const { ids, ...meta } = withIds.meta;
    expect(ids).toBeDefined();
    expect(meta).toEqual(plain.meta);
    expect(decodeTile3d(withIds.bytes).meshes).toEqual(decodeTile3d(plain.bytes).meshes);
  }
});
