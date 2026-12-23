import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { firstDifference } from '../src/network/cell-compile';
import { compile } from '../src/network/compile';
import { nodeExtras } from '../src/network/junctions';
import type { CompileResult } from '../src/network/types';
import { openProject } from '../src/project/open';
import { compileParallel } from './parallel-compile';

// bench/parallel-compile.ts against `compile(city, () => {})` on a place's archive (a folder with
// core.cityflows.json.gz and its tiles): the compiled city deep-equal (`firstDifference`), each
// node's corners too, the notes equal as sets (the cell compile gives them in cell order).
// Usage: node --max-old-space-size=60000 --experimental-strip-types --import ./bench/register.ts \
//   bench/parallel-compile-check.ts <dir> [--workers 16] [--rings 4] [--cell 2000] [--no-whole]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const dir = args[0]!;
const open = async () => {
  const read = (f: string) => gunzipSync(readFileSync(`${dir}/${f}.gz`)).toString('utf8');
  const opened = await openProject(read('core.cityflows.json'), { tile: async (f) => read(f) });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  return opened.project.city;
};
const seconds = (t: number) => ((performance.now() - t) / 1000).toFixed(1);
const gb = () => (process.memoryUsage().rss / 1e9).toFixed(1);

let t = performance.now();
const parallel = await compileParallel(await open(), () => {}, undefined, {
  workers: Number(option('workers') ?? 16),
  rings: Number(option('rings') ?? 4),
  cellM: Number(option('cell') ?? 2000),
  lap: (what) => console.info(`  ${what}: ${seconds(t)} s, rss ${gb()} GB`),
});
const parallelS = seconds(t);
console.info(`parallel: ${parallelS} s, ok ${parallel.ok}`);
if (args.includes('--no-whole')) process.exit(0);

t = performance.now();
const whole = compile(await open(), () => {});
const wholeS = seconds(t);
console.info(`whole: ${wholeS} s, ok ${whole.ok}`);

const notes = (r: CompileResult) => r.diagnostics.map((d) => JSON.stringify(d)).sort();
const notesDiff = firstDifference(notes(parallel), notes(whole), 'diagnostics');
let diff: string | null = notesDiff;
if (!diff && parallel.ok && whole.ok) {
  diff = firstDifference(parallel.compiled, whole.compiled, 'compiled');
  if (!diff)
    for (let n = 0; n < whole.compiled.nodes.length && !diff; n++)
      diff = firstDifference(
        nodeExtras(parallel.compiled.nodes[n]!),
        nodeExtras(whole.compiled.nodes[n]!),
        `extras[${n}]`,
      );
}
console.info(
  `${dir.split(/[\\/]/).at(-1)}: ${diff ? `DIFFERS at ${diff}` : 'deep-equal'}; parallel ${parallelS} s, whole ${wholeS} s`,
);
process.exit(diff ? 1 : 0);
