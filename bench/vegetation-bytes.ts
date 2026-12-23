import { readFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeLayerTile } from '../src/tiled/layers/format';
import { TREE_SOURCES } from '../src/tiled/layers/vegetation/look';
import { openArchive } from '../src/tiled/pmtiles';

// Tiled region: what a pack's vegetation archive spends its bytes on. For each archive given (a
// pack's `vegetation.pmtiles` or `vegetation-lite.pmtiles`): its tiles' stored bytes, each set's
// share (each array gzipped on its own, so the shares are estimates), and the trees by source.
// Usage: node --experimental-transform-types --import ./bench/register.ts \
//   bench/vegetation-bytes.ts <archive.pmtiles> [...]

const gz = (a: ArrayBufferView) =>
  gzipSync(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).length;

for (const file of process.argv.slice(2)) {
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
  for (const key of Object.keys(meta.tiles)) {
    const [x, y] = key.split(/[_-]/).map(Number) as [number, number];
    const data = (await archive.tile(meta.zoom, x, y))!;
    stored += data.length;
    const unzipped = new Uint8Array(gunzipSync(data));
    raw += unzipped.length;
    const tile = decodeLayerTile(unzipped);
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
  const mb = (n: number) => (n / 1e6).toFixed(2);
  console.info(
    `${file}: ${Object.keys(meta.tiles).length} tiles, ${mb(stored)} MB stored, ${mb(raw)} MB raw, extra ${mb(extra)} MB`,
  );
  for (const [name, s] of Object.entries(sets).sort((a, b) => b[1].gz - a[1].gz))
    console.info(
      `  ${name.padEnd(16)} ${String(s.count).padStart(9)}  ${mb(s.gz).padStart(7)} MB  ${(s.gz / Math.max(1, s.count)).toFixed(2)} B each`,
    );
  console.info(
    `  sources: ${Object.entries(sources)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
  );
}
