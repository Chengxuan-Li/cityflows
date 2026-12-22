import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { openingDetail } from '../src/network/detail';
import { compileOpened } from '../src/project/fit-connectors';
import { simView } from '../src/host/sim-view';
import { cellTiers, DEFAULT_CELL_PARAMS, type CellsCalibration } from '../src/sim/cells';
import { MESO_SPACING_M } from '../src/sim/meso';
import { openBundled } from './bundled-cities';
import { ROW, TO_ARRIVAL, ENDED_OTHERWISE } from './cells-trace';

// Traffic cells, the saved-data check after step 3 (note 12.5, parts 2 and 3). No simulation of the
// city: the reference traces (`sim-speed.ts --trace --accuracy`) and one cell at a time.
//
// Part 2, how a cell behaves, per cell and 5-minute bin of each reference: cars held (the trace's
// accumulation, all cars on the cell's roads), outflow (crossings ending in the bin: cars leaving
// for another cell or the corridor, and trips ending), and slowdown (car-seconds over the free-flow
// seconds of path covered). The trace writes a crossing when it ends, so a crossing still open at
// the end is missing: a bin's slowdown is that of its finished crossings (time in the bin over
// their free-flow time pro rata of the time), and its coverage is their share of the bin's
// car-seconds (accumulation x 300 s). A bin is filling when the cell holds more than in the bin
// before, emptying when fewer.
//
// Part 3, one coarse cell alone, fed with the test reference's arrivals at the cell and their
// paths: each crossing's entry time, its free-flow time, whether the trip ends in the cell, and the
// cell it goes on to (the trip's next crossing). Crossings open at the end are not written: the
// cell's inflow each bin is estimated from the change in cars held and the outflow, and the
// crossings missing from it get the free-flow time, end and next cell of a written crossing that
// came in before 08:00 (drawn by free-flow time with a fixed seed), and go on in the model like any other. The cell model as src/sim/cells.ts runs it: every
// record goes on at the cell's rate 1 / g(n) (n set every 5 s), and when due a trip ends or the
// record joins its way on's FIFO, which lets cars out at that way's rate (its exit roads' rates
// summed) with 60 s of time in hand banked while nobody waits; the way on always has room.
// Versions:
//   A  the current model: --baseline's g (its n the records, so the cars held times the cell's
//      share of through cars in the fit references) and its exits' rates;
//   B  g refitted on part 2's slowdown against cars held, g0 (1 + a (n / storage)^b) per cell
//      (pooled for a cell with fewer than 12 bins or none past 3 % of its storage), b from --b
//      (default 1 and 1.25: a steeper one runs away past the cars held it was fitted on),
//      extrapolated (no table end that holds g flat), exits at --rates' rates; fitted on the
//      finished crossings' slowdown in the bins they cover 90 % of, or with --fit-on implied the
//      slowdown the outflow implies, every bin;
//   C  B, and a way on at its congested rate while a queue stands at it (cars waiting at least its
//      lanes): its exit roads' cars out over the fit references' bins with a car a lane stopped
//      near their ends (no 15-minute floor);
//   D  C, and a slower recovery: g of the most cars held lately, n_eff relaxing to n over --tau s.
// Fit on --fit, test on --test; the cells are the ten jammed ones, --extra, and ten ordinary cells
// (two in each fifth of the cells by lane metres: the least and the most loaded at their peak).
// Usage: node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
//   bench/cells-replay.ts --fit a,b --test c[,d] --baseline cal.json --rates cal.json
//   [--extra 69,82] [--tau 900] [--svg dir] [--out result.json] [--calibration-out cal.json]
// --calibration-out: --baseline's calibration with B's g, for a region run: each cell's curve as a
// table on the records (cars held x the cell's share of through cars) up to its storage, the pooled
// curve as the generic one.
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args[at + 1];
};
const list = (name: string) => (option(name) ?? '').split(',').filter(Boolean);
const fitFiles = list('fit');
const testFiles = list('test');
const baseline = JSON.parse(readFileSync(option('baseline')!, 'utf8')) as CellsCalibration;
const rates = JSON.parse(readFileSync(option('rates')!, 'utf8')) as CellsCalibration;
const JAMMED = [90, 47, 17, 18, 37, 39, 126, 48, 9, 50];
const extra = list('extra').map(Number);
const tauS = Number(option('tau') ?? 900);
const svgDir = option('svg');
const out = option('out');
const BIN_S = 300;
const CLOCK_S = DEFAULT_CELL_PARAMS.clockS;
const BURST_S = DEFAULT_CELL_PARAMS.exitBurstS;
const log = (line: string) => console.info(line);

const project = await openBundled('luebeck-region');
const detail = openingDetail(Object.values(project.city.nodes).map(({ pos }) => pos));
const { validation } = compileOpened(project.city, undefined, detail && { detail });
if (!validation.ok) throw new Error('compile');
const compiled = simView(validation.compiled);
const tiers = cellTiers(compiled, detail ?? { cellM: 1000, cells: [] }, DEFAULT_CELL_PARAMS);
const { cellCount, cellOfRoad } = tiers;
const storage = Float64Array.from(tiers.laneM, (m) => Math.max(1, m / MESO_SPACING_M));
const lanesOf = (r: number) => Math.max(1, compiled.roads[r]!.lanes.length);
const isSignal = (r: number) => compiled.nodes[compiled.roads[r]!.to]?.control === 'signal';
/** Each cell's exit roads by the cell they lead to (-1: the corridor). */
const exitsTo: Map<number, number[]>[] = Array.from({ length: cellCount }, () => new Map());
for (const m of compiled.movements) {
  const from = compiled.lanes[m.fromLane]!.road;
  const c = cellOfRoad[from]!;
  const d = cellOfRoad[compiled.lanes[m.toLane]!.road]!;
  if (c < 0 || c === d) continue;
  const roads = exitsTo[c]!.get(d) ?? [];
  if (!roads.includes(from)) roads.push(from);
  exitsTo[c]!.set(d, roads);
}
const rateMap = (calibration: CellsCalibration) => {
  const vph = new Float64Array(compiled.roads.length);
  const [signal, other] = calibration.discharge!.generic;
  for (let r = 0; r < vph.length; r++) vph[r] = (isSignal(r) ? signal : other) * lanesOf(r);
  calibration.discharge!.roads.forEach((r, i) => (vph[r] = calibration.discharge!.vph[i]!));
  return vph;
};
const baselineVph = rateMap(baseline);
const freeVph = rateMap(rates);

interface Reference {
  name: string;
  keys: string[];
  held: number[][];
  through: number[][];
  queued: Float64Array[];
  passes: Float64Array[];
  rows: Float32Array;
}
function load(file: string): Reference {
  const a = JSON.parse(readFileSync(file, 'utf8')) as {
    accumulationBy5Min: Record<string, number[]>;
    throughBy5Min: Record<string, number[]>;
    queuesBy5Min: Record<string, Record<string, number>>;
    passesBy5Min: Record<string, number[]>;
  };
  const keys = Object.keys(a.accumulationBy5Min).sort((x, y) => +x - +y);
  const bytes = readFileSync(`${file}.crossings.f32`);
  let before = new Float64Array(compiled.roads.length);
  return {
    name: file.replace(/^.*[\\/]/, '').replace('.accuracy.json', ''),
    keys,
    held: keys.map((k) => a.accumulationBy5Min[k]!),
    through: keys.map((k) => a.throughBy5Min[k]!),
    queued: keys.map((k) => {
      const q = new Float64Array(compiled.roads.length);
      for (const [r, v] of Object.entries(a.queuesBy5Min[k] ?? {})) q[+r] = v;
      return q;
    }),
    passes: keys.map((k) => {
      const now = Float64Array.from(a.passesBy5Min[k]!);
      const cars = Float64Array.from(now, (v, r) => v - before[r]!);
      before = now;
      return cars;
    }),
    rows: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4),
  };
}
const fits = fitFiles.map(load);
const tests = testFiles.map(load);
const BINS = fits[0]!.keys.length;

// Part 2: each cell's bins.
interface Bin {
  held: number;
  outflow: number;
  slowdown: number;
  coverage: number;
  /** The slowdown the outflow implies: car-seconds over the free-flow time of the crossings that
   * ended in the bin (a bathtub's steady state: outflow = held / (free-flow time x g)). */
  implied: number;
  phase: 'filling' | 'emptying' | 'level';
}
function measure(ref: Reference): Bin[][] {
  const seconds = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  const ffCovered = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  const outflow = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  const ffOut = Array.from({ length: cellCount }, () => new Float64Array(BINS));
  for (let at = 0; at < ref.rows.length; at += ROW) {
    const c = ref.rows[at + 1]!;
    if (c < 0) continue;
    const tIn = ref.rows[at + 2]!;
    const tOut = ref.rows[at + 3]!;
    const ff = ref.rows[at + 4]!;
    const k = Math.min(BINS - 1, Math.floor(tOut / BIN_S));
    if (k >= 0) {
      outflow[c]![k]!++;
      ffOut[c]![k]! += ff;
    }
    const span = Math.max(1e-6, tOut - tIn);
    for (let b = Math.max(0, Math.floor(tIn / BIN_S)); b <= k; b++) {
      const overlap = Math.min(tOut, (b + 1) * BIN_S) - Math.max(tIn, b * BIN_S);
      if (overlap <= 0) continue;
      seconds[c]![b]! += overlap;
      ffCovered[c]![b]! += (ff * overlap) / span;
    }
  }
  return Array.from({ length: cellCount }, (_, c) =>
    Array.from({ length: BINS }, (_, k) => {
      const held = ref.held[k]![c]!;
      const before = k ? ref.held[k - 1]![c]! : held;
      return {
        held,
        outflow: outflow[c]![k]!,
        slowdown: seconds[c]![k]! / Math.max(1e-6, ffCovered[c]![k]!),
        coverage: seconds[c]![k]! / Math.max(1e-6, held * BIN_S),
        implied: (held * BIN_S) / Math.max(1e-6, ffOut[c]![k]!),
        phase: held > before * 1.02 ? 'filling' : held < before * 0.98 ? 'emptying' : 'level',
      };
    }),
  );
}
const fitBins = fits.map(measure);
const testBins = tests.map(measure);
const quantile = (values: number[], q: number) => {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.round((sorted.length - 1) * q)]! : NaN;
};
// Coverage by bin: how much of the late bins the finished crossings explain.
for (const [ref, bins] of [...fits.map((f, i) => [f, fitBins[i]!] as const)]) {
  const busy = (k: number) => bins.filter((cell) => cell[k]!.held >= 20).map((cell) => cell[k]!);
  log(
    `${ref.name}: coverage of the bins' car-seconds by finished crossings, by bin (cells holding 20+; median / lowest of the ten jammed): ${ref.keys
      .map(
        (key, k) =>
          `${key} ${quantile(
            busy(k).map((b) => b.coverage),
            0.5,
          ).toFixed(2)}/${Math.min(...JAMMED.map((c) => bins[c]![k]!.coverage)).toFixed(2)}`,
      )
      .join(' ')}`,
  );
}
const COVERED = 0.9;
/** B's g fitted on the finished crossings' slowdown (covered bins only) or the outflow's. */
const fitOn = option('fit-on') ?? 'slowdown';
/** The exponents B's fit may choose from. */
const exponents = (option('b') ?? '1,1.25').split(',').map(Number);
// Where both are known, how the outflow's slowdown compares with the crossings'.
{
  const ratios = fitBins.flatMap((bins) =>
    JAMMED.flatMap((c) =>
      bins[c]!.filter((b) => b.coverage >= COVERED && b.held >= 20).map(
        (b) => b.implied / b.slowdown,
      ),
    ),
  );
  log(
    `jammed cells, covered bins of 20+ cars: the outflow's slowdown over the crossings' ${[0.1, 0.25, 0.5, 0.75, 0.9].map((q) => quantile(ratios, q).toFixed(2)).join(' / ')} (deciles 1, quartiles, decile 9)`,
  );
}

// The current generic curve's outflow (n / g(n)) at 390 and 780 cars of a 25 lane-km cell.
{
  const s = 25000 / MESO_SPACING_M;
  const { g0, a, b } = baseline.generic;
  const flow = (n: number) => n / (g0 * (1 + a * (n / s) ** b));
  let peak = 0;
  for (let n = 1; n < 2 * s; n++) if (flow(n) > flow(peak)) peak = n;
  log(
    `generic g ${JSON.stringify(baseline.generic)}: outflow (n / g) at 390 cars ${flow(390).toFixed(1)}, at 780 ${flow(780).toFixed(1)} (${((100 * flow(780)) / flow(390) - 100).toFixed(1)} %), at its peak ${peak} cars ${flow(peak).toFixed(1)}, at 1,500 ${flow(1500).toFixed(1)} (storage ${Math.round(s)})`,
  );
}

// Each cell's share of through cars (the records), and mean free-flow time of a crossing.
const throughShare = new Float64Array(cellCount);
const meanFF = new Float64Array(cellCount);
{
  const held = new Float64Array(cellCount);
  const through = new Float64Array(cellCount);
  const ff = new Float64Array(cellCount);
  const count = new Float64Array(cellCount);
  for (const ref of fits) {
    for (let k = 0; k < BINS; k++)
      for (let c = 0; c < cellCount; c++) {
        held[c]! += ref.held[k]![c]!;
        through[c]! += ref.through[k]![c]!;
      }
    for (let at = 0; at < ref.rows.length; at += ROW) {
      const c = ref.rows[at + 1]!;
      if (c < 0) continue;
      ff[c]! += ref.rows[at + 4]!;
      count[c]!++;
    }
  }
  for (let c = 0; c < cellCount; c++) {
    throughShare[c] = held[c]! > 0 ? through[c]! / held[c]! : 1;
    meanFF[c] = count[c]! ? ff[c]! / count[c]! : 60;
  }
}
const gTable = (calibration: CellsCalibration, c: number, n: number) => {
  const table = calibration.g[c];
  const { g0, a, b } = calibration.generic;
  if (!table) return g0 * (1 + a * (n / storage[c]!) ** b);
  const [at, values] = table;
  if (n <= at[0]!) return values[0]!;
  for (let i = 1; i < at.length; i++)
    if (n <= at[i]!)
      return (
        values[i - 1]! + ((values[i]! - values[i - 1]!) * (n - at[i - 1]!)) / (at[i]! - at[i - 1]!)
      );
  return values.at(-1)!;
};

// B: g0 (1 + a x^b) on the fit references' covered bins, per cell (pooled where a cell's bins
// reach less than 3 % of its storage or are fewer than 12).
type Curve = { g0: number; a: number; b: number; pooled: boolean };
function fitCurve(points: [x: number, s: number, w: number][]): Curve {
  let best: Curve & { sse: number } = { g0: 1, a: 0, b: 1, pooled: false, sse: Infinity };
  for (const b of exponents) {
    let sw = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    for (const [x, s, w] of points) {
      const u = x ** b;
      sw += w;
      sx += w * u;
      sy += w * s;
      sxx += w * u * u;
      sxy += w * u * s;
    }
    let slope = (sw * sxy - sx * sy) / Math.max(1e-12, sw * sxx - sx * sx);
    if (!(slope > 0)) slope = 0;
    const g0 = Math.max(1, (sy - slope * sx) / sw);
    const a = slope / g0;
    let sse = 0;
    for (const [x, s, w] of points) sse += w * (s - g0 * (1 + a * x ** b)) ** 2;
    if (sse < best.sse) best = { g0, a, b, pooled: false, sse };
  }
  return { g0: best.g0, a: best.a, b: best.b, pooled: false };
}
const pointsOf = (c: number) =>
  fitBins.flatMap((bins) =>
    bins[c]!.filter(
      (bin) =>
        bin.held >= 3 &&
        (fitOn === 'implied'
          ? bin.outflow >= 5 && Number.isFinite(bin.implied)
          : bin.coverage >= COVERED && Number.isFinite(bin.slowdown)),
    ).map(
      (bin) =>
        [bin.held / storage[c]!, fitOn === 'implied' ? bin.implied : bin.slowdown, bin.held] as [
          number,
          number,
          number,
        ],
    ),
  );
const pooled = fitCurve(Array.from({ length: cellCount }, (_, c) => pointsOf(c)).flat());
const curves: Curve[] = Array.from({ length: cellCount }, (_, c) => {
  const points = pointsOf(c);
  const reach = Math.max(0, ...points.map(([x]) => x));
  return points.length < 12 || reach < 0.03 ? { ...pooled, pooled: true } : fitCurve(points);
});
log(`B pooled g: ${JSON.stringify(pooled)}`);
const gB = (c: number, n: number) => {
  const { g0, a, b } = curves[c]!;
  return g0 * (1 + a * (n / storage[c]!) ** b);
};

// Filling against emptying: the slowdown over B's curve, by phase.
{
  const residual = { filling: [0, 0], emptying: [0, 0] };
  for (const bins of fitBins)
    for (const c of JAMMED)
      for (const bin of bins[c]!) {
        if (bin.phase === 'level' || bin.held < 20) continue;
        if (fitOn !== 'implied' && bin.coverage < COVERED) continue;
        const s = fitOn === 'implied' ? bin.implied : bin.slowdown;
        residual[bin.phase][0]! += bin.held * Math.log(s / gB(c, bin.held));
        residual[bin.phase][1]! += bin.held;
      }
  log(
    `jammed cells, slowdown over B's curve (held-weighted geometric mean, covered bins): filling ${Math.exp(residual.filling[0]! / residual.filling[1]!).toFixed(3)}, emptying ${Math.exp(residual.emptying[0]! / residual.emptying[1]!).toFixed(3)}`,
  );
}

// C: each way on's congested rate: its exit roads' cars out over the fit references' bins in which
// they had at least a car a lane stopped near their ends, summed over the way's roads.
const congestedWay: Map<number, number>[] = Array.from({ length: cellCount }, () => new Map());
for (let c = 0; c < cellCount; c++)
  for (const [d, roads] of exitsTo[c]!) {
    const lanes = roads.reduce((sum, r) => sum + lanesOf(r), 0);
    let cars = 0;
    let bins = 0;
    for (const ref of fits)
      for (let k = 1; k < BINS; k++) {
        const queued = roads.reduce((sum, r) => sum + ref.queued[k]![r]!, 0);
        if (queued < lanes) continue;
        cars += roads.reduce((sum, r) => sum + ref.passes[k]![r]!, 0);
        bins++;
      }
    if (bins >= 2) congestedWay[c]!.set(d, (cars / bins) * (3600 / BIN_S));
  }

// The curves against the test references: the outflow each g gives at the cars held in each bin
// (held x 300 s / (the free-flow time of a crossing ending then x g)), over the outflow there,
// filling and emptying apart (bins of 20+ cars).
const curveCheck = (cells: number[], label: string) => {
  for (const [ti, ref] of tests.entries())
    for (const [name, gf] of [
      ['A', (c: number, n: number) => gTable(baseline, c, n * throughShare[c]!)],
      ['B', gB],
    ] as const) {
      const ratios: Record<string, number[]> = { filling: [], emptying: [], level: [] };
      for (const c of cells)
        for (const bin of testBins[ti]![c]!) {
          if (bin.held < 20 || bin.outflow < 5) continue;
          // implied = held x 300 / ff out, so the curve's outflow over the outflow is implied / g.
          ratios[bin.phase]!.push(bin.implied / gf(c, bin.held));
        }
      log(
        `${ref.name} ${label}, ${name}'s outflow at the cars held over the outflow (median, quartiles): ${Object.entries(
          ratios,
        )
          .map(
            ([phase, list]) =>
              `${phase} ${quantile(list, 0.5).toFixed(2)} (${quantile(list, 0.25).toFixed(2)}-${quantile(list, 0.75).toFixed(2)}, ${list.length} bins)`,
          )
          .join(', ')}`,
      );
    }
};

// Part 3: the replay.
type Version = 'A' | 'B' | 'C' | 'D';
interface Arrival {
  tIn: number;
  ff: number;
  ends: boolean;
  next: number;
}
function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function arrivals(ref: Reference, bins: Bin[][], c: number) {
  const byTrip = new Map<number, [number, number, number][]>();
  for (let at = 0; at < ref.rows.length; at += ROW) {
    const id = ref.rows[at]!;
    const entry = byTrip.get(id) ?? [];
    entry.push([ref.rows[at + 1]!, ref.rows[at + 2]!, ref.rows[at + 3]!]);
    byTrip.set(id, entry);
  }
  const written: Arrival[] = [];
  const known: number[] = [];
  for (let at = 0; at < ref.rows.length; at += ROW) {
    if (ref.rows[at + 1] !== c) continue;
    const id = ref.rows[at]!;
    const tOut = ref.rows[at + 3]!;
    const ends = !!(ref.rows[at + 6]! & (TO_ARRIVAL | ENDED_OTHERWISE));
    const after = byTrip.get(id)!.find(([cell, tIn]) => cell !== c && Math.abs(tIn - tOut) < 5);
    const next = ends ? -2 : after ? after[0] : -3;
    if (next >= -1) known.push(next);
    written.push({ tIn: ref.rows[at + 2]!, ff: ref.rows[at + 4]!, ends, next });
  }
  const random = mulberry(1000 + c);
  for (const arrival of written)
    if (arrival.next === -3)
      arrival.next = known.length ? known[Math.floor(random() * known.length)]! : -1;
  // The crossings open at the end: inflow by bin from the change in cars held and the outflow.
  const held = bins[c]!.map((b) => b.held);
  const edge = (k: number) =>
    k === 0
      ? held[0]!
      : k === BINS
        ? held[BINS - 1]! + (held[BINS - 1]! - held[BINS - 2]!) / 2
        : (held[k - 1]! + held[k]!) / 2;
  const writtenIn = new Float64Array(BINS);
  for (const a of written) writtenIn[Math.min(BINS - 1, Math.max(0, Math.floor(a.tIn / BIN_S)))]!++;
  const missing = Array.from({ length: BINS }, (_, k) =>
    Math.max(
      0,
      edge(k + 1) - edge(k) + bins[c]![k]!.outflow + (k === 0 ? edge(0) : 0) - writtenIn[k]!,
    ),
  );
  const total = missing.reduce((s, v) => s + v, 0);
  const target = Math.max(0, edge(BINS));
  // Like the crossings that came in before 08:00, drawn by their free-flow time (a long crossing
  // is the likelier to be open at the end).
  const early = written.filter((a) => a.tIn < 3600);
  const weights = early.map((a) => Math.max(1, a.ff));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const draw = () => {
    let left = random() * totalWeight;
    for (let i = 0; i < early.length; i++) if ((left -= weights[i]!) <= 0) return early[i]!;
    return early.at(-1)!;
  };
  const sampled: Arrival[] = [];
  let carry = 0;
  missing.forEach((m, k) => {
    carry += total > 0 ? (m * target) / total : 0;
    while (carry >= 1 && early.length) {
      carry--;
      const like = draw();
      sampled.push({ ...like, tIn: (k + random()) * BIN_S });
    }
  });
  return { arrivals: [...written, ...sampled].sort((a, b) => a.tIn - b.tIn), open: sampled.length };
}
/** One cell's run: cars held (mean) and outflow per bin. */
function replay(c: number, input: Arrival[], version: Version) {
  const ways = new Map<
    number,
    { free: number; congested: number; lanes: number; fifo: number[]; inHand: number }
  >();
  for (const [d, roads] of exitsTo[c]!) {
    const free = roads.reduce((s, r) => s + (version === 'A' ? baselineVph[r]! : freeVph[r]!), 0);
    const congested = congestedWay[c]!.get(d) ?? free;
    ways.set(d, {
      free,
      congested,
      lanes: roads.reduce((s, r) => s + lanesOf(r), 0),
      fifo: [],
      inHand: BURST_S,
    });
  }
  const anyWay = ways.size ? [...ways.keys()][0]! : -1;
  const target: number[] = [];
  const pending: number[] = [];
  let progress = 0;
  let rate = 1;
  let count = 0;
  let nEff = 0;
  let next = 0;
  const heldSum = new Float64Array(BINS);
  const outflow = new Float64Array(BINS);
  const g = (n: number) => {
    if (version === 'A') return gTable(baseline, c, n * throughShare[c]!);
    return gB(c, version === 'D' ? Math.max(n, nEff) : n);
  };
  const end = BINS * BIN_S;
  const room = Math.max(1, storage[c]! * DEFAULT_CELL_PARAMS.jamShare);
  let heldBack = 0;
  for (let t = 0; t < end; t++) {
    const k = Math.floor(t / BIN_S);
    // As in the model, a car comes in only while the cell has room (`jamShare` of its storage):
    // the others wait in the cell before, not counted here.
    while (next < input.length && input[next]!.tIn < t + 1 && count < room) {
      const id = next++;
      target[id] = progress + input[id]!.ff;
      pending.push(id);
      count++;
    }
    if (t % CLOCK_S === 0) {
      nEff = count >= nEff ? count : nEff - ((nEff - count) * CLOCK_S) / tauS;
      rate = 1 / g(count);
    }
    progress += rate;
    for (let i = pending.length - 1; i >= 0; i--) {
      const id = pending[i]!;
      if (target[id]! > progress) continue;
      pending.splice(i, 1);
      const arrival = input[id]!;
      const way = arrival.ends
        ? undefined
        : ways.get(ways.has(arrival.next) ? arrival.next : anyWay);
      if (way) way.fifo.push(id);
      else {
        // The trip ends here, or the cell has no way on (its cars leave at once).
        count--;
        outflow[k]!++;
      }
    }
    for (const way of ways.values()) {
      const vph =
        version !== 'A' && version !== 'B' && way.fifo.length >= way.lanes
          ? way.congested
          : way.free;
      const dischargeS = 3600 / Math.max(1, vph);
      way.inHand = Math.min(way.inHand + 1, Math.max(dischargeS, BURST_S));
      while (way.fifo.length && way.inHand >= dischargeS) {
        way.fifo.shift();
        way.inHand -= dischargeS;
        count--;
        outflow[k]!++;
      }
    }
    heldSum[k]! += count;
    if (t === end - 1) heldBack = input.filter((a) => a.tIn < end).length - next;
  }
  return {
    held: Array.from(heldSum, (s) => s / BIN_S),
    outflow: Array.from(outflow),
    heldBack,
  };
}

// The cells: the ten jammed, --extra, and ten ordinary ones.
const peakLoad = Float64Array.from(
  { length: cellCount },
  (_, c) => Math.max(...testBins[0]![c]!.map((b) => b.held)) / storage[c]!,
);
const others = [...Array(cellCount).keys()]
  .filter((c) => !JAMMED.includes(c) && !extra.includes(c))
  .sort((a, b) => tiers.laneM[a]! - tiers.laneM[b]!);
const ordinary: number[] = [];
for (let f = 0; f < 5; f++) {
  const fifth = others.slice(
    Math.floor((f * others.length) / 5),
    Math.floor(((f + 1) * others.length) / 5),
  );
  fifth.sort((a, b) => peakLoad[a]! - peakLoad[b]!);
  ordinary.push(fifth[0]!, fifth.at(-1)!);
}
log(
  `ordinary cells (by fifth of lane metres, least and most loaded at the peak of ${tests[0]!.name}): ${ordinary
    .map(
      (c) =>
        `${c} (${(tiers.laneM[c]! / 1000).toFixed(1)} lane-km, peak ${(100 * peakLoad[c]!).toFixed(1)} % of storage)`,
    )
    .join(', ')}`,
);
const chosen = [...JAMMED, ...extra, ...ordinary];
curveCheck(JAMMED, 'ten jammed cells');
curveCheck(extra, extra.join(' and '));
curveCheck(ordinary, 'ten ordinary cells');
for (const c of chosen)
  log(
    `cell ${c}: ${(tiers.laneM[c]! / 1000).toFixed(1)} lane-km; B ${curves[c]!.pooled ? 'pooled' : 'own'} g0 ${curves[c]!.g0.toFixed(2)} a ${curves[c]!.a.toFixed(1)} b ${curves[c]!.b}; through share ${throughShare[c]!.toFixed(2)}; ways on ${exitsTo[c]!.size}`,
  );

const quarter = (values: number[], mean: boolean) =>
  Array.from({ length: Math.floor(values.length / 3) }, (_, q) => {
    const s = values[3 * q]! + values[3 * q + 1]! + values[3 * q + 2]!;
    return mean ? s / 3 : s;
  });
const results: Record<string, unknown> = {};
for (const [ti, ref] of tests.entries()) {
  const summary: Record<
    Version,
    { group: string; heldErr: number; lastErr: number; outErr: number }[]
  > = {
    A: [],
    B: [],
    C: [],
    D: [],
  };
  for (const c of chosen) {
    const { arrivals: input, open } = arrivals(ref, testBins[ti]!, c);
    const refHeld = quarter(
      testBins[ti]![c]!.map((b) => b.held),
      true,
    );
    const refOut = quarter(
      testBins[ti]![c]!.map((b) => b.outflow),
      false,
    );
    const lines = [
      `  ref  held ${refHeld.map((v) => Math.round(v)).join(' ')} | out ${refOut.join(' ')}`,
    ];
    const group = JAMMED.includes(c) ? 'jammed' : extra.includes(c) ? 'extra' : 'ordinary';
    for (const version of ['A', 'B', 'C', 'D'] as const) {
      const run = replay(c, input, version);
      const held = quarter(run.held, true);
      const outQ = quarter(run.outflow, false);
      const meanRef = refHeld.reduce((s, v) => s + v, 0) / refHeld.length;
      summary[version].push({
        group,
        heldErr:
          held.reduce((s, v, q) => s + Math.abs(v - refHeld[q]!), 0) /
          held.length /
          Math.max(1, meanRef),
        lastErr: held.at(-1)! / Math.max(1, refHeld.at(-1)!) - 1,
        outErr:
          outQ.slice(0, -1).reduce((s, v, q) => s + Math.abs(v - refOut[q]!), 0) /
          Math.max(
            1,
            refOut.slice(0, -1).reduce((s, v) => s + v, 0),
          ),
      });
      lines.push(
        `  ${version}${run.heldBack ? ` (${run.heldBack} held back at the end)` : ''}    held ${held.map((v) => Math.round(v)).join(' ')} | out ${outQ.join(' ')}`,
      );
      results[`${ref.name}:${c}:${version}`] = { held, out: outQ };
    }
    results[`${ref.name}:${c}:ref`] = { held: refHeld, out: refOut };
    log(
      `${ref.name} cell ${c} (${group}; ${open} crossings open at the end, estimated), by quarter hour from 07:00:\n${lines.join('\n')}`,
    );
  }
  for (const version of ['A', 'B', 'C', 'D'] as const)
    for (const group of ['jammed', 'extra', 'ordinary']) {
      const rows = summary[version].filter((r) => r.group === group);
      if (!rows.length) continue;
      const mean = (pick: (r: (typeof rows)[number]) => number) =>
        rows.reduce((s, r) => s + pick(r), 0) / rows.length;
      log(
        `${ref.name} ${version} ${group} (${rows.length} cells): cars held, mean abs error by quarter over the mean held ${(100 * mean((r) => r.heldErr)).toFixed(0)} %; last quarter held over the reference -1: mean ${(100 * mean((r) => r.lastErr)).toFixed(0)} %, range ${(100 * Math.min(...rows.map((r) => r.lastErr))).toFixed(0)} to ${(100 * Math.max(...rows.map((r) => r.lastErr))).toFixed(0)} %; outflow abs error to 08:45 ${(100 * mean((r) => r.outErr)).toFixed(0)} %`,
      );
    }
}

// The plots: outflow against cars held, the fit and test references, filling and emptying apart,
// with A's and B's steady-state outflow (n / (mean free-flow time x g(n)) cars every 5 minutes).
if (svgDir) {
  mkdirSync(svgDir, { recursive: true });
  const panels: string[] = [];
  for (const c of chosen) {
    const all = [...fitBins, ...testBins].map((bins) => bins[c]!);
    const xMax = Math.max(...all.flat().map((b) => b.held)) * 1.1 || 1;
    const curveOut = (gf: (n: number) => number, n: number) => (BIN_S * n) / (meanFF[c]! * gf(n));
    const steps = Array.from({ length: 60 }, (_, i) => ((i + 1) * xMax) / 60);
    const yMax =
      Math.max(
        ...all.flat().map((b) => b.outflow),
        ...steps.map((n) => curveOut((m) => gB(c, m), n)),
      ) * 1.1 || 1;
    const W = 360,
      H = 240,
      P = 36;
    const X = (v: number) => P + ((W - P - 8) * v) / xMax;
    const Y = (v: number) => H - P - ((H - P - 8) * Math.min(v, yMax)) / yMax;
    const dots = all
      .flat()
      .filter((b) => b.phase !== 'level')
      .map(
        (b) =>
          `<circle cx="${X(b.held).toFixed(1)}" cy="${Y(b.outflow).toFixed(1)}" r="2.2" fill="${b.phase === 'filling' ? '#2b6cb0' : '#dd6b20'}" fill-opacity="0.7"/>`,
      )
      .join('');
    const path = (gf: (n: number) => number) =>
      steps
        .map((n, i) => `${i ? 'L' : 'M'}${X(n).toFixed(1)},${Y(curveOut(gf, n)).toFixed(1)}`)
        .join('');
    panels.push(
      `<figure><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="10">` +
        `<line x1="${P}" y1="${H - P}" x2="${W - 8}" y2="${H - P}" stroke="#999"/><line x1="${P}" y1="8" x2="${P}" y2="${H - P}" stroke="#999"/>` +
        `<text x="${W - 8}" y="${H - P + 14}" text-anchor="end">cars held (max ${Math.round(xMax)})</text>` +
        `<text x="4" y="14">outflow / 5 min (max ${Math.round(yMax)})</text>${dots}` +
        `<path d="${path((n) => gTable(baseline, c, n * throughShare[c]!))}" fill="none" stroke="#718096" stroke-width="1.5" stroke-dasharray="4 3"/>` +
        `<path d="${path((n) => gB(c, n))}" fill="none" stroke="#1a202c" stroke-width="1.5"/></svg>` +
        `<figcaption>cell ${c}: blue filling, orange emptying; dashed A, solid B</figcaption></figure>`,
    );
  }
  writeFileSync(
    `${svgDir}/outflow.html`,
    `<!doctype html><meta charset="utf-8"><title>Cells: outflow against cars held</title><style>body{font-family:sans-serif;display:flex;flex-wrap:wrap;gap:8px}figure{margin:0}</style>${panels.join('')}`,
  );
}
const calibrationOut = option('calibration-out');
if (calibrationOut) {
  const g: CellsCalibration['g'] = {};
  for (let c = 0; c < cellCount; c++) {
    if (curves[c]!.pooled) continue;
    const held = Array.from({ length: 13 }, (_, i) => (storage[c]! * i) / 12);
    g[c] = [
      held.map((n) => +(n * throughShare[c]!).toFixed(1)),
      held.map((n) => +gB(c, n).toFixed(4)),
    ];
  }
  writeFileSync(
    calibrationOut,
    JSON.stringify({
      ...baseline,
      generic: { g0: +pooled.g0.toFixed(4), a: +pooled.a.toFixed(4), b: pooled.b },
      g,
    }),
  );
}
if (out)
  writeFileSync(
    out,
    JSON.stringify({
      curves,
      pooled,
      ordinary,
      results,
      bins: Object.fromEntries(
        [...fits, ...tests].map((ref, i) => [
          ref.name,
          Object.fromEntries(chosen.map((c) => [c, [...fitBins, ...testBins][i]![c]])),
        ]),
      ),
      storage: Object.fromEntries(chosen.map((c) => [c, storage[c]])),
      meanFF: Object.fromEntries(chosen.map((c) => [c, meanFF[c]])),
    }),
  );
