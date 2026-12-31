import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  DAY_BLOCK_TILES,
  dayPartFiles,
  decodeDayNetwork,
  decodeDaySlice,
  roadBlocks,
  type DaySlice,
} from '../src/tiled/day';
import { MAP_KIND } from '../src/tiled/detail';
import { arraysOf, decodeTiled } from '../src/tiled/format';

// TASK-734: a day's traffic join (bench/region-traffic.ts --day) with the day's parts by block
// (src/tiled/day.ts `dayPartFiles`), so that the page reads the cars in view first. The join's
// files stay as they are (hard links: the network and the slices are read whole after the parts)
// and its manifest names the parts (`day.parts`). The new join is written under <root>/traffic/
// named by its hash as bench/tiles-pack.ts names a join it copies in.
//   node --experimental-transform-types --import ./bench/register.ts bench/day-parts.ts
//     --from <join dir> --root <tiles root> [--block <map tiles a side>, DAY_BLOCK_TILES]
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
const from = option('from');
const root = option('root');
if (!from || !root)
  throw new Error('Usage: bench/day-parts.ts --from <join dir> --root <tiles root>');
const blockTiles = Number(option('block') ?? DAY_BLOCK_TILES);
const t0 = performance.now();
const read = (path: string) => decodeTiled(gunzipSync(readFileSync(`${from}/${path}`)));
const manifest = JSON.parse(readFileSync(`${from}/manifest.json`, 'utf8')) as {
  counts: { roads: number };
  day?: Record<string, unknown> & { slices: number };
  files: Record<string, unknown>;
};
if (!manifest.day) throw new Error(`${from}: not a day's join`);
const network = decodeDayNetwork(read('core.bin.gz'));
const tileOfRoad = new Array<string>(network.roadFreeFlowS.length);
for (const name of readdirSync(`${from}/map`)) {
  const file = read(`map/${name}`);
  if (file.kind !== MAP_KIND) throw new Error(`map/${name}: not a map tile`);
  const key = name.replace('.bin.gz', '');
  for (const r of arraysOf(file, { road: Int32Array }).road) tileOfRoad[r] = key;
}
for (let r = 0; r < tileOfRoad.length; r++)
  if (tileOfRoad[r] === undefined) throw new Error(`Road ${r} is in no map tile`);
const { blocks, blockOf } = roadBlocks(tileOfRoad, blockTiles);

const tmp = `${root}/traffic/.day-parts-${process.pid}`;
rmSync(tmp, { recursive: true, force: true });
const listOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => `${d.parentPath}/${d.name}`.replaceAll('\\', '/').slice(dir.length + 1))
    .sort();
for (const f of listOf(from)) {
  if (f === 'manifest.json') continue;
  mkdirSync(`${tmp}/${f}`.replace(/\/[^/]+$/, ''), { recursive: true });
  linkSync(`${from}/${f}`, `${tmp}/${f}`);
}
function* slices(): Generator<DaySlice> {
  for (let k = 0; k < manifest.day!.slices; k++)
    yield decodeDaySlice(read(`day/${k}.bin.gz`), network);
}
let files = 0;
let bytes = 0;
for (const { path, raw } of dayPartFiles(network, slices(), blocks, blockOf, blockTiles)) {
  const gz = gzipSync(raw, { level: 9 });
  mkdirSync(`${tmp}/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(`${tmp}/${path}`, gz);
  files++;
  bytes += gz.length;
}
manifest.day.parts = { blockTiles, blocks: blocks.length, files, bytes };
writeFileSync(`${tmp}/manifest.json`, JSON.stringify(manifest, null, 1));
// The join's hash as bench/tiles-pack.ts takes it.
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const list = listOf(tmp);
const hash = sha256(list.map((f) => `${f} ${sha256(readFileSync(`${tmp}/${f}`))}`).join('\n'));
const dir = `${root}/traffic/${hash.slice(0, 16)}`;
if (existsSync(dir)) rmSync(tmp, { recursive: true });
else renameSync(tmp, dir);
console.info(
  JSON.stringify({ path: `traffic/${hash.slice(0, 16)}/`, sha256: hash, files: list.length }),
);
console.info(
  `${files} part files (${blocks.length} blocks of ${blockTiles} map tiles a side), ${(bytes / 1e6).toFixed(1)} MB gz, in ${((performance.now() - t0) / 1000).toFixed(0)} s`,
);
