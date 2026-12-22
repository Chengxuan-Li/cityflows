import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { lonLatToLocal } from '../src/geo/projection';
import { TILE_M } from '../src/render/focus';
import { paintedCity } from '../src/render/road-paint';
import { mapPalettes } from '../src/render/style';
import { cityHeights } from '../src/render3d/heights';
import { layerBuilders } from '../src/tiled/layers/builders';
import { encodeLayerTile, type LayerManifest } from '../src/tiled/layers/format';
import type { LayerBuildContext, LayerBuilder } from '../src/tiled/layers/types';
import { grid3d, OLD_TOWN, open } from './tiles-build-3d';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase D: the 3D view's other kinds as
// layers (src/tiled/layers), each built offline into tiles of its grid (500 m near, 2 km far or
// ground) on the 3D grid's corner. Written to dist-tiles/<place>/layers/<layer>/<key>.bin.gz and
// layers/<layer>/manifest.json. The place is opened once for all the layers asked for.
// Usage:
//   node --max-old-space-size=16000 --experimental-transform-types --import ./bench/register.ts \
//     bench/tiles-build-layers.ts [--place luebeck-region] [--out dist-tiles] [--project <dir>]
//     [--layers a,b] [--around oldtown|lon,lat --radius 1000] [--only "key;key"]
//     [--workers <n> [--batch <tiles>]]
// A run with --around or --only writes its tiles over the layer's folder and adds them to its
// manifest (marked incomplete); a whole run replaces the layer's folder.
// --workers: n processes, each opening the place once and preparing a layer when it first gets
// one of its tiles, take batches of tiles (default 2) from one queue over all the layers asked
// for, as each finishes its last. A tile depends on its key alone, so the tiles and the manifests
// are those of a run in one process (but each tile's `ms`).

const FAR_M = 2000;
const script = fileURLToPath(import.meta.url);

type Option = (name: string) => string | undefined;
type Key = { i: number; j: number; key: string };
type Entry = LayerManifest['tiles'][string];
type Grid = { origin: { x: number; y: number }; cols: number; rows: number };

/** The place opened, compiled and its heights made: what every layer's tiles are built from. */
async function context(place: string, project: string | undefined): Promise<LayerBuildContext> {
  const { compiled, source } = await open(place, project);
  const painted = paintedCity(compiled);
  const heights = cityHeights(painted, source);
  const { origin, cols, rows } = grid3d(compiled, source);
  return {
    place,
    compiled,
    source,
    painted,
    heights,
    origin,
    cols,
    rows,
    tileM: TILE_M,
    farM: FAR_M,
    palette: mapPalettes.light,
  };
}

/** The tiles of `builder`'s grid that the run asks for, in the order a run in one process builds
 * them. */
function tileKeys(builder: LayerBuilder, grid: Grid, option: Option, at: Grid['origin'] | null) {
  const { origin, cols, rows } = grid;
  const only = option('only')?.split(';');
  const radius = Number(option('radius') ?? 1000);
  const tileM = builder.grid === 'near' ? TILE_M : FAR_M;
  const per = tileM / TILE_M;
  const gc = Math.ceil(cols / per),
    gr = Math.ceil(rows / per);
  const sep = builder.grid === 'near' ? '_' : '-';
  const keys: Key[] = [];
  for (let j = 0; j < gr; j++)
    for (let i = 0; i < gc; i++) {
      const key = `${i}${sep}${j}`;
      if (only && !only.includes(key)) continue;
      if (at) {
        const x0 = origin.x + i * tileM,
          y0 = origin.y + j * tileM;
        const dx = Math.max(x0 - at.x, 0, at.x - (x0 + tileM)),
          dy = Math.max(y0 - at.y, 0, at.y - (y0 + tileM));
        if (Math.hypot(dx, dy) > radius) continue;
      }
      keys.push({ i, j, key });
    }
  return keys;
}

/** Builds tile (i, j) of `builder` into `dir`: its manifest entry, or null where it is empty (and
 * its file removed). */
function buildTile(ctx: LayerBuildContext, builder: LayerBuilder, dir: string, k: Key) {
  const tileM = builder.grid === 'near' ? TILE_M : FAR_M;
  const start = performance.now();
  const content = builder.tile(ctx, k.i, k.j);
  const tileOrigin = { x: ctx.origin.x + k.i * tileM, z: ctx.origin.y + k.j * tileM };
  const encoded = content && encodeLayerTile(builder.name, k.key, tileOrigin, content);
  if (!encoded) {
    rmSync(`${dir}/${k.key}.bin.gz`, { force: true });
    return null;
  }
  const gz = gzipSync(encoded.bytes, { level: 9 });
  writeFileSync(`${dir}/${k.key}.bin.gz`, gz);
  const meta = encoded.meta;
  return {
    bytes: gz.length,
    raw: encoded.bytes.length,
    ms: Math.round(performance.now() - start),
    box: meta.box,
    triangles: Object.values(meta.meshes).reduce((s, m) => s + m.triangles, 0),
    instances: Object.values(meta.instances).reduce((s, m) => s + m.count, 0),
  } satisfies Entry;
}

type ToWorker = { type: 'batch'; layer: string; dir: string; keys: Key[] };
type FromWorker =
  | { type: 'ready'; grid: Grid }
  | { type: 'done'; layer: string; entries: [string, Entry | null][]; prepareS: number | null }
  | { type: 'error'; message: string };

/** A worker process (`--worker`): opens the place, then builds the batches it is sent. */
async function worker(place: string, project: string | undefined) {
  const send = (message: FromWorker) => process.send!(message);
  try {
    const ctx = await context(place, project);
    const prepared = new Set<string>();
    let queue = Promise.resolve();
    process.on('message', (message: ToWorker) => {
      queue = queue.then(async () => {
        try {
          const builder = layerBuilders.find((b) => b.name === message.layer)!;
          let prepareS: number | null = null;
          if (!prepared.has(builder.name)) {
            const t = performance.now();
            await builder.prepare?.(ctx);
            prepared.add(builder.name);
            prepareS = (performance.now() - t) / 1000;
          }
          const entries = message.keys.map(
            (k) => [k.key, buildTile(ctx, builder, message.dir, k)] as [string, Entry | null],
          );
          send({ type: 'done', layer: builder.name, entries, prepareS });
        } catch (e) {
          send({ type: 'error', message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
        }
      });
    });
    send({ type: 'ready', grid: { origin: ctx.origin, cols: ctx.cols, rows: ctx.rows } });
  } catch (e) {
    send({ type: 'error', message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const option: Option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  if (args.includes('--worker')) return worker(place, project);
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const names = option('layers')?.split(',');
  const chosen = names ? layerBuilders.filter((b) => names.includes(b.name)) : layerBuilders;
  if (names)
    for (const n of names)
      if (!layerBuilders.some((b) => b.name === n)) throw new Error(`No layer ${n}`);
  if (!chosen.length) throw new Error('No layers to build');
  const workers = Number(option('workers') ?? 0);
  const batch = Number(option('batch') ?? 2);
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);

  // Serial: the place opened here. Pooled: each worker opens it; the first ready gives the grid.
  const ctx = workers ? null : await context(place, project);
  const pool: ChildProcess[] = [];
  const ready: Promise<{ child: ChildProcess; grid: Grid }>[] = [];
  for (let n = 0; n < workers; n++) {
    const child = fork(script, [...args, '--worker'], { execArgv: process.execArgv });
    pool.push(child);
    ready.push(
      new Promise((resolve, reject) => {
        child.once('message', (m: FromWorker) =>
          m.type === 'ready'
            ? resolve({ child, grid: m.grid })
            : reject(new Error(m.type === 'error' ? m.message : 'worker')),
        );
        child.once('exit', (code) => code && reject(new Error(`worker exited with ${code}`)));
      }),
    );
  }
  const grid: Grid = ctx ?? (await Promise.race(ready)).grid;
  console.info(
    `${place}: ${workers ? `${workers} workers; first ready` : 'opened, compiled and heights'} in ${seconds(t0)} s; grid ${grid.cols} x ${grid.rows}`,
  );

  const around = option('around');
  let at: Grid['origin'] | null = null;
  if (around) {
    const geo = ctx?.source.geo ?? (await open(place, project)).source.geo;
    if (!geo) throw new Error('--around needs a place with a geo reference');
    const [lon, lat] =
      around === 'oldtown' ? [OLD_TOWN.lon, OLD_TOWN.lat] : around.split(',').map(Number);
    at = lonLatToLocal(geo, { lon: lon!, lat: lat! });
  }
  const whole = !option('only') && !at;

  const layers = chosen.map((builder) => {
    const tileM = builder.grid === 'near' ? TILE_M : FAR_M;
    const keys = tileKeys(builder, grid, option, at);
    const dir = `${outDir}/layers/${builder.name}`;
    if (whole) rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const manifestPath = `${dir}/manifest.json`;
    const previous: LayerManifest | null =
      !whole && existsSync(manifestPath)
        ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as LayerManifest)
        : null;
    const manifest: LayerManifest = {
      layer: builder.name,
      grid: builder.grid,
      origin: { x: grid.origin.x, z: grid.origin.y },
      tileM,
      complete: whole,
      tiles: previous?.tiles ?? {},
    };
    return { builder, keys, dir, manifestPath, manifest, built: new Map<string, Entry | null>() };
  });

  /** Writes a layer's manifest, its entries in the keys' order (as one process writes them). */
  const finish = (layer: (typeof layers)[number], prepareS: string, t2: number) => {
    let bytes = 0,
      written = 0;
    for (const { key } of layer.keys) {
      const entry = layer.built.get(key)!;
      delete layer.manifest.tiles[key];
      if (!entry) continue;
      layer.manifest.tiles[key] = entry;
      bytes += entry.bytes;
      written++;
    }
    writeFileSync(layer.manifestPath, JSON.stringify(layer.manifest));
    console.info(
      `${layer.builder.name} (${layer.builder.grid}): prepare ${prepareS} s, ${written} of ${layer.keys.length} tiles in ${seconds(t2)} s, ${(bytes / 1e6).toFixed(2)} MB gz`,
    );
  };

  if (ctx) {
    for (const layer of layers) {
      const t1 = performance.now();
      await layer.builder.prepare?.(ctx);
      const prepareS = seconds(t1);
      const t2 = performance.now();
      for (const k of layer.keys)
        layer.built.set(k.key, buildTile(ctx, layer.builder, layer.dir, k));
      finish(layer, prepareS, t2);
    }
  } else {
    // One queue over every layer's tiles; a worker takes the next batch as it finishes its last.
    const jobs = layers.flatMap((layer) => {
      const out: { layer: (typeof layers)[number]; keys: Key[] }[] = [];
      for (let k = 0; k < layer.keys.length; k += batch)
        out.push({ layer, keys: layer.keys.slice(k, k + batch) });
      return out;
    });
    const started = new Map<string, number>();
    const prepares = new Map<string, number>();
    for (const layer of layers) if (!layer.keys.length) finish(layer, '0.0', performance.now());
    let next = 0;
    await new Promise<void>((resolve, reject) => {
      let busy = 0;
      const give = (child: ChildProcess) => {
        const job = jobs[next++];
        if (!job) {
          if (busy === 0) resolve();
          return;
        }
        busy++;
        if (!started.has(job.layer.builder.name))
          started.set(job.layer.builder.name, performance.now());
        child.send({
          type: 'batch',
          layer: job.layer.builder.name,
          dir: job.layer.dir,
          keys: job.keys,
        } satisfies ToWorker);
      };
      for (const r of ready)
        r.then(({ child }) => {
          child.on('message', (m: FromWorker) => {
            if (m.type === 'error') return reject(new Error(m.message));
            if (m.type !== 'done') return;
            busy--;
            const layer = layers.find((l) => l.builder.name === m.layer)!;
            for (const [key, entry] of m.entries) layer.built.set(key, entry);
            if (m.prepareS !== null)
              prepares.set(m.layer, Math.max(prepares.get(m.layer) ?? 0, m.prepareS));
            if (layer.built.size === layer.keys.length)
              finish(layer, (prepares.get(m.layer) ?? 0).toFixed(1), started.get(m.layer)!);
            give(child);
          });
          give(child);
        }, reject);
    }).finally(() => {
      for (const child of pool) child.kill();
    });
  }
  console.info(`build: ${seconds(t0)} s in all`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build-layers.ts')) await main();
