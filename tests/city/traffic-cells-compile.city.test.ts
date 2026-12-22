import { expect, test } from 'vitest';
import { localPlace, openBundled } from '../../bench/bundled-cities';
import {
  buildCellArchive,
  cellOrder,
  compiledCell,
  encodeJson,
  readCellIndex,
  readEncoded,
  receiveCell,
  type CompiledCell,
} from '../../src/network/cell-archive';
import {
  cellExtent,
  cellPart,
  parkedWork,
  simplifiedLines,
  parkingBasis,
  parkingView,
  planParking,
  workParking,
} from '../../src/network/cell-parking';
import {
  cellContext,
  cellShare,
  type CellContext,
  firstDifference,
  joinCells,
  type CellNetwork,
  type CellPlan,
} from '../../src/network/cell-compile';
import { compile, finishCompile, type CompileOptions } from '../../src/network/compile';
import { detailCentre, openingDetail } from '../../src/network/detail';
import { nodeExtras } from '../../src/network/junctions';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): on the six hash places
// (bench/hash-places.ts), each compiled as the app opens it, the cells of 25 lane-km compiled one
// at a time with their halos join to the whole compile (`buildCellArchive` refuses a plan whose
// cells differ), and so do they by the plan read back, in the page's order, as its workers compile
// them (from the city cut and written as JSON, brought back by a structured clone), walk graph and
// all.

/** The city compiled by cell as the page's workers do it (`ui/cell-worker.ts`): three runs of
 * cells by number, each worker given its share of the city written as JSON (`cellShare`), each
 * cell's network brought back by a structured clone, in `order`, then joined; then each worker's
 * parking (`planParking`) on its own cells and those the others send it, by structured clone. */
function asWorkers(
  city: City,
  plan: CellPlan,
  order: readonly number[],
  options: CompileOptions,
  deferWalk?: (finish: () => void) => void,
) {
  const page = cellContext(city, plan, options);
  const cells: CellNetwork[] = [];
  const extents: ReturnType<typeof cellExtent>[] = [];
  const workers: { context: CellContext; own: Map<number, CompiledCell> }[] = [];
  const runs: number[][] = [];
  for (let w = 0; w < 3; w++) {
    const run = order.filter((cell) => Math.floor((cell * 3) / plan.count) === w);
    const share = cellShare(page, run);
    const tags = { used: false };
    const text = encodeJson(share.city, tags);
    const worker = cellContext(readEncoded<City>(text, tags.used), plan, options, share.at);
    const own = new Map<number, CompiledCell>();
    for (const cell of run) {
      const compiled = compiledCell(worker, cell);
      own.set(cell, compiled);
      extents[cell] = cellExtent(compiled.network);
      cells.push(receiveCell(structuredClone(compiled)));
    }
    workers.push({ context: worker, own });
    runs.push(run);
  }
  const joined = joinCells(page, cells);
  const basis = parkingBasis(page, joined);
  const results = planParking(page, runs, extents).map(({ job, cells: wanted }, w) => {
    const { context, own } = workers[w]!;
    const sent = wanted.map((cell) => {
      const from = workers.find((worker) => worker.own.has(cell))!;
      const { network, extras } = from.own.get(cell)!;
      return structuredClone(cellPart(from.context, network, extras));
    });
    const networks = [...own.values()].map(({ network }) => network);
    const view = parkingView(context, networks, sent, structuredClone(basis));
    const result = workParking(view.city, view.compiled, structuredClone(job));
    if (options.detail) result.lines = simplifiedLines(networks);
    return structuredClone(result);
  });
  outside.push(...results.flatMap((result) => result.outside));
  return finishCompile(city, joined, deferWalk, options, parkedWork(results));
}

/** The lots and strips the last `asWorkers` left to the page. */
const outside: string[] = [];

const places = [
  'luebeck',
  'zurich-airport',
  'luebeck-region-w3-3',
  'luebeck-region-w1-2',
  'sindelfingen',
  'munich',
].filter(localPlace);

test.each(places)(
  '%s: the cells compile to the whole compile',
  async (place) => {
    const { city } = await openBundled(place);
    const detail = openingDetail(Object.values(city.nodes).map(({ pos }) => pos));
    const options = detail ? { detail } : {};
    const whole = compile(city, undefined, options);
    if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics.slice(0, 3)));
    const archive = buildCellArchive(city, whole.compiled, 'hash', options);
    expect(archive.plan.count).toBeGreaterThan(1);
    const index = readCellIndex(archive.index);
    const order = cellOrder(index, detail ? detailCentre(detail) : { x: 0, y: 0 });
    outside.length = 0;
    const joined = asWorkers(city, index.plan, order, options);
    if (!joined.ok) throw new Error('No compile');
    const facilities = Object.values(city.parking ?? {}).filter((f) => f.kind !== 'garage');
    console.log(
      `${place}: ${outside.length} of ${facilities.length} lots and strips left to the page`,
    );
    // The workers place nearly all (a read outside a worker's part leaves a facility to the page).
    expect(outside.length).toBeLessThanOrEqual(Math.max(2, facilities.length * 0.02));
    expect(firstDifference(joined.compiled, whole.compiled)).toBeNull();
    expect(
      firstDifference(joined.compiled.nodes.map(nodeExtras), whole.compiled.nodes.map(nodeExtras)),
    ).toBeNull();
  },
  limit(600_000),
);
