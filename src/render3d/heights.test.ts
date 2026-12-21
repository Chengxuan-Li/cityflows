import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import { walkHeight } from './walk';
import {
  cityHeights,
  heightAt,
  heightSlopeAt,
  levelRoad,
  roadStation,
  roadSurfaceAt,
} from './heights';

it('uses the full approach instead of levelling off halfway along it', () => {
  const road = { lengthM: 140, deckM: 10, fromM: 0, toM: 10 };
  expect(heightAt(road, 0)).toBe(0);
  expect(heightAt(road, 70)).toBe(5);
  expect(heightAt(road, 105)).toBeCloseTo(8.4375);
  expect(heightAt(road, 140)).toBe(10);
  expect(heightSlopeAt(road, 0)).toBe(0);
  expect(heightSlopeAt(road, 140)).toBe(0);
});

it('keeps flat grades exact and preserves a bridge or tunnel extremum', () => {
  for (const deckM of [-5, 0, 5, 10]) {
    const flat = { lengthM: 50, deckM, fromM: deckM, toM: deckM };
    for (let s = 0; s <= 50; s += 0.5) expect(heightAt(flat, s)).toBe(deckM);
  }
  for (const deckM of [-5, 5]) {
    const bridge = { lengthM: 240, deckM, fromM: 0, toM: 0 };
    expect(heightAt(bridge, 0)).toBe(0);
    expect(heightAt(bridge, 60)).toBe(deckM);
    expect(heightAt(bridge, 120)).toBe(deckM);
    expect(heightAt(bridge, 180)).toBe(deckM);
    expect(heightAt(bridge, 240)).toBe(0);
    expect(heightSlopeAt(bridge, 120)).toBe(0);
    for (let s = 0; s <= 240; s += 0.5) {
      expect(heightAt(bridge, s)).toBeGreaterThanOrEqual(Math.min(0, deckM));
      expect(heightAt(bridge, s)).toBeLessThanOrEqual(Math.max(0, deckM));
    }
  }
});

it('matches the inferred slope through a tunnel-to-bridge connection without overshoot', () => {
  const b = buildCity('Connected grade profile', 98);
  const a = b.node(-120, 0, -1),
    ground = b.node(0, 0, 0),
    deck = b.node(140, 0, 2),
    end = b.node(300, 0, 2);
  b.road(a, ground).layer = -1;
  b.road(ground, deck).layer = 2;
  b.road(deck, end).layer = 2;
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const heights = cityHeights(result.compiled, b.city);
  const before = heights.roads[0]!,
    after = heights.roads[1]!;
  expect(heightSlopeAt(before, before.lengthM)).toBeGreaterThan(0);
  expect(heightSlopeAt(before, before.lengthM)).toBeCloseTo(heightSlopeAt(after, 0), 12);
  expect(heightSlopeAt(after, after.lengthM)).toBe(0);
  expect(heightAt(after, after.lengthM / 2)).toBeLessThan(8);
  for (const road of [before, after])
    for (let s = 0; s <= road.lengthM; s += 0.5) {
      expect(heightAt(road, s)).toBeGreaterThanOrEqual(Math.min(road.fromM, road.toM));
      expect(heightAt(road, s)).toBeLessThanOrEqual(Math.max(road.fromM, road.toM));
      if (s + 0.5 <= road.lengthM)
        expect(heightAt(road, s + 0.5)).toBeGreaterThanOrEqual(heightAt(road, s));
    }
  // Road boundaries have matching position and one-sided tangent.
  const epsilon = 1e-6;
  expect(heightAt(before, before.lengthM)).toBe(heightAt(after, 0));
  expect(
    Math.abs(heightAt(before, before.lengthM - epsilon) - heightAt(after, epsilon)),
  ).toBeLessThan(1e-5);
});

it('keeps a real junction level instead of carrying a through slope across it', () => {
  const b = buildCity('Level junction', 98);
  const a = b.node(-120, 0, -1),
    junction = b.node(0, 0, 0),
    deck = b.node(140, 0, 2),
    side = b.node(0, 120, 0);
  b.road(a, junction).layer = -1;
  b.road(junction, deck).layer = 2;
  b.road(junction, side);
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const heights = cityHeights(result.compiled, b.city);
  expect(heightSlopeAt(heights.roads[0]!, heights.roads[0]!.lengthM)).toBe(0);
  expect(heightSlopeAt(heights.roads[1]!, 0)).toBe(0);
  expect(heights.nodes[result.compiled.index.node.get(junction.id)!]).toBe(0);
});

it('keeps an outline-free junction with an allowed U-turn level', () => {
  const b = buildCity('Inclined U-turn', 98);
  const a = b.node(-120, 0, -1),
    middle = b.node(0, 0, 0),
    deck = b.node(140, 0, 2);
  const [incoming, reverse] = b.street(a, middle);
  for (const road of [incoming, reverse]) road.layer = -1;
  for (const road of b.street(middle, deck)) road.layer = 2;
  middle.turnRules.push({
    from: incoming.id,
    to: reverse.id,
    allowed: true,
    provenance: { source: 'generated' },
  });
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const city = result.compiled,
    heights = cityHeights(city, b.city),
    node = city.nodes[city.index.node.get(middle.id)!]!;
  expect(node.outline).toHaveLength(0);
  expect(city.movements.some((m) => m.node === node.idx && m.turn === 'uturn')).toBe(true);
  for (const road of city.roads) {
    const height = heights.roads[road.idx]!;
    if (road.to === node.idx) expect(heightSlopeAt(height, height.lengthM)).toBe(0);
    if (road.from === node.idx) expect(heightSlopeAt(height, 0)).toBe(0);
  }
});

it('gives a level road the height its station would, without looking the station up', () => {
  const b = buildCity('Level and ramped roads', 99);
  const west = b.node(-150, 0, 0),
    middle = b.node(0, 0, 0),
    deck = b.node(160, 20, 1);
  b.road(west, middle);
  b.road(middle, deck).layer = 1;
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const heights = cityHeights(result.compiled, b.city);
  expect(result.compiled.roads.map((road) => levelRoad(heights.roads[road.idx]!))).toEqual([
    true,
    false,
  ]);
  for (const road of result.compiled.roads) {
    const height = heights.roads[road.idx]!;
    for (const p of road.surface) {
      for (const q of [p, { x: p.x + 3, y: p.y - 2 }])
        expect(roadSurfaceAt(road, height, q)).toBe(heightAt(height, roadStation(road, q)));
    }
  }
});

it('runs a footbridge along a weir level over its bays, on terrain', () => {
  // Ground in bumps (piers at x = 20 and 60, 2 m up) under a footbridge along a weir at y = 14.
  const deck = (weir: boolean) => {
    const { city, node, street } = buildCity('Weir walkway', 1);
    street(node(0, -60), node(80, -60));
    const dm = [0, 20, 0, 20, 0];
    const bytes = Buffer.alloc(dm.length * 3 * 2);
    for (let r = 0; r < 3; r++)
      dm.forEach((v, c) => bytes.writeUInt16LE(v, (r * dm.length + c) * 2));
    city.terrain = {
      source: 'Test elevations',
      originM: { x: 0, y: 0 },
      cellM: 20,
      cols: dm.length,
      rows: 3,
      baseM: 100,
      heights: bytes.toString('base64'),
    };
    const at = [0, 10, 30, 50, 70, 80];
    city.walk = {
      nodes: Object.fromEntries(
        at.map((x, i) => [
          `wn:${i}`,
          {
            id: `wn:${i}`,
            pos: { x, y: 10 },
            layer: i === 0 || i === at.length - 1 ? 0 : 1,
            provenance: { source: 'osm' as const },
          },
        ]),
      ),
      links: Object.fromEntries(
        at.slice(1).map((x, i) => [
          `wl:${i}`,
          {
            id: `wl:${i}`,
            from: `wn:${i}`,
            to: `wn:${i + 1}`,
            line: [
              { x: at[i]!, y: 10 },
              { x, y: 10 },
            ],
            kind: 'footway' as const,
            layer: 1,
            widthM: 2,
            provenance: { source: 'osm' as const },
          },
        ]),
      ),
    };
    city.context = {
      features: weir
        ? [
            {
              kind: 'line',
              class: 'weir',
              line: [
                { x: 10, y: 14 },
                { x: 70, y: 14 },
              ],
            },
          ]
        : [],
    };
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const heights = cityHeights(result.compiled, city);
    const net = result.compiled;
    return [12, 20, 30, 40, 50, 60, 68].map((x) => {
      const l = net.walk.links.find(
        (k) => k.kind === 'footway' && k.line[0]!.x <= x && k.line.at(-1)!.x >= x,
      )!;
      return walkHeight(net, heights, l)({ x, y: 10 });
    });
  };
  const free = deck(false),
    level = deck(true);
  // Without the weir the deck rises and sags with the ground; along it, one height.
  expect(Math.max(...free) - Math.min(...free)).toBeGreaterThan(1);
  expect(Math.max(...level) - Math.min(...level)).toBeLessThan(0.01);
  expect(level[0]).toBeCloseTo(Math.max(...free), 1);
});
