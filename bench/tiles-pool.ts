import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { freemem } from 'node:os';
import process from 'node:process';
import { gzipSync } from 'node:zlib';
import type { Box } from '../src/render/focus';

// Large regions, Stage 1 (docs/decisions/2026-12-20-large-regions-plan.md): what the tile builders
// (bench/tiles-build-3d.ts, bench/tiles-build-layers.ts) share.
//
// - A pool of worker processes (`--workers n`), each opening the place once and preparing a
//   builder when it first gets one of its tiles, taking batches of tiles (`--batch b`, default 2)
//   from one queue as it finishes its last (continuous batching). A tile depends on its key alone,
//   so the files are those of a run in one process.
// - Where a tile goes: a folder (the place's own grid, as before: `<dir>/<key>.bin.gz`), or the
//   build cache (the global grid): each tile under a hash of its inputs, the builder version and the
//   place's input, so a build skips what exists (`<cache>/<layer>/<hh>/<hash>.gz`, and `.json`
//   with its entry, or `empty`).
// - The builder version (the git trees of src and bench and the lock file, with any uncommitted
//   change in them) and the place's input hash (its project files).

export type Option = (name: string) => string | undefined;
export type Key = { i: number; j: number; key: string };
/** A tile's summary as a manifest lists it (its bytes and raw size are added when written). */
export type Summary = Record<string, unknown>;
export interface Built {
  raw: Uint8Array;
  summary: Summary;
  /** TASK-712: files a tile writes beside its own in the build cache (the near 3D blocks' facts
   * and footprints), by name, before gzip; listed in its record, not in its entry (which the
   * archives' metadata take). Not written to a folder sink. */
  files?: Record<string, Uint8Array>;
}
export interface Entry extends Summary {
  bytes: number;
  raw: number;
}

export interface PoolBuilder<C> {
  name: string;
  grid: 'near' | 'far' | 'ground' | 'coarse';
  prepare?(ctx: C): void | Promise<void>;
  /** Before tiles of another area (a shard's square) than the last: whole-place work cut by area. */
  prepareArea?(ctx: C, area: Box): void;
  tile(ctx: C, i: number, j: number): Built | null;
}

export type Sink = { kind: 'folder'; dir: string } | { kind: 'cache'; dir: string; prefix: string };

export interface Job {
  builder: string;
  keys: Key[];
  area?: Box;
  sink: Sink;
}

type ToWorker = { type: 'job'; job: Job };
type FromWorker =
  | { type: 'ready'; info: unknown }
  | {
      type: 'done';
      builder: string;
      results: [string, Entry | null, number][];
      prepareS: number | null;
    }
  | { type: 'error'; message: string };

export const sha256 = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

/** A cached tile's hash: of the sink's prefix (version, input, layer, options) and its key. */
const tileHash = (prefix: string, key: string) => sha256(`${prefix}\n${key}`);

export function cachePath(dir: string, builder: string, hash: string) {
  return `${dir}/${builder}/${hash.slice(0, 2)}/${hash}`;
}

/** What the cache holds for a tile: its entry and gz file, null when built empty, or undefined. */
export function cached(sink: Extract<Sink, { kind: 'cache' }>, builder: string, key: string) {
  const path = cachePath(sink.dir, builder, tileHash(sink.prefix, key));
  if (!existsSync(`${path}.json`)) return undefined;
  const record = JSON.parse(readFileSync(`${path}.json`, 'utf8')) as {
    entry: (Entry & { sha256: string }) | null;
  };
  return record.entry ? { entry: record.entry, file: `${path}.gz` } : null;
}

/** TASK-712: the files a cached tile wrote beside it (`Built.files`): each name's gz file. */
export function cachedFiles(
  sink: Extract<Sink, { kind: 'cache' }>,
  builder: string,
  key: string,
): Record<string, { file: string; bytes: number; sha256: string }> {
  const path = cachePath(sink.dir, builder, tileHash(sink.prefix, key));
  if (!existsSync(`${path}.json`)) return {};
  const record = JSON.parse(readFileSync(`${path}.json`, 'utf8')) as {
    files?: Record<string, { bytes: number; sha256: string }>;
  };
  return Object.fromEntries(
    Object.entries(record.files ?? {}).map(([name, f]) => [
      name,
      { ...f, file: `${path}.${name}.gz` },
    ]),
  );
}

/** Writes a tile where its sink says; its entry, or null when empty. */
function write(sink: Sink, builder: string, key: string, built: Built | null): Entry | null {
  if (sink.kind === 'folder') {
    if (!built) {
      rmSync(`${sink.dir}/${key}.bin.gz`, { force: true });
      return null;
    }
    const gz = gzipSync(built.raw, { level: 9 });
    writeFileSync(`${sink.dir}/${key}.bin.gz`, gz);
    return { bytes: gz.length, raw: built.raw.length, ...built.summary };
  }
  const path = cachePath(sink.dir, builder, tileHash(sink.prefix, key));
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  let entry: (Entry & { sha256: string }) | null = null;
  if (built) {
    const gz = gzipSync(built.raw, { level: 9 });
    entry = { bytes: gz.length, raw: built.raw.length, ...built.summary, sha256: sha256(gz) };
    // Written whole or not at all: a file named by its hash is never half there.
    writeFileSync(`${path}.gz.tmp`, gz);
    renameSync(`${path}.gz.tmp`, `${path}.gz`);
  }
  // TASK-712: its side files, each whole, before its record names them.
  const files: Record<string, { bytes: number; sha256: string }> = {};
  for (const [name, raw] of Object.entries(built?.files ?? {})) {
    const gz = gzipSync(raw, { level: 9 });
    writeFileSync(`${path}.${name}.gz.tmp`, gz);
    renameSync(`${path}.${name}.gz.tmp`, `${path}.${name}.gz`);
    files[name] = { bytes: gz.length, sha256: sha256(gz) };
  }
  writeFileSync(
    `${path}.json.tmp`,
    JSON.stringify({ key, entry, ...(Object.keys(files).length && { files }) }),
  );
  renameSync(`${path}.json.tmp`, `${path}.json`);
  return entry;
}

/** Builds a job's tiles in this process: each tile's entry (or null) and build time, ms. */
async function runJob<C>(
  ctx: C,
  builder: PoolBuilder<C>,
  job: Job,
  state: { prepared: Set<string>; area: Map<string, string> },
) {
  let prepareS: number | null = null;
  if (!state.prepared.has(builder.name)) {
    const t = performance.now();
    await builder.prepare?.(ctx);
    state.prepared.add(builder.name);
    prepareS = (performance.now() - t) / 1000;
  }
  if (builder.prepareArea && job.area) {
    const area = JSON.stringify(job.area);
    if (state.area.get(builder.name) !== area) {
      const t = performance.now();
      builder.prepareArea(ctx, job.area);
      state.area.set(builder.name, area);
      prepareS = (prepareS ?? 0) + (performance.now() - t) / 1000;
    }
  }
  const results: [string, Entry | null, number][] = [];
  for (const k of job.keys) {
    const start = performance.now();
    const built = builder.tile(ctx, k.i, k.j);
    const entry = write(job.sink, builder.name, k.key, built);
    results.push([k.key, entry, Math.round(performance.now() - start)]);
  }
  return { results, prepareS };
}

/** A worker process (`--worker`): opens the place, then builds the jobs it is sent. */
export async function worker<C>(
  open: () => Promise<{ ctx: C; info: unknown }>,
  builders: readonly PoolBuilder<C>[],
) {
  const send = (message: FromWorker) => process.send!(message);
  const fail = (e: unknown) =>
    send({ type: 'error', message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  try {
    const { ctx, info } = await open();
    const state = { prepared: new Set<string>(), area: new Map<string, string>() };
    let queue = Promise.resolve();
    process.on('message', (message: ToWorker) => {
      queue = queue.then(async () => {
        try {
          const builder = builders.find((b) => b.name === message.job.builder)!;
          const { results, prepareS } = await runJob(ctx, builder, message.job, state);
          send({ type: 'done', builder: builder.name, results, prepareS });
        } catch (e) {
          fail(e);
        }
      });
    });
    send({ type: 'ready', info });
  } catch (e) {
    fail(e);
  }
}

/** How many workers to start: as asked, but fewer while the machine has less than 24 GB free past
 * `perWorkerGB` each (the shared server's rule), at least one. */
export function workersFor(asked: number, perWorkerGB: number) {
  const freeGB = freemem() / 2 ** 30;
  return Math.max(1, Math.min(asked, Math.floor((freeGB - 24) / perWorkerGB)));
}

/**
 * Runs `jobs` in order: in this process on `ctx` when given, else on `workers` worker processes
 * (this script forked with `--worker`). `done` is told of each job's results as it finishes.
 */
export async function runJobs<C>(options: {
  script: string;
  args: readonly string[];
  builders: readonly PoolBuilder<C>[];
  jobs: readonly Job[];
  ctx: C | null;
  workers: number;
  done: (job: Job, results: [string, Entry | null, number][], prepareS: number | null) => void;
}) {
  const { builders, jobs, done } = options;
  if (!jobs.length) return;
  if (options.ctx) {
    const state = { prepared: new Set<string>(), area: new Map<string, string>() };
    for (const job of jobs) {
      const builder = builders.find((b) => b.name === job.builder)!;
      const { results, prepareS } = await runJob(options.ctx, builder, job, state);
      done(job, results, prepareS);
    }
    return;
  }
  const pool: ChildProcess[] = [];
  let next = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      let busy = 0;
      const sent = new Map<ChildProcess, Job>();
      const give = (child: ChildProcess) => {
        const job = jobs[next++];
        if (!job) {
          if (busy === 0) resolve();
          return;
        }
        busy++;
        sent.set(child, job);
        child.send({ type: 'job', job } satisfies ToWorker);
      };
      for (let n = 0; n < Math.min(options.workers, jobs.length); n++) {
        const child = fork(options.script, [...options.args, '--worker'], {
          execArgv: process.execArgv,
        });
        pool.push(child);
        child.on('message', (m: FromWorker) => {
          if (m.type === 'error') return reject(new Error(m.message));
          if (m.type === 'ready') return give(child);
          busy--;
          done(sent.get(child)!, m.results, m.prepareS);
          give(child);
        });
        child.once('exit', (code) => code && reject(new Error(`worker exited with ${code}`)));
      }
    });
  } finally {
    for (const child of pool) child.kill();
  }
}

/** The jobs of a builder's keys, `batch` tiles each. */
export function batches(
  builder: string,
  keys: readonly Key[],
  batch: number,
  sink: Sink,
  area?: Box,
) {
  const out: Job[] = [];
  for (let k = 0; k < keys.length; k += batch)
    out.push({ builder, keys: keys.slice(k, k + batch), sink, area });
  return out;
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** The builder version: the git trees of src and bench and the lock file at HEAD, and any
 * uncommitted change in them (tracked or not), hashed. */
export function builderVersion() {
  const paths = ['src', 'bench', 'package-lock.json'];
  const trees = paths.map((p) => git('rev-parse', `HEAD:${p}`)).join(' ');
  const diff = git('diff', 'HEAD', '--', ...paths);
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', ...paths)
    .split('\n')
    .filter(Boolean)
    .sort()
    .map((f) => `${f} ${sha256(readFileSync(f))}`)
    .join('\n');
  const dirty = diff || untracked ? `+${sha256(`${diff}\n${untracked}`).slice(0, 16)}` : '';
  return `${sha256(trees).slice(0, 16)}${dirty}`;
}

/** The place's input: its project folder's files, by name and content. */
export function inputHash(dir: string) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => `${d.parentPath}/${d.name}`.replaceAll('\\', '/').slice(dir.length + 1))
    .sort();
  return sha256(files.map((f) => `${f} ${sha256(readFileSync(`${dir}/${f}`))}`).join('\n'));
}

/** The size of a folder's files, bytes. */
export function folderBytes(dir: string): number {
  let n = 0;
  for (const d of readdirSync(dir, { withFileTypes: true }))
    n += d.isDirectory() ? folderBytes(`${dir}/${d.name}`) : statSync(`${dir}/${d.name}`).size;
  return n;
}

export const optionsOf =
  (args: readonly string[]): Option =>
  (name) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
