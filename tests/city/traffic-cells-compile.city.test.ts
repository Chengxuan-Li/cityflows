import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import {
  buildCellArchive,
  cellOrder,
  compileByCellsInTurns,
  readCellIndex,
} from '../../src/network/cell-archive';
import { firstDifference } from '../../src/network/cell-compile';
import { compile } from '../../src/network/compile';
import { detailCentre, openingDetail } from '../../src/network/detail';
import { nodeExtras } from '../../src/network/junctions';
import { limit } from '../timeouts';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): on the six hash places
// (bench/hash-places.ts), each compiled as the app opens it, the cells of 25 lane-km compiled one
// at a time with their halos join to the whole compile (`buildCellArchive` refuses a plan whose
// cells differ), and so do they by the plan read back, in the page's order, walk graph and all.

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
    const joined = await compileByCellsInTurns(
      city,
      index,
      order,
      async () => {},
      undefined,
      options,
    );
    if (!joined.ok) throw new Error('No compile');
    expect(firstDifference(joined.compiled, whole.compiled)).toBeNull();
    expect(
      firstDifference(joined.compiled.nodes.map(nodeExtras), whole.compiled.nodes.map(nodeExtras)),
    ).toBeNull();
  },
  limit(600_000),
);
