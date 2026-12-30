import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { openArchive } from '../../src/tiled/pmtiles';
import { decodeCurrent } from './codec.js';
// TASK-730: meshoptimizer's index codec may rotate a triangle's corners, which changes the
// provoking vertex of a `flat` varying (the buildings' windowSeed). How many triangles of a tile's
// building meshes have corners of different windowSeed? Usage: flat.ts <3d.pmtiles> <x> <y>
const [file, x, y] = process.argv.slice(2);
const bytes = new Uint8Array(readFileSync(file!));
const a = await openArchive(
  async (o, l) => bytes.subarray(o, o + l),
  async (b) => new Uint8Array(gunzipSync(b)),
);
const d = decodeCurrent(new Uint8Array(gunzipSync((await a.tile(15, Number(x), Number(y)))!)));
for (const [name, mesh] of Object.entries(d.meshes) as [
  string,
  Record<string, ArrayLike<number>>,
][]) {
  const seed = mesh.windowSeed;
  if (!seed) continue;
  const index = mesh.index!;
  let mixed = 0;
  for (let t = 0; t < index.length; t += 3) {
    const s0 = seed[index[t]!],
      s1 = seed[index[t + 1]!],
      s2 = seed[index[t + 2]!];
    if (s0 !== s1 || s1 !== s2) mixed++;
  }
  console.info(
    `${name}: ${mixed} of ${index.length / 3} triangles with corners of different windowSeed`,
  );
}
