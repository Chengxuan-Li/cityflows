import { afterEach, describe, expect, it, vi } from 'vitest';
import { raiseBlocks, unitOf, type Blocks } from '../../src/earth/build/blocks';
import { frameOf } from '../../src/earth/contract';
import { createTiles } from '../../src/earth/tiles';
import { areaOf, polygonsOf } from '../../src/earth/tiles/shapes';
import { box, hole, vectorTile } from './tiles-served';

const tile = { z: 13, x: 4274, y: 2847 };
const metres = unitOf(tile);
afterEach(() => vi.unstubAllGlobals());

/** The triangles with their corners (up is 0 or 1) and the way each faces by its corners' order. */
function facesOf({ place, facing, block, index }: Blocks) {
  const corner = (i: number) => ({
    ...{ x: place[2 * i]!, y: facing[4 * i + 3]!, z: place[2 * i + 1]! },
    normal: [0, 1, 2].map((n) => facing[4 * i + n]! / 127),
    large: block[4 * i]! / 255,
  });
  return Array.from({ length: index.length / 3 }, (_, i) => {
    const [a, b, c] = [0, 1, 2].map((k) => corner(index[3 * i + k]!));
    const [u, v] = [b!, c!].map((p) => [p.x - a!.x, (p.y - a!.y) * 100, p.z - a!.z]);
    const turn = [
      u![1]! * v![2]! - u![2]! * v![1]!,
      u![2]! * v![0]! - u![0]! * v![2]!,
      u![0]! * v![1]! - u![1]! * v![0]!,
    ];
    const outward = turn.reduce((sum, n, k) => sum + n * a!.normal[k]!, 0);
    return { corners: [a!, b!, c!], turn, outward };
  });
}

describe('blocks', () => {
  it('have a unit of their tile', () => {
    // Two of ours are one of these, as nearly as their middles agree.
    expect(unitOf({ z: 14, x: 8549, y: 5695 }) * 4096).toBeCloseTo(
      frameOf({ z: 14, x: 8549, y: 5695 }).sideM,
      6,
    );
    expect(metres * 2048).toBeCloseTo(frameOf({ z: 14, x: 8549, y: 5695 }).sideM, 0);
  });

  it('are closed above and all round, and face outward, holes too, however they are wound', () => {
    for (const wound of [
      [box(100, 100, 200, 200), hole(150, 150, 60, 60)],
      [hole(100, 100, 200, 200), box(150, 150, 60, 60)],
    ]) {
      const faces = facesOf(raiseBlocks([{ polygon: wound }], tile));
      expect(faces.every(({ outward }) => outward > 0)).toBe(true);
      const roof = faces.filter(({ corners }) => corners.every(({ y }) => y === 1));
      const above = roof.reduce((sum, { turn }) => sum + Math.hypot(...turn) / 2, 0);
      expect(above).toBeCloseTo(200 * 200 - 60 * 60, 3);
      // Eight walls of two triangles.
      expect(faces.length - roof.length).toBe(16);
    }
  });

  it('have no wall where the tile was cut', () => {
    const faces = facesOf(raiseBlocks([{ polygon: [box(0, 100, 200, 200)] }], tile));
    expect(faces.filter(({ corners }) => corners.some(({ y }) => y === 0))).toHaveLength(6);
  });

  it('tell a hall from a row of houses, and leave out what is tiny', () => {
    const [house, hall] = [10 / metres, 60 / metres].map(Math.round);
    const row = raiseBlocks([{ polygon: [box(0, 0, 40 * house!, house!)] }], tile);
    const large = raiseBlocks([{ polygon: [box(0, 0, hall!, hall!)] }], tile);
    expect(facesOf(row)[0]!.corners[0]!.large).toBe(0);
    expect(facesOf(large)[0]!.corners[0]!.large).toBe(1);
    expect(raiseBlocks([{ polygon: [box(9, 9, 2, 2)] }], tile).index).toHaveLength(0);
  });
});

it('reads the built ground of a coarse tile, cut at its edges', async () => {
  const asked: string[] = [];
  const data = vectorTile({
    building: [{ rings: [box(100, 100, 300, 300)] }, { rings: [box(-60, 1000, 160, 200)] }],
  });
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return Promise.resolve(
      url.endsWith('/planet')
        ? Response.json({ tiles: ['https://free.test/planet/v1/{z}/{x}/{y}.pbf'] })
        : new Response(data.slice().buffer),
    );
  });
  const ground = await createTiles({ pausesMs: [], answerMs: 500 }).builtGround(tile);
  expect(asked.at(-1)).toBe('https://free.test/planet/v1/13/4274/2847.pbf');
  const outlines = ground.map(({ polygon }) => polygon);
  expect(outlines.map(areaOf).sort((a, b) => a - b)).toEqual([100 * 200, 300 * 300]);
  expect(outlines.flat(2).every(([x]) => x >= 0)).toBe(true);
  expect(polygonsOf(outlines.flat())).toHaveLength(2);
});

it('keeps the heights that are mapped, and leaves the others to the rules', () => {
  const near = { z: 14, x: 8549, y: 5695 };
  const ground = [
    { polygon: [box(100, 100, 300, 300)], heightM: 31.6 },
    { polygon: [box(900, 100, 300, 300)] },
  ];
  const { block } = raiseBlocks(ground, near);
  const heights = new Set(Array.from({ length: block.length / 4 }, (_, i) => block[4 * i + 3]));
  expect([...heights]).toEqual([32, 0]);
});
