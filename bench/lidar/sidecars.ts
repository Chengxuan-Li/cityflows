import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import process from 'node:process';
import { classPoints, manifestPath, parseManifest } from '../../dev/lidar/link';
import { lonLatToLocal } from '../../src/geo/projection';
import { classifySettings, type Cloud } from '../../src/importers/lidar/classify';
import { readLas } from '../../src/importers/lidar/las';
import { asprsTable, sidecarOf, surveyFile } from '../../src/importers/lidar/sidecar';
import { utmToLonLat } from '../../src/importers/lidar/utm';
import { classifyTiled } from './classify-tiled';
import { readMasks, readProject, ZONE } from './load';

// TASK-591: our classes beside each survey, for the LiDAR view (src/importers/lidar/sidecar.ts).
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/sidecars.ts
//     [a.las ...] [--project <file>] [--extract <file>] [--out <dir>]
// classify() per survey exactly as bench/lidar/run.ts runs it: the same city and OSM extract for
// the masks (run.ts's files by default), its settings (CITYFLOWS_LIDAR's "classify" too), whole
// or in tiles (classify-tiled.ts). Writes <out>/<name>.classes.bin and .classes.json
// (lidar-data/classes/ by default) for the surveys given, else every .las in lidar-data/ and
// lidar-data/serve/ (one a name), and adds them to lidar-data/view.json where it lists those
// surveys. lidar-data/ is git-ignored: nothing written here is committed.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const projectFile = option('--project') ?? 'lidar-data/ithaca/ithaca.cityflows.json';
const extract = option('--extract') ?? 'lidar-data/ithaca/ithaca-city.osm';
const out = option('--out') ?? 'lidar-data/classes';
const given = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const tuning = JSON.parse(process.env.CITYFLOWS_LIDAR ?? '{}') as {
  classify?: Partial<typeof classifySettings>;
};
const settings = { ...classifySettings, ...tuning.classify };

const surveys = new Map<string, string>();
for (const path of given.length
  ? given
  : ['lidar-data', 'lidar-data/serve'].flatMap((dir) =>
      existsSync(dir)
        ? readdirSync(dir)
            .filter((name) => surveyFile(name)?.kind === 'las')
            .map((name) => join(dir, name))
        : [],
    )) {
  const name = surveyFile(basename(path))?.survey;
  if (!name || surveyFile(basename(path))!.kind !== 'las') throw new Error(`${path} is not a .las`);
  if (!surveys.has(name)) surveys.set(name, path);
}
if (!surveys.size) throw new Error('No .las in lidar-data/ or lidar-data/serve/; name the files');

const hash = createHash('sha256');
for (const file of [
  'src/importers/lidar/classify.ts',
  'bench/lidar/classify-tiled.ts',
  projectFile,
  extract,
])
  hash.update(readFileSync(file));
hash.update(JSON.stringify(settings));
const source = {
  classifier: 'classify (TASK-580), tiled as bench/lidar/run.ts',
  version: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
  sources: hash.digest('hex'),
};

const { city } = readProject(projectFile);
const masks = readMasks(city, extract);
mkdirSync(out, { recursive: true });
const written = new Map<string, string>();
let totalMs = 0,
  totalBytes = 0;
for (const [name, path] of surveys) {
  const start = performance.now();
  const las = readLas(new Uint8Array(readFileSync(path)));
  const x = new Float64Array(las.count),
    y = new Float64Array(las.count);
  for (let i = 0; i < las.count; i++) {
    const p = lonLatToLocal(city.geo!, utmToLonLat(ZONE, las.x[i]!, las.y[i]!));
    x[i] = p.x;
    y[i] = p.y;
  }
  const cloud: Cloud = {
    count: las.count,
    x,
    y,
    z: las.z,
    numberOfReturns: las.numberOfReturns,
    returnNumber: las.returnNumber,
    survey: las.classification,
  };
  const { classes } = classifyTiled(cloud, masks, settings)[0]!;
  const sidecar = sidecarOf(basename(path), classes, source, asprsTable);
  const table = join(out, `${name}.classes.json`).replaceAll('\\', '/');
  writeFileSync(classPoints(table), classes);
  writeFileSync(table, `${JSON.stringify(sidecar, null, 2)}\n`);
  written.set(path.replaceAll('\\', '/'), table);
  const ms = performance.now() - start;
  totalMs += ms;
  totalBytes += classes.length;
  console.info(
    `${table}: ${las.count.toLocaleString('en')} points in ${(ms / 1000).toFixed(1)} s, ` +
      Object.entries(sidecar.counts)
        .map(([code, n]) => `${code} ${n}`)
        .join(', '),
  );
}
console.info(
  `${written.size} surveys in ${(totalMs / 1000).toFixed(1)} s, ${(totalBytes / 1e6).toFixed(1)} MB of classes`,
);

// The link's manifest names the sidecars of its surveys when it has them all.
if (existsSync(manifestPath)) {
  const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));
  const tables = manifest.las.map(
    (las) => written.get(las) ?? join(out, `${surveyFile(basename(las))!.survey}.classes.json`),
  );
  if (tables.every((table) => existsSync(table) && existsSync(classPoints(table)))) {
    const text = `${JSON.stringify({ ...manifest, classes: tables.map((t) => t.replaceAll('\\', '/')) }, null, 2)}\n`;
    parseManifest(text);
    writeFileSync(manifestPath, text);
    console.info(`${manifestPath}: classes for its ${tables.length} surveys`);
  } else console.info(`${manifestPath} not changed: not every survey it lists has its classes`);
}
