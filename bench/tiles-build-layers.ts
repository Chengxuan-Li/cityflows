import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { lonLatToLocal } from '../src/geo/projection';
import { TILE_M } from '../src/render/focus';
import { paintedCity } from '../src/render/road-paint';
import { mapPalettes } from '../src/render/style';
import { cityHeights } from '../src/render3d/heights';
import { BLOCK_ZOOM, sizeAt } from '../src/tiled/grid';
import { layerBuilders } from '../src/tiled/layers/builders';
import { encodeLayerTile, type LayerManifest } from '../src/tiled/layers/format';
import {
  layerCacheName,
  type LayerBuildContext,
  type LayerBuilder,
} from '../src/tiled/layers/types';
import { grid3d, OLD_TOWN, open, placeInfo } from './tiles-build-3d';
import { globalPlan, placeKeys, shardKeys, shardSquare, type PlaceInfo } from './tiles-plan';
import {
  batches,
  builderVersion,
  cached,
  inputHash,
  optionsOf,
  runJobs,
  sha256,
  worker,
  workersFor,
  type Entry,
  type Job,
  type Key,
  type Option,
  type PoolBuilder,
} from './tiles-pool';
// TASK-736: meshoptimizer's index codec, for the stepped meshes.
import './meshopt';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase D: the 3D view's other kinds as
// layers (src/tiled/layers), each built offline into tiles of its grid (near, far or ground).
// Usage:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-layers.ts [--place luebeck-region] [--out dist-tiles] [--project <dir>]
//     [--layers a,b] [--around oldtown|lon,lat --radius 1000] [--only "key;key"]
//     [--workers <n> [--batch <tiles>]] [--global [--cache <dir>] [--shards z/x/y,...]
//     [--split-over <objects>] [--builder <version>]]
// On the place's own grid (by default: 500 m near, 2 km far and ground tiles on the 3D grid's
// corner), written to dist-tiles/<place>/layers/<layer>/<key>.bin.gz and
// layers/<layer>/manifest.json, each tile's build time in times/<layer>.json. A run with
// --around or --only writes its tiles over the layer's folder and adds them to its manifest
// (marked incomplete); a whole run replaces the layer's folder.
// --global (large regions, Stage 1): on the global grid (src/tiled/grid.ts: near tiles z16, far and
// ground z14, keys their global x and y) by shard, into the build cache (bench/tiles-pool.ts; by
// default <out>/cache), skipping tiles already there; bench/tiles-pack.ts makes the packs and the
// release. A builder's `prepareArea` is given each shard's square before its tiles.
// --workers: n processes (fewer while the machine has under 24 GB free past --worker-gb (6) GB each), each
// opening the place once and preparing a layer when it first gets one of its tiles, take batches of
// tiles (default 2) from one queue over all the layers asked for, as each finishes its last. A tile
// depends on its key alone, so the tiles and the manifests are those of a run in one process.

const FAR_M = 2000;
const script = fileURLToPath(import.meta.url);

/** The place opened, compiled and its heights made: what every layer's tiles are built from. */
async function context(
  place: string,
  project: string | undefined,
  option: Option,
  global: boolean,
): Promise<{ ctx: LayerBuildContext; info: PlaceInfo }> {
  const { compiled, source } = await open(place, project);
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const info = placeInfo(compiled, source);
  const base = { place, compiled, source, painted, heights, palette: mapPalettes.light };
  if (global) {
    const { grid, range } = globalPlan(info, option);
    return {
      ctx: {
        ...base,
        origin: grid.origin,
        cols: Math.floor(range.x1 / 2) + 1,
        rows: Math.floor(range.y1 / 2) + 1,
        tileM: sizeAt(grid, BLOCK_ZOOM),
        farM: sizeAt(grid, 14),
        byArea: true,
      },
      info,
    };
  }
  const { origin, cols, rows } = grid3d(compiled, source);
  return { ctx: { ...base, origin, cols, rows, tileM: TILE_M, farM: FAR_M }, info };
}

/** A layer's builder as the pool runs it: its tile encoded, with its manifest entry's summary. */
function pooled(builder: LayerBuilder): PoolBuilder<LayerBuildContext> {
  return {
    name: builder.name,
    grid: builder.grid,
    prepare: builder.prepare && ((ctx) => builder.prepare!(ctx)),
    prepareArea: builder.prepareArea && ((ctx, area) => builder.prepareArea!(ctx, area)),
    tile(ctx, i, j) {
      const size = builder.grid === 'near' ? ctx.tileM : ctx.farM;
      const content = builder.tile(ctx, i, j);
      const key = `${i}${builder.grid === 'near' ? '_' : '-'}${j}`;
      const corner = { x: ctx.origin.x + i * size, z: ctx.origin.y + j * size };
      const encoded = content && encodeLayerTile(builder.name, key, corner, content, builder.stepM);
      if (!encoded) return null;
      const meta = encoded.meta;
      return {
        raw: encoded.bytes,
        summary: {
          box: meta.box,
          triangles: Object.values(meta.meshes).reduce((s, m) => s + m.triangles, 0),
          instances: Object.values(meta.instances).reduce((s, m) => s + m.count, 0),
          // TASK-728: a layer stored by steps lists its size as decoded (the budgets read it).
          ...(builder.stepM !== undefined && { raw: encoded.decoded }),
        },
      };
    },
  };
}

const builders = layerBuilders.map(pooled);

async function main() {
  const args = process.argv.slice(2);
  const option = optionsOf(args);
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  const projectDir = project ?? `fixtures/projects/${place}`;
  const global = args.includes('--global');
  if (args.includes('--worker'))
    return worker(() => context(place, project, option, global), builders);
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const names = option('layers')?.split(',');
  if (names)
    for (const n of names)
      if (!layerBuilders.some((b) => b.name === n)) throw new Error(`No layer ${n}`);
  const chosen = names
    ? builders.filter((b) => names.includes(b.name))
    : builders.filter((b) => !layerBuilders.find((l) => l.name === b.name)!.optional);
  if (!chosen.length) throw new Error('No layers to build');
  const asked = Number(option('workers') ?? 0);
  const batch = Number(option('batch') ?? 2);
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);

  // The builder version as the run starts (the tree may change while it runs).
  const version = global ? (option('builder') ?? builderVersion()) : '';
  // The place's facts: from the cache's record of this input, or by opening it here (always in
  // one process, which builds there).
  const cacheDir = option('cache') ?? `${option('out') ?? 'dist-tiles'}/cache`;
  const input = inputHash(projectDir);
  const infoPath = `${cacheDir}/place-info/${input}.json`;
  let ctx: LayerBuildContext | null = null;
  let info: PlaceInfo;
  if (asked && existsSync(infoPath)) info = JSON.parse(readFileSync(infoPath, 'utf8')) as PlaceInfo;
  else {
    const opened = await context(place, project, option, global);
    info = opened.info;
    if (!asked) ctx = opened.ctx;
    mkdirSync(`${cacheDir}/place-info`, { recursive: true });
    writeFileSync(infoPath, JSON.stringify(info));
    console.info(`${place}: opened, compiled and heights in ${seconds(t0)} s`);
  }

  const around = option('around');
  let at: { x: number; y: number } | null = null;
  if (around) {
    const [lon, lat] =
      around === 'oldtown' ? [OLD_TOWN.lon, OLD_TOWN.lat] : around.split(',').map(Number);
    at = lonLatToLocal(info.geo, { lon: lon!, lat: lat! });
  }
  const radius = Number(option('radius') ?? 1000);
  const only = option('only')?.split(';');
  const whole = !only && !at;

  type Layer = {
    builder: PoolBuilder<LayerBuildContext>;
    keys: Key[];
    built: Map<string, Entry | null>;
    times: Record<string, number>;
    dir: string;
    manifest: LayerManifest | null;
    prepareS: number;
    startMs: number;
  };
  const layers: Layer[] = [];
  const jobs: Job[] = [];
  if (global) {
    const plan = globalPlan(info, option);
    console.info(
      `${place}: global grid, z16 ${plan.grid.tileM} m; ${plan.chosen.length} of ${plan.shards.length} shards; builder ${version}, input ${input.slice(0, 16)}`,
    );
    for (const builder of chosen) {
      const layer: Layer = {
        builder,
        keys: [],
        built: new Map(),
        times: {},
        dir: '',
        manifest: null,
        prepareS: 0,
        startMs: 0,
      };
      layers.push(layer);
      const sink = {
        kind: 'cache' as const,
        dir: cacheDir,
        // (The layer's own builder, not the pooled one, which carries only its name and grid.)
        prefix: sha256(
          `${version}\n${input}\n${layerCacheName(layerBuilders.find((b) => b.name === builder.name)!)}\n\n${JSON.stringify(plan.grid)}`,
        ),
      };
      for (const shard of plan.chosen) {
        const keys = shardKeys(plan, shard, builder.grid, at, radius).filter(
          (k) => !only || only.includes(k.key),
        );
        layer.keys.push(...keys);
        const todo = keys.filter((k) => {
          const hit = cached(sink, builder.name, k.key);
          if (hit !== undefined) layer.built.set(k.key, hit && hit.entry);
          return hit === undefined;
        });
        jobs.push(...batches(builder.name, todo, batch, sink, shardSquare(plan, shard)));
      }
    }
  } else {
    const gridOrigin = {
      x: Math.floor(info.box.minX / FAR_M) * FAR_M,
      z: Math.floor(info.box.minY / FAR_M) * FAR_M,
    };
    for (const builder of chosen) {
      const dir = `${outDir}/layers/${builder.name}`;
      if (whole) rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const manifestPath = `${dir}/manifest.json`;
      const previous: LayerManifest | null =
        !whole && existsSync(manifestPath)
          ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as LayerManifest)
          : null;
      const keys = placeKeys(info.box, builder.grid, at, radius).filter(
        (k) => !only || only.includes(k.key),
      );
      layers.push({
        builder,
        keys,
        built: new Map(),
        times: {},
        dir,
        manifest: {
          layer: builder.name,
          grid: builder.grid,
          origin: gridOrigin,
          tileM: builder.grid === 'near' ? TILE_M : FAR_M,
          complete: whole,
          tiles: previous?.tiles ?? {},
        },
        prepareS: 0,
        startMs: 0,
      });
      jobs.push(...batches(builder.name, keys, batch, { kind: 'folder', dir }));
    }
  }

  /** A layer's manifest (on its own grid), its entries in the keys' order, and its summary. */
  const finish = (layer: Layer) => {
    let bytes = 0,
      written = 0;
    for (const { key } of layer.keys) {
      const entry = layer.built.get(key);
      if (layer.manifest) delete layer.manifest.tiles[key];
      if (!entry) continue;
      if (layer.manifest) layer.manifest.tiles[key] = entry as LayerManifest['tiles'][string];
      bytes += entry.bytes;
      written++;
    }
    if (layer.manifest) writeFileSync(`${layer.dir}/manifest.json`, JSON.stringify(layer.manifest));
    if (Object.keys(layer.times).length) {
      mkdirSync(`${outDir}/times`, { recursive: true });
      writeFileSync(`${outDir}/times/${layer.builder.name}.json`, JSON.stringify(layer.times));
    }
    const builtNow = Object.keys(layer.times).length;
    console.info(
      `${layer.builder.name} (${layer.builder.grid}): prepare ${layer.prepareS.toFixed(1)} s, ${written} of ${layer.keys.length} tiles (${builtNow} built now) in ${layer.startMs ? seconds(layer.startMs) : '0.0'} s, ${(bytes / 1e6).toFixed(2)} MB gz`,
    );
  };

  const todo = jobs.reduce((n, j) => n + j.keys.length, 0);
  const workers = asked && todo ? workersFor(asked, Number(option('worker-gb') ?? 6)) : 0;
  console.info(
    `${todo} tiles to build in ${jobs.length} jobs${workers ? ` on ${workers} workers` : ''}`,
  );
  const left = new Map(
    layers.map((l) => [l.builder.name, jobs.filter((j) => j.builder === l.builder.name).length]),
  );
  for (const layer of layers) if (!left.get(layer.builder.name)) finish(layer);
  const t1 = performance.now();
  await runJobs({
    script,
    args,
    builders,
    jobs,
    ctx,
    workers,
    done(job, results, prepareS) {
      const layer = layers.find((l) => l.builder.name === job.builder)!;
      layer.startMs ||= t1;
      for (const [key, entry, ms] of results) {
        layer.built.set(key, entry);
        layer.times[key] = ms;
      }
      if (prepareS !== null) layer.prepareS = Math.max(layer.prepareS, prepareS);
      const n = left.get(job.builder)! - 1;
      left.set(job.builder, n);
      if (!n) finish(layer);
    },
  });
  console.info(`build: ${seconds(t0)} s in all`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build-layers.ts')) await main();
