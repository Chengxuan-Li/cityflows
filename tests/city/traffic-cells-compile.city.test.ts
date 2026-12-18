import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import {
  buildCellArchive,
  cellOrder,
  compiledCell,
  encodeJson,
  readCellIndex,
  readEncoded,
  receiveCell,
} from '../../src/network/cell-archive';
import {
  cellContext,
  cellShare,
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
 * cell's network brought back by a structured clone, in `order`, then joined. */
function asWorkers(
  city: City,
  plan: CellPlan,
  order: readonly number[],
  options: CompileOptions,
  deferWalk?: (finish: () => void) => void,
) {
  const page = cellContext(city, plan, options);
  const cells: CellNetwork[] = [];
  for (let w = 0; w < 3; w++) {
    const run = order.filter((cell) => Math.floor((cell * 3) / plan.count) === w);
    if (!run.length) continue;
    const share = cellShare(page, run);
    const tags = { used: false };
    const text = encodeJson(share.city, tags);
    const worker = cellContext(readEncoded<City>(text, tags.used), plan, options, share.at);
    for (const cell of run) cells.push(receiveCell(structuredClone(compiledCell(worker, cell))));
  }
  return finishCompile(city, joinCells(page, cells), deferWalk, options);
}

const places = [
  'luebeck',
  'zurich-airport',
  'luebeck-region-w3-3',
  'luebeck-region-w1-2',
  'sindelfingen',
  'munich',
];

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
    const joined = asWorkers(city, index.plan, order, options);
    if (!joined.ok) throw new Error('No compile');
    expect(firstDifference(joined.compiled, whole.compiled)).toBeNull();
    expect(
      firstDifference(joined.compiled.nodes.map(nodeExtras), whole.compiled.nodes.map(nodeExtras)),
    ).toBeNull();
  },
  limit(600_000),
);
