// Prototype (not for main): how small a street pack can be. Reads tiles that bench/globe-bake.mjs made
// stores the meshes of their streets, ground, rail and bridges in other forms
// (dev/globe/linked.ts, the one proposed, and pack-size.ts), and says of each what it weighs, how long
// it takes to read, and what it changes in the picture.
//   node bench/globe-pack-size.mjs <baked dir> <out.json> [--tiles 14-8549-5695,...] [--runs 5] [--hard]
// `--hard` also tries the slowest compressors (a minute or more a tile). A tile's folder is named
// 14-x-y, as the baker names it. Times are of one thread of node, medians of `--runs`; whatever else
// the machine does is in them. A tile that the baker did not make whole, or without one of these layers, is
// left out and named. What is measured is written after each tile. The exit code is 1 if a tile was left
// out, or if a form that is read back is not the mesh it was made of, or not the same bytes twice.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from 'node:zlib';

const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: {
    tiles: { type: 'string' },
    runs: { type: 'string', default: '5' },
    hard: { type: 'boolean', default: false },
  },
});
const [from, out] = positionals;
if (!from || !out) {
  console.error('usage: node bench/globe-pack-size.mjs <baked dir> <out.json> [options]');
  process.exit(2);
}
const runs = Number(flags.runs);
const layers = ['streets', 'ground', 'rail', 'bridges'];
/** Why a tile cannot be measured, if it cannot. */
function lacking(name) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(from, name, 'manifest.json'), 'utf8'));
  } catch (error) {
    return `its manifest cannot be read (${error.code ?? error.message})`;
  }
  const { state, made } = manifest;
  if (state !== 'made') return `it is ${state}`;
  const without = layers.filter((layer) => !made.layers[layer]);
  return without.length ? `it was made without ${without.join(', ')}` : undefined;
}
const leftOut = {};
const names = (
  flags.tiles?.split(',') ?? readdirSync(from).filter((name) => /^14-\d+-\d+$/.test(name))
).filter((name) => {
  const why = lacking(name);
  if (why) leftOut[name] = why;
  return !why;
});
for (const [name, why] of Object.entries(leftOut)) console.error(`${name} left out: ${why}`);
if (!names.length) {
  console.error('there is no tile to measure');
  process.exit(1);
}

// --- The modules, as one bundle each ---

const root = fileURLToPath(new URL('..', import.meta.url));
const built = join(root, 'node_modules', '.globe-pack-size', String(process.pid));
const { build } = await import('vite');
await build({
  root,
  configFile: false,
  logLevel: 'error',
  build: {
    ssr: true,
    outDir: built,
    minify: false,
    copyPublicDir: false,
    target: 'node22',
    rolldownOptions: {
      input: {
        cache: 'dev/globe/cache.ts',
        overture: 'dev/globe/overture.ts',
        linked: 'dev/globe/linked.ts',
        forms: 'dev/globe/pack-size.ts',
      },
      output: { entryFileNames: '[name].mjs' },
    },
  },
});
const load = (name) => import(pathToFileURL(join(built, `${name}.mjs`)).href);
const { packTile, unpackTile } = await load('cache');
const { tileFrame } = await load('overture');
const { columns, fromColumns } = await load('forms');
const { linked, fromLinked, linkable, inOrder, toSteps } = await load('linked');
rmSync(built, { recursive: true, force: true });

// --- Forms ---

const byColumns = (options) => ({
  store: (mesh, fine) => columns(mesh, { fine, ...options }),
  read: fromColumns,
});
const byLinks = (options) => ({
  store: (mesh, fine) => linked(mesh, { fine, octBits: 10, bendDeg: 0.5, ...options }),
  read: fromLinked,
});
const today = { tileBits: 21, heightStep: 1 / 1024 },
  coarser = { tileBits: 20, heightStep: 1 / 512 };
const RECOMMENDED = 'linked, 21 bits';
/** Read back and compared triangle by triangle. */
const CHECKED = [RECOMMENDED, 'linked, 20 bits'];
const forms = {
  // What cache.ts makes, mesh by mesh: must weigh what the file does.
  'as today': byColumns({}),
  'shared vertices': byColumns({ shared: true }),
  'shared, triangles in order': byColumns({ shared: true, ordered: true }),
  '16 bits over the tile': { ...byColumns({}), grid: { ...today, tileBits: 16 } },
  '16 bits in 32 x 32 squares': byColumns({ squares: 32 }),
  '20 bits, heights 1/512 m': { ...byColumns({}), grid: coarser },
  'heights 1/512 m only': { ...byColumns({}), grid: { ...today, heightStep: 1 / 512 } },
  'normals in two bytes': byColumns({ octBits: 8 }),
  'numbers of rows': byColumns({ rows: true }),
  'uv from the place': byColumns({ flatUv: true }),
  'shared, in order, short normals, rows, uv': byColumns({
    shared: true,
    ordered: true,
    octBits: 8,
    rows: true,
    flatUv: true,
  }),
  [RECOMMENDED]: byLinks({}),
  'linked, 20 bits': { ...byLinks({}), grid: coarser },
  'linked, 19 bits': { ...byLinks({}), grid: { tileBits: 19, heightStep: 1 / 256 } },
  'linked, 21 bits, every normal stored': byLinks({ bendDeg: 0 }),
  'linked, 21 bits, order kept': byLinks({ asTheyCame: true }),
  'linked, 21 bits, normals 8 bits, 1 degree': byLinks({ octBits: 8, bendDeg: 1 }),
};

const brotli = (quality, size) => (bytes) =>
  brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: quality,
      [constants.BROTLI_PARAM_SIZE_HINT]: size ?? bytes.length,
    },
  });
const zstd = (level) => (bytes) =>
  zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: level } });
const compressors = {
  'gzip 6': [(bytes) => gzipSync(bytes, { level: 6 }), gunzipSync],
  'gzip 9': [(bytes) => gzipSync(bytes, { level: 9 }), gunzipSync],
  'brotli 5': [brotli(5), brotliDecompressSync],
  'brotli 9': [brotli(9), brotliDecompressSync],
  'zstd 3': [zstd(3), zstdDecompressSync],
  'zstd 12': [zstd(12), zstdDecompressSync],
  ...(flags.hard && {
    'brotli 11': [brotli(11), brotliDecompressSync],
    'zstd 19': [zstd(19), zstdDecompressSync],
  }),
};

const timed = (work) => {
  const start = performance.now();
  const value = work();
  return { value, ms: performance.now() - start };
};
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const medianOf = (work, times = runs) =>
  median(Array.from({ length: times }, () => timed(work).ms));
const sum = (list) => list.reduce((all, one) => all + one, 0);

// --- What a baked file holds ---

/** A layer's file: its meshes, and the rest of it (shader texts, textures, instances, lines) packed as
 * today. */
async function open(tile, bytes) {
  const value = await unpackTile(bytes);
  const meshes = [];
  const weigh = (what) => gzipSync(what).length;
  // Of the rest: what is alike in every tile (textures, materials with their shader texts), and how
  // built up the ground is, which the streets' file carries but which comes from the buildings.
  let alike = 0,
    density = 0,
    left = 0;
  for (const { layer, about } of value.parts) {
    if (about.density) density += weigh(about.density.data);
    alike += weigh(JSON.stringify(layer.materials));
    for (const { data } of layer.textures)
      if (data) alike += weigh(new Uint8Array(layer.buffers[data.buffer], data.offset));
    // Of the layer as it came, before geometries are emptied.
    const own = layer.objects.map((_, i) => linkable(layer, i));
    const taken = new Set();
    layer.objects.forEach((object, i) => {
      if (!own[i]) return;
      const geometry = layer.geometries[object.geometry];
      meshes.push({
        layer: object.layer,
        name: object.name || object.element || `mesh ${object.geometry}`,
        mesh: own[i],
      });
      for (const { array } of Object.values(geometry.attributes)) taken.add(array.buffer);
      if (geometry.index) taken.add(geometry.index.array.buffer);
      geometry.attributes = {};
      delete geometry.index;
    });
    left += own.filter((mesh, i) => !mesh && layer.objects[i].kind === 'mesh').length;
    layer.buffers = layer.buffers.map((buffer, i) => (taken.has(i) ? new ArrayBuffer(0) : buffer));
  }
  return { meshes, rest: gunzipSync(await packTile(tile, value)), alike, density, left };
}

const headsOf = (stored) =>
  Buffer.from(
    JSON.stringify(
      stored.map(({ head, streams }) => [head, streams.map((stream) => stream.length)]),
    ),
  );
/** A file: the rest as today, then what is to be said of each mesh, then the meshes' streams. */
const fileOf = (rest, stored) =>
  Buffer.concat([rest, headsOf(stored), ...stored.flatMap(({ streams }) => streams)]);

/** Reads such a file from its packed bytes to arrays, all that a page would do and as it would: the
 * rest by `unpackTile`, which wants it gzipped, so it comes to it as a gzip that packs nothing. */
async function readWhole(packed, restLength, headsLength, plainRest) {
  const inflated = new Uint8Array(
    await new Response(
      new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer(),
  );
  let at = restLength + headsLength;
  const heads = JSON.parse(new TextDecoder().decode(inflated.subarray(restLength, at)));
  const drawn = heads.map(([head, sizes]) =>
    fromLinked({ head, streams: sizes.map((size) => inflated.subarray(at, (at += size))) }),
  );
  return [drawn, await unpackTile(plainRest)];
}

const sizeOf = (arrays) => sum(arrays.filter(Boolean).map((array) => array.byteLength));
const drawnBytes = ({ position, normal, uv, rest, index }) =>
  sizeOf([position, normal, uv, index, ...Object.values(rest)]);
const plainBytes = ({ attributes, index }) =>
  sizeOf([index, ...Object.values(attributes).map(({ array }) => array)]);

// --- What a form changes in the picture ---

/** The largest distance of a place from where it was, in mm. */
function offBy(meshes, fine) {
  const step = fine.sideM / 2 ** fine.tileBits;
  let across = 0,
    up = 0;
  for (const { mesh } of meshes) {
    const { array } = mesh.attributes.position;
    const steps = toSteps(array, fine);
    for (let i = 0; i < array.length; i++) {
      const off = Math.abs(steps[i] * (i % 3 === 1 ? fine.heightStep : step) - array[i]) * 1000;
      if (i % 3 === 1) up = Math.max(up, off);
      else across = Math.max(across, off);
    }
  }
  return { acrossMm: across, upMm: up };
}

/** Compares a mesh with what came back, triangle by triangle: those that are missing or too many, and
 * how far the normals turned; colours and what else a vertex carries, to the bit, and `uv`. Triangles in
 * one place are taken in the order drawn: the first must be the first again. */
function compare(mesh, drawn, fine) {
  const known = new Map();
  const number = (steps, v) => {
    const key = `${steps[v * 3]} ${steps[v * 3 + 1]} ${steps[v * 3 + 2]}`;
    let id = known.get(key);
    if (id === undefined) known.set(key, (id = known.size));
    return id;
  };
  const triangles = (position, index) => {
    const steps = toSteps(position, fine),
      count = index?.length ?? position.length / 3;
    const ids = Uint32Array.from({ length: position.length / 3 }, (_, v) => number(steps, v));
    const list = [];
    for (let i = 0; i < count; i += 3) {
      const own = [0, 1, 2].map((k) => index?.[i + k] ?? i + k);
      const [a, b, c] = own.map((v) => ids[v]);
      if (a === b || b === c || c === a) continue;
      const first = a < b && a < c ? 0 : b < c ? 1 : 2;
      const turned = [0, 1, 2].map((k) => own[(first + k) % 3]);
      list.push({ key: turned.map((v) => ids[v]).join(), corners: turned });
    }
    return list;
  };
  const { position, normal, uv, ...rest } = mesh.attributes;
  const wanted = triangles(position.array, mesh.index),
    found = new Map();
  let missing = 0,
    turn = 0,
    unlit = 0;
  const list = triangles(drawn.position, drawn.index);
  for (const { key, corners } of list) {
    const same = found.get(key);
    if (same) same.push(corners);
    else found.set(key, [corners]);
  }
  const angle = (v, w) => {
    const a = normal.array.subarray(v * 3, v * 3 + 3),
      b = drawn.normal.subarray(w * 4, w * 4 + 3);
    const [la, lb] = [Math.hypot(...a), Math.hypot(...b)];
    if (!la) {
      unlit++;
      return 0;
    }
    const chord = Math.hypot(...[0, 1, 2].map((k) => a[k] / la - b[k] / lb));
    return (2 * Math.asin(chord / 2) * 180) / Math.PI;
  };
  const bits = ({ buffer, byteOffset, length }) => new Int32Array(buffer, byteOffset, length);
  const kept = Object.entries(rest).map(([name, { array, itemSize }]) => [
    bits(array),
    bits(drawn.rest[name]),
    itemSize,
  ]);
  let rows = 0,
    uvOff = 0,
    twins = 0;
  for (const { key, corners } of wanted) {
    const same = found.get(key);
    const match = same?.shift();
    if (!match) {
      missing++;
      continue;
    }
    if (same.length) twins++;
    corners.forEach((v, k) => {
      const w = match[k];
      if (normal) turn = Math.max(turn, angle(v, w));
      for (const [before, now, size] of kept)
        for (let c = 0; c < size; c++)
          if (before[v * size + c] !== now[w * size + c]) {
            rows++;
            break;
          }
      if (uv)
        for (let c = 0; c < 2; c++)
          uvOff = Math.max(uvOff, Math.abs(uv.array[v * 2 + c] - drawn.uv[w * 2 + c]));
    });
  }
  // A shader takes what it reads `flat` from one corner, and the form turns corners round.
  const { coverAxis } = rest;
  let uneven = 0,
    unevenMost = 0;
  if (coverAxis)
    for (const { corners } of wanted) {
      const own = corners.map((v) => coverAxis.array[v]);
      const apart = Math.max(...own) - Math.min(...own);
      if (apart) uneven++;
      unevenMost = Math.max(unevenMost, apart);
    }
  const extra = list.length + missing - wanted.length;
  return {
    triangles: wanted.length,
    missing,
    extra,
    turnDeg: turn,
    unlit,
    otherRows: rows,
    uvOff,
    twins,
    uneven,
    unevenMost,
  };
}

/** Which of two triangles is seen where one lies less than 15 mm over the other, as it was and in each
 * form: looked at in the middle of a triangle of every mesh (one in seven). `apart` are those 2 mm and
 * more apart; `level` those nearer. The higher one is seen; of two at one height (to 0.01 mm) the one
 * drawn later, which between meshes is taken to be the later in the files. `between` two meshes; and
 * `within` one, where the two have other colours or surfaces. `ground`: of those between meshes, those
 * with the ground under them, which a polygon offset settles whatever their heights. */
function order(meshes, sideM, grids) {
  const CELL = 4,
    EVERY = 7,
    LEVEL = 0.01;
  const parts = meshes.map(({ layer, mesh }) => {
    const { array } = mesh.attributes.position;
    const { position, normal, uv, ...rest } = mesh.attributes;
    const index = mesh.index ?? Uint32Array.from({ length: array.length / 3 }, (_, i) => i);
    const forms = Object.values(grids).map((grid) => {
      const fine = { sideM, tileBits: grid.tileBits, heightStep: grid.heightStep },
        step = sideM / 2 ** grid.tileBits;
      const places = Float64Array.from(
        toSteps(array, fine),
        (v, i) => v * (i % 3 === 1 ? grid.heightStep : step),
      );
      if (!grid.linked) return { places };
      // When each triangle is drawn.
      const ranks = new Uint32Array(index.length / 3);
      const { order: corners } = inOrder(mesh, fine);
      for (let i = 0; i < corners.length; i += 3) ranks[corners[i] / 3] = i / 3;
      return { places, ranks };
    });
    const cells = new Map(),
      flat = [];
    for (let i = 0; i < index.length; i += 3) {
      const v = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3, i / 3];
      const [ux, uy, uz, wx, wy, wz] = [1, 2].flatMap((k) =>
        [0, 1, 2].map((c) => array[v[k] + c] - array[v[0] + c]),
      );
      const up = uz * wx - ux * wz;
      if (Math.abs(up) < 1e-3) continue;
      if (Math.abs(up) < 0.7 * Math.hypot(uy * wz - uz * wy, up, ux * wy - uy * wx)) continue;
      flat.push(v);
      const [x, z] = [0, 2].map((c) => [0, 1, 2].map((k) => array[v[k] + c]));
      const cell = (value) => Math.floor(value / CELL);
      for (let c = cell(Math.min(...x)); c <= cell(Math.max(...x)); c++)
        for (let r = cell(Math.min(...z)); r <= cell(Math.max(...z)); r++) {
          const list = cells.get(c * 65536 + r);
          if (list) list.push(v);
          else cells.set(c * 65536 + r, [v]);
        }
    }
    const looks = Object.values(rest);
    /** Whether two triangles of the mesh look other, by their first corners. */
    const unlike = (v, w) =>
      looks.some(({ array: a, itemSize: n }) => {
        for (let c = 0; c < n; c++)
          if (a[(v[0] / 3) * n + c] !== a[(w[0] / 3) * n + c]) return true;
        return false;
      });
    return { layer, forms: [{ places: array }, ...forms], cells, flat, unlike };
  });
  /** The height of a triangle at a place inside it. */
  const under = (from, [i, j, k], x, z) => {
    const [ux, uz, vx, vz] = [
      from[j] - from[i],
      from[j + 2] - from[i + 2],
      from[k] - from[i],
      from[k + 2] - from[i + 2],
    ];
    const area = ux * vz - uz * vx;
    const [px, pz] = [x - from[i], z - from[i + 2]];
    const [s, t] = [(px * vz - pz * vx) / area, (ux * pz - uz * px) / area];
    if (!(s >= 0.02 && t >= 0.02 && s + t <= 0.98)) return undefined;
    return from[i + 1] + s * (from[j + 1] - from[i + 1]) + t * (from[k + 1] - from[i + 1]);
  };
  const middle = (from, v) =>
    [0, 1, 2].map((k) => (from[v[0] + k] + from[v[1] + k] + from[v[2] + k]) / 3);
  const none = () => ({ apart: 0, level: 0, ground: 0 });
  const found = { places: { between: none(), within: none() }, grids: {} };
  for (const grid of Object.keys(grids))
    found.grids[grid] = { leastMm: Infinity, between: none(), within: none() };
  parts.forEach((upper, a) => {
    for (let i = 0; i < upper.flat.length; i += EVERY) {
      const v = upper.flat[i];
      const [x, y, z] = middle(upper.forms[0].places, v);
      const key = Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
      parts.forEach((lower, b) => {
        const pair = a === b ? 'within' : 'between';
        const settled = a !== b && (upper.layer === 'ground') !== (lower.layer === 'ground');
        for (const w of lower.cells.get(key) ?? []) {
          if (a === b && w[3] === v[3]) continue;
          const gap = (y - under(lower.forms[0].places, w, x, z)) * 1000;
          if (!(gap > -LEVEL && gap < 15) || (a === b && !upper.unlike(v, w))) continue;
          const seen = (mm, form) => {
            if (Math.abs(mm) > LEVEL) return mm > 0;
            if (a !== b) return a > b;
            const { ranks } = upper.forms[form];
            return ranks ? ranks[v[3]] > ranks[w[3]] : v[3] > w[3];
          };
          const kind = gap >= 2 ? 'apart' : 'level';
          const add = (count) => {
            count[pair][kind]++;
            if (settled && kind === 'level') count[pair].ground++;
          };
          add(found.places);
          Object.values(found.grids).forEach((own, n) => {
            const { places } = upper.forms[n + 1];
            const [x2, y2, z2] = middle(places, v);
            const now = (y2 - under(lower.forms[n + 1].places, w, x2, z2)) * 1000;
            if (Number.isNaN(now)) return;
            if (kind === 'apart') own.leastMm = Math.min(own.leastMm, now);
            if (seen(now, n + 1) !== seen(gap, 0)) add(own);
          });
        }
      });
    }
  });
  return found;
}

/** The edge to the north: how many of its places the tile beyond puts on another step, having worked
 * them out on its own. Its side is a little shorter, so its numbers are other floats. Made up from the
 * places baked, each moved by less than half of today's step, as the generators had them. */
function northward(meshes, { x, y, z }, grids) {
  const { sideM } = tileFrame({ x, y, z }),
    beyond = tileFrame({ x, y: y - 1, z }).sideM;
  const places = new Set();
  for (const { mesh } of meshes) {
    const { array } = mesh.attributes.position;
    for (let i = 0; i < array.length; i += 3)
      if (Math.abs(array[i + 2] + sideM / 2) < 1e-3) places.add(array[i]);
  }
  const step = sideM / 2 ** today.tileBits;
  const moved = [...places].map((at, i) => at + (((i * 0.6180339887) % 1) - 0.5) * step);
  const apart = (list, bits) =>
    list.filter(
      (at) =>
        Math.round(Math.fround(at) / (sideM / 2 ** bits)) !==
        Math.round(Math.fround((at * beyond) / sideM) / (beyond / 2 ** bits)),
    ).length;
  return {
    places: places.size,
    otherStep: Object.fromEntries(
      Object.entries(grids).map(([name, { tileBits }]) => [name, apart(moved, tileBits)]),
    ),
    // Taken from today's files instead: already rounded.
    otherStepFromFiles: Object.fromEntries(
      Object.entries(grids).map(([name, { tileBits }]) => [name, apart([...places], tileBits)]),
    ),
  };
}

/** Places that two tiles side by side have in common on their edge, and how many of them still are the
 * same in both once read back. A place counts if a triangle there covers something: one with two corners
 * in the same step does not, and `linked` leaves it out. */
function alongEdge(west, east, fine, read) {
  const side = fine.sideM / 2;
  const on = (position, index, x) => {
    const steps = toSteps(position, fine);
    const same = (v, w) => [0, 1, 2].every((k) => steps[v * 3 + k] === steps[w * 3 + k]);
    const found = new Map();
    for (let i = 0; i < (index?.length ?? position.length / 3); i += 3) {
      const own = [0, 1, 2].map((k) => index?.[i + k] ?? i + k);
      if (!own.some((v) => Math.abs(position[v * 3] - x) < 1e-3)) continue;
      if (same(own[0], own[1]) || same(own[1], own[2]) || same(own[2], own[0])) continue;
      for (const v of own) {
        if (Math.abs(position[v * 3] - x) >= 1e-3) continue;
        const place = [position[v * 3 + 1], position[v * 3 + 2]];
        found.set(place.join(' '), place);
      }
    }
    return found;
  };
  const step = fine.sideM / 2 ** fine.tileBits;
  let common = 0,
    kept = 0;
  west.forEach(({ mesh }, i) => {
    const other = east[i]?.mesh;
    if (!other) return;
    const [w, e] = [
      on(mesh.attributes.position.array, mesh.index, side),
      on(other.attributes.position.array, other.index, -side),
    ];
    const [readWest, readEast] = [read(mesh), read(other)];
    const [w2, e2] = [
      on(readWest.position, readWest.index, side),
      on(readEast.position, readEast.index, -side),
    ];
    for (const [key, [y, z]] of w) {
      if (!e.has(key)) continue;
      common++;
      const place = [
        Math.round(y / fine.heightStep) * fine.heightStep,
        Math.round(z / step) * step,
      ].map(Math.fround);
      if (w2.has(place.join(' ')) && e2.has(place.join(' '))) kept++;
    }
  });
  return { common, kept };
}

// --- Measure ---

const result = { node: process.version, runs, leftOut, tiles: {} };
mkdirSync(dirname(resolve(out)), { recursive: true });
const write = () => writeFileSync(out, JSON.stringify(result, null, 1));
/** What is not as it must be. */
const wrong = [];
const opened = {};
for (const name of names) {
  const [z, x, y] = name.split('-').map(Number);
  const tile = { z, x, y };
  const { sideM } = tileFrame(tile);
  const fineOf = ({ grid = today }) => ({ sideM, ...grid });
  const report = { sideM, layers: {}, compressors: {} };
  const raw = { today: [], [RECOMMENDED]: [] },
    all = [];
  for (const layer of layers) {
    const file = new Uint8Array(readFileSync(join(from, name, `${layer}.pack`)));
    const plain = gunzipSync(file);
    raw.today.push(plain);
    const whole = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      await unpackTile(file);
      whole.push(performance.now() - start);
    }
    const { meshes, rest, alike, density, left } = await open(tile, file);
    all.push(...meshes);
    if (layer === 'streets' || layer === 'ground') (opened[name] ??= {})[layer] = meshes;
    const own = {
      file: file.length,
      raw: plain.length,
      inflateMs: medianOf(() => gunzipSync(file)),
      wholeMs: median(whole),
      bufferBytes: sum(meshes.map(({ mesh }) => plainBytes(mesh))),
      restBytes: gzipSync(rest).length,
      alikeBytes: alike,
      densityBytes: density,
      meshesLeft: left,
      forms: {},
    };
    for (const [form, { store, read, grid }] of Object.entries(forms)) {
      const fine = fineOf({ grid });
      let stored;
      const storeMs = medianOf(() => (stored = meshes.map(({ mesh }) => store(mesh, fine))), 3);
      const bytes = fileOf(rest, stored);
      const packed = gzipSync(bytes);
      let drawn;
      const readMs = medianOf(() => (drawn = stored.map(read)));
      own.forms[form] = {
        bytes: packed.length,
        raw: bytes.length,
        inflateMs: medianOf(() => gunzipSync(packed)),
        readMs,
        storeMs,
        drawnBytes: sum(drawn.map(drawnBytes)),
        ...offBy(meshes, fine),
      };
      if (form === RECOMMENDED) {
        raw[form].push(bytes);
        own.sameTwice = bytes.equals(
          fileOf(
            rest,
            meshes.map(({ mesh }) => store(mesh, fine)),
          ),
        );
        own.meshes = meshes.map(({ name: mesh }, i) => {
          const { head, streams } = stored[i];
          return { mesh, head, streams: streams.map((stream) => gzipSync(stream).length) };
        });
        const plainRest = gzipSync(rest, { level: 0 }),
          { length } = headsOf(stored);
        const times = [];
        for (let i = 0; i < runs; i++) {
          const start = performance.now();
          await readWhole(packed, rest.length, length, plainRest);
          times.push(performance.now() - start);
        }
        own.forms[form].wholeMs = median(times);
      }
      if (CHECKED.includes(form))
        (own.compared ??= {})[form] = meshes.map(({ mesh }, i) => compare(mesh, drawn[i], fine));
    }
    report.layers[layer] = own;
  }
  for (const [what, files] of Object.entries(raw))
    report.compressors[what] = Object.fromEntries(
      Object.entries(compressors).map(([kind, [pack, unpack]]) => {
        const { value: packed, ms } = timed(() => files.map((bytes) => pack(bytes)));
        const readMs = medianOf(() => packed.map((bytes) => unpack(bytes)));
        return [kind, { bytes: sum(packed.map((p) => p.length)), packMs: ms, readMs }];
      }),
    );
  report.order = order(all, sideM, {
    'linked, 21 bits, 1/1024 m': { ...today, linked: true },
    'linked, 20 bits, 1/512 m': { ...coarser, linked: true },
    'linked, 19 bits, 1/256 m': { tileBits: 19, heightStep: 1 / 256, linked: true },
    '16 bits, 1/1024 m': { ...today, tileBits: 16 },
  });
  report.north = northward(all, tile, { '21 bits': today, '20 bits': coarser });
  result.tiles[name] = report;
  write();
  print(name, report);
  for (const [layer, { compared, sameTwice }] of Object.entries(report.layers)) {
    for (const [form, list] of Object.entries(compared))
      if (list.some(({ missing, extra }) => missing || extra))
        wrong.push(`${name}, ${layer}, ${form}: triangles are missing or too many`);
    if (!sameTwice) wrong.push(`${name}, ${layer}: other bytes when it is made again`);
  }
}

const beside = names.flatMap((name) => {
  const [z, x, y] = name.split('-').map(Number);
  const east = `${z}-${x + 1}-${y}`;
  return names.includes(east) ? [[name, east, tileFrame({ z, x, y }).sideM]] : [];
});
for (const [west, east, sideM] of beside)
  for (const [form, { store, read, grid = today }] of Object.entries(forms)) {
    const fine = { sideM, ...grid };
    (result.edge ??= {})[form] = Object.fromEntries(
      ['streets', 'ground'].map((layer) => [
        layer,
        alongEdge(opened[west][layer], opened[east][layer], fine, (mesh) =>
          read(store(mesh, fine)),
        ),
      ]),
    );
  }
if (result.edge) {
  console.log('\nPlaces both tiles have on the edge between them, and how many are kept in both');
  for (const [form, { streets, ground }] of Object.entries(result.edge))
    console.log(
      `  ${form.padEnd(44)}${streets.common} / ${streets.kept}   ${ground.common} / ${ground.kept}`,
    );
}
write();
for (const line of wrong) console.error(`not as it must be: ${line}`);
if (wrong.length || Object.keys(leftOut).length) process.exitCode = 1;

function print(name, { layers: own, compressors: tried, order: found, north }) {
  const kB = (bytes) => (bytes / 1000).toFixed(0).padStart(8);
  const ms = (value) => value.toFixed(0).padStart(6);
  console.log(
    `\n${name}: kB by gzip 6 (${layers.join(', ')}, all), ms to inflate, and to read the meshes alone`,
  );
  const files = layers.map((layer) => own[layer].file);
  const total = (of) => sum(layers.map((layer) => of(own[layer])));
  const line = (label, sizes, inflate, read, off) =>
    console.log(
      `  ${label.padEnd(44)}${sizes.map(kB).join('')}${kB(sum(sizes))}${((100 * sum(sizes)) / sum(files)).toFixed(0).padStart(5)} %${ms(inflate)}${read}  ${off}`,
    );
  line(
    'the files',
    files,
    total(({ inflateMs }) => inflateMs),
    ''.padStart(6),
    '',
  );
  for (const form of Object.keys(forms)) {
    const of = (key) => layers.map((layer) => own[layer].forms[form][key]);
    line(
      form,
      of('bytes'),
      sum(of('inflateMs')),
      ms(sum(of('readMs'))),
      `${Math.max(...of('acrossMm')).toFixed(2)} / ${Math.max(...of('upMm')).toFixed(2)} mm, drawn ${kB(sum(of('drawnBytes'))).trim()} kB`,
    );
  }
  console.log(
    `  the whole file, inflated and read: today ${ms(total((l) => l.wholeMs)).trim()} ms, ${RECOMMENDED} ${ms(total((l) => l.forms[RECOMMENDED].wholeMs)).trim()} ms`,
  );
  console.log(
    `  no mesh (texts, textures, instances): ${kB(total((l) => l.restBytes)).trim()} kB, of it alike in every tile ${kB(total((l) => l.alikeBytes)).trim()}, built density ${kB(total((l) => l.densityBytes)).trim()}; meshes that stay as today: ${total((l) => l.meshesLeft)}`,
  );
  for (const [what, list] of Object.entries(tried))
    for (const [kind, { bytes, packMs, readMs }] of Object.entries(list))
      console.log(`  ${`${what}, ${kind}`.padEnd(44)}${kB(bytes)} kB${ms(packMs)}${ms(readMs)}`);
  for (const form of CHECKED)
    for (const layer of layers) {
      const compared = own[layer].compared[form];
      if (!compared.length) continue;
      const all = (key) => sum(compared.map((one) => one[key]));
      const most = (key) => Math.max(...compared.map((one) => one[key]));
      console.log(
        `  ${form}, ${layer} read back: ${all('triangles')} triangles, ${all('missing')} missing, ${all('extra')} too many, normals turned ${most('turnDeg').toFixed(3)} degrees at most, ${all('unlit')} corners had none, ${all('otherRows')} corners with other colours, uv off by ${most('uvOff').toFixed(4)}, ${all('twins')} with another after it in the same place, ${all('uneven')} with corners of unlike coverAxis (by ${most('unevenMost').toPrecision(2)})`,
      );
    }
  console.log(
    `  made again, the bytes are ${layers.every((layer) => own[layer].sameTwice) ? 'the same' : 'OTHERS'}`,
  );
  const say = ({ between, within }) =>
    `between meshes ${between.apart} of 2 to 15 mm, ${between.level} nearer (${between.ground} with the ground); within a mesh ${within.apart}, ${within.level}`;
  console.log(`  places where one triangle lies over another: ${say(found.places)}`);
  for (const [grid, { leastMm, ...counts }] of Object.entries(found.grids))
    console.log(
      `    ${grid}: the other one seen: ${say(counts)}; least gap left of 2 mm and more: ${leastMm.toFixed(2)} mm`,
    );
  const list = (counts) =>
    Object.entries(counts)
      .map(([bits, n]) => `${n} at ${bits}`)
      .join(', ');
  console.log(
    `  northern edge: of ${north.places} places the tile beyond has on another step ${list(north.otherStep)}; packed from today's files ${list(north.otherStepFromFiles)}`,
  );
}
