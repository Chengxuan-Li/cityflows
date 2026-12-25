import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData } from '../../src/importers/osm/parse';
import { osmRef } from '../../src/importers/osm/ref';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema';

// TASK-593: each context feature names the map object it was made from.

const bounds = { min: { x: -10, y: -10 }, max: { x: 200, y: 200 } };
/** A square of `size` at (`x`, `y`) on four new nodes from `first`, as a closed way's nodes. */
function square(positions: Map<number, Vec2>, first: number, x: number, y: number, size = 10) {
  const corners = [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ] as const;
  corners.forEach(([px, py], i) => positions.set(first + i, { x: px, y: py }));
  return [first, first + 1, first + 2, first + 3, first];
}
const buildings = (features: ContextFeature[]) =>
  features.filter((f): f is ContextAreaFeature => f.kind === 'area' && f.class === 'building');

test('T593 a way, a node and a part carry the ref of their map object', () => {
  const positions = new Map<number, Vec2>();
  const data: OsmData = {
    node: [{ id: 900, lat: 0, lon: 0, tag: { natural: 'tree' } }],
    way: [
      { id: 288924186, nd: square(positions, 1, 0, 0, 40), tag: { building: 'yes' } },
      { id: 31, nd: square(positions, 11, 5, 5, 10), tag: { 'building:part': 'yes' } },
      { id: 32, nd: [21, 22], tag: { natural: 'tree_row' } },
      { id: -7, nd: square(positions, 41, 100, 0), tag: { building: 'yes' } },
    ],
    relation: [],
  };
  positions.set(900, { x: 80, y: 80 });
  positions.set(21, { x: 60, y: 60 });
  positions.set(22, { x: 60, y: 90 });
  const features = importContext(data, positions, bounds);
  const [house, unsaved] = buildings(features);
  expect(house!.ref).toBe('osm:way/288924186');
  expect(house!.parts!.map((part) => part.ref)).toEqual(['osm:way/31']);
  expect(unsaved!.ref).toBe('local:way/-7');
  expect(features.find((f) => f.kind === 'point')!.ref).toBe('osm:node/900');
  expect(features.find((f) => f.kind === 'line')!.ref).toBe('osm:way/32');
});

/** A multipolygon building of two outer rings, each of two member ways. */
function twoRings() {
  const positions = new Map<number, Vec2>();
  const a = square(positions, 4401, 0, 0),
    b = square(positions, 5501, 50, 0);
  const way = [
    { id: 1, nd: a.slice(0, 3), tag: {} },
    { id: 2, nd: a.slice(2), tag: {} },
    { id: 3, nd: b.slice(0, 3), tag: {} },
    { id: 4, nd: b.slice(2), tag: {} },
  ];
  const data: OsmData = {
    node: [],
    way,
    relation: [
      {
        id: 17368390,
        tag: { type: 'multipolygon', building: 'yes' },
        member: way.map((w) => ({ type: 'way' as const, ref: w.id, role: 'outer' })),
      },
    ],
  };
  return { data, positions };
}
const refs = (data: OsmData, positions: Map<number, Vec2>) =>
  buildings(importContext(data, positions, bounds))
    .map((f) => f.ref)
    .sort();

test('T593 each ring of a relation names the relation and its lowest node', () => {
  const { data, positions } = twoRings();
  const both = ['osm:relation/17368390#node/4401', 'osm:relation/17368390#node/5501'];
  expect(refs(data, positions)).toEqual(both);
  // The order of the members does not matter.
  const reordered: OsmData = {
    ...data,
    relation: [{ ...data.relation[0]!, member: [...data.relation[0]!.member].reverse() }],
  };
  expect(refs(reordered, positions)).toEqual(both);
  // An extract cut short lacks one member way: the ring it still gives keeps its ref.
  const truncated: OsmData = { ...data, way: data.way.filter((w) => w.id !== 4) };
  expect(refs(truncated, positions)).toEqual([both[0]]);
  // A relation of one ring is named the same way, so a second ring found later changes nothing.
  const single: OsmData = {
    ...data,
    relation: [{ ...data.relation[0]!, member: data.relation[0]!.member.slice(0, 2) }],
  };
  expect(refs(single, positions)).toEqual([both[0]]);
});

test('T593 two rings that touch at their lowest node keep refs of their own', () => {
  const positions = new Map<number, Vec2>([
    [1, { x: 10, y: 10 }],
    [2, { x: 0, y: 10 }],
    [3, { x: 0, y: 0 }],
    [4, { x: 10, y: 0 }],
    [5, { x: 20, y: 10 }],
    [6, { x: 20, y: 20 }],
    [7, { x: 10, y: 20 }],
  ]);
  const data: OsmData = {
    node: [],
    way: [
      { id: 1, nd: [1, 2, 3, 4, 1], tag: {} },
      { id: 2, nd: [1, 5, 6, 7, 1], tag: {} },
    ],
    relation: [
      {
        id: 9,
        tag: { type: 'multipolygon', building: 'yes' },
        member: [
          { type: 'way', ref: 1, role: 'outer' },
          { type: 'way', ref: 2, role: 'outer' },
        ],
      },
    ],
  };
  expect(refs(data, positions)).toEqual(['osm:relation/9#node/2', 'osm:relation/9#node/5']);
});

test('T593 an object listed twice gives one outline with its ref', () => {
  const positions = new Map<number, Vec2>();
  const way = { id: 5, nd: square(positions, 1, 0, 0), tag: { building: 'yes' } };
  const features = buildings(
    importContext({ node: [], relation: [], way: [way, way] }, positions, bounds),
  );
  expect(features.map((f) => f.ref)).toEqual(['osm:way/5', undefined]);
});

test('T593 osmRef', () => {
  expect(osmRef('node', 4401)).toBe('osm:node/4401');
  expect(osmRef('way', 0)).toBe('local:way/0');
  expect(osmRef('relation', 7, [30, 12, 44, 30])).toBe('osm:relation/7#node/12');
  expect(osmRef('way', 7, [30, 12, 44, 30])).toBe('osm:way/7');
});
