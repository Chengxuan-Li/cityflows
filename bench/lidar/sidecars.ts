import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import process from 'node:process';
import { classPoints, manifestPath, parseManifest } from '../../dev/lidar/link';
import { classSettings, lidarClasses } from '../../src/importers/lidar/classes';
import { classifySettings } from '../../src/importers/lidar/classify';
import { sidecarOf, surveyFile } from '../../src/importers/lidar/sidecar';
import { closeCanopy } from './canopy';
import { classifyTiled } from './classify-tiled';
import { footprintTest, readAreas, readClassMasks, readCloud, readProject } from './load';
import { ndviFiles, ourClasses, ourClassesSources } from './our-classes';

// TASK-591: our classes beside each survey, for the LiDAR view (src/importers/lidar/sidecar.ts).
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/sidecars.ts
//     [a.las ...] [--project <file>] [--extract <file>] [--out <dir>]
// TASK-592: TASK-590's classes (lidarClasses), as bench/lidar/classes.ts gives them: classify() per
// survey as bench/lidar/run.ts runs it (the same city and OSM extract for the masks, run.ts's files
// by default; its settings, CITYFLOWS_LIDAR's "classify" too; tiled by classify-tiled.ts), then
// TASK-590's step (our-classes.ts; CITYFLOWS_CLASSES for its settings) with the NDVI of the area
// of bench/lidar/areas.json the survey is named after. Writes <out>/<name>.classes.bin,
// .classes.json and .crowns.bin (each point's crown, TASK-582's) (lidar-data/classes/ by default)
// for the surveys given, else every .las in lidar-data/ and lidar-data/serve/ (one a name), and
// adds them to lidar-data/view.json where it lists those surveys. lidar-data/ is git-ignored:
// nothing written here is committed.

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
const refine = {
  ...classSettings,
  ...(JSON.parse(process.env.CITYFLOWS_CLASSES ?? '{}') as Partial<typeof classSettings>),
};
const areas = new Map(readAreas().map((area) => [area.name, area]));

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
  if (!areas.has(name))
    throw new Error(
      `${path}: TASK-590's classes need the NDVI of an area of bench/lidar/areas.json named ${name}`,
    );
  if (!surveys.has(name)) surveys.set(name, path);
}
if (!surveys.size) throw new Error('No .las in lidar-data/ or lidar-data/serve/; name the files');

const common = createHash('sha256');
for (const file of [...ourClassesSources, 'bench/lidar/classify-tiled.ts', projectFile, extract])
  common.update(readFileSync(file));
common.update(JSON.stringify({ settings, refine }));
const version = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
/** What decided a survey's classes: the common sources and its area's NDVI inputs. */
const sourceOf = (name: string) => {
  const hash = common.copy();
  for (const file of ndviFiles(name)) hash.update(readFileSync(file));
  return {
    classifier: 'classify (TASK-580) tiled as bench/lidar/run.ts, refineClasses (TASK-590)',
    version,
    sources: hash.digest('hex'),
  };
};

const { city } = readProject(projectFile);
const masks = readClassMasks(city, extract);
const footprint = footprintTest(masks.footprints);
mkdirSync(out, { recursive: true });
const written = new Map<string, string>();
let totalMs = 0,
  totalBytes = 0;
for (const [name, path] of surveys) {
  const start = performance.now();
  const cloud = readCloud(city, name, path);
  const parts = classifyTiled(cloud, masks, settings);
  // TASK-590's step reads one terrain grid: a survey of several tiles would need it per tile.
  if (parts.length > 1)
    throw new Error(`${path} spans ${parts.length} tiles; TASK-590's classes need it in one`);
  const { refined } = await ourClasses(
    areas.get(name)!,
    cloud,
    parts[0]!,
    masks,
    footprint,
    refine,
  );
  const { code, crown } = refined;
  const sidecar = sidecarOf(basename(path), code, sourceOf(name), lidarClasses, crown);
  const table = join(out, `${name}.classes.json`).replaceAll('\\', '/');
  writeFileSync(classPoints(table), code);
  writeFileSync(
    join(out, sidecar.crowns!.file),
    new Uint8Array(crown.buffer, crown.byteOffset, crown.byteLength),
  );
  writeFileSync(table, `${JSON.stringify(sidecar, null, 2)}\n`);
  written.set(path.replaceAll('\\', '/'), table);
  const ms = performance.now() - start;
  totalMs += ms;
  totalBytes += code.length + crown.byteLength;
  console.info(
    `${table}: ${cloud.count.toLocaleString('en')} points, ${sidecar.crowns!.count} crowns in ` +
      `${(ms / 1000).toFixed(1)} s, ` +
      Object.entries(sidecar.counts)
        .map(([code, n]) => `${code} ${n}`)
        .join(', '),
  );
}
console.info(
  `${written.size} surveys in ${(totalMs / 1000).toFixed(1)} s, ${(totalBytes / 1e6).toFixed(1)} MB of classes and crowns`,
);
await closeCanopy();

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
