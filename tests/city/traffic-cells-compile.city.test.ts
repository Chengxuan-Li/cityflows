import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import {
  assembleCompiled,
  buildCellArchive,
  CellArrays,
  readCell,
  readCellIndex,
} from '../../src/network/cell-archive';
import { firstDifference } from '../../src/network/cell-compile';
import { compile, compileWalkOf } from '../../src/network/compile';
import { openingDetail } from '../../src/network/detail';
import { nodeExtras } from '../../src/network/junctions';
import { limit } from '../timeouts';

// Traffic cells, phase 4 (docs/decisions/2026-12-17-traffic-cells.md): on the six hash places
// (bench/hash-places.ts), each compiled as the app opens it, the cells of 25 lane-km compiled
// one at a time with their halos join to the whole compile (`buildCellArchive` refuses an archive
// whose cells differ), and the cell archive reads back to it, walk graph and all. The engine's
// hash of a city read back is the whole compile's (the phase 4 result in the design note).

const places = [
  'luebeck',
  'zurich-airport',
  'luebeck-region-w3-3',
  'luebeck-region-w1-2',
  'sindelfingen',
  'munich',
];

test.each(places)(
  '%s: the cells compile to the whole compile and read back to it',
  async (place) => {
    const { city } = await openBundled(place);
    const detail = openingDetail(Object.values(city.nodes).map(({ pos }) => pos));
    const options = detail ? { detail } : {};
    const whole = compile(city, () => {}, options);
    if (!whole.ok) throw new Error(JSON.stringify(whole.diagnostics.slice(0, 3)));
    const archive = buildCellArchive(city, whole.compiled, whole.diagnostics, 'hash', options);
    expect(archive.plan.count).toBeGreaterThan(1);
    const arrays = new CellArrays(readCellIndex(archive.index));
    for (const text of archive.cells) arrays.add(readCell(text));
    const read = assembleCompiled(arrays);
    compileWalkOf(city, read);
    const walked = compile(city, undefined, options);
    if (!walked.ok) throw new Error('No compile');
    expect(firstDifference(read, walked.compiled)).toBeNull();
    expect(
      firstDifference(read.nodes.map(nodeExtras), walked.compiled.nodes.map(nodeExtras)),
    ).toBeNull();
  },
  limit(600_000),
);
