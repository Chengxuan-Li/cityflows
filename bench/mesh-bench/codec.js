// TASK-729/730 bench: the decoders of the three tile variants, plain JS so that the browser bench
// (probe.mjs, in Web Workers) and node (encode.ts, to check the round trip) run the same code.
// Each takes a tile's file after gunzip (a CFT1 container, src/tiled/format.ts) and gives what
// the page hands to three: per mesh its attributes (positions Float32 relative to the tile's
// corner, normals Int8 x3 normalised, the rest as stored) and its index (Uint16 or Uint32).
// The colour index's steps, the ids table and the instances stay as stored in all of them (the
// same work in each variant, left out of the comparison).
//
// - current: the arrays are views; the index comes back from its byte planes.
// - 729: positions are integers on a lattice of `step` metres (a power of two), in world
//   coordinates less a base per axis (`meta.q[array]`: `shift` = log2(1024 * step), `base`
//   [x, y, z] in steps, `bits` 16 or 32), stored a value plane after another (all x, then all y,
//   then all z) and, for 16 bits, a byte plane after another. Normals are octahedral, two Int8 a
//   vertex (`meta.q[array].oct`).
// - 730: each vertex attribute and the index are meshoptimizer streams (`meta.mo[array]`: `count`,
//   `size` the bytes a vertex, `type` the array type, `filter`, and for a position quantised as
//   in 729 its `shift` and `base`); an index of line segments is an index sequence (`sequence`).

const MAGIC = 0x31544643;
const TYPES = {
  Int8Array,
  Uint8Array,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
};
const align = (n) => (n + 7) & ~7;

/** The container's header and its arrays as views (copied once when not aligned). */
export function parse(given) {
  const bytes = given.byteOffset % 8 ? given.slice() : given;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MAGIC) throw new Error('Not a tiled file');
  const length = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length)));
  const arrays = {};
  let at = align(8 + length);
  for (const { name, type, length: n } of header.arrays) {
    const Type = TYPES[type];
    arrays[name] = new Type(bytes.buffer, bytes.byteOffset + at, n);
    at += align(n * Type.BYTES_PER_ELEMENT);
  }
  return { header, arrays };
}

/** The meshes of a file: its name, its arrays' prefix, vertices and index bytes. */
export function meshesOf(header) {
  const prefix = header.kind === 'cityflows-tiled-layer' ? (m) => `m:${m}:` : (m) => `${m}:`;
  return Object.entries(header.meta.meshes).map(([name, m]) => ({
    name,
    prefix: prefix(name),
    vertices: m.vertices,
    triangles: m.triangles,
    indexBytes: m.indexBytes,
    attributes: m.attributes,
  }));
}

export function unplanes(bytes, size) {
  const n = bytes.length / size;
  const out = size === 2 ? new Uint16Array(n) : new Uint32Array(n);
  const view = new Uint8Array(out.buffer);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) view[i * size + k] = bytes[k * n + i];
  return out;
}

export function decodeCurrent(bytes) {
  const { header, arrays } = parse(bytes);
  const meshes = {};
  for (const m of meshesOf(header)) {
    const out = { index: unplanes(arrays[m.prefix + 'index'], m.indexBytes) };
    for (const a of m.attributes) out[a.name] = arrays[m.prefix + a.name];
    meshes[m.name] = out;
  }
  return { header, arrays, meshes };
}

/** 729's positions: Float32 relative to the tile's corner. */
export function dequantise(stored, q, origin, n) {
  const out = new Float32Array(3 * n);
  const step = 2 ** q.shift; // in 1/1024 m
  const corner = [origin.x * 1024, 0, origin.z * 1024];
  let values;
  if (q.bits === 16) {
    // Byte planes back to Uint16, value planes as they are.
    const lo = stored.subarray(0, 3 * n),
      hi = stored.subarray(3 * n, 6 * n);
    values = new Uint16Array(3 * n);
    for (let i = 0; i < 3 * n; i++) values[i] = lo[i] | (hi[i] << 8);
  } else values = stored;
  for (let k = 0; k < 3; k++) {
    // Integers in 1/1024 m: exact in a double; the difference is exact in a Float32 under 16 km.
    const offset = q.base[k] * step - corner[k];
    const from = k * n;
    for (let v = 0; v < n; v++) out[3 * v + k] = (values[from + v] * step + offset) / 1024;
  }
  return out;
}

/** Octahedral Int8 x2 to Int8 x3 (normalised, as the page's normals). */
export function unoct(stored, n) {
  const out = new Int8Array(3 * n);
  for (let v = 0; v < n; v++) {
    let x = stored[2 * v] / 127,
      y = stored[2 * v + 1] / 127;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) {
      const ox = x;
      x = (1 - Math.abs(y)) * (ox >= 0 ? 1 : -1);
      y = (1 - Math.abs(ox)) * (y >= 0 ? 1 : -1);
    }
    const s = 127 / Math.sqrt(x * x + y * y + z * z);
    out[3 * v] = Math.round(x * s);
    out[3 * v + 1] = Math.round(y * s);
    out[3 * v + 2] = Math.round(z * s);
  }
  return out;
}

export function decode729(bytes) {
  const { header, arrays } = parse(bytes);
  const q = header.meta.q;
  const origin = header.meta.origin;
  const meshes = {};
  for (const m of meshesOf(header)) {
    const out = { index: unplanes(arrays[m.prefix + 'index'], m.indexBytes) };
    for (const a of m.attributes) {
      const name = m.prefix + a.name;
      const info = q[name];
      if (!info) out[a.name] = arrays[name];
      else if (info.oct) out[a.name] = unoct(arrays[name], m.vertices);
      else out[a.name] = dequantise(arrays[name], info, origin, m.vertices);
    }
    meshes[m.name] = out;
  }
  return { header, arrays, meshes };
}

/** 730: `decoder` is meshoptimizer's MeshoptDecoder (ready). */
export function decode730(bytes, decoder) {
  const { header, arrays } = parse(bytes);
  const mo = header.meta.mo;
  const origin = header.meta.origin;
  const meshes = {};
  for (const m of meshesOf(header)) {
    const out = {};
    const indexInfo = mo[m.prefix + 'index'];
    const index = new (m.indexBytes === 2 ? Uint16Array : Uint32Array)(indexInfo.count);
    (indexInfo.sequence ? decoder.decodeIndexSequence : decoder.decodeIndexBuffer)(
      new Uint8Array(index.buffer),
      indexInfo.count,
      m.indexBytes,
      arrays[m.prefix + 'index'],
    );
    out.index = index;
    for (const a of m.attributes) {
      const name = m.prefix + a.name;
      const info = mo[name];
      if (!info) {
        out[a.name] = arrays[name];
        continue;
      }
      const target = new Uint8Array(info.count * info.size);
      decoder.decodeVertexBuffer(target, info.count, info.size, arrays[name], info.filter);
      const Type = TYPES[info.type];
      const typed = new Type(target.buffer, 0, target.byteLength / Type.BYTES_PER_ELEMENT);
      if (info.shift !== undefined) {
        // A quantised position: x, y, z and a pad a vertex; back to Float32 as in 729.
        const n = info.count,
          step = 2 ** info.shift;
        const corner = [origin.x * 1024, 0, origin.z * 1024];
        const pos = new Float32Array(3 * n);
        for (let k = 0; k < 3; k++) {
          const offset = info.base[k] * step - corner[k];
          for (let v = 0; v < n; v++) pos[3 * v + k] = (typed[4 * v + k] * step + offset) / 1024;
        }
        out[a.name] = pos;
      } else out[a.name] = typed; // padded attributes keep their stride (itemSize `info.stride`)
    }
    meshes[m.name] = out;
  }
  return { header, arrays, meshes };
}
