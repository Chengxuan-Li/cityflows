import { closeSync, openSync, readdirSync, readSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';
import { openArchive } from '../../src/tiled/pmtiles';

// TASK-729/730: a release's tile volume by layer (from each archive's metadata: the tiles' stored
// and raw bytes), for the cost of re-encoding it. Usage: volume.ts <packs dir> [layer ...]
const [dir, ...layers] = process.argv.slice(2) as [string, ...string[]];
const totals: Record<string, { tiles: number; stored: number; raw: number }> = {};
for (const pack of readdirSync(dir)) {
  for (const layer of layers) {
    const file = join(dir, pack, `${layer}.pmtiles`);
    if (!existsSync(file)) continue;
    const fd = openSync(file, 'r');
    const archive = await openArchive(
      async (offset, length) => {
        const b = new Uint8Array(length);
        readSync(fd, b, 0, length, offset);
        return b;
      },
      async (b) => new Uint8Array(gunzipSync(b)),
    );
    closeSync(fd);
    const meta = archive.metadata as { tiles: Record<string, { bytes: number; raw: number }> };
    const t = (totals[layer] ??= { tiles: 0, stored: 0, raw: 0 });
    for (const tile of Object.values(meta.tiles)) {
      t.tiles++;
      t.stored += tile.bytes;
      t.raw += tile.raw;
    }
  }
}
let s = 0,
  r = 0;
for (const [layer, t] of Object.entries(totals)) {
  s += t.stored;
  r += t.raw;
  console.info(
    `${layer.padEnd(10)} ${String(t.tiles).padStart(6)} tiles ${(t.stored / 1e9).toFixed(2)} GB stored ${(t.raw / 1e9).toFixed(2)} GB raw`,
  );
}
console.info(`all        ${(s / 1e9).toFixed(2)} GB stored ${(r / 1e9).toFixed(2)} GB raw`);
