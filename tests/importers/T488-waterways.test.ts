import { expect, test } from 'vitest';
import type { Diagnostic } from '../../src/network';
import { importContext } from '../../src/importers/osm/context';
import type { OsmData, OsmTags } from '../../src/importers/osm/parse';
import type { Vec2 } from '../../src/geo/vec2';

// TASK-488 phases 3 and 4: what the context import keeps of water, waterways, piers, beaches and
// the coastline.

const positions = new Map<number, Vec2>([
  [1, { x: -20, y: -20 }],
  [2, { x: 20, y: -20 }],
  [3, { x: 20, y: 20 }],
  [4, { x: -20, y: 20 }],
  [5, { x: -30, y: 0 }],
  [6, { x: 30, y: 0 }],
  [7, { x: -5, y: 0 }],
]);
const bounds = { min: { x: -15, y: -15 }, max: { x: 15, y: 15 } };
const square = [1, 2, 3, 4, 1];
const across = [5, 6];
const one = (tag: OsmTags, nd: number[]) => {
  const diagnostics: Diagnostic[] = [];
  const data: OsmData = { node: [], relation: [], way: [{ id: 1, nd, tag }] };
  return { features: importContext(data, positions, bounds, diagnostics), diagnostics };
};

test('T488 a waterway keeps its class; one in any tunnel is left out', () => {
  for (const waterway of ['river', 'stream', 'canal'])
    expect(one({ waterway }, across).features).toMatchObject([
      { kind: 'line', class: 'waterway', sub: waterway },
    ]);
  for (const tunnel of ['culvert', 'yes', 'covered'])
    expect(one({ waterway: 'stream', tunnel }, across).features).toEqual([]);
  expect(one({ waterway: 'river', tunnel: 'no' }, across).features).toHaveLength(1);
});

test('T488 water keeps its water=* kind', () => {
  expect(one({ natural: 'water', water: 'canal' }, square).features).toMatchObject([
    { class: 'water', sub: 'canal' },
  ]);
  expect(one({ natural: 'water' }, square).features).toMatchObject([
    { class: 'water', sub: 'water' },
  ]);
  expect(one({ landuse: 'basin' }, square).features).toMatchObject([
    { class: 'water', sub: 'basin' },
  ]);
});

test('T488 piers and beaches are land use over the water; a pier line is a deck of its width', () => {
  expect(one({ man_made: 'pier' }, square).features).toMatchObject([
    { kind: 'area', class: 'landuse', sub: 'pier' },
  ]);
  // Land cover (2026-12-12) tells sand and shingle from a beach; all three lie over the water.
  for (const natural of ['beach', 'sand', 'shingle'])
    expect(one({ natural }, square).features).toMatchObject([{ class: 'landuse', sub: natural }]);
  const deck = one({ man_made: 'pier', highway: 'footway', width: '3' }, across).features;
  expect(deck).toMatchObject([{ kind: 'area', class: 'landuse', sub: 'pier' }]);
  const ys = deck[0]!.kind === 'area' ? deck[0]!.rings[0]!.map((p) => p.y) : [];
  expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(3);
});

test('T488 the sea is a water area of the coastline; an open coastline leaves it out with a warning', () => {
  const sea = one({ natural: 'coastline' }, across);
  expect(sea.features).toMatchObject([{ kind: 'area', class: 'water', sub: 'sea' }]);
  // The coastline runs east, so the sea is south of it (y > 0), 30 by 15 m of the bounds.
  const ring = sea.features[0]!.kind === 'area' ? sea.features[0]!.rings[0]! : [];
  expect(Math.min(...ring.map((p) => p.y))).toBe(0);
  const open = one({ natural: 'coastline' }, [5, 7]);
  expect(open.features).toEqual([]);
  expect(open.diagnostics).toMatchObject([{ severity: 'warning', code: 'osm_coastline_open' }]);
});
