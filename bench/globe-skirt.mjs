// Prototype (not for main): how much of the edge of a near tile's ground has a skirt (dev/globe/skirt.ts
// `edgeCover`), of tiles that bench/globe-bake.mjs made: whole ones, or with `--packs` street packs, whose
// ground is read as the page reads it.
//   node bench/globe-skirt.mjs <baked dir> [14-8549-5695 ...] [--json]
// For each side of the ring, north, east, south and west, it says how long it is, how many metres of it the
// ground reaches, and how many of those have no wall, or one that fades (`coverEdge`); then the stretches without ground and without a wall,
// in metres from the side's first corner, clockwise. The exit code is 1 if ground has no wall somewhere, or a
// tile could not be read.
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: { json: { type: 'boolean', default: false } },
});
const [from, ...named] = positionals;
if (!from) {
  console.error('usage: node bench/globe-skirt.mjs <baked dir> [14-x-y ...] [--json]');
  process.exit(2);
}
/** Packs lie in 14/x/y. */
const packed = existsSync(join(from, '14'))
  ? readdirSync(join(from, '14')).flatMap((x) =>
      readdirSync(join(from, '14', x)).map((y) => `14-${x}-${y}`),
    )
  : [];
const names = named.length
  ? named.map((name) => name.replaceAll('/', '-'))
  : [...readdirSync(from).filter((name) => /^14-\d+-\d+$/.test(name)), ...packed];

const root = fileURLToPath(new URL('..', import.meta.url));
const built = join(root, 'node_modules', '.globe-skirt', String(process.pid));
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
        pack: 'dev/globe/pack-file.ts',
        skirt: 'dev/globe/skirt.ts',
      },
      output: { entryFileNames: '[name].mjs' },
    },
  },
});
const load = (name) => import(pathToFileURL(join(built, `${name}.mjs`)).href);
const { unpackTile } = await load('cache');
const { tileFrame } = await load('overture');
const { readLayer } = await load('pack');
const { edgeCover, lengthOf } = await load('skirt');
rmSync(built, { recursive: true, force: true });

const types = { Float32Array, Uint32Array, Uint16Array };
async function measure(name) {
  const [z, x, y] = name.split('-').map(Number);
  const isPack = packed.includes(name);
  const dir = isPack ? join(from, `${z}`, `${x}`, `${y}`) : join(from, name);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const record = (isPack ? manifest : manifest.made)?.layers.ground;
  if (!record) throw new Error('it has no ground');
  const bytes = new Uint8Array(readFileSync(join(dir, record.file)));
  const [part] = (await (isPack ? readLayer : unpackTile)(bytes)).parts;
  const { layer, about } = part;
  const { attributes, index } = layer.geometries[layer.objects[0].geometry];
  const arrayOf = ({ array: { buffer, offset, length, type } }) =>
    new types[type](layer.buffers[buffer], offset, length);
  // The tile's square, in the frame of the block that the mesh is in.
  const half = tileFrame({ z, x, y }).sideM / 2;
  const own = (value, start) => (value - start) / about.place.scale;
  const ring = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ].map(([px, py]) => ({ x: own(px, about.place.x), y: own(py, about.place.y) }));
  const { position, coverEdge } = attributes;
  const sides = edgeCover(
    {
      position: arrayOf(position),
      index: arrayOf(index),
      fade: coverEdge && arrayOf(coverEdge),
    },
    ring,
  );
  return { triangles: layer.sizes.ground.triangles, packedBytes: bytes.length, sides };
}

const out = {};
for (const name of names) {
  try {
    out[name] = await measure(name);
  } catch (error) {
    console.error(`${name}  ${error.message}`);
    process.exitCode = 1;
    continue;
  }
  const { triangles, packedBytes, sides } = out[name];
  if (sides.some(({ bare }) => bare.length)) process.exitCode = 1;
  if (flags.json) continue;
  console.log(`${name}  ${triangles} triangles, ${packedBytes} bytes packed`);
  sides.forEach(({ longM, ground, bare }, i) => {
    const open = [];
    let at = 0;
    for (const [start, end] of [...ground, [longM, longM]]) {
      if (start - at > 0.05) open.push([at, start]);
      at = Math.max(at, end);
    }
    const told = (what, list) =>
      list.length
        ? `; ${what}: ${list.map((ends) => ends.map((end) => end.toFixed(1)).join('-')).join(' ')}`
        : '';
    console.log(
      `  ${['north', 'east ', 'south', 'west '][i]} ${longM.toFixed(1)} m, ground ${lengthOf(ground).toFixed(1)}, ` +
        `with a wall ${(lengthOf(ground) - lengthOf(bare)).toFixed(1)}, without ${lengthOf(bare).toFixed(1)}` +
        told('no ground', open) +
        told('no wall', bare),
    );
  });
}
if (flags.json) console.log(JSON.stringify(out, null, 1));
