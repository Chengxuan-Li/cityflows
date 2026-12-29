import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { freemem } from 'node:os';
import process from 'node:process';
import { builderVersion, optionsOf } from './tiles-pool';

// Large regions, Stage 1: a region imported by unit (one project a shard: `z10-X-Y` or `z11-X-Y`,
// its square and a margin, all in one frame) built into packs. Each unit is built in a process of
// its own, one after another (the 3D tiles, the far layer and the coarse L2 tiles; the layers;
// its pack), up to --parallel units at once, the largest first, the next as one finishes and while
// the machine has --worker-gb more than 24 GB free. A unit opens once a step; the tiles depend on
// their unit's input alone, so the order does not matter. The release (the join) is then made
// with bench/tiles-pack.ts --release-only.
// Usage:
//   node --experimental-transform-types --import ./bench/register.ts bench/tiles-units.ts \
//     --projects <dir of units> --out <dir> [--root <dir>] [--place a2] [--parallel 6]
//     [--worker-gb 30] [--workers <per unit>] [--osm-date 2026-12-15] [--only z11-1077-692,...]
//     [--layers <list>] [--heap-gb <GB>] [--facts-out <dir>]
// --worker-gb: the memory a unit's process (or each of its workers) is counted at; --workers: a
// pool for each unit's steps (its parent opens the unit too while the unit's facts are not cached).
// --layers: the layers' step builds these (bench/tiles-build-layers.ts --layers), as the default
// set and the optional `vegetation-lite`, so that each unit is packed once with all of them.
// --facts-out (TASK-712): each unit's facts and footprints (bench/tiles-build-3d.ts `blockFacts`)
// copied into this folder as it is packed; the release joins it (bench/tiles-pack.ts --facts).

const node = process.execPath;

function run(args: string[], log: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(node, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const lines: string[] = [];
    const keep = (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n'))
        if (line.trim() && !/ExperimentalWarning|trace-warnings/.test(line)) lines.push(line);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('exit', (code) =>
      code
        ? reject(new Error(`${log}: exit ${code}\n${lines.slice(-20).join('\n')}`))
        : (console.info(
            `${log}: ${lines.filter((l) => /build:|pack |tiles to build/.test(l)).join(' | ')}`,
          ),
          resolve()),
    );
  });
}

async function main() {
  const option = optionsOf(process.argv.slice(2));
  const projects = option('projects');
  const out = option('out');
  if (!projects || !out) throw new Error('--projects <dir> and --out <dir>');
  const place = option('place') ?? 'a2';
  const root = option('root') ?? `${out}/${place}-release`;
  const parallel = Number(option('parallel') ?? 6);
  const workerGB = Number(option('worker-gb') ?? 30);
  const only = option('only')?.split(',');
  // --builder: a label for units built later than the rest, as their packs must agree on it.
  const version = option('builder') ?? builderVersion();
  const units = readdirSync(projects, { withFileTypes: true })
    // A unit's folder, or a link to one.
    .filter(
      (d) => /^z1[01]-\d+-\d+$/.test(d.name) && statSync(`${projects}/${d.name}`).isDirectory(),
    )
    .filter((d) => !only || only.includes(d.name))
    .map((d) => {
      const dir = `${projects}/${d.name}`;
      const [z, x, y] = d.name.slice(1).split('-');
      return {
        name: d.name,
        dir,
        shard: `${z}/${x}/${y}`,
        size: statSync(`${dir}/core.cityflows.json.gz`).size,
      };
    })
    .sort((a, b) => b.size - a.size);
  mkdirSync(root, { recursive: true });
  const perUnit = Number(option('workers') ?? 0);
  // --heap-gb: the processes' heap limit (a cap, not what they are counted at), 1.2 x --worker-gb
  // unless given: a unit's parent opens the whole unit, more than a worker's share on the largest.
  const heap = `--max-old-space-size=${Math.round(Number(option('heap-gb') ?? workerGB * 1.2) * 1024)}`;
  const common = (unit: (typeof units)[number]) => [
    '--project',
    unit.dir,
    '--place',
    place,
    '--global',
    '--shards',
    unit.shard,
    '--out',
    out,
    '--builder',
    version,
    // A unit's tiles on a pool of its own (each worker opens the unit) where --workers is given.
    ...(perUnit ? ['--workers', String(perUnit), '--worker-gb', String(workerGB)] : []),
  ];
  const script = (name: string) => [
    heap,
    '--experimental-transform-types',
    '--import',
    './bench/register.ts',
    `bench/${name}`,
  ];
  console.info(`${units.length} units, builder ${version}, ${parallel} at once`);
  const t0 = performance.now();
  let next = 0;
  const failed: string[] = [];
  let packing: Promise<unknown> = Promise.resolve();
  const lane = async () => {
    for (;;) {
      const unit = units[next++];
      if (!unit) return;
      while (freemem() / 2 ** 30 < 24 + workerGB * Math.max(1, perUnit))
        await new Promise((r) => setTimeout(r, 10_000));
      try {
        await run([...script('tiles-build-3d.ts'), ...common(unit)], `${unit.name} 3d`);
        await run(
          [
            ...script('tiles-build-layers.ts'),
            ...common(unit),
            ...(option('layers') ? ['--layers', option('layers')!] : []),
          ],
          `${unit.name} layers`,
        );
        // One pack at a time: each adds its shard to the root's packs/latest.json.
        const pack = () =>
          run(
            [
              ...script('tiles-pack.ts'),
              '--project',
              unit.dir,
              '--place',
              place,
              '--shards',
              unit.shard,
              '--out',
              out,
              '--root',
              root,
              '--builder',
              version,
              '--pack-only',
              ...(option('osm-date') ? ['--osm-date', option('osm-date')!] : []),
              // TASK-712: the units' facts and footprints into one folder, for the release.
              ...(option('facts-out') ? ['--facts-out', option('facts-out')!] : []),
            ],
            `${unit.name} pack`,
          );
        const packed = packing.then(pack);
        packing = packed.catch(() => undefined);
        await packed;
      } catch (e) {
        failed.push(unit.name);
        console.error(String(e));
      }
    }
  };
  // The lanes start a minute apart, so the units' openings do not all land at once.
  await Promise.all(
    Array.from({ length: Math.min(parallel, units.length) }, (_, k) =>
      new Promise((r) => setTimeout(r, k * 60_000)).then(lane),
    ),
  );
  console.info(
    `units: ${units.length - failed.length} packed in ${((performance.now() - t0) / 1000).toFixed(0)} s${failed.length ? `; failed: ${failed.join(' ')}` : ''}`,
  );
  if (failed.length) process.exit(1);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-units.ts')) await main();
