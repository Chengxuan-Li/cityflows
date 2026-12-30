// Prototype (not for main): lines to the centimetre in the bytes of a summary (dev/globe/near-columns.ts).
import { expect, it } from 'vitest';
import { ColumnReader, ColumnWriter, outline, refused } from '../../dev/globe/near-columns';
import { rounded, stepped } from '../../dev/globe/near-live';

const lines = [
  [
    { x: -1234.567, y: 0.004 },
    { x: -1234.564, y: 0.001 },
    { x: 0.1 + 0.2, y: -1 / 3 },
    { x: 3499.995, y: -3499.995 },
  ],
  [],
  [
    { x: 0.001, y: 0.001 },
    { x: 0.002, y: 0.001 },
    { x: 0.002, y: 0.003 },
  ],
  [{ x: 7.125, y: 9 }],
];
const given = (values: typeof lines) => {
  const to = new ColumnWriter();
  outline.write(values, to, 'a');
  const limits = { a: { all: 100, one: 10, longM: 1e5, allM: 1e6 } };
  const from = new ColumnReader(to.bytes(), to.told, to.texts, limits, refused);
  const read = outline.read(values.length, from, 'a');
  from.end();
  return { read, told: to.told };
};

it('an outline comes back as it was, to the centimetre or not', () => {
  const mixed = [...lines, ...lines.map(rounded), ...lines.toReversed()];
  expect(given(mixed).read).toEqual(mixed);
  // Half the bytes, and small numbers in them.
  const { told } = given([rounded(lines[0]!)]);
  expect(told).toContainEqual(['a~x', 'i32', 4]);
  expect(told).toContainEqual(['a[]', 'f64', 0]);
});

it('is rounded by half a centimetre at most, without a corner twice, and what is too small stays', () => {
  const [long, none, small, point] = lines.map(rounded);
  expect(long).toEqual([
    { x: -1234.57, y: 0 },
    { x: -1234.56, y: 0 },
    { x: 0.3, y: -0.33 },
    { x: expect.closeTo(3500, 1) as number, y: expect.closeTo(-3500, 1) as number },
  ]);
  expect(rounded([...lines[0]!.slice(0, 1), ...lines[0]!])).toEqual(long);
  expect(none).toEqual([]);
  expect(small).toBe(lines[2]);
  expect(point).toHaveLength(1);
});

it("a road's surface keeps the number of its corners, by which the app finds its two sides", () => {
  const surface = [
    ...[
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 180, y: 0 },
    ],
    ...[
      { x: 180, y: 7.004 },
      { x: 179.996, y: 7.001 },
      { x: 0, y: 7 },
    ],
  ];
  const [one, other] = [stepped(surface).slice(0, 3), stepped(surface).slice(3)];
  expect(one).toEqual(surface.slice(0, 3));
  expect(other).toEqual([
    { x: 180, y: 7 },
    { x: 180, y: 7 },
    { x: 0, y: 7 },
  ]);
  expect(given([stepped(surface)]).read).toEqual([[...one, ...other]]);
  // Of a ring that is only a ring one of the two goes.
  expect(rounded(surface)).toHaveLength(5);
});
