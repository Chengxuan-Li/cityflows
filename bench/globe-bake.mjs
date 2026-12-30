// Prototype (not for main): builds the near detail of zoom-14 tiles in node, by the modules of the
// page's worker (dev/globe/bake.ts, bake-pack.ts), and writes a packed file a layer and a manifest a tile.
//   node bench/globe-bake.mjs <out-dir> <14/x/y> [...] [options]
// for example
//   node bench/globe-bake.mjs C:/bakes 14/8549/5695 --jobs 2
// Options:
//   --packs            writes street packs instead (dev/globe/street-pack.ts), see below
//   --from <file>      reads tiles from a file too: one at the start of each line, `#` for a remark
//   --jobs <n>         tiles at a time (1)
//   --heap <MB>        the heap limit of the process that makes a tile (4096, as a page has)
//   --minutes <n>      ends the process of a tile that takes longer, and records it as failed (15)
//   --leave-incomplete leaves the tiles as they are that lack a layer since an earlier run
//   --layers <a,b>     only these layers
//   --heights <from>   `mapterhorn`, or `synthetic` for low waves (mapterhorn)
//   --release <name>   Overture's release (the page's)
//   --store <dir>      keeps what is fetched, for the next run (a folder among the temporary files)
//   --requests <n>     requests to the public servers at a time, all jobs together (4)
// A tile's files are in <out-dir>/14-x-y; `manifest.json` is written last, and names the sources of the data
// and their licences, as the head of the output does. The files are a prototype's, not for publication. The
// same command again goes on where a run stopped: a tile made of the same facts, heights, versions, rules
// and options is skipped if its files are there, one that failed or lacks a layer is tried once more. One
// from which the importer leaves out the same each time (car parks) is as whole as it can
// be: it counts as made, and its line and its manifest (`errors`, `lasting`) name what is left out. Each
// tile is made in a process of its own, so that its memory is told apart, and one that runs out of it ends
// nothing else. Only the first process reads the network. The exit code is 1 if a tile failed or lacks a
// layer, also one that was left as it was.
// With `--packs` a tile's files are in <out-dir>/14/x/y: what a page may fetch in place of building it, and
// the same files, byte for byte, for the same tile and commit, whenever and in whatever folder they are baked.
// On another machine they hold the same, but the compressed bytes may still differ between builds of zlib.
// A tile that lacks something gets no pack: its line says what, and it is made again the next time. What it
// took is in its line alone. Nor does one that has more of something than a page takes from a host
// (dev/globe/near-limits.ts), though it lacks nothing: its line says `past a limit`, and of what, and it has a
// count of its own. That is no fault, and the same each time: a page builds the tile itself, and the exit code
// does not go by it.
import { execFileSync, fork } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GCProfiler, getHeapStatistics } from 'node:v8';
import { gunzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(import.meta.url);

/** Writes a file so that it is there whole or not at all. Several runs may share a store: what is not whole
 * yet has a name of its own in each process. */
function writeWhole(path, bytes) {
  const part = `${path}.${process.pid}.part`;
  writeFileSync(part, bytes);
  renameSync(part, path);
}

// --- The process that makes one tile ---

async function child() {
  const { bundle, tile, options, dir, packs } = await new Promise((done) =>
    process.once('message', done),
  );
  const { bakePack, bakeTile } = await import(pathToFileURL(bundle).href);
  // The first process went away: nobody waits for this tile.
  process.on('disconnect', () => process.exit(1));
  const asked = new Map();
  process.on('message', ({ id, bytes, error, permanent }) => {
    const { done, failed } = asked.get(id);
    asked.delete(id);
    if (error === undefined) done(bytes);
    else failed(Object.assign(new Error(error), { permanent }));
  });
  let next = 0;
  const ask = (theme, at) =>
    new Promise((done, failed) => {
      asked.set(++next, { done, failed });
      process.send({ id: next, theme, tile: at });
    });
  const reads = {
    facts: async (theme, at) => {
      const bytes = await ask(theme, at);
      // An array buffer of its own: the message's may be larger.
      return bytes && new Uint8Array(bytes).buffer;
    },
    heights: (at) => ask('heights', at),
  };

  // Every collection tells the heap before and after it. Between two of them it only grows, so the most
  // that was ever used is seen.
  const profiler = new GCProfiler();
  profiler.start();
  const outcome = {};
  try {
    outcome.made = await (packs ? bakePack : bakeTile)(tile, options, reads, (file, bytes) =>
      writeWhole(join(dir, file), bytes),
    );
  } catch (error) {
    console.error(error);
    outcome.error = String(error?.message ?? error);
  }
  const { statistics } = profiler.stop();
  const used = ({ heapStatistics }) => heapStatistics.usedHeapSize;
  const most = (list) => list.reduce((a, b) => Math.max(a, b), 0);
  outcome.memory = {
    peakHeap: most([
      getHeapStatistics().used_heap_size,
      ...statistics.map(({ beforeGC }) => used(beforeGC)),
    ]),
    peakLive: most(
      statistics
        .filter(({ gcType }) => /^MarkSweep/.test(gcType))
        .map(({ afterGC }) => used(afterGC)),
    ),
    peakRss: process.resourceUsage().maxRSS * 1024,
  };
  const { user, system } = process.cpuUsage();
  outcome.cpuMs = (user + system) / 1000;
  process.send({ outcome }, () => process.exit(0));
}

// --- The first process ---

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

/** The baker and all it imports as one file, which a process loads in a fraction of a second. */
async function bundled(dir) {
  const { build } = await import('vite');
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    // The job looks for objects that are nowhere only then.
    define: { 'import.meta.env.DEV': 'true' },
    build: {
      ssr: 'dev/globe/bake-pack.ts',
      outDir: dir,
      minify: false,
      copyPublicDir: false,
      target: 'node22',
      rolldownOptions: { output: { entryFileNames: 'bake.mjs' } },
    },
  });
  return join(dir, 'bake.mjs');
}

/** A tile of facts is waited for no longer than this, milliseconds. */
const FACTS_MS = 120_000;

/** Lets `limit` pieces of work run at a time. */
function gate(limit) {
  const waiting = [];
  let running = 0;
  return async (work) => {
    if (running >= limit) await new Promise((go) => waiting.push(go));
    else running++;
    try {
      return await work();
    } finally {
      if (waiting.length) waiting.shift()();
      else running--;
    }
  };
}

/** What tiles are made of: from the folder `store`, else from the public servers, which it then keeps. A
 * file without a byte says that there is no such tile. */
function reader(
  { Fetcher, HEIGHTS, OutOfTime, factsSound, heightFile, heightPixels, withRetries },
  release,
  store,
  requests,
) {
  const facts = join(store, `overture-${release}`),
    heights = join(store, `mapterhorn-${HEIGHTS}`);
  for (const dir of [facts, heights]) mkdirSync(dir, { recursive: true });
  const nameOf = ({ z, x, y }) => `${z}-${x}-${y}`;
  const kept = (path) => (existsSync(path) ? readFileSync(path) : undefined);
  const open = (bytes) => (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  const pathOf = (theme, tile) => join(facts, `${theme}-${nameOf(tile)}`);
  const fetcher = new Fetcher(release, 1, {
    read: () => undefined,
    write: (theme, tile, packed) =>
      writeWhole(pathOf(theme, tile), new Uint8Array(packed ?? new ArrayBuffer(0))),
    again: () => {},
  });
  const inTurn = gate(requests);
  const fetchHeights = async (tile) => {
    const { z, x, y } = tile;
    const response = await fetch(`https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, {
      signal: AbortSignal.timeout(60_000),
    });
    const body = new Uint8Array(await response.arrayBuffer());
    let bytes;
    try {
      bytes = heightFile(response.status, body);
    } catch (error) {
      throw new Error(`height tile ${z}/${x}/${y}: ${error.message}`);
    }
    writeWhole(join(heights, `${nameOf(tile)}.webp`), bytes);
  };
  const fetchFacts = async (theme, tile) => {
    // This reason has the fetcher open the archive anew, should its header be what hangs.
    const late = new AbortController();
    const limit = setTimeout(() => late.abort(new OutOfTime(FACTS_MS)), FACTS_MS);
    try {
      await fetcher.get(theme, tile, late.signal);
    } finally {
      clearTimeout(limit);
    }
  };
  /** Whether what was kept before can be used. */
  const sound = (bytes, high) => {
    try {
      if (!bytes.length) return true;
      if (!high) return factsSound(open(bytes));
      heightPixels(bytes);
      return true;
    } catch {
      return false;
    }
  };
  /** The files this process has written or looked through. */
  const known = new Set();
  /** Several tiles ask for the same one at a time: it is fetched once. */
  const coming = new Map();
  return async (theme, tile) => {
    const high = theme === 'heights';
    const path = high ? join(heights, `${nameOf(tile)}.webp`) : pathOf(theme, tile);
    if (!known.has(path) && existsSync(path) && !sound(readFileSync(path), high)) rmSync(path);
    if (!existsSync(path)) {
      const load =
        coming.get(path) ??
        inTurn(() =>
          withRetries(() => (high ? fetchHeights(tile) : fetchFacts(theme, tile))),
        ).finally(() => coming.delete(path));
      coming.set(path, load);
      await load;
    }
    known.add(path);
    const bytes = kept(path);
    if (!bytes) throw new Error(`${theme} ${nameOf(tile)} came and was not kept`);
    return bytes.length ? (high ? bytes : open(bytes)) : undefined;
  };
}

/** Makes one tile in a process of its own. */
function bakeApart({ bundle, tile, options, dir, packs, heapMb, minutes, read }) {
  return new Promise((done) => {
    const made = fork(script, ['--child'], {
      execArgv: [`--max-old-space-size=${heapMb}`],
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
    });
    let outcome,
      full = false,
      late = false;
    const limit = setTimeout(() => {
      late = true;
      made.kill('SIGKILL');
    }, minutes * 60_000);
    made.stderr.on('data', (chunk) => {
      full ||= /heap out of memory|heap limit/i.test(String(chunk));
      process.stderr.write(chunk);
    });
    const send = (message) => made.connected && made.send(message, () => {});
    made.on('message', (message) => {
      if (message.outcome) return void (outcome = message.outcome);
      const { id, theme, tile: at } = message;
      read(theme, at).then(
        (bytes) => send({ id, bytes }),
        (error) => send({ id, error: String(error?.message ?? error) }),
      );
    });
    made.on('error', (error) => {
      clearTimeout(limit);
      done({ error: `the process did not start: ${error.message}` });
    });
    made.on('close', (code, signal) => {
      clearTimeout(limit);
      const error = late
        ? `not made within ${minutes} min`
        : full
          ? `out of memory at a heap of ${heapMb} MB`
          : `the process ended with ${signal ?? `code ${code}`}`;
      done(outcome ?? { error });
    });
    send({ bundle, tile, options, dir, packs });
  });
}

/** A manifest to be read by people too: what the page keeps of a tile, thousands of numbers, is a line each. */
function textOf(manifest) {
  const { uses, lanes } = manifest.made ?? {};
  const whole = { uses, lanes };
  const text = JSON.stringify(
    manifest,
    (name, value) => (value && value === whole[name] ? `<${name}>` : value),
    2,
  );
  return `${text.replace(/"<(uses|lanes)>"/g, (_, name) => JSON.stringify(whole[name]))}\n`;
}

const mb = (bytes = 0) => (bytes / 1e6).toFixed(1);
function lineOf({ tile, state, made, error, memory, commit, clean }, skipped, head) {
  if (state === 'failed') return `${tile}  failed: ${error}`;
  const lacks = [...(made.ok ? [] : ['not whole']), ...made.errors];
  if (skipped)
    return [
      `${tile}  is there`,
      ...(commit === head ? [] : [`made at ${commit.slice(0, 8)}`]),
      ...(clean ? [] : ['made from a changed tree']),
      ...lacks,
    ].join(', ');
  const packed = Object.values(made.layers).reduce((sum, layer) => sum + layer.packedBytes, 0);
  return [
    `${tile}  ${(made.ms.whole / 1000).toFixed(1)} s`,
    `${mb(packed)} MB packed`,
    `heap ${mb(memory?.peakHeap)} MB`,
    ...lacks,
    ...made.warnings,
  ].join(', ');
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
function packLineOf({ tile, state, skipped, why, manifest, outcome }) {
  if (state === 'failed') return `${tile}  failed: ${why.join(', ')}`;
  const { made, memory } = outcome ?? {};
  const files = Object.entries(manifest?.layers ?? {});
  return [
    `${tile}  ${skipped ? 'is there' : seconds(made.ms.whole)}`,
    ...(manifest ? [] : [state === 'past' ? 'no pack: past a limit' : 'no pack']),
    ...(made ? [`${seconds(made.ms.build)} of it the build`] : []),
    ...files.map(([name, record]) => `${name} ${record ? `${record.bytes} B` : 'empty'}`),
    ...(memory ? [`heap ${mb(memory.peakHeap)} MB`] : []),
    ...why,
    ...(made?.warnings ?? []),
  ].join(', ');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      packs: { type: 'boolean', default: false },
      from: { type: 'string' },
      jobs: { type: 'string', default: '1' },
      heap: { type: 'string', default: '4096' },
      'leave-incomplete': { type: 'boolean', default: false },
      minutes: { type: 'string', default: '15' },
      layers: { type: 'string' },
      heights: { type: 'string', default: 'mapterhorn' },
      release: { type: 'string' },
      store: { type: 'string', default: join(tmpdir(), 'cityflows-globe-bake') },
      requests: { type: 'string', default: '4' },
    },
  });
  const [out, ...names] = positionals;
  if (!out || (!names.length && !values.from))
    throw new Error('usage: node bench/globe-bake.mjs <out-dir> <14/x/y> [...] [--from <file>]');
  const [jobs, heapMb, requests, minutes] = ['jobs', 'heap', 'requests', 'minutes'].map((name) => {
    const value = Number(values[name]);
    if (!Number.isInteger(value) || value < 1)
      throw new Error(`--${name} is a whole number from 1`);
    return value;
  });
  if (!['mapterhorn', 'synthetic'].includes(values.heights))
    throw new Error('--heights is mapterhorn or synthetic');
  const { packs } = values;
  if (packs && (values.layers !== undefined || values['leave-incomplete']))
    throw new Error('a pack has all its layers, or there is none');
  for (const dir of [out, values.store]) {
    const from = relative(root, resolve(dir));
    if (!from.startsWith('..') && !isAbsolute(from))
      throw new Error('what is fetched and baked belongs outside the repository');
  }

  const built = join(root, 'node_modules', '.globe-bake', String(process.pid));
  process.on('exit', () => rmSync(built, { recursive: true, force: true }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'])
    process.on(signal, () => process.exit(130));
  const bundle = await bundled(built);
  const baker = await import(pathToFileURL(bundle).href);

  const tiles = baker.tilesIn(
    [...names, values.from ? readFileSync(values.from, 'utf8') : ''].join('\n'),
  );
  const options = {
    release: values.release ?? baker.pageRelease,
    heights: values.heights,
    layers: baker.layersNamed(values.layers),
  };
  const maker = {
    commit: git('rev-parse', 'HEAD'),
    clean: git('status', '--porcelain') === '',
    node: process.version,
    heapLimitMb: heapMb,
  };
  const read = reader(baker, options.release, resolve(values.store), requests);
  const dirOf = (tile) =>
    packs
      ? dirname(join(resolve(out), baker.packPath(tile)))
      : join(resolve(out), `${tile.z}-${tile.x}-${tile.y}`);
  const manifestOf = (tile) => join(dirOf(tile), 'manifest.json');
  /** Takes away what an earlier bake left of a tile: the manifest first, since it vouches for the rest. */
  const empty = (tile) => {
    const dir = dirOf(tile);
    rmSync(manifestOf(tile), { force: true });
    for (const name of readdirSync(dir))
      if (/\.pack(\.\d+\.part)?$/.test(name)) rmSync(join(dir, name));
  };

  for (const line of baker.sourceLines(baker.sourcesOf(options))) console.log(line);
  let n = 0;
  const say = (line) => console.log(`${++n}/${tiles.length}  ${line}`);
  const found = (tile) => {
    if (!existsSync(manifestOf(tile))) return undefined;
    const manifest = JSON.parse(readFileSync(manifestOf(tile), 'utf8'));
    const sizeOf = (file) => statSync(join(dirOf(tile), file), { throwIfNoEntry: false })?.size;
    return (packs ? baker.hasPackFiles : baker.hasItsFiles)(manifest, sizeOf)
      ? manifest
      : undefined;
  };
  const bake = async (tile) => {
    const dir = dirOf(tile);
    mkdirSync(dir, { recursive: true });
    empty(tile);
    return bakeApart({ bundle, tile, options, dir, packs, heapMb, minutes, read });
  };
  const counts = packs
    ? await baker.bakePacks(
        tiles,
        options,
        maker,
        {
          ...{ found, bake },
          keep: (tile, text) => writeWhole(manifestOf(tile), text),
          tell: (news) => say(packLineOf(news)),
        },
        { jobs },
      )
    : await baker.bakeAll(
        tiles,
        options,
        maker,
        {
          ...{ found, bake },
          keep: (tile, manifest) => {
            if (manifest.state === 'failed') empty(tile);
            writeWhole(manifestOf(tile), textOf(manifest));
          },
          tell: (manifest, skipped) => say(lineOf(manifest, skipped, maker.commit)),
        },
        { jobs, leaveIncomplete: values['leave-incomplete'] },
      );
  const { made, incomplete, past, failed, skipped } = counts;
  console.log(
    [
      `${made} made, ${incomplete} incomplete`,
      ...(packs ? [`${past} past a limit`] : []),
      `${failed} failed; ${skipped} of them were there`,
    ].join(', '),
  );
  process.exitCode = incomplete || failed ? 1 : 0;
}

if (process.argv[2] === '--child') await child();
else
  await main().catch((error) => {
    console.error(`globe-bake: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  });
