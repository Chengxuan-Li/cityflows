import { expect, test } from 'vitest';
import { PATTERNS, SMALL_BLOCKS, citygen, sha, sourceOf } from '../../bench/gc-gates';
import { roundedCityJson } from '../../src/importers/generated';
import { limit } from '../timeouts';

// TASK-465 rule 2: one pinned hash a pattern at the smallest size gated (7 blocks, about 240 roads,
// seed 1, density 150), moved only on purpose: the XML exactly, the `City` as TASK-461 matches it
// across V8 versions (`roundedCityJson`, 0.1 mm). `npm run gc-gates -- --repeat` checks the exact
// `City` hash in a second process for every row. A pattern added to `PATTERNS` needs its pin here.
// TASK-463 phase 2 moved the `City` pins: bus stops read and `generate`'s lines (organic 3, radial
// none, its lines too short).

const PINS: Record<string, { xml: string; city: string }> = {
  // TASK-432: the import's late lot joins (aisles crossing a street end at a junction there) and their
  // exits move both City pins; the XML is unchanged.
  // TASK-497: imported roads gain `sideRoomM`, the room beside them free of buildings: both City pins move;
  // the XML is unchanged.
  organic: {
    xml: 'e940215cf81c42e0a95aa6d12681e5ba00d7c240745a8e160799c58e4c6480e7',
    city: '15e1d192de2625d78066a80544a3f4f8c56288659bdcd92a3dd8bc79762715aa',
  },
  radial: {
    xml: '8bc5c29dd637f691ddabd0c52d853a5615020cbd4d72a62b46f7eb6d7cc22466',
    city: '997aa9330a02c975b79da6ad5c6a85b13eb48ba372c25819c02834b263416f1c',
  },
};

const hashes = (spec: string, seed = 1) => {
  const made = sourceOf(spec).make(seed);
  return { xml: sha(made.xml!), city: made.city ? sha(roundedCityJson(made.city)) : null };
};

test(
  'the pinned hashes',
  () => {
    expect(Object.keys(PINS)).toEqual(PATTERNS);
    for (const pattern of PATTERNS)
      expect(hashes(`${pattern}@${SMALL_BLOCKS}`), pattern).toEqual(PINS[pattern]);
  },
  limit(60_000),
);

test('one changed option changes the hash', () => {
  for (const pattern of PATTERNS) {
    const xml = (seed: number, blocks: number, density?: number) =>
      sha(citygen(pattern).generate({ pattern, blocks, ...(density && { density }) }, seed));
    expect(xml(1, SMALL_BLOCKS), pattern).toBe(PINS[pattern]!.xml);
    const changed = [xml(2, SMALL_BLOCKS), xml(1, SMALL_BLOCKS + 1), xml(1, SMALL_BLOCKS, 80)];
    expect(new Set([PINS[pattern]!.xml, ...changed]).size, pattern).toBe(4);
  }
});
