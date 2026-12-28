import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  childSeed,
  featureSeed,
  hashNumber,
  hashText,
  latticeUnit,
  mix32,
  ringHash,
  seedOfRef,
  seedOfRefs,
  sequence,
  stream,
  unit,
} from '../../src/geo/seed';

// TASK-593: the integer hashes every generated look draws from.

test('T593 pinned values, which a port or the GPU twin must reproduce', () => {
  expect(seedOfRef('osm:way/288924186')).toBe(84297645);
  expect(hashText('')).toBe(1947474976);
  expect(hashNumber(0.5)).toBe(2173669600);
  expect(unit(0)).toBe(0.8799455869011581);
  expect(unit(1, 0)).toBe(0.42486203368753195);
  expect(unit(288924186, 7)).toBe(0.8877336189616472);
  expect(unit(0xffffffff, 3)).toBe(0.8940677400678396);
  expect(childSeed(288924186, 'roof')).toBe(1139777416);
  expect(childSeed(1, 2)).toBe(2848119231);
  expect(latticeUnit(3, -4)).toBe(0.7680483376607299);
  expect(latticeUnit(0.5, 2.25, 1)).toBe(0.3954516164958477);
  expect(stream('facade')(12345, 2)).toBe(0.17885823175311089);
  // `unit` for a 32-bit seed and a whole salt, as the shader's `cfMix32` computes it.
  const gpu = (seed: number, salt: number) =>
    mix32((seed ^ mix32((Math.imul(salt, 0x9e3779b1) + 0x6d2b79f5) >>> 0)) >>> 0) / 2 ** 32;
  for (const [seed, salt] of [
    [0, 0],
    [288924186, 7],
    [0xffffffff, 3],
  ] as const)
    expect(unit(seed, salt)).toBe(gpu(seed, salt));
});

test('T593 a seed is its ref, and the order of several refs does not matter', () => {
  expect(seedOfRefs(['osm:way/2', 'osm:way/1'])).toBe(seedOfRefs(['osm:way/1', 'osm:way/2']));
  expect(seedOfRefs(['osm:way/1'])).not.toBe(seedOfRefs(['osm:way/1', 'osm:way/2']));
  const ring = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 0 },
  ];
  const moved = ring.map((p) => ({ x: p.x + 500, y: p.y }));
  expect(featureSeed({ ref: 'osm:way/1', rings: [ring] })).toBe(
    featureSeed({ ref: 'osm:way/1', rings: [moved] }),
  );
  // Without a ref the outline stands in, as before the field.
  expect(featureSeed({ rings: [ring] })).toBe(ringHash(ring));
  expect(featureSeed({ rings: [ring] })).not.toBe(featureSeed({ rings: [moved] }));
  expect(featureSeed({ pos: { x: 3, y: 4 } })).toBe(ringHash([{ x: 3, y: 4 }]));
});

/** Chi-square of `values` in [0, 1) over 64 equal bins. */
function chiSquare(values: number[]) {
  const bins = new Array<number>(64).fill(0);
  for (const v of values) bins[Math.floor(v * 64)]!++;
  const expected = values.length / 64;
  return bins.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0);
}
function correlation(a: number[], b: number[]) {
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i]! - ma) * (b[i]! - mb);
    aa += (a[i]! - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  }
  return ab / Math.sqrt(aa * bb);
}

test('T593 the hashes are even and unrelated between salts, seeds, streams and cells', () => {
  const n = 65536;
  const seeds = Array.from({ length: n }, (_, i) => i);
  // 103.4 is the 99.9th percentile of chi-square with 63 degrees of freedom.
  const walls = stream('facade'),
    roofs = stream('roof');
  const draws = {
    salt1: seeds.map((s) => unit(s, 1)),
    salt2: seeds.map((s) => unit(s, 2)),
    next: seeds.map((s) => unit(s + 1, 1)),
    refs: seeds.map((s) => unit(seedOfRef(`osm:way/${288924186 + s}`), 1)),
    walls: seeds.map((s) => walls(s, 1)),
    roofs: seeds.map((s) => roofs(s, 1)),
    cells: seeds.map((s) => latticeUnit(s % 256, Math.floor(s / 256))),
    children: seeds.map((s) => childSeed(s, 'row') / 2 ** 32),
  };
  for (const [name, values] of Object.entries(draws))
    expect(chiSquare(values), name).toBeLessThan(103.4);
  for (const [a, b] of [
    ['salt1', 'salt2'],
    ['salt1', 'next'],
    ['walls', 'roofs'],
    ['salt1', 'children'],
  ] as const)
    expect(Math.abs(correlation(draws[a], draws[b])), `${a} and ${b}`).toBeLessThan(0.02);
  const roll = sequence(7);
  expect(chiSquare(Array.from({ length: n }, roll))).toBeLessThan(103.4);
  expect(sequence(7)()).toBe(sequence(7)());
});

test('T593 no sine hash is left in the TypeScript under src', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(dir, entry.name))
        : /\.tsx?$/.test(entry.name)
          ? [join(dir, entry.name)]
          : [],
    );
  // TASK-706: the GLSL noises keep their sine hashes (TASK-593), and so does a JS mirror of one,
  // which must equal its shader (src/tiled/season.ts `standNoise`, for the tests): such a line is
  // marked `// GLSL mirror: <function>`, and that GLSL function must stand in the same file.
  const mirror = (text: string, line: string) => {
    const name = /\/\/ GLSL mirror: (\w+)\r?$/.exec(line)?.[1];
    return name !== undefined && text.includes(`float ${name}(`);
  };
  const found = files('src').flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return text
      .split('\n')
      .flatMap((line, i) =>
        line.includes('Math.sin(') && line.includes('43758') && !mirror(text, line)
          ? [`${file}:${i + 1}`]
          : [],
      );
  });
  expect(found).toEqual([]);
});
