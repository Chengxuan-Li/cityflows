import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { generatePopulation, scheduleTrips } from '../src/demand';
import { createEditor } from '../src/editor';
import { simView } from '../src/host/sim-view';
import { detailAround, openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { openProject } from '../src/project/open';
import type { Scenario } from '../src/schema';
import { cellLayout, DEFAULT_CELL_PARAMS, type CellsCalibration } from '../src/sim/cells';
import { createEngine } from '../src/sim/engine';
import { DEFAULT_SIM_PARAMS } from '../src/sim/params';
import {
  buildCellDetail,
  buildMapTiles,
  captureTrips,
  coreInput,
  runSignals,
} from '../src/tiled/build';
import { encodeCore } from '../src/tiled/core';
import { TILED_FORMAT_VERSION } from '../src/tiled/format';
import { withAirportDay } from '../src/ui/open-city';

// Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase A: the tiles of a sharded place,
// built from a run of today's engine as the page runs `?city=<place>&cells&demo=camera`: the
// archive opened, compiled (by cell on the page; whole here, which deep-equals it, note 2026-12-17
// section 13), its population and trips as the page makes them, the scenario on the cells all
// coarse with the place's calibration. The run goes from the scenario's start to --until (hours)
// and each car trip's route is taken as it departs (`captureTrips`). Written to
// dist-tiles/<place>/: core.bin.gz, map/<col>-<row>.bin.gz, cells/<id>.bin.gz, manifest.json.
// Usage:
//   node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//     bench/tiles-build.ts [--place luebeck-region] [--until 10] [--out dist-tiles]

/** The place as the page opens it with `?cells&demo=camera`: the compiled city, the engine's
 * load input, and the source archive's hash. */
export async function openAsApp(place: string, dir = `fixtures/projects/${place}`) {
  const coreGz = readFileSync(`${dir}/core.cityflows.json.gz`);
  const read = (file: string) => gunzipSync(readFileSync(`${dir}/${file}.gz`)).toString('utf8');
  const opened = await openProject(gunzipSync(coreGz).toString('utf8'), {
    tile: async (f) => read(f),
  });
  if (!opened.ok) throw new Error(`${opened.file}: ${opened.error}`);
  const source = withAirportDay(opened.project);
  const points = Object.values(source.city.nodes).map(({ pos }) => pos);
  // A place small enough to open in full (the gallery's samples) gets the detail round its middle,
  // which covers all of it, so its traffic runs on the cells as a region's does.
  const detail = openingDetail(points) ?? detailAround(middleOf(points));
  const { city, validation } = compileOpened(source.city, undefined, { detail });
  if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics.slice(0, 3)));
  const editor = createEditor(city, validation);
  const first = source.scenarios[0]!;
  const population = source.population ?? generatePopulation(editor.city, first.demand);
  const trips = scheduleTrips(editor.city, population, first, editor.compiled);
  const scenario: Scenario = {
    ...first,
    simParams: {
      ...first.simParams,
      farField: 'cells',
      cells: { ...first.simParams.cells, allCoarse: true },
      // The tiles were built with brake anticipation (TASK-523), on by default on the tiled branch;
      // off by default since the merge with main (owner, 2026-12-21), so the region asks for it.
      driver: { ...first.simParams.driver, anticipation: true },
    },
  };
  // A place without its own fit of g (the gallery's samples) runs on the generic curve, as the app
  // does (`openingSwitches`).
  const calibrationFile = `${dir}/cells-calibration.json`;
  const calibration = existsSync(calibrationFile)
    ? (JSON.parse(readFileSync(calibrationFile, 'utf8')) as CellsCalibration)
    : undefined;
  const compiled = simView(editor.compiled);
  return {
    compiled: editor.compiled,
    load: { compiled, trips, scenario, population, cellsCalibration: calibration },
    sourceHash: createHash('sha256').update(coreGz).digest('hex'),
  };
}

function middleOf(points: { x: number; y: number }[]) {
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? undefined : args[at + 1];
  };
  const project = option('project')?.replace(/[\\/]+$/, '');
  const place = option('place') ?? project?.split(/[\\/]/).at(-1) ?? 'luebeck-region';
  const dir = project ?? `fixtures/projects/${place}`;
  const untilH = Number(option('until') ?? 10);
  const outDir = `${option('out') ?? 'dist-tiles'}/${place}`;
  const t0 = performance.now();
  const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);
  const { compiled, load, sourceHash } = await openAsApp(place, dir);
  console.info(
    `${place}: opened and compiled in ${seconds(t0)} s; ${compiled.roads.length} roads, ${load.trips.length} trips`,
  );
  const t1 = performance.now();
  const engine = createEngine();
  engine.load(load);
  const { scenario } = load;
  const captured = captureTrips(engine, load.compiled, load.trips, untilH * 3600, {
    progress: (timeS) => console.info(`  run ${(timeS / 3600).toFixed(2)} h, ${seconds(t1)} s`),
  });
  const runS = seconds(t1);
  console.info(`run to ${untilH} h in ${runS} s: ${captured.length} trips taken`);
  const cellParams = { ...DEFAULT_CELL_PARAMS, ...scenario.simParams.cells };
  const layout = cellLayout(load.compiled, cellParams);
  const params = { ...DEFAULT_SIM_PARAMS, ...scenario.simParams };
  const input = coreInput(
    load.compiled,
    layout,
    cellParams,
    load.cellsCalibration,
    {
      startS: scenario.startS,
      endS: scenario.endS,
      dtS: params.dtS,
      respawnS: params.gridlock.respawnS,
      source: {
        place,
        archiveSha256: sourceHash,
        seed: scenario.seed,
        routedUntilS: untilH * 3600,
      },
    },
    captured,
  );
  const t2 = performance.now();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(`${outDir}/map`, { recursive: true });
  mkdirSync(`${outDir}/cells`, { recursive: true });
  const files: Record<string, { bytes: number; raw: number; sha256: string }> = {};
  const write = (name: string, raw: Uint8Array) => {
    const gz = gzipSync(raw, { level: 9 });
    writeFileSync(`${outDir}/${name}`, gz);
    files[name] = { bytes: gz.length, raw: raw.length, sha256: sha256(gz) };
  };
  write('core.bin.gz', encodeCore(input));
  const map = buildMapTiles(compiled, layout.cellOfRoad, 2000, 1.5);
  for (const [key, raw] of map.tiles) write(`map/${key}.bin.gz`, raw);
  const timed = runSignals(compiled, engine.signalTiming());
  let signals = 0;
  let actuated = 0;
  let demandSplit = 0;
  for (const node of compiled.nodes)
    if (node.signal && layout.cellOfNode[node.idx]! >= 0) {
      signals++;
      if (node.signal.actuated) actuated++;
      if (node.signal.demandSplit) demandSplit++;
    }
  for (let c = 0; c < layout.cellCount; c++)
    write(`cells/${c}.bin.gz`, buildCellDetail(compiled, layout, c, timed));
  const writeS = seconds(t2);
  const routeRoads = captured.reduce((n, t) => n + t.roads.length, 0);
  const manifest = {
    format: TILED_FORMAT_VERSION,
    place,
    source: { archive: `${dir}/core.cityflows.json.gz`, sha256: sourceHash },
    tileM: map.tileM,
    origin: map.origin,
    grid: { cols: map.cols, rows: map.rows },
    bbox: map.bbox,
    counts: {
      roads: compiled.roads.length,
      nodes: compiled.nodes.length,
      lanes: compiled.lanes.length,
      movements: compiled.movements.length,
      cells: layout.cellCount,
      trips: captured.length,
      routeRoads,
      mapTiles: map.tiles.size,
      signals,
      actuated,
      demandSplit,
    },
    run: { startS: scenario.startS, routedUntilS: untilH * 3600, seed: scenario.seed },
    files,
  };
  writeFileSync(`${outDir}/manifest.json`, JSON.stringify(manifest, null, 1));
  const kinds: Record<string, { files: number; bytes: number; raw: number }> = {};
  for (const [name, { bytes, raw }] of Object.entries(files)) {
    const kind = name.includes('/') ? name.split('/')[0]! : 'core';
    const k = (kinds[kind] ??= { files: 0, bytes: 0, raw: 0 });
    k.files++;
    k.bytes += bytes;
    k.raw += raw;
  }
  const mb = (n: number) => (n / 1e6).toFixed(2).padStart(8);
  console.info(`\nkind    files   gz MB   raw MB   largest gz MB`);
  let total = { files: 0, bytes: 0, raw: 0 };
  for (const [kind, k] of Object.entries(kinds)) {
    const largest = Math.max(
      ...Object.entries(files)
        .filter(([name]) => (name.includes('/') ? name.split('/')[0] : 'core') === kind)
        .map(([, f]) => f.bytes),
    );
    console.info(
      `${kind.padEnd(7)} ${String(k.files).padStart(5)} ${mb(k.bytes)} ${mb(k.raw)} ${mb(largest)}`,
    );
    total = { files: total.files + k.files, bytes: total.bytes + k.bytes, raw: total.raw + k.raw };
  }
  console.info(
    `${'total'.padEnd(7)} ${String(total.files).padStart(5)} ${mb(total.bytes)} ${mb(total.raw)}`,
  );
  console.info(
    `\ntrips ${captured.length}, route roads ${routeRoads} (${(files['core.bin.gz']!.bytes / captured.length).toFixed(1)} gz bytes a trip in the core); signals ${signals} (${actuated} actuated, ${demandSplit} demand-split)`,
  );
  console.info(
    `build: ${seconds(t0)} s in all; open and compile ${((t1 - t0) / 1000).toFixed(1)} s, run ${runS} s, write ${writeS} s`,
  );
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/tiles-build.ts')) await main();
