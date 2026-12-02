import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { generatePopulation } from '../src/demand';
import { defaultScenario } from '../src/fixtures/scenarios';
import { importOsm } from '../src/importers/osm';
import { compile } from '../src/network';
import { citygen, freiburgImportS, SCALE, type GcOptions } from './gc-gates';
import { probeMorning } from './import-probe';

// TASK-465 phase 4: the ladder of generated cities. Each size runs alone in its own process, one
// after the other: the XML's size, generate, import (cold: the process's first), the bus lines,
// compile, the population at full demand, the morning at 0.15 from 07:00 with the step time over
// 08:00 to 08:05 (ms of wall time per simulated second), and the process's peak RSS and largest
// JS heap. Freiburg's cold import runs alone first and the default size right after it, so rule 6
// reads the two on the same machine one after the other. Usage:
//   node --experimental-strip-types --import ./bench/register.ts bench/gc-ladder.ts <out dir>
//     [--pattern organic] [--blocks 15,7,19,25] [--seed 1]

const STEP_FROM_S = 8 * 3600;
const STEP_TO_S = STEP_FROM_S + 300;
const GIB = 2 ** 30;

const seconds = (from: number) => (performance.now() - from) / 1000;

export function ladderRow(pattern: string, blocks: number, seed: number) {
  const generator = citygen(pattern);
  const options: GcOptions = { pattern, blocks };
  let heap = 0;
  const sample = () => (heap = Math.max(heap, process.memoryUsage().heapUsed));
  let started = performance.now();
  const xml = generator.generate(options, seed);
  const generateS = seconds(started);
  started = performance.now();
  const imported = importOsm(xml, generator.importOptions!(options));
  const importS = seconds(started);
  if (!imported.ok) throw new Error(JSON.stringify(imported.diagnostics.slice(-3)));
  sample();
  started = performance.now();
  const city = generator.label!(imported.city, options, seed);
  const busLinesS = seconds(started);
  started = performance.now();
  const compiled = compile(city);
  const compileS = seconds(started);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.slice(0, 3)));
  sample();
  const demand = { ...defaultScenario('grid5x5', seed).demand, personsPerResident: 1 };
  const fullPersons = generatePopulation(city, demand).length;
  let stepFrom = 0;
  let stepTo = 0;
  let steps = 0;
  started = performance.now();
  const morning = probeMorning(city, compiled.compiled, SCALE, {
    demandSeed: seed,
    untilS: STEP_TO_S,
    observe(engine) {
      if (!stepFrom && engine.timeS >= STEP_FROM_S) stepFrom = performance.now();
      if (!stepTo && engine.timeS >= STEP_TO_S) stepTo = performance.now();
      if (++steps % 6000 === 0) sample();
    },
  });
  const morningS = seconds(started);
  sample();
  return {
    pattern,
    blocks,
    seed,
    roads: Object.keys(city.roads).length,
    xmlMiB: xml.length / 2 ** 20,
    generateS,
    importS,
    busLinesS,
    compileS,
    fullPersons,
    persons: morning.persons,
    stepMsPerSimS: (stepTo - stepFrom) / (STEP_TO_S - STEP_FROM_S),
    morningS,
    peakRssGiB: (process.resourceUsage().maxRSS * 1024) / GIB,
    peakHeapGiB: heap / GIB,
  };
}

export type LadderRow = ReturnType<typeof ladderRow>;

function child(args: string[]) {
  return new Promise<void>((done, fail) => {
    const run = spawn(process.execPath, [...process.execArgv, process.argv[1]!, ...args], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    run.on('close', (status) =>
      status === 0 ? done() : fail(new Error(`${args.join(' ')}: exit ${status}`)),
    );
  });
}

const fixed = (n: number, digits: number) => n.toFixed(digits);

export function ladderTable(rows: LadderRow[], freiburgS: number) {
  const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  const header = [
    ...['Blocks', 'Roads', 'XML MiB', 'Generate s', 'Import s', 'Of Freiburg', 'Bus lines s'],
    ...['Compile s', 'Persons (full)', 'Persons (0.15)', 'Step ms/sim s at 08:00'],
    ...['Peak RSS GiB', 'Peak heap GiB'],
  ];
  return [
    `Freiburg's cold import, alone: ${fixed(freiburgS, 1)} s.`,
    '',
    line(header),
    line(header.map(() => '---')),
    ...rows.map((r) =>
      line([
        ...[r.blocks, r.roads, fixed(r.xmlMiB, 1), fixed(r.generateS, 2), fixed(r.importS, 1)],
        ...[fixed(r.importS / freiburgS, 2), fixed(r.busLinesS, 1), fixed(r.compileS, 1)],
        ...[r.fullPersons, r.persons, fixed(r.stepMsPerSimS, 1)],
        ...[fixed(r.peakRssGiB, 2), fixed(r.peakHeapGiB, 2)],
      ]),
    ),
  ].join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      pattern: { type: 'string', default: 'organic' },
      blocks: { type: 'string', default: '15,7,19,25' },
      seed: { type: 'string', default: '1' },
      worker: { type: 'string' },
    },
  });
  const out = positionals[0];
  if (!out) throw new Error('Usage: gc-ladder <out dir> [--blocks 15,7,19,25]');
  const seed = Number(values.seed);
  if (values.worker === 'freiburg') {
    writeFileSync(
      join(out, 'freiburg-import.json'),
      JSON.stringify({ importS: freiburgImportS() }),
    );
    return;
  }
  if (values.worker) {
    const blocks = Number(values.worker);
    const row = ladderRow(values.pattern, blocks, seed);
    writeFileSync(join(out, `ladder-${values.pattern}-${blocks}.json`), JSON.stringify(row));
    return;
  }
  mkdirSync(out, { recursive: true });
  const sizes = values.blocks.split(',').map(Number);
  await child([out, '--worker', 'freiburg']);
  for (const blocks of sizes)
    await child([out, '--pattern', values.pattern, '--seed', values.seed, '--worker', `${blocks}`]);
  const read = (file: string) => JSON.parse(readFileSync(join(out, file), 'utf8'));
  const rows = sizes.map((b) => read(`ladder-${values.pattern}-${b}.json`) as LadderRow);
  const text = ladderTable(rows, read('freiburg-import.json').importS);
  writeFileSync(join(out, 'ladder.md'), text + '\n');
  console.info(text);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('bench/gc-ladder.ts')) await main();
