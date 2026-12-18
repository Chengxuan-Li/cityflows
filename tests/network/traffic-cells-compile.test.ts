import { describe, expect, it } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { town } from '../../src/fixtures/town';
import type { City } from '../../src/schema';
import {
  buildCellArchive,
  compiledCell,
  decodeJson,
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
import { detailAround } from '../../src/network/detail';
import { nodeExtras } from '../../src/network/junctions';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): the city compiled a cell
// at a time, each with its halo, by the cell plan read back, in any order, is the whole compile;
// so as the page's workers do it (`ui/cell-worker.ts`): from the city cut and written as JSON
// (`cellShare`, `encodeJson`), each cell's network brought back by a structured clone.
// tests/city/traffic-cells-compile.city.test.ts checks the same on the real places.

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

/** Each city with the cell size that cuts it into a few cells; town also by a walk detail round its
 * middle (as a large place compiles), whose lines the workers simplify. */
const cities: [string, () => City, number, (city: City) => CompileOptions][] = [
  ['grid5x5', grid5x5, 0.5, () => ({})],
  ['town', town, 3, () => ({})],
  [
    'town by detail',
    town,
    3,
    (city) => {
      const nodes = Object.values(city.nodes);
      const middle = {
        x: nodes.reduce((sum, { pos }) => sum + pos.x, 0) / nodes.length,
        y: nodes.reduce((sum, { pos }) => sum + pos.y, 0) / nodes.length,
      };
      return { detail: detailAround(middle, 150, 100) };
    },
  ],
];

describe('traffic cells (phase 4 compile by cell)', () => {
  it.each(cities)(
    '%s: the cells by the plan read back are the whole compile',
    (_, make, laneKm, optionsFor) => {
      const city = make();
      const options = optionsFor(city);
      const whole = compile(city, () => {}, options);
      if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics.slice(0, 3)));
      const archive = buildCellArchive(city, whole.compiled, 'hash', options, laneKm);
      expect(archive.plan.count).toBeGreaterThan(1);
      const index = readCellIndex(archive.index);
      expect(index.city).toBe('hash');
      const order = Array.from({ length: index.plan.count }, (_, cell) => cell).reverse();
      const joined = asWorkers(city, index.plan, order, options, () => {});
      if (!joined.ok) throw new Error('The cells do not compile');
      expect(firstDifference(joined.compiled, whole.compiled)).toBeNull();
      expect(
        firstDifference(
          joined.compiled.nodes.map(nodeExtras),
          whole.compiled.nodes.map(nodeExtras),
        ),
      ).toBeNull();
      const key = (d: unknown) => JSON.stringify(d);
      expect(joined.diagnostics.map(key).sort()).toEqual(whole.diagnostics.map(key).sort());
    },
  );

  it('keeps the numbers JSON cannot hold, typed arrays and maps', () => {
    const value = {
      n: [-0, Infinity, -Infinity, NaN, 1.5],
      f: Float64Array.of(0, -0, Infinity, 2.25),
      i: Int32Array.of(-1, 7),
      m: new Map([['a', 1]]),
      u: undefined,
    };
    const back = decodeJson<typeof value>(encodeJson(value));
    expect(firstDifference(back, value)).toBeNull();
    expect(Object.is(back.n[0], -0)).toBe(true);
    expect(back.f).toBeInstanceOf(Float64Array);
    expect('u' in back).toBe(false);
  });
});
