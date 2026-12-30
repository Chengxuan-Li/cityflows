import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { encodeTiled, type TiledArray } from '../../src/tiled/format';
import { indexSteps, unindexSteps } from '../../src/tiled/geometry3d';
import { openArchive } from '../../src/tiled/pmtiles';
import { decode729, decode730, decodeCurrent, meshesOf, parse, unplanes } from './codec.js';

// TASK-729 / TASK-730: smaller numbers and meshoptimizer on a sample of a release's tiles. For
// each unit and layer it takes a few neighbouring tiles (the unit's largest that has its
// neighbours), and writes each in four variants: as stored (`current`), 729 (positions as 16-bit
// integers on a world lattice of a power-of-two step, normals octahedral in two bytes), 730
// (every vertex attribute and the index as meshoptimizer streams, lossless) and 730q (730 over 729's
// integers, normals through meshoptimizer's octahedral filter). It reports the bytes raw, gzip -9 and
// brotli -11 per layer, the largest position and normal errors, whether the seams between
// neighbours stay bit-exact, and node's decode time; it writes the gzipped files under
// <out>/upload/<variant>/<layer>/<unit>-<key>.bin with an index.json for probe.mjs.
// Usage: node --experimental-transform-types --no-warnings --import ./bench/register.ts \
//   bench/mesh-bench/encode.ts <release dir> <out dir> [--deps <dir with node_modules/meshoptimizer>]

const args = process.argv.slice(2);
const depsAt = args.indexOf('--deps');
const deps = depsAt >= 0 ? args.splice(depsAt, 2)[1]! : 'E:/cl_github/cityflows-scratch/bench-deps';
const [releaseDir, out] = args as [string, string];
if (!releaseDir || !out) throw new Error('Usage: encode.ts <release dir> <out dir>');

const mo = join(deps, 'node_modules/meshoptimizer');
const { MeshoptEncoder } = await import(pathToFileURL(join(mo, 'meshopt_encoder.js')).href);
const { MeshoptDecoder } = await import(pathToFileURL(join(mo, 'meshopt_decoder.mjs')).href);
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const moVersion = JSON.parse(readFileSync(join(mo, 'package.json'), 'utf8')) as {
  version: string;
  license: string;
};

const gzip9 = promisify(zlib.gzip);
const brotli11 = promisify(zlib.brotliCompress);
const gz = (b: Uint8Array) => gzip9(b, { level: 9 });
const br = (b: Uint8Array) =>
  brotli11(b, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length,
    },
  });

// The units (city, suburb, rural) and the layers; how many neighbours each unit gives a layer.
const UNITS = [
  {
    unit: 'z11-1073-693',
    role: 'city',
    shape: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ],
  },
  {
    unit: 'z11-1073-692',
    role: 'suburb',
    shape: [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
  },
  {
    unit: 'z11-1072-690',
    role: 'rural',
    shape: [
      [0, 0],
      [1, 0],
    ],
  },
] as const;
const LAYERS = ['3d', 'ground', 'street', 'roofs', 'rail-near', 'water-far', 'far'] as const;
// The lattice step a layer's positions take, as log2 of steps of 1/1024 m: 4 is 1/64 m (16-bit
// range 1,024 m, a near block is 784 m), 5 is 1/32 m (2,048 m, a ground or far tile is 1,569 m).
// A layer has one step so that both sides of a seam round a point alike.
const SHIFT: Record<string, number> = {
  '3d': 4,
  street: 4,
  roofs: 4,
  'rail-near': 4,
  ground: 5,
  'water-far': 5,
  far: 5,
};
const NORMALS = new Set(['normal', 'smoothNormal']);

const release = JSON.parse(
  readFileSync(
    join(
      releaseDir,
      (JSON.parse(readFileSync(join(releaseDir, 'current.json'), 'utf8')) as { release: string })
        .release,
    ),
    'utf8',
  ),
) as { packs: { shard: string; path: string }[] };

interface Sample {
  unit: string;
  role: string;
  layer: string;
  key: string;
  x: number;
  y: number;
  stored: Uint8Array;
  raw: Uint8Array;
}

async function pickSamples(): Promise<Sample[]> {
  const samples: Sample[] = [];
  for (const { unit, role, shape } of UNITS) {
    const pack = release.packs.find((p) => `z${p.shard.replaceAll('/', '-')}` === unit);
    if (!pack) throw new Error(`No pack for ${unit}`);
    for (const layer of LAYERS) {
      const bytes = new Uint8Array(readFileSync(join(releaseDir, pack.path, `${layer}.pmtiles`)));
      const archive = await openArchive(
        async (offset, length) => bytes.subarray(offset, offset + length),
        async (b) => new Uint8Array(zlib.gunzipSync(b)),
      );
      const meta = archive.metadata as {
        zoom: number;
        tiles: Record<string, { bytes: number }>;
      };
      const sep = Object.keys(meta.tiles)[0]!.includes('_') ? '_' : '-';
      const has = (x: number, y: number) => `${x}${sep}${y}` in meta.tiles;
      const ranked = Object.entries(meta.tiles)
        .map(([key, t]) => ({
          key,
          bytes: t.bytes,
          xy: key.split(sep).map(Number) as [number, number],
        }))
        .sort((a, b) => b.bytes - a.bytes);
      const anchor = ranked.find(({ xy: [x, y] }) =>
        shape.every(([dx, dy]) => has(x + dx, y + dy)),
      );
      if (!anchor) throw new Error(`${unit} ${layer}: no tile with its neighbours`);
      for (const [dx, dy] of shape) {
        const x = anchor.xy[0] + dx,
          y = anchor.xy[1] + dy;
        const stored = (await archive.tile(meta.zoom, x, y))!;
        samples.push({
          unit,
          role,
          layer,
          key: `${x}${sep}${y}`,
          x,
          y,
          stored: stored.slice(),
          raw: new Uint8Array(zlib.gunzipSync(stored)),
        });
      }
    }
  }
  return samples;
}

// --- 729 ---------------------------------------------------------------------------------------

/** Positions on the world lattice of 2^shift / 1024 m, less the mesh's least value per axis. */
function quantise(p: Float32Array, origin: { x: number; z: number }, shift: number) {
  const n = p.length / 3;
  const step = 2 ** shift;
  const corner = [origin.x * 1024, 0, origin.z * 1024];
  const ints = new Float64Array(3 * n); // axis-split: all x, then all y, then all z
  const base = [Infinity, Infinity, Infinity];
  let offLattice = 0;
  for (let v = 0; v < n; v++)
    for (let k = 0; k < 3; k++) {
      const world = p[3 * v + k]! * 1024 + corner[k]!; // 1/1024 m
      if (!Number.isInteger(world)) offLattice++;
      const q = Math.round(world / step);
      ints[k * n + v] = q;
      if (q < base[k]!) base[k] = q;
    }
  let max = 0;
  for (let k = 0; k < 3; k++)
    for (let v = 0; v < n; v++) {
      const q = (ints[k * n + v]! -= base[k]!);
      if (q > max) max = q;
    }
  const bits = max < 65536 ? 16 : 32;
  return { ints, base, bits, offLattice, n };
}

function stored729(q: ReturnType<typeof quantise>): TiledArray {
  const { ints, n } = q;
  if (q.bits === 32) return Uint32Array.from(ints);
  const bytes = new Uint8Array(6 * n);
  for (let i = 0; i < 3 * n; i++) {
    bytes[i] = ints[i]! & 0xff;
    bytes[3 * n + i] = ints[i]! >> 8;
  }
  return bytes;
}

const unit3 = (x: number, y: number, z: number) => {
  const l = Math.hypot(x, y, z);
  return l ? [x / l, y / l, z / l] : [0, 0, 0];
};
function octDecodeOne(a: number, b: number) {
  let x = a / 127,
    y = b / 127;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const ox = x;
    x = (1 - Math.abs(y)) * (ox >= 0 ? 1 : -1);
    y = (1 - Math.abs(ox)) * (y >= 0 ? 1 : -1);
  }
  const s = 127 / Math.hypot(x, y, z);
  return [Math.round(x * s), Math.round(y * s), Math.round(z * s)];
}
const angle = (a: number[], b: number[]) => {
  const u = unit3(a[0]!, a[1]!, a[2]!),
    w = unit3(b[0]!, b[1]!, b[2]!);
  const d = Math.min(1, Math.max(-1, u[0]! * w[0]! + u[1]! * w[1]! + u[2]! * w[2]!));
  return (Math.acos(d) * 180) / Math.PI;
};

/** Int8 x3 normals as octahedral Int8 x2: of the four roundings, the one that decodes nearest. */
function oct(normals: Int8Array) {
  const n = normals.length / 3;
  const outArr = new Int8Array(2 * n);
  for (let v = 0; v < n; v++) {
    const x = normals[3 * v]!,
      y = normals[3 * v + 1]!,
      z = normals[3 * v + 2]!;
    const s = Math.abs(x) + Math.abs(y) + Math.abs(z);
    if (!s) continue;
    let px = x / s,
      py = y / s;
    if (z < 0) {
      const ox = px;
      px = (1 - Math.abs(py)) * (ox >= 0 ? 1 : -1);
      py = (1 - Math.abs(ox)) * (py >= 0 ? 1 : -1);
    }
    let best = Infinity;
    for (const a of [Math.floor(px * 127), Math.ceil(px * 127)])
      for (const b of [Math.floor(py * 127), Math.ceil(py * 127)]) {
        const e = angle(octDecodeOne(a, b), [x, y, z]);
        if (e < best) {
          best = e;
          outArr[2 * v] = a;
          outArr[2 * v + 1] = b;
        }
      }
  }
  return outArr;
}

function encode729(raw: Uint8Array, layer: string) {
  const { header, arrays } = parse(raw);
  const meta = header.meta as { origin: { x: number; z: number }; q?: Record<string, unknown> };
  const next: Record<string, TiledArray> = { ...arrays };
  const q: Record<string, unknown> = {};
  let offLattice = 0,
    values = 0,
    wide = 0;
  for (const m of meshesOf(header)) {
    for (const a of m.attributes) {
      const name = m.prefix + a.name;
      const array = arrays[name] as TiledArray;
      if (a.name === 'position') {
        const r = quantise(array as Float32Array, meta.origin, SHIFT[layer]!);
        offLattice += r.offLattice;
        values += 3 * r.n;
        if (r.bits === 32) wide++;
        next[name] = stored729(r);
        q[name] = { shift: SHIFT[layer], base: r.base, bits: r.bits };
      } else if (NORMALS.has(a.name) && array instanceof Int8Array && a.itemSize === 3) {
        next[name] = oct(array);
        q[name] = { oct: true };
      }
    }
  }
  return {
    bytes: encodeTiled(header.kind, { ...meta, q }, next),
    offLattice,
    values,
    wide,
  };
}

// --- 730 ---------------------------------------------------------------------------------------

const SIZES: Record<string, number> = {
  Int8Array: 1,
  Uint8Array: 1,
  Int16Array: 2,
  Uint16Array: 2,
  Int32Array: 4,
  Uint32Array: 4,
  Float32Array: 4,
};

/** The vertices in the order the triangles first use them (meshoptimizer's vertex fetch order;
 * the triangles keep their order, as the ids table needs). Unused vertices go last. */
function firstUse(index: Uint16Array | Uint32Array, n: number) {
  const newOf = new Int32Array(n).fill(-1);
  let next = 0;
  for (const v of index) if (newOf[v]! < 0) newOf[v] = next++;
  for (let v = 0; v < n; v++) if (newOf[v]! < 0) newOf[v] = next++;
  return newOf;
}

function permuted<T extends TiledArray>(array: T, itemSize: number, newOf: Int32Array): T {
  const outArr = new (array.constructor as new (n: number) => T)(array.length);
  for (let v = 0; v < newOf.length; v++)
    for (let k = 0; k < itemSize; k++) outArr[newOf[v]! * itemSize + k] = array[v * itemSize + k]!;
  return outArr;
}

/** An attribute's bytes a vertex padded to a multiple of 4 (meshoptimizer's rule). */
function padded(array: TiledArray, n: number) {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  const per = array.byteLength / n;
  const size = (per + 3) & ~3;
  if (size === per) return { bytes, size };
  const outArr = new Uint8Array(size * n);
  for (let v = 0; v < n; v++) outArr.set(bytes.subarray(v * per, v * per + per), v * size);
  return { bytes: outArr, size };
}

function encode730(raw: Uint8Array, layer: string, quantised: boolean) {
  const { header, arrays } = parse(raw);
  const meta = header.meta as {
    origin: { x: number; z: number };
    palette?: { entries: number };
  };
  const next: Record<string, TiledArray> = { ...arrays };
  const info: Record<string, unknown> = {};
  const extra = (header.meta as { extra?: { parts?: { key: string; kind: string }[] } }).extra;
  const lines = new Set(extra?.parts?.filter((p) => p.kind === 'lines').map((p) => p.key));
  for (const m of meshesOf(header)) {
    const n = m.vertices;
    const index = unplanes(arrays[m.prefix + 'index'], m.indexBytes) as Uint16Array | Uint32Array;
    const newOf = firstUse(index, n);
    const remapped = index.map((v) => newOf[v]!);
    // Line segments (rail-near's wires) are no triangles: an index sequence, kept in order.
    const sequence = lines.has(m.name) || remapped.length % 3 !== 0;
    next[m.prefix + 'index'] = (
      sequence ? MeshoptEncoder.encodeIndexSequence : MeshoptEncoder.encodeIndexBuffer
    )(new Uint8Array(remapped.buffer), remapped.length, m.indexBytes);
    info[m.prefix + 'index'] = { count: remapped.length, ...(sequence && { sequence }) };
    for (const a of m.attributes) {
      const name = m.prefix + a.name;
      let array = arrays[name] as TiledArray;
      // TASK-722's colour index stays as its steps (the same in every variant), in the new order.
      if (meta.palette && a.name === 'colourIndex' && array instanceof Uint8Array) {
        const values = unindexSteps(array, meta.palette.entries);
        next[name] = indexSteps(permuted(values, 1, newOf));
        continue;
      }
      array = permuted(array, a.itemSize, newOf);
      if (quantised && a.name === 'position') {
        const r = quantise(array as Float32Array, meta.origin, SHIFT[layer]!);
        const Type = r.bits === 16 ? Uint16Array : Uint32Array;
        const xyzw = new Type(4 * n);
        for (let v = 0; v < n; v++)
          for (let k = 0; k < 3; k++) xyzw[4 * v + k] = r.ints[k * n + v]!;
        const size = 4 * Type.BYTES_PER_ELEMENT;
        next[name] = MeshoptEncoder.encodeVertexBufferLevel(
          new Uint8Array(xyzw.buffer),
          n,
          size,
          3,
          1,
        );
        info[name] = { count: n, size, type: Type.name, shift: SHIFT[layer], base: r.base };
        continue;
      }
      if (quantised && NORMALS.has(a.name) && array instanceof Int8Array && a.itemSize === 3) {
        const floats = new Float32Array(4 * n);
        for (let v = 0; v < n; v++)
          for (let k = 0; k < 3; k++) floats[4 * v + k] = array[3 * v + k]! / 127;
        const filtered = MeshoptEncoder.encodeFilterOct(floats, n, 4, 8);
        next[name] = MeshoptEncoder.encodeVertexBufferLevel(filtered, n, 4, 3, 1);
        info[name] = { count: n, size: 4, type: 'Int8Array', filter: 'OCTAHEDRAL', stride: 4 };
        continue;
      }
      const { bytes, size } = padded(array, n);
      next[name] = MeshoptEncoder.encodeVertexBufferLevel(bytes, n, size, 3, 1);
      info[name] = {
        count: n,
        size,
        type: array.constructor.name,
        stride: size / SIZES[array.constructor.name]!,
      };
    }
  }
  return encodeTiled(header.kind, { ...meta, mo: info }, next);
}

// --- checks ------------------------------------------------------------------------------------

type Decoded = ReturnType<typeof decodeCurrent>;

/** meshoptimizer's index codec keeps the triangles and their order but may rotate a triangle's
 * corners: the variant's index with each triangle turned back to the current file's corners (the
 * turn whose lossless attributes are equal and lossy ones nearest), so that corner c of both is one vertex. Gives the turned
 * triangles' count. */
function align(current: Decoded, variant: Decoded) {
  let turned = 0;
  for (const m of meshesOf(current.header)) {
    const a = current.meshes[m.name] as Record<string, ArrayLike<number>>;
    const b = variant.meshes[m.name] as Record<string, ArrayLike<number>>;
    const ia = a.index!,
      ib = b.index!;
    const names = m.attributes.map((x) => x.name).filter((x) => x !== 'colourIndex');
    const strides = names.map((x) => [
      m.attributes.find((y) => y.name === x)!.itemSize,
      b[x]!.length / m.vertices,
    ]);
    const out = new (ib.constructor as Uint32ArrayConstructor)(ib.length);
    const mo = (variant.header.meta as { mo?: Record<string, { sequence?: boolean }> }).mo;
    // Only meshoptimizer's triangle index turns corners.
    if (!mo || mo[m.prefix + 'index']?.sequence) continue;
    for (let t = 0; t < ia.length; t += 3) {
      let best = 0,
        bestScore = Infinity;
      for (let r = 0; r < 3; r++) {
        let score = 0;
        for (let c = 0; c < 3; c++) {
          const u = ia[t + c]!,
            w = ib[t + ((c + r) % 3)]!;
          names.forEach((x, k) => {
            const [sa, sb] = strides[k]!;
            for (let j = 0; j < sa!; j++) {
              const d = Math.abs(a[x]![sa! * u + j]! - b[x]![sb! * w + j]!);
              // Lossy attributes by their difference; any other one differing outweighs them.
              // (positions in 1/1024 m, normals in Int8 steps).
              if (d === d) score += x === 'position' ? 1024 * d : NORMALS.has(x) ? d : d ? 1e9 : 0;
            }
          });
        }
        if (score < bestScore) {
          bestScore = score;
          best = r;
        }
      }
      if (best) turned++;
      for (let c = 0; c < 3; c++) out[t + c] = ib[t + ((c + best) % 3)]!;
    }
    (b as { index: unknown }).index = out;
  }
  return turned;
}

interface Errors {
  position: number;
  normal: number;
  smoothNormal: number;
  exact: boolean;
}

/** Compares a decoded variant with the current file, corner by corner. */
function compare(current: Decoded, variant: Decoded): Errors {
  const e: Errors = { position: 0, normal: 0, smoothNormal: 0, exact: true };
  for (const m of meshesOf(current.header)) {
    const a = current.meshes[m.name] as Record<string, ArrayLike<number>>;
    const b = variant.meshes[m.name] as Record<string, ArrayLike<number>>;
    const ia = a.index!,
      ib = b.index!;
    if (ia.length !== ib.length) throw new Error(`${m.name}: index length`);
    for (const attr of m.attributes) {
      const name = attr.name;
      if (name === 'colourIndex') continue;
      const va = a[name]!,
        vb = b[name]!;
      const sa = attr.itemSize,
        sb = vb.length / m.vertices;
      for (let c = 0; c < ia.length; c++) {
        const u = ia[c]!,
          w = ib[c]!;
        if (name === 'position') {
          for (let k = 0; k < 3; k++) {
            const d = Math.abs(va[3 * u + k]! - vb[3 * w + k]!);
            if (d > e.position) e.position = d;
            if (d) e.exact = false;
          }
        } else if (NORMALS.has(name) && va instanceof Int8Array) {
          const x = [va[3 * u]!, va[3 * u + 1]!, va[3 * u + 2]!];
          const y = [vb[sb * w]!, vb[sb * w + 1]!, vb[sb * w + 2]!];
          if (x[0] !== y[0] || x[1] !== y[1] || x[2] !== y[2]) {
            e.exact = false;
            if (x[0] || x[1] || x[2]) {
              const g = angle(x, y);
              if (name === 'normal') e.normal = Math.max(e.normal, g);
              else e.smoothNormal = Math.max(e.smoothNormal, g);
            }
          }
        } else {
          for (let k = 0; k < sa; k++)
            if (va[sa * u + k] !== vb[sb * w + k]) {
              if (!(Number.isNaN(va[sa * u + k]) && Number.isNaN(vb[sb * w + k])))
                throw new Error(
                  `${m.name} ${name}: changed at corner ${c}: ${va[sa * u + k]} ${vb[sb * w + k]} (${sa}, ${sb})`,
                );
            }
        }
      }
    }
  }
  return e;
}

/** The world points on the line between two neighbours (x = `at` or z = `at`), by their bits:
 * from each corner of each mesh, the original vertex's world point and the variant's. */
function seamPoints(current: Decoded, variant: Decoded, axis: 0 | 2, at: number) {
  const points = new Map<string, Set<string>>();
  const o = (current.header.meta as { origin: { x: number; z: number } }).origin;
  const corner = [o.x, 0, o.z];
  for (const m of meshesOf(current.header)) {
    const a = current.meshes[m.name] as Record<string, ArrayLike<number>>;
    const b = variant.meshes[m.name] as Record<string, ArrayLike<number>>;
    const ia = a.index!,
      ib = b.index!,
      pa = a.position!,
      pb = b.position!;
    for (let c = 0; c < ia.length; c++) {
      const u = ia[c]!,
        w = ib[c]!;
      if (pa[3 * u + axis]! + corner[axis]! !== at) continue;
      const key = [0, 1, 2].map((k) => pa[3 * u + k]! + corner[k]!).join(',');
      const got = [0, 1, 2].map((k) => pb[3 * w + k]! + corner[k]!).join(',');
      let set = points.get(key);
      if (!set) points.set(key, (set = new Set()));
      set.add(got);
    }
  }
  return points;
}

// --- run ---------------------------------------------------------------------------------------

const samples = await pickSamples();
console.info(`meshoptimizer ${moVersion.version} (${moVersion.license}); ${samples.length} tiles`);

const VARIANTS = ['current', '729', '730', '730q'] as const;
type Variant = (typeof VARIANTS)[number];
const decoders: Record<Variant, (b: Uint8Array) => Decoded> = {
  current: decodeCurrent,
  '729': decode729,
  '730': (b) => decode730(b, MeshoptDecoder),
  '730q': (b) => decode730(b, MeshoptDecoder),
};

interface Row {
  unit: string;
  role: string;
  layer: string;
  key: string;
  triangles: number;
  stored: number;
  sizes: Record<Variant, { raw: number; gz: number; br: number }>;
  errors: Record<Variant, Errors>;
  turned: Record<Variant, number>;
  decodeMs: Record<Variant, number>;
  offLattice: number;
  values: number;
  wide: number;
}
const rows: Row[] = [];
const decodedOf = new Map<Sample, Record<Variant, Decoded>>();
const files: Record<
  Variant,
  { path: string; layer: string; unit: string; key: string; bytes: number; raw: number }[]
> = {
  current: [],
  '729': [],
  '730': [],
  '730q': [],
};

// Encoding timed (node, one thread), then every file's gzip and brotli at once on the thread pool.
const encodeMs = { '729': 0, '730': 0, '730q': 0 };
const encoded = samples.map((s) => {
  const t0 = performance.now();
  const e729 = encode729(s.raw, s.layer);
  const t1 = performance.now();
  const e730 = encode730(s.raw, s.layer, false);
  const t2 = performance.now();
  const e730q = encode730(s.raw, s.layer, true);
  encodeMs['729'] += t1 - t0;
  encodeMs['730'] += t2 - t1;
  encodeMs['730q'] += performance.now() - t2;
  const raws: Record<Variant, Uint8Array> = {
    current: s.raw,
    '729': e729.bytes,
    '730': e730,
    '730q': e730q,
  };
  return {
    e729,
    raws,
    packed: Promise.all([
      Promise.all(VARIANTS.map((v) => gz(raws[v]))),
      Promise.all(VARIANTS.map((v) => br(raws[v]))),
    ]),
  };
});
const rawMB = samples.reduce((t, s) => t + s.raw.length, 0) / 1e6;
console.info(
  `encode (node, one thread) ms per MB of current raw: ` +
    Object.entries(encodeMs)
      .map(([v, ms]) => `${v} ${(ms / rawMB).toFixed(1)}`)
      .join(', '),
);

for (const [k, s] of samples.entries()) {
  const { e729, raws, packed } = encoded[k]!;
  const [gzs, brs] = await packed;
  const decoded = {} as Record<Variant, Decoded>;
  const decodeMs = {} as Record<Variant, number>;
  for (const v of VARIANTS) {
    // node's decode, after gunzip (zlib), best of three.
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      decoded[v] = decoders[v](new Uint8Array(zlib.gunzipSync(gzs[VARIANTS.indexOf(v)]!)));
      best = Math.min(best, performance.now() - t0);
    }
    decodeMs[v] = best;
  }
  const errors = {} as Record<Variant, Errors>;
  const turned = {} as Record<Variant, number>;
  for (const v of VARIANTS) turned[v] = align(decoded.current, decoded[v]);
  for (const v of VARIANTS)
    try {
      errors[v] = compare(decoded.current, decoded[v]);
    } catch (error) {
      throw new Error(`${s.unit} ${s.layer} ${s.key} ${v}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  decodedOf.set(s, decoded);
  const sizes = {} as Row['sizes'];
  VARIANTS.forEach((v, k) => {
    sizes[v] = { raw: raws[v].length, gz: gzs[k]!.length, br: brs[k]!.length };
    const path = `${v}/${s.layer}/${s.unit}-${s.key}.bin`;
    const bytes = v === 'current' ? s.stored : gzs[k]!;
    mkdirSync(join(out, 'upload', v, s.layer), { recursive: true });
    writeFileSync(join(out, 'upload', path), bytes);
    files[v].push({
      path,
      layer: s.layer,
      unit: s.unit,
      key: s.key,
      bytes: bytes.length,
      raw: raws[v].length,
    });
  });
  const triangles = meshesOf(decoded.current.header).reduce((t, m) => t + m.triangles, 0);
  rows.push({
    unit: s.unit,
    role: s.role,
    layer: s.layer,
    key: s.key,
    triangles,
    stored: s.stored.length,
    sizes,
    errors,
    turned,
    decodeMs,
    offLattice: e729.offLattice,
    values: e729.values,
    wide: e729.wide,
  });
  console.info(
    `${s.unit} ${s.layer.padEnd(9)} ${s.key.padEnd(12)} stored ${s.stored.length} | ` +
      VARIANTS.map((v) => `${v} ${sizes[v].gz}/${sizes[v].br}`).join(' | ') +
      ` | pos err ${(errors['729'].position * 1000).toFixed(2)} mm, normal ${errors['729'].normal.toFixed(2)}°`,
  );
}

// Seams: each pair of neighbours in a unit and layer, along their shared line.
interface Seam {
  unit: string;
  layer: string;
  a: string;
  b: string;
  points: number;
  matched: number;
  exact: Record<Variant, boolean>;
  broken: Record<Variant, number>;
}
const seams: Seam[] = [];
for (const a of samples)
  for (const b of samples) {
    if (a.unit !== b.unit || a.layer !== b.layer) continue;
    const axis = b.x === a.x + 1 && b.y === a.y ? 0 : b.y === a.y + 1 && b.x === a.x ? 2 : -1;
    if (axis < 0) continue;
    const da = decodedOf.get(a)!,
      db = decodedOf.get(b)!;
    const ob = (db.current.header.meta as { origin: { x: number; z: number } }).origin;
    const at = axis === 0 ? ob.x : ob.z;
    const seam: Seam = {
      unit: a.unit,
      layer: a.layer,
      a: a.key,
      b: b.key,
      points: 0,
      matched: 0,
      exact: {} as Record<Variant, boolean>,
      broken: {} as Record<Variant, number>,
    };
    for (const v of VARIANTS) {
      const pa = seamPoints(da.current, da[v], axis, at);
      const pb = seamPoints(db.current, db[v], axis, at);
      if (v === 'current') {
        seam.points = pa.size + pb.size;
        seam.matched = [...pa.keys()].filter((k) => pb.has(k)).length;
      }
      // A point both sides have must decode to one and the same world point on both.
      let broken = 0;
      for (const [key, got] of pa) {
        const other = pb.get(key);
        if (!other) continue;
        const all = new Set([...got, ...other]);
        if (all.size !== 1) broken++;
      }
      seam.broken[v] = broken;
      seam.exact[v] = broken === 0;
    }
    seams.push(seam);
  }

// Tables.
const byLayer = (layer: string) => rows.filter((r) => r.layer === layer);
const sum = (rs: Row[], f: (r: Row) => number) => rs.reduce((t, r) => t + f(r), 0);
const kb = (n: number) => (n / 1024).toFixed(0).padStart(7);
console.info(
  '\nBytes per layer (KiB): raw / gzip -9 / brotli -11; stored is the archive as served',
);
console.info(
  'layer'.padEnd(10) +
    'tiles stored'.padStart(13) +
    VARIANTS.map((v) => `${v} raw/gz/br`.padStart(26)).join(''),
);
for (const layer of [...LAYERS, 'all']) {
  const rs = layer === 'all' ? rows : byLayer(layer);
  console.info(
    layer.padEnd(10) +
      String(rs.length).padStart(5) +
      kb(sum(rs, (r) => r.stored)).padStart(8) +
      VARIANTS.map((v) =>
        `${kb(sum(rs, (r) => r.sizes[v].raw))}/${kb(sum(rs, (r) => r.sizes[v].gz))}/${kb(sum(rs, (r) => r.sizes[v].br))}`.padStart(
          26,
        ),
      ).join(''),
  );
}
console.info(
  '\nLargest errors per layer (729 = 730q positions; normals in degrees from the stored Int8)',
);
for (const layer of LAYERS) {
  const rs = byLayer(layer);
  const max = (v: Variant, k: keyof Omit<Errors, 'exact'>) =>
    Math.max(...rs.map((r) => r.errors[v][k]));
  console.info(
    `${layer.padEnd(10)} 729 pos ${(max('729', 'position') * 1000).toFixed(2)} mm, normal ${max('729', 'normal').toFixed(2)}°, smooth ${max('729', 'smoothNormal').toFixed(2)}° | ` +
      `730q pos ${(max('730q', 'position') * 1000).toFixed(2)} mm, normal ${max('730q', 'normal').toFixed(2)}° | ` +
      `730 exact ${rs.every((r) => r.errors['730'].exact)}, turned triangles ${sum(rs, (r) => r.turned['730'])}/${sum(rs, (r) => r.triangles)} | off-lattice ${sum(rs, (r) => r.offLattice)}/${sum(rs, (r) => r.values)} | 32-bit meshes ${sum(rs, (r) => r.wide)}`,
  );
}
console.info(
  '\nSeams: points on the shared line (both sides), matched bit-exact in the stored tiles, broken per variant',
);
for (const s of seams)
  console.info(
    `${s.unit} ${s.layer.padEnd(9)} ${s.a}|${s.b} points ${s.points} matched ${s.matched} broken ` +
      VARIANTS.map((v) => `${v} ${s.broken[v]}`).join(', '),
  );
console.info('\nnode decode after gunzip, ms (sum over the sample)');
for (const layer of [...LAYERS, 'all']) {
  const rs = layer === 'all' ? rows : byLayer(layer);
  console.info(
    layer.padEnd(10) +
      VARIANTS.map((v) => `${v} ${sum(rs, (r) => r.decodeMs[v]).toFixed(1)}`.padStart(16)).join(''),
  );
}

writeFileSync(
  join(out, 'upload', 'index.json'),
  JSON.stringify({ meshoptimizer: moVersion.version, variants: files }, null, 1),
);
mkdirSync(join(out, 'results'), { recursive: true });
writeFileSync(
  join(out, 'results', 'encode.json'),
  JSON.stringify(
    {
      meshoptimizer: moVersion,
      encodeMsPerMB: Object.fromEntries(Object.entries(encodeMs).map(([v, ms]) => [v, ms / rawMB])),
      rows,
      seams,
    },
    null,
    1,
  ),
);
