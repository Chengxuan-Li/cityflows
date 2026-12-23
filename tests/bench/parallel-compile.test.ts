import { deserialize, serialize } from 'node:v8';
import { expect, test } from 'vitest';
import { laneKey, moveKey, numberPart, type CellPart } from '../../bench/parallel-compile';
import { junctionCorners } from '../../src/network/junctions';
import type { CLane, CMovement, CNode, CRoad } from '../../src/network/types';

// bench/parallel-compile.ts: a cell's part, as its worker serialises it, numbered as the whole
// compile numbers it, by the main thread (the join) and by a parking worker (its view) alike.

/** A part with two roads (3 and 7) into node 5, whose movements join their lanes. */
function part(): CellPart {
  const lanes: CLane[] = [
    { idx: laneKey(3, 0), road: 3, left: -1, right: laneKey(3, 1), in: [], out: [moveKey(5, 0)] },
    { idx: laneKey(3, 1), road: 3, left: laneKey(3, 0), right: -1, in: [], out: [moveKey(5, 1)] },
    {
      idx: laneKey(7, 0),
      road: 7,
      left: -1,
      right: -1,
      in: [moveKey(5, 0), moveKey(5, 1)],
      out: [],
    },
  ] as unknown as CLane[];
  const movements: CMovement[] = [
    {
      idx: moveKey(5, 0),
      node: 5,
      fromLane: laneKey(3, 0),
      toLane: laneKey(7, 0),
      conflicts: [moveKey(5, 1)],
    },
    {
      idx: moveKey(5, 1),
      node: 5,
      fromLane: laneKey(3, 1),
      toLane: laneKey(7, 0),
      conflicts: [moveKey(5, 0)],
    },
  ] as unknown as CMovement[];
  const roads: CRoad[] = [
    { idx: 3, from: 2, to: 5, lanes: [laneKey(3, 0), laneKey(3, 1)] },
    { idx: 7, from: 5, to: 9, lanes: [laneKey(7, 0)] },
  ] as unknown as CRoad[];
  const nodes: CNode[] = [
    { idx: 5, movements: [moveKey(5, 0), moveKey(5, 1)] },
  ] as unknown as CNode[];
  return {
    cell: 0,
    nodes,
    extras: [{ corners: [{ roads: [3, 7] }] as never, signalCrossing: false }],
    movementCounts: [2],
    roads,
    laneCounts: [2, 1],
    lanes,
    movements,
    diagnostics: [],
    errors: [],
  };
}

test('a part is numbered by the lanes and movements before its roads and nodes', () => {
  // Roads 0 to 2 hold 4 lanes, 3 holds 2, 4 to 6 hold 5; nodes 0 to 4 hold 10 movements.
  const laneStart = [0, 1, 3, 4, 6, 7, 9, 11, 12, 12];
  const movementStart = [0, 2, 4, 6, 8, 10, 12, 12, 12, 12, 12];
  const network = numberPart(part(), laneStart, movementStart);
  expect(network.lanes.map((l) => [l.idx, l.left, l.right, l.in, l.out])).toEqual([
    [4, -1, 5, [], [10]],
    [5, 4, -1, [], [11]],
    [11, -1, -1, [10, 11], []],
  ]);
  expect(network.movements.map((m) => [m.idx, m.fromLane, m.toLane, m.conflicts])).toEqual([
    [10, 4, 11, [11]],
    [11, 5, 11, [10]],
  ]);
  expect(network.roads.map((r) => r.lanes)).toEqual([[4, 5], [11]]);
  expect(network.nodes[0]!.movements).toEqual([10, 11]);
  // The node's extras, which serialising drops, are back.
  expect(junctionCorners(network.nodes[0]!)).toEqual([{ roads: [3, 7] }]);
});

test('a part numbered after a round trip through v8 serialisation equals one numbered in place', () => {
  const laneStart = [0, 1, 3, 4, 6, 7, 9, 11, 12, 12];
  const movementStart = [0, 2, 4, 6, 8, 10, 12, 12, 12, 12, 12];
  const direct = numberPart(part(), laneStart, movementStart);
  const copied = numberPart(
    deserialize(serialize(part())) as CellPart,
    Int32Array.from(laneStart),
    Int32Array.from(movementStart),
  );
  expect(copied).toEqual(direct);
  expect(junctionCorners(copied.nodes[0]!)).toEqual(junctionCorners(direct.nodes[0]!));
});
