import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';
import { manifestPath, parseManifest, type LidarManifest } from '../../dev/lidar/link';
import { boxRing, readAreas, readProject } from './load';

// TASK-589: writes the manifest `/?city=lidar&debug` opens on the dev server (dev/lidar/open.ts).
//   node --experimental-strip-types --import ./bench/register.ts bench/lidar/link.ts
//     [--project <file>] [--las <a.las,b.las>] [--out <file>]
// By default the newest lidar-data/serve/ithaca-lidar-*.cityflows.json, every .las in
// lidar-data/serve/, and a view per area of bench/lidar/areas.json: look.ts's close camera (9 px/m,
// pitch 55°, bearing 20°) over the area's centre. Paths are written relative to the worktree, the
// dev server's root. lidar-data/ is git-ignored: nothing written here is committed.

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
const serve = 'lidar-data/serve';
const inServe = (test: (name: string) => boolean) =>
  readdirSync(serve)
    .filter(test)
    .map((name) => join(serve, name));

const project =
  option('--project') ??
  inServe((name) => /^ithaca-lidar-.*\.cityflows\.json$/.test(name)).sort(
    (a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs,
  )[0];
const las = option('--las')?.split(',') ?? inServe((name) => name.endsWith('.las')).sort();
const out = option('--out') ?? manifestPath;
if (!project) throw new Error(`No ithaca-lidar-*.cityflows.json in ${serve}; give --project`);
for (const file of [project, ...las])
  if (!existsSync(file)) throw new Error(`${file} does not exist`);

const served = (file: string) => {
  const path = relative(process.cwd(), file).replaceAll('\\', '/');
  if (path.startsWith('..'))
    throw new Error(`${file} is outside the worktree the dev server serves`);
  return path;
};
const { city } = readProject(project);
const manifest: LidarManifest = {
  project: served(project),
  las: las.map(served),
  views: Object.fromEntries(
    readAreas().map(({ name, box }) => {
      const ring = boxRing(city, box).slice(0, -1);
      const centre = {
        x: +(ring.reduce((s, p) => s + p.x, 0) / ring.length).toFixed(1),
        y: +(ring.reduce((s, p) => s + p.y, 0) / ring.length).toFixed(1),
      };
      return [name, { centre, zoom: 9, pitch: 55, bearing: 20 }];
    }),
  ),
};
const text = `${JSON.stringify(manifest, null, 2)}\n`;
parseManifest(text);
writeFileSync(out, text);
console.info(
  `${out}: ${manifest.project}, ${las.length} surveys, views ${Object.keys(manifest.views).join(', ')}`,
);
