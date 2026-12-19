import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import type { City } from '../schema';
import { cityHeights, heightAt, roadStation } from './heights';
import { walkHeight } from './walk';

// A bridge on terrain spans the line between its abutments, so over a gorge its deck stays at the
// rims instead of following the ground down into it.

type Walk = NonNullable<City['walk']>;

/** The rims rise 0.05 m per metre eastward; a gorge `depthM` deep runs north along x = 0, its
 * floor 40 m wide and its walls 20 m wide. */
const groundOf = (x: number, depthM: number) =>
  0.05 * x - depthM * Math.max(0, Math.min(1, (40 - Math.abs(x)) / 20));

function gorgeTerrain(depthM: number): NonNullable<City['terrain']> {
  const cols = 61,
    rows = 81,
    bytes = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      bytes.writeInt16LE(Math.round(groundOf(-300 + c * 10, depthM) * 10), (r * cols + c) * 2);
  return {
    source: 'Test elevations',
    originM: { x: -300, y: -300 },
    cellM: 10,
    cols,
    rows,
    baseM: 100,
    heights: bytes.toString('base64'),
  };
}

/** A street on layer 1 from x = -60 to 60 along y = 0 (raised at x = 0), at grade beyond; a footway
 * beside it on its north side and, if asked, a footbridge of its own at y = 150. */
function gorgeCity(depthM: number | undefined, footbridge = false) {
  const { city, node, road, street } = buildCity('Gorge bridge', 557);
  const west = node(-60, 0),
    middle = node(0, 0, 1),
    east = node(60, 0);
  street(node(-150, 0), west);
  road(west, middle).layer = 1;
  road(middle, east).layer = 1;
  street(east, node(150, 0));
  street(node(-150, 400), node(150, 400));
  const plain = compile(city);
  if (!plain.ok) throw new Error(JSON.stringify(plain.diagnostics.slice(0, 3)));
  const edge = Math.max(
    ...plain.compiled.roads.flatMap((r) => (r.grade >= 1 ? r.surface.map((p) => p.y) : [])),
  );
  const walk: Walk = { nodes: {}, links: {} };
  const way = (name: string, y: number, points: [number, number][]) =>
    points.forEach(([x, layer], i) => {
      const id = `wn:${name}${i}`;
      walk.nodes[id] = { id, pos: { x, y }, layer, provenance: { source: 'osm' } };
      if (i)
        walk.links[`wl:${name}${i}`] = {
          id: `wl:${name}${i}`,
          from: `wn:${name}${i - 1}`,
          to: id,
          line: [walk.nodes[`wn:${name}${i - 1}`]!.pos, walk.nodes[id]!.pos],
          kind: 'footway',
          layer: 1,
          widthM: 2,
          provenance: { source: 'osm' },
        };
    });
  way('beside', edge + 1.5, [
    [-60, 0],
    [0, 1],
    [60, 0],
  ]);
  if (footbridge)
    way('alone', 150, [
      [-60, 0],
      [0, 1],
      [60, 0],
    ]);
  city.walk = walk;
  if (depthM !== undefined) city.terrain = gorgeTerrain(depthM);
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  const net = result.compiled;
  const heights = cityHeights(net, city);
  const deck = (x: number) => {
    const r = net.roads.find((r) => {
      const xs = r.reference.map((p) => p.x);
      return r.grade >= 1 && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return heightAt(heights.roads[r.idx]!, roadStation(r, { x, y: 0 }));
  };
  const footway = (y: number) => (x: number) => {
    const l = net.walk.links.find((l) => {
      const xs = l.line.map((p) => p.x);
      return l.line[0]!.y === y && Math.min(...xs) <= x && x <= Math.max(...xs);
    })!;
    return walkHeight(net, heights, l)({ x, y }) - 0.14;
  };
  return { deck, beside: footway(edge + 1.5), alone: footway(150) };
}

it('spans a road bridge over a gorge between its rims, its footway beside it at its height', () => {
  const { deck, beside } = gorgeCity(20);
  for (let x = -55; x <= 55; x += 5) {
    // On the line between the rims (100 + 0.05 x), the gorge open below it.
    expect(Math.abs(deck(x) - (100 + 0.05 * x))).toBeLessThan(0.5);
    expect(deck(x)).toBeGreaterThan(100 + groundOf(x, 20) - 1e-6);
    expect(Math.abs(beside(x) - deck(x))).toBeLessThan(0.5);
  }
  expect(deck(0) - (100 + groundOf(0, 20))).toBeGreaterThan(19);
});

it('spans a footbridge of its own over a gorge between its rims', () => {
  const { alone } = gorgeCity(20, true);
  for (let x = -55; x <= 55; x += 5)
    expect(Math.abs(alone(x) - (100 + 0.05 * x))).toBeLessThan(0.5);
});

it('keeps the share of the hump a shallow valley does not clear', () => {
  // Under a 2.5 m valley the deck still rises half its 5 m layer above the rims.
  const { deck } = gorgeCity(2.5);
  expect(deck(0) - 100).toBeGreaterThan(2);
  expect(deck(0) - 100).toBeLessThan(3.5);
  for (let x = -55; x <= 55; x += 5) expect(deck(x)).toBeGreaterThan(100 + groundOf(x, 2.5));
});

it('leaves a bridge over ground no lower than its abutments as it was without terrain', () => {
  const flat = gorgeCity(undefined),
    sloped = gorgeCity(0);
  for (let x = -55; x <= 55; x += 5) {
    expect(sloped.deck(x) - (100 + groundOf(x, 0))).toBeCloseTo(flat.deck(x), 1);
    expect(sloped.beside(x) - (100 + groundOf(x, 0))).toBeCloseTo(flat.beside(x), 1);
  }
});
