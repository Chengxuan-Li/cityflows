import { readFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeLayerTile } from '../src/tiled/layers/format';
import { TREE_SOURCES, treeLook } from '../src/tiled/layers/vegetation/look';
import { tileTrees } from '../src/tiled/layers/vegetation/view';
import { buildVegetation } from '../src/render3d/vegetation';
import { openArchive } from '../src/tiled/pmtiles';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Tiled region: what a pack's vegetation archive spends its bytes on. For each archive given (a
// pack's `vegetation.pmtiles` or `vegetation-lite.pmtiles`): its tiles' stored bytes, each set's
// share (each array gzipped on its own, so the shares are estimates), the trees by source, and
// the page's work a tile (as layers/vegetation/view.ts does it, on a flat ground): its trees from
// the tile (`tileTrees`: records unpacked, forests placed) and drawn (`buildVegetation`).
// Usage: node --experimental-transform-types --import ./bench/register.ts \
//   bench/vegetation-bytes.ts [--tile-m 784.32421875] <archive.pmtiles> [...]

const gz = (a: ArrayBufferView) =>
  gzipSync(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).length;

const args = process.argv.slice(2);
const at = args.indexOf('--tile-m');
// The A2 release's near blocks (z15 on its global grid).
const tileM = at >= 0 ? Number(args.splice(at, 2)[1]) : 784.32421875;
const look = treeLook('model');

for (const file of args) {
  const bytes = new Uint8Array(readFileSync(file));
  const archive = await openArchive(
    async (offset, length) => bytes.subarray(offset, offset + length),
    async (b) => new Uint8Array(gunzipSync(b)),
  );
  const meta = archive.metadata as { zoom: number; tiles: Record<string, unknown> };
  const sets: Record<string, { count: number; gz: number }> = {};
  const sources: Record<string, number> = {};
  let stored = 0,
    raw = 0,
    extra = 0;
  const times = { trees: [] as number[], build: [] as number[], placed: 0, firstMs: 0 };
  const decoded: ReturnType<typeof decodeLayerTile>[] = [];
  for (const key of Object.keys(meta.tiles)) {
    const [x, y] = key.split(/[_-]/).map(Number) as [number, number];
    const data = (await archive.tile(meta.zoom, x, y))!;
    stored += data.length;
    const unzipped = new Uint8Array(gunzipSync(data));
    raw += unzipped.length;
    const tile = decodeLayerTile(unzipped);
    tile.tileM = tileM;
    decoded.push(tile);
    if (tile.extra !== undefined) extra += gzipSync(JSON.stringify(tile.extra)).length;
    for (const [name, set] of Object.entries(tile.instances)) {
      const first = Object.values(set)[0]!;
      const s = (sets[name] ??= { count: 0, gz: 0 });
      s.count += first.array.length / first.itemSize;
      for (const a of Object.values(set)) s.gz += gz(a.array);
      const k = set.k?.array;
      if (k && (name === 'trees' || name === 'groves' || name === 'mapped'))
        for (const v of k) {
          const source = `${name}:${TREE_SOURCES[v >> 1] ?? v}`;
          sources[source] = (sources[source] ?? 0) + 1;
        }
    }
  }
  // The page's work: a first pass (which makes each cover's pattern once, forest.ts), then each
  // tile timed.
  const f0 = performance.now();
  for (const tile of decoded) tileTrees(tile, 'trees', () => 0);
  times.firstMs = performance.now() - f0;
  for (const tile of decoded) {
    const t0 = performance.now();
    const made = (['trees', 'groves'] as const).map((name) => tileTrees(tile, name, () => 0));
    const t1 = performance.now();
    for (const m of made) if (m) buildVegetation(m.trees, m.groundAt, look);
    const t2 = performance.now();
    times.trees.push(t1 - t0);
    times.build.push(t2 - t1);
    times.placed += made.reduce((sum, m) => sum + (m?.trees.length ?? 0), 0);
  }
  const mb = (n: number) => (n / 1e6).toFixed(2);
  console.info(
    `${file}: ${Object.keys(meta.tiles).length} tiles, ${mb(stored)} MB stored, ${mb(raw)} MB raw, extra ${mb(extra)} MB`,
  );
  for (const [name, s] of Object.entries(sets).sort((a, b) => b[1].gz - a[1].gz))
    console.info(
      `  ${name.padEnd(16)} ${String(s.count).padStart(9)}  ${mb(s.gz).padStart(7)} MB  ${(s.gz / Math.max(1, s.count)).toFixed(2)} B each`,
    );
  const stat = (list: number[]) => {
    const sorted = [...list].sort((a, b) => a - b);
    const mean = list.reduce((s, v) => s + v, 0) / list.length;
    return `mean ${mean.toFixed(2)} ms, p95 ${sorted[Math.floor(sorted.length * 0.95)]!.toFixed(2)}, max ${sorted.at(-1)!.toFixed(2)}`;
  };
  console.info(
    `  page a tile: trees from the tile ${stat(times.trees)}; buildVegetation ${stat(times.build)}; ${times.placed} trees; first pass over all tiles ${(times.firstMs / 1000).toFixed(2)} s`,
  );
  console.info(
    `  sources: ${Object.entries(sources)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
  );
}
