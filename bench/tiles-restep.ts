import { closeSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeTiled, encodeTiled, gunzip, type TiledArray } from '../src/tiled/format';
import {
  FAR3D_KIND,
  FAR_STEP_M,
  NEAR_STEP_M,
  readMesh,
  storedMesh,
  TILE3D_KIND,
  unindexSteps,
  versionOf,
  type MeshoptIndex,
  type MeshSource,
  type PlainMesh,
  type StoredAttribute,
} from '../src/tiled/geometry3d';
import { layerBuilders } from '../src/tiled/layers/builders';
import { LAYER_KIND } from '../src/tiled/layers/format';
import { openArchive, writeArchive, type ArchiveTile } from '../src/tiled/pmtiles';
import { optionsOf, sha256 } from './tiles-pool';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// TASK-728, TASK-731: a pack's archive of a layer whose meshes are stored by steps (a layer
// builder's `stepM`; the near 3D tiles `NEAR_STEP_M`, the far ones `FAR_STEP_M`; src/tiled/
// geometry3d.ts `storedMesh`) stored again so, with no rebuild: each tile's meshes read (in either
// form) and stored by steps, everything else in the file as it was (the meta but the meshes'
// entries, the instances, the ref table, the palette and the colour index, the piers: the same
// bytes). Each tile is checked against the one it was (`checkTile`). Written as
// <out>/<layer>.pmtiles with the archive's metadata and bounds as they were, each tile's `bytes`
// anew and its `raw` its size as decoded (the budgets read it). A page before TASK-731 cannot read
// it (format 3). A pack's other archives stay as they are. TASK-736: the index as meshoptimizer's
// (bench/meshopt.ts; a layer's line parts, `extra.parts` of kind `lines`, as lines), format 4: a
// tile of 3 is stored again so.
// Usage: node --experimental-transform-types --import ./bench/register.ts bench/tiles-restep.ts
//   --archive <pack dir>/<layer>.pmtiles --out <dir>

/** The step a layer's meshes are stored by, or undefined for a layer stored otherwise. */
export function stepOf(layer: string): number | undefined {
  if (layer === '3d') return NEAR_STEP_M;
  if (layer === 'far') return FAR_STEP_M;
  return layerBuilders.find((b) => b.name === layer)?.stepM;
}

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

interface FileMeta {
  origin: { x: number; z: number };
  meshes: Record<
    string,
    {
      vertices: number;
      triangles: number;
      indexBytes: number;
      steps?: boolean;
      meshopt?: MeshoptIndex;
      attributes: StoredAttribute[];
    }
  >;
  extra?: { parts?: { key: string; kind: string }[] };
}
type File = ReturnType<typeof decodeTiled<FileMeta>>;

const prefixOf = (kind: string) =>
  kind === LAYER_KIND ? (m: string) => `m:${m}:` : (m: string) => `${m}:`;

/** The mesh whose stored arrays include `array`, or undefined (the ref table `<mesh>:ids` is the
 * tile's). */
function meshOf(file: File, array: string) {
  const prefix = prefixOf(file.kind);
  return Object.keys(file.meta.meshes).find(
    (m) => array.startsWith(prefix(m)) && array !== `${m}:ids`,
  );
}

/** The meshes of a tile's file, read (`readMesh`; the colour index as stored). */
function meshesOf(file: File) {
  const prefix = prefixOf(file.kind);
  return Object.fromEntries(
    Object.entries(file.meta.meshes).map(([name, m]) => [
      name,
      readMesh(file.arrays, prefix(name), m, file.meta.origin, `${file.kind} ${name}`),
    ]),
  );
}

/** A tile's file (after gunzip) with its meshes stored by steps of `stepM`, everything else as it
 * was, and its size as decoded. The arrays keep their order, a mesh's where its first was. */
export function restepTile(raw: Uint8Array, stepM: number) {
  const file = decodeTiled<FileMeta>(raw);
  if (![LAYER_KIND, TILE3D_KIND, FAR3D_KIND].includes(file.kind))
    throw new Error(`Not a mesh tile: ${file.kind}`);
  const prefix = prefixOf(file.kind);
  const meshes = meshesOf(file);
  const lines = new Set(
    file.meta.extra?.parts?.filter((p) => p.kind === 'lines').map((p) => p.key),
  );
  const entries: FileMeta['meshes'] = {};
  const arrays: Record<string, TiledArray> = {};
  let decodedExtra = 0;
  for (const [name, array] of Object.entries(file.arrays)) {
    const mesh = meshOf(file, name);
    if (mesh === undefined) arrays[name] = array;
    else if (!(mesh in entries)) {
      const m = file.meta.meshes[mesh]!;
      const stored = storedMesh(
        meshes[mesh]!,
        prefix(mesh),
        file.meta.origin,
        stepM,
        lines.has(mesh),
      );
      // The entry as the encoders write it (geometry3d.ts `encodeTile3d`).
      entries[mesh] = {
        vertices: m.vertices,
        triangles: m.triangles,
        indexBytes: m.indexBytes,
        steps: true,
        ...(stored.meshopt && { meshopt: stored.meshopt }),
        attributes: stored.attributes,
      };
      Object.assign(arrays, stored.arrays);
      decodedExtra += stored.extra;
    }
  }
  const meta = {
    ...file.meta,
    meshes: Object.fromEntries(Object.keys(file.meta.meshes).map((k) => [k, entries[k]!])),
  };
  const bytes = encodeTiled(file.kind, meta, arrays, versionOf(stepM, entries));
  return { bytes, decoded: bytes.length + decodedExtra };
}

const sameBytes = (p: TiledArray, q: TiledArray) => {
  if (p.constructor !== q.constructor || p.byteLength !== q.byteLength) return false;
  const a = new Uint8Array(p.buffer, p.byteOffset, p.byteLength),
    b = new Uint8Array(q.buffer, q.byteOffset, q.byteLength);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** The angle between two normals at `i`, degrees (two zero normals: 0). */
function angleAt(a: ArrayLike<number>, b: ArrayLike<number>, i: number) {
  const la = Math.hypot(a[i]!, a[i + 1]!, a[i + 2]!),
    lb = Math.hypot(b[i]!, b[i + 1]!, b[i + 2]!);
  if (!la || !lb) return la === lb ? 0 : 180;
  const c = (a[i]! * b[i]! + a[i + 1]! * b[i + 1]! + a[i + 2]! * b[i + 2]!) / (la * lb);
  return (Math.acos(Math.min(1, c)) * 180) / Math.PI;
}

/** The largest moves of a tile's check: of a position (metres), of a normal (degrees); TASK-736:
 * and the triangles whose corners a meshoptimizer index turned. */
export interface Moved {
  position: number;
  normal: number;
  turned: number;
}

/** TASK-736: what a triangle's corner alone gives the page or a pack step: the building shaders'
 * flat varyings (`windowSeed`, `facade`, and in a mesh with `windowInfo` its `uv`, context.ts and
 * style-pass.ts), and far-roofs.ts's first corner (`facade`, the colour, `windowInfo` z <= 0,
 * `uv` y < 0.5): the same at each corner of a turned triangle. */
function cornersAgree(mesh: ReturnType<typeof readMesh>, a: number, b: number) {
  const A = mesh.attributes;
  const same = (name: string, test?: (array: ArrayLike<number>, v: number) => unknown) => {
    const x = A[name];
    if (!x) return true;
    const s = x.itemSize;
    if (test) return test(x.array, a) === test(x.array, b);
    for (let k = 0; k < s; k++)
      if (!Object.is(x.array[a * s + k], x.array[b * s + k])) return false;
    return true;
  };
  if (!same('windowSeed') || !same('facade')) return false;
  if (!A.windowInfo) return true;
  return (
    same('uv') &&
    same('color') &&
    same('colourIndex') &&
    same('windowInfo', (w, v) => w[v * 3 + 2]! <= 0)
  );
}

/**
 * Throws unless `after` (a tile's file after `restepTile`) is `before` with each position on the
 * world's grid of `stepM` (exactly `round(world / stepM) * stepM`, from the tile's corner in Float32
 * as the page holds it: a vertex two tiles share stays one), so within half a step, `farCentre`
 * within half a step, each normal within a degree, and every other value, the index, the meta but
 * the meshes' entries and every array that is no mesh's the same.
 */
export function checkTile(before: Uint8Array, after: Uint8Array, stepM: number): Moved {
  const a = decodeTiled<FileMeta>(before),
    b = decodeTiled<FileMeta>(after);
  const id =
    (a.meta as { key?: string }).key ?? JSON.stringify((a.meta as { tile?: unknown }).tile);
  const what = `${a.kind} ${id}`;
  const strip = (m: FileMeta) => JSON.stringify({ ...m, meshes: Object.keys(m.meshes) });
  if (a.kind !== b.kind || strip(a.meta) !== strip(b.meta))
    throw new Error(`${what}: meta changed`);
  const ma = meshesOf(a),
    mb = meshesOf(b);
  const moved: Moved = { position: 0, normal: 0, turned: 0 };
  const corner = [a.meta.origin.x, 0, a.meta.origin.z];
  for (const [name, m] of Object.entries(a.meta.meshes)) {
    const x = ma[name]!,
      y = mb[name]!;
    const n = b.meta.meshes[name]!;
    if (n.vertices !== m.vertices || n.triangles !== m.triangles || n.indexBytes !== m.indexBytes)
      throw new Error(`${what} ${name}: the mesh changed`);
    if (n.meshopt === 'triangles') {
      // TASK-736: the same triangles in order, a triangle's corners maybe turned.
      const p = x.index,
        q = y.index;
      if (p.constructor !== q.constructor || p.length !== q.length || p.length % 3)
        throw new Error(`${what} ${name}: the index changed`);
      const index = x.attributes.colourIndex;
      const plain = index && {
        ...x,
        attributes: {
          ...x.attributes,
          colourIndex: { ...index, array: unindexSteps(index.array as Uint8Array, 65536) },
        },
      };
      for (let t = 0; t < p.length; t += 3) {
        if (p[t] === q[t] && p[t + 1] === q[t + 1] && p[t + 2] === q[t + 2]) continue;
        const turned =
          (p[t] === q[t + 1] && p[t + 1] === q[t + 2] && p[t + 2] === q[t]) ||
          (p[t] === q[t + 2] && p[t + 1] === q[t] && p[t + 2] === q[t + 1]);
        if (!turned) throw new Error(`${what} ${name}: triangle ${t / 3} changed`);
        const v = [p[t]!, p[t + 1]!, p[t + 2]!];
        if (!cornersAgree(plain ?? x, v[0]!, v[1]!) || !cornersAgree(plain ?? x, v[0]!, v[2]!))
          throw new Error(`${what} ${name}: triangle ${t / 3} turned, its corners differ`);
        moved.turned++;
      }
    } else if (!sameBytes(x.index, y.index)) throw new Error(`${what} ${name}: the index changed`);
    if (Object.keys(x.attributes).join() !== Object.keys(y.attributes).join())
      throw new Error(`${what} ${name}: the attributes changed`);
    for (const [attr, va] of Object.entries(x.attributes)) {
      const vb = y.attributes[attr]!;
      const p = va.array,
        q = vb.array;
      const where = `${what} ${name} ${attr}`;
      if (
        p.constructor !== q.constructor ||
        p.length !== q.length ||
        va.itemSize !== vb.itemSize ||
        va.normalized !== vb.normalized
      )
        throw new Error(`${where}: its kind changed`);
      if (attr === 'position')
        for (let i = 0; i < p.length; i++) {
          const c = corner[i % 3]!;
          const want = Math.fround(Math.round((p[i]! + c) / stepM) * stepM - c);
          if (q[i] !== want) throw new Error(`${where}: ${i} is ${q[i]}, not ${want}`);
          moved.position = Math.max(moved.position, Math.abs(q[i]! - p[i]!));
        }
      else if (attr === 'farCentre') {
        for (let i = 0; i < p.length; i++)
          if (Math.abs(q[i]! - p[i]!) > stepM / 2 + 1e-3)
            throw new Error(`${where}: ${i} from ${p[i]} to ${q[i]}`);
      } else if ((attr === 'normal' || attr === 'smoothNormal') && va.itemSize === 3)
        for (let i = 0; i < p.length; i += 3) {
          const g = angleAt(p, q, i);
          if (g > 1) throw new Error(`${where}: ${g.toFixed(2)} degrees at ${i / 3}`);
          moved.normal = Math.max(moved.normal, g);
        }
      else if (!sameBytes(p, q)) throw new Error(`${where}: changed`);
    }
  }
  if (moved.position > stepM / 2 + 1e-3) throw new Error(`${what}: moved ${moved.position} m`);
  const others = (f: File) => Object.keys(f.arrays).filter((k) => meshOf(f, k) === undefined);
  if (others(a).join() !== others(b).join()) throw new Error(`${what}: its other arrays changed`);
  for (const k of others(a))
    if (!sameBytes(a.arrays[k]!, b.arrays[k]!)) throw new Error(`${what}: ${k} changed`);
  return moved;
}

/** `file` (a pack's archive of a layer stored by steps) stored again so as `out`; its archive
 * entry's numbers (pack.json), the bytes of its tiles before, and the largest moves. */
export async function restepArchive(file: string, out: string) {
  const fd = openSync(file, 'r');
  const archive = await openArchive(async (offset, length) => {
    const bytes = new Uint8Array(length);
    return bytes.subarray(0, readSync(fd, bytes, 0, length, offset));
  }, gunzip);
  const meta = archive.metadata as {
    layer?: string;
    zoom: number;
    tiles: Record<string, Record<string, unknown>>;
  };
  const layer = meta.layer ?? file.replaceAll('\\', '/').split('/').at(-1)!.split('.')[0]!;
  const stepM = stepOf(layer);
  if (stepM === undefined) throw new Error(`${file}: ${layer} is not stored by steps`);
  const tiles: ArchiveTile[] = [];
  const entries: Record<string, Record<string, unknown>> = {};
  const moved: Moved = { position: 0, normal: 0, turned: 0 };
  let before = 0;
  for (const [key, entry] of Object.entries(meta.tiles)) {
    const [x, y] = key.split(/[-_]/).map(Number) as [number, number];
    const gz = (await archive.tile(meta.zoom, x, y))!;
    before += gz.length;
    const raw = new Uint8Array(gunzipSync(gz));
    const encoded = restepTile(raw, stepM);
    const m = checkTile(raw, encoded.bytes, stepM);
    moved.position = Math.max(moved.position, m.position);
    moved.normal = Math.max(moved.normal, m.normal);
    moved.turned += m.turned;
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
    moved,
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
    `${file}: ${r.tiles} tiles, ${(r.before / 1e6).toFixed(2)} MB -> ${(r.tileBytes / 1e6).toFixed(2)} MB (${((r.tileBytes / r.before) * 100).toFixed(1)}%), moved ${(r.moved.position * 1000).toFixed(1)} mm, ${r.moved.normal.toFixed(2)} degrees`,
  );
}
