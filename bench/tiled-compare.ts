import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createEngine } from '../src/sim/engine';
import { decodeCore } from '../src/tiled/core';
import { createCoreRunner } from '../src/tiled/core-run';
import { readTiled } from '../src/tiled/format';
import { openAsApp } from './tiles-build';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase A: the core runner against
// today's engine on the run it was built from (`?cells&demo=camera`: the cells all coarse), from
// --from to --until (hours). The runner runs in a process of its own (its heap alone), from
// dist-tiles/<place>/core.bin.gz, read as the page reads it (`DecompressionStream`); the engine
// opens the place as bench/tiles-build.ts does. Compared on the core's trips: trips done by
// quarter hour, the travel time of those done (mean, 90th percentile), the records per cell at
// --cells-at; and the runner's decode time, wall time per simulated second and peak heap.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/tiled-compare.ts [--place luebeck-region] [--from 7] [--until 9] [--cells-at 8]
//     [--tiles dist-tiles] [--out result.json]

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const place = option('place') ?? 'luebeck-region';
const fromS = Number(option('from') ?? 7) * 3600;
const untilS = Number(option('until') ?? 9) * 3600;
const cellsAtS = Number(option('cells-at') ?? 8) * 3600;
const corePath = `${option('tiles') ?? 'dist-tiles'}/${place}/core.bin.gz`;
const MB = 1e6;

interface RunnerResult {
  decodeMs: number;
  constructMs: number;
  wallS: number;
  msPerSimS: number;
  peakHeapMB: number;
  maxRssMB: number;
  heapAfterDecodeMB: number;
  recordsAtCells: number[];
  arrivals: number[];
  hashes: string[];
  metrics: {
    departed: number;
    onRoad: number;
    done: number;
    meanTravelS: number;
    p90TravelS: number;
  };
}

async function runnerOnly(out: string) {
  const bytes = readFileSync(corePath);
  const t0 = performance.now();
  const core = decodeCore(await readTiled(bytes));
  const decodeMs = performance.now() - t0;
  const heapAfterDecodeMB = process.memoryUsage().heapUsed / MB;
  const t1 = performance.now();
  const runner = createCoreRunner(core);
  const constructMs = performance.now() - t1;
  let peakHeap = process.memoryUsage().heapUsed;
  runner.warmUp(fromS);
  let recordsAtCells: number[] = [];
  const hashes: string[] = [];
  const t2 = performance.now();
  while (runner.timeS + 1e-8 < untilS) {
    runner.step(60);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    if (Math.abs(runner.timeS - cellsAtS) < 1e-6)
      recordsAtCells = Array.from(runner.metrics().recordsPerCell);
    if (Math.round(runner.timeS) % 900 === 0)
      hashes.push(`${(runner.timeS / 3600).toFixed(2)}:${runner.hash()}`);
  }
  const wallS = (performance.now() - t2) / 1000;
  const m = runner.metrics();
  const result: RunnerResult = {
    decodeMs,
    constructMs,
    wallS,
    msPerSimS: (wallS * 1000) / (untilS - fromS),
    peakHeapMB: peakHeap / MB,
    maxRssMB: process.resourceUsage().maxRSS / 1000,
    heapAfterDecodeMB,
    recordsAtCells,
    arrivals: Array.from(runner.arrivals, (a) => (Number.isNaN(a) ? -1 : a)),
    hashes,
    metrics: {
      departed: m.departed,
      onRoad: m.onRoad,
      done: m.done,
      meanTravelS: m.meanTravelS,
      p90TravelS: m.p90TravelS,
    },
  };
  writeFileSync(out, JSON.stringify(result));
}

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const p90 = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * 0.9)]!;
function correlation(a: number[], b: number[]) {
  const [ma, mb] = [mean(a), mean(b)];
  let ab = 0,
    aa = 0,
    bb = 0;
  a.forEach((x, i) => {
    ab += (x - ma) * (b[i]! - mb);
    aa += (x - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  });
  return ab / Math.sqrt(aa * bb);
}

async function compare() {
  const file = join(tmpdir(), `tiled-compare-${process.pid}.json`);
  const t0 = performance.now();
  const child = spawnSync(
    process.execPath,
    [...process.execArgv, process.argv[1]!, ...args, '--runner-only', file],
    { stdio: 'inherit' },
  );
  if (child.status !== 0) throw new Error(`The runner's process failed (${child.status})`);
  const runner = JSON.parse(readFileSync(file, 'utf8')) as RunnerResult;
  console.info(`runner process: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const core = decodeCore(await readTiled(readFileSync(corePath)));

  const t1 = performance.now();
  const { load } = await openAsApp(place);
  console.info(`engine: opened in ${((performance.now() - t1) / 1000).toFixed(1)} s`);
  const engine = createEngine();
  engine.load(load);
  while (engine.timeS + 1e-8 < fromS) engine.step(1);
  const t2 = performance.now();
  let engineCells: number[] = [];
  const cellCount = core.cellLaneM.length;
  while (engine.timeS + 1e-8 < untilS) {
    engine.step(1);
    if (Math.abs(engine.timeS - cellsAtS) < 1e-6) {
      const { recordCell, count } = engine.probe();
      engineCells = new Array<number>(cellCount).fill(0);
      for (let id = 0; id < count; id++) {
        const c = recordCell![id]!;
        if (c >= 0) engineCells[c]!++;
      }
    }
  }
  const engineWallS = (performance.now() - t2) / 1000;
  const outcomes = engine.metrics().tripOutcomes!;

  // On the core's trips, each by the engine's outcome and the runner's arrival.
  const bins = Math.round((untilS - fromS) / 900);
  const doneBy = {
    engine: new Array<number>(bins).fill(0),
    runner: new Array<number>(bins).fill(0),
  };
  const travel = { engine: [] as number[], runner: [] as number[] };
  const paired: number[] = [];
  for (let i = 0; i < core.trips.count; i++) {
    const outcome = outcomes[core.trips.source[i]!]!;
    const engineAt =
      outcome.arrivedS !== null && outcome.arrivedS <= untilS ? outcome.arrivedS : NaN;
    const runnerAt = runner.arrivals[i]! >= 0 ? runner.arrivals[i]! : NaN;
    const bin = (t: number) => Math.min(bins - 1, Math.floor((t - fromS) / 900));
    if (engineAt >= fromS) {
      doneBy.engine[bin(engineAt)]!++;
      travel.engine.push(engineAt - outcome.departedS!);
    }
    if (runnerAt >= fromS) {
      doneBy.runner[bin(runnerAt)]!++;
      travel.runner.push(runnerAt - core.trips.startS[i]!);
    }
    if (engineAt >= fromS && runnerAt >= fromS)
      paired.push(runnerAt - core.trips.startS[i]! - (engineAt - outcome.departedS!));
  }
  const clock = (s: number) =>
    `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`;
  const lines: string[] = [];
  const log = (line: string) => {
    lines.push(line);
    console.info(line);
  };
  log(`\n${place}, ${clock(fromS)} to ${clock(untilS)}, the core's ${core.trips.count} trips`);
  log(`trips done by quarter hour   engine  runner   diff`);
  for (let b = 0; b < bins; b++)
    log(
      `  ${clock(fromS + b * 900)}-${clock(fromS + (b + 1) * 900)}            ${String(doneBy.engine[b]).padStart(6)}  ${String(doneBy.runner[b]).padStart(6)}  ${String(doneBy.runner[b]! - doneBy.engine[b]!).padStart(5)}`,
    );
  const total = (a: number[]) => a.reduce((s, x) => s + x, 0);
  log(
    `  all                         ${String(total(doneBy.engine)).padStart(6)}  ${String(total(doneBy.runner)).padStart(6)}  ${String(total(doneBy.runner) - total(doneBy.engine)).padStart(5)}`,
  );
  log(
    `travel time, s: mean         ${mean(travel.engine).toFixed(0).padStart(6)}  ${mean(travel.runner).toFixed(0).padStart(6)}`,
  );
  log(
    `                p90          ${p90(travel.engine).toFixed(0).padStart(6)}  ${p90(travel.runner).toFixed(0).padStart(6)}`,
  );
  log(
    `  paired (${paired.length} done in both): runner less engine, mean ${mean(paired).toFixed(1)} s, mean abs ${mean(paired.map(Math.abs)).toFixed(1)} s`,
  );
  const diffs = engineCells.map((e, c) => Math.abs(e - runner.recordsAtCells[c]!));
  log(
    `records per cell at ${clock(cellsAtS)}: engine ${total(engineCells)}, runner ${total(runner.recordsAtCells)}; correlation ${correlation(engineCells, runner.recordsAtCells).toFixed(3)}, mean abs diff ${mean(diffs).toFixed(1)} (engine mean ${mean(engineCells).toFixed(1)} a cell)`,
  );
  log(
    `runner: core decode ${runner.decodeMs.toFixed(0)} ms (heap after ${runner.heapAfterDecodeMB.toFixed(0)} MB), construct ${runner.constructMs.toFixed(0)} ms, ${runner.msPerSimS.toFixed(3)} ms a simulated second (x${(1000 / runner.msPerSimS).toFixed(0)}), peak heap ${runner.peakHeapMB.toFixed(0)} MB, max RSS ${runner.maxRssMB.toFixed(0)} MB`,
  );
  log(
    `engine: ${((engineWallS * 1000) / (untilS - fromS)).toFixed(1)} ms a simulated second (x${((untilS - fromS) / engineWallS).toFixed(1)}), heap ${(process.memoryUsage().heapUsed / MB).toFixed(0)} MB, max RSS ${(process.resourceUsage().maxRSS / 1000).toFixed(0)} MB`,
  );
  log(`runner hashes ${runner.hashes.join(' ')}`);
  const out = option('out');
  if (out)
    writeFileSync(
      out,
      JSON.stringify(
        {
          place,
          fromS,
          untilS,
          doneBy,
          engineCells,
          runner: { ...runner, arrivals: undefined },
          lines,
        },
        null,
        1,
      ),
    );
}

const runnerOut = option('runner-only');
if (runnerOut) await runnerOnly(runnerOut);
else await compare();
process.exit(0);
