import { createHash, type Hash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { compile } from '../src/network/compile';
import { nodeExtras } from '../src/network/junctions';
import type { CompileResult } from '../src/network/types';
import { openProject } from '../src/project/open';
import { dropDanglingPortals } from './joined-place';
import { compileParallel } from './parallel-compile';

// A compiled city's fingerprint, for a deep-equal check of two compiles too large for one
// process (bench/parallel-compile-check.ts holds both): per top-level field of the compiled
// city a hash per array element (else one hash), each node's corners (`nodeExtras`), and the
// notes as a sorted multiset. Maps and sets hash by their entries, typed arrays by their values,
// undefined keys as absent (as `firstDifference` and JSON see them).
// Usage: node --max-old-space-size=90000 --experimental-strip-types --import ./bench/register.ts \
//   bench/compile-fingerprint.ts <dir> <out.json> [--parallel <workers>]
//   bench/compile-fingerprint.ts --compare <a.json> <b.json>

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};

const replacer = (_key: string, value: unknown) =>
  value instanceof Map
    ? { $map: [...value.entries()] }
    : value instanceof Set
      ? { $set: [...value] }
      : ArrayBuffer.isView(value)
        ? { $typed: Array.from(value as unknown as ArrayLike<number>) }
        : value;
/** `value` into `into` a piece at a time, as `JSON.stringify(value, replacer)` would hold it, for
 * values whose JSON passes V8's longest string (a whole compile's spatial index and id maps). */
function feed(into: Hash, value: unknown): void {
  if (value instanceof Map || value instanceof Set) {
    into.update(value instanceof Map ? '{"$map":[' : '{"$set":[');
    let first = true;
    for (const entry of value) {
      if (!first) into.update(',');
      first = false;
      feed(into, entry);
    }
    into.update(']}');
  } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    // By its bytes (a large one passes the longest array), with its kind.
    const view = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
    into.update(`{"$typed":${view.constructor.name}:`);
    into.update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    into.update('}');
  } else if (Array.isArray(value)) {
    into.update('[');
    value.forEach((item, i) => {
      if (i) into.update(',');
      feed(into, item === undefined || typeof item === 'function' ? null : item);
    });
    into.update(']');
  } else if (value !== null && typeof value === 'object') {
    into.update('{');
    let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === 'function') continue;
      if (!first) into.update(',');
      first = false;
      into.update(`${JSON.stringify(key)}:`);
      feed(into, item);
    }
    into.update('}');
  } else into.update(JSON.stringify(value, replacer) ?? 'undefined');
}
const hash = (value: unknown) => {
  const into = createHash('sha256');
  try {
    into.update(JSON.stringify(value, replacer) ?? 'undefined');
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    feed(into, value);
  }
  return into.digest('base64').slice(0, 16);
};

if (args[0] === '--compare') {
  const a = JSON.parse(readFileSync(args[1]!, 'utf8')) as Record<string, string[] | string>;
  const b = JSON.parse(readFileSync(args[2]!, 'utf8')) as Record<string, string[] | string>;
  let differs = 0;
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[key],
      y = b[key];
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) {
        console.info(`${key}: length ${x.length} != ${y.length}`);
        differs++;
      }
      const at = x.findIndex((h, i) => h !== y[i]);
      if (at >= 0) {
        console.info(
          `${key}[${at}] differs (${x.filter((h, i) => h !== y[i]).length} of ${x.length})`,
        );
        differs++;
      }
    } else if (JSON.stringify(x) !== JSON.stringify(y)) {
      console.info(`${key} differs`);
      differs++;
    }
  }
  console.info(differs ? `${differs} fields differ` : 'fingerprints equal');
  process.exit(differs ? 1 : 0);
}

const [dir, out] = args;
const t0 = performance.now();
const seconds = () => ((performance.now() - t0) / 1000).toFixed(1);
const read = (f: string) => gunzipSync(readFileSync(`${dir}/${f}.gz`)).toString('utf8');
const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
console.info(
  `open: ${seconds()} s; dropped ${dropDanglingPortals(opened.project.city)} dangling portals`,
);
const memory = () => {
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  const gb = (n: number) => (n / 1e9).toFixed(1);
  return `rss ${gb(rss)} GB (heap ${gb(heapUsed)}, buffers ${gb(arrayBuffers)})`;
};
const workers = option('parallel');
const result: CompileResult = workers
  ? await compileParallel(opened.project.city, () => {}, undefined, {
      workers: Number(workers),
      lap: (what) =>
        console.info(
          `  ${what}: ${seconds()} s, ${memory()}, peak ${(process.resourceUsage().maxRSS / 1e6).toFixed(1)} GB`,
        ),
    })
  : compile(opened.project.city, () => {});
console.info(
  `compile (${workers ? `parallel, ${workers} workers` : 'whole'}): ${seconds()} s, ok ${result.ok}, rss ${(process.memoryUsage().rss / 1e9).toFixed(1)} GB, peak ${(process.resourceUsage().maxRSS / 1e6).toFixed(1)} GB`,
);
const print: Record<string, string[] | string> = {
  ok: String(result.ok),
  diagnostics: result.diagnostics.map((d) => hash(d)).sort(),
};
if (result.ok) {
  for (const [key, value] of Object.entries(result.compiled))
    try {
      print[`compiled.${key}`] = Array.isArray(value) ? value.map(hash) : hash(value);
    } catch (error) {
      // Kept, so the other fields still compare; two prints that both fail here differ.
      console.info(`compiled.${key}: not hashed (${String(error)})`);
      print[`compiled.${key}`] = `not hashed: ${Math.random()}`;
    }
  print.extras = result.compiled.nodes.map((node) => hash(nodeExtras(node)));
}
writeFileSync(out!, JSON.stringify(print));
console.info(
  `fingerprint: ${seconds()} s -> ${out}; peak rss ${(process.resourceUsage().maxRSS / 1e6).toFixed(1)} GB`,
);
