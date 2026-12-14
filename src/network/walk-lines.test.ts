import { describe, expect, test } from 'vitest';
import { emptyWalkGraph } from './walk';
import {
  laneNormals,
  packLaneNormals,
  packLines,
  unpackLine,
  walkLine,
  walkLineBox,
} from './walk-lines';

describe('packed walk lines (TASK-523)', () => {
  const lines = [
    [
      { x: 1.5, y: -2 },
      { x: 3, y: 4.25 },
    ],
    [],
    [
      { x: -0.1, y: 0.2 },
      { x: 7, y: 8 },
      { x: 1e6 + 0.123456789, y: -1e6 },
    ],
  ];

  test('unpack gives the packed points back, number for number', () => {
    const packed = packLines(lines);
    expect(lines.map((_, i) => unpackLine(packed, i))).toEqual(lines);
    expect(packed.coords.length).toBe(10);
  });

  test('a walk graph reads its lines and boxes the same, packed or not', () => {
    const links = lines.map((line) => ({ line }) as never);
    const plain = { ...emptyWalkGraph(), links };
    const packed = {
      ...emptyWalkGraph(),
      links: lines.map(() => ({ line: [] }) as never),
      packedLines: packLines(lines),
    };
    for (let i = 0; i < lines.length; i++) {
      expect(walkLine(packed, i)).toEqual(walkLine(plain, i));
      expect(walkLineBox(packed, i)).toEqual(walkLineBox(plain, i));
    }
    expect(walkLineBox(plain, 2)).toEqual([-0.1, -1e6, 1e6 + 0.123456789, 8]);
  });
});

test('lane normals packed once per shared array read back the same, the lanes left empty (TASK-523)', () => {
  const shared = [
    { x: 0, y: 1 },
    { x: 0.6, y: 0.8 },
  ];
  const own = [{ x: -1, y: 0 }];
  const lanes = [{ normals: shared }, { normals: shared }, { normals: own }, { normals: [] }];
  const before = lanes.map((lane) => lane.normals);
  const packedNormals = packLaneNormals(lanes);
  expect(lanes.every((lane) => lane.normals.length === 0)).toBe(true);
  expect(packedNormals.lines.offsets.length).toBe(4);
  const city = { lanes, packedNormals };
  expect(before.map((_, i) => laneNormals(city, i))).toEqual(before);
  expect(laneNormals({ lanes: [{ normals: own }] }, 0)).toBe(own);
});
