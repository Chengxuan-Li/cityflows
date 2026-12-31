import { closeSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { gunzip } from '../src/tiled/format';
import type { MeshSource, PlainMesh } from '../src/tiled/geometry3d';
import { layerBuilders } from '../src/tiled/layers/builders';
import { decodeLayerTile, encodeLayerTile } from '../src/tiled/layers/format';
import { openArchive, writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import { optionsOf, sha256 } from './tiles-pool';

// TASK-728: a pack's archive of a layer whose builder now stores its meshes by steps (its
// `stepM`: the far water, the terrain ground; src/tiled/geometry3d.ts `storedMesh`) stored again
// so, with no rebuild: each tile decoded and encoded as the builder now writes it, and checked
// against the tile it was: the same meshes and triangles, positions within half a step (on the
// world's grid), every other value the same. Written as <out>/<layer>.pmtiles with the archive's
// metadata and bounds as they were, each tile's `bytes` anew and its `raw` its size as decoded (as
// before: the budgets read it); a page before TASK-728 cannot read it. A pack's other archives
// stay as they are.
// Usage: node --experimental-transform-types --import ./bench/register.ts bench/tiles-restep.ts //   --archive <pack dir>/<layer>.pmtiles --out <dir>

/** A decoded mesh as an encoder takes it: positions back in the world (Float64, exactly). */
export function worldMesh(mesh: PlainMesh, origin: { x: number; z: number }): MeshSource {
  const p = mesh.attributes.position!.array;
  const world = new Float64Array(p.length);
  for (let k = 0; k < p.length; k += 3) {
    world[k] = p[k]! + origin.x;
    world[k + 1] = p[k + 1]!;
    world[k + 2] = p[k + 2]! + origin.z;
  }
  return {
    attributes: {
      ...mesh.attributes,
      position: { array: world, itemSize: 3, normalized: false },
    },
    index: { array: mesh.index },
  };
}

/** Throws unless `after` is `before` with its positions to the step `stepM`. */
function check(key: string, before: PlainMesh, after: PlainMesh, stepM: number) {
  if (before.index.length !== after.index.length) throw new Error(`${key}: triangles changed`);
  const at = (m: PlainMesh, name: string, v: number, k: number) =>
    m.attributes[name]!.array[v * m.attributes[name]!.itemSize + k]!;
  for (let t = 0; t < before.index.length; t++)
    for (const name of Object.keys(before.attributes)) {
      const size = before.attributes[name]!.itemSize;
      for (let k = 0; k < size; k++) {
        const a = at(before, name, before.index[t]!, k),
          b = at(after, name, after.index[t]!, k);
        const off = name === 'position' ? Math.abs(a - b) > stepM / 2 + 1e-3 : a !== b;
        if (off) throw new Error(`${key}: ${name} moved (${a} to ${b})`);
      }
    }
}

/** `file` (a pack's archive of a layer stored by steps) stored again so as `out`; its archive
 * entry's numbers (pack.json) and the bytes of its tiles before. */
export async function restepArchive(file: string, out: string) {
  const fd = openSync(file, 'r');
  const archive = await openArchive(async (offset, length) => {
    const bytes = new Uint8Array(length);
    return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
  }, gunzip);
  const meta = archive.metadata as {
    layer: string;
    zoom: number;
    tiles: Record<string, Record<string, unknown>>;
  };
  const stepM = layerBuilders.find((b) => b.name === meta.layer)?.stepM;
  if (stepM === undefined) throw new Error(`${file}: ${meta.layer} is not stored by steps`);
  const tiles: ArchiveTile[] = [];
  const entries: Record<string, Record<string, unknown>> = {};
  let before = 0;
  for (const [key, entry] of Object.entries(meta.tiles)) {
    const [x, y] = key.split('-').map(Number) as [number, number];
    const gz = (await archive.tile(meta.zoom, x, y))!;
    before += gz.length;
    const tile = decodeLayerTile(new Uint8Array(gunzipSync(gz)));
    const meshes = Object.fromEntries(
      Object.entries(tile.meshes).map(([name, m]) => [name, worldMesh(m, tile.origin)]),
    );
    const encoded = encodeLayerTile(
      tile.layer,
      tile.key,
      tile.origin,
      { meshes, instances: tile.instances, extra: tile.extra },
      stepM,
    )!;
    const again = decodeLayerTile(encoded.bytes);
    for (const [name, m] of Object.entries(tile.meshes))
      check(`${key} ${name}`, m, again.meshes[name]!, stepM);
    const data = new Uint8Array(gzipSync(encoded.bytes, { level: 9 }));
    tiles.push({ z: meta.zoom, x, y, data });
    entries[key] = { ...entry, bytes: data.length, raw: encoded.decoded };
  }
  closeSync(fd);
  const bytes = writeArchive(
    tiles,
    { ...meta, tiles: entries },
    (b) => new Uint8Array(gzipSync(b, { level: 9 })),
    archive.header.bounds,
  );
  writeFileSync(out, bytes);
  return {
    tiles: tiles.length,
    bytes: bytes.length,
    tileBytes: tiles.reduce((n, t) => n + t.data.length, 0),
    sha256: sha256(bytes),
    before,
  };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-restep.ts')) {
  const option = optionsOf(process.argv.slice(2));
  const file = option('archive'),
    out = option('out');
  if (!file || !out) throw new Error('--archive <pack dir>/<layer>.pmtiles --out <dir>');
  mkdirSync(out, { recursive: true });
  const r = await restepArchive(file, `${out}/${file.replaceAll('\\', '/').split('/').at(-1)}`);
  console.info(
    `${file}: ${r.tiles} tiles, ${(r.before / 1e6).toFixed(2)} MB -> ${(r.tileBytes / 1e6).toFixed(2)} MB (${((r.tileBytes / r.before) * 100).toFixed(1)}%)`,
  );
}
