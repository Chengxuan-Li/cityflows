import { describe, expect, test } from 'vitest';
import { emptyWalkGraph } from './walk';
import { packLines, unpackLine, walkLine, walkLineBox } from './walk-lines';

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
