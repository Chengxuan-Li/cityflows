import type { Graphics } from 'pixi.js';
import { expect, test } from 'vitest';
import { pointInPolygon } from '../geo/polyline';
import { compile } from '../network';
import { grid5x5 } from '../fixtures/grid5x5';
import type { ContextFeature } from '../schema';
import { labelCandidates } from './labels';
import { drawLandforms } from './layers/landforms';
import { mapPalettes } from './style';
import {
  cliffBand,
  cliffHeightM,
  cliffSamples,
  landformCandidates,
  type LandformLine,
} from './landforms';
import { placeTrees } from './vegetation';

const cliff = (line: { x: number; y: number }[], heightM?: number): LandformLine => ({
  kind: 'line',
  class: 'landform',
  sub: 'cliff',
  line,
  ...(heightM !== undefined && { heightM }),
});

test("a cliff's band lies on its low side: south of one running east, outside a tower drawn anticlockwise", () => {
  const east = cliff([
    { x: 0, y: 0 },
    { x: 50, y: 0 },
  ]);
  const band = cliffBand(east, 4);
  expect(Math.min(...band.map((p) => p.y))).toBeCloseTo(0, 6);
  expect(Math.max(...band.map((p) => p.y))).toBeCloseTo(4, 6);
  expect(pointInPolygon({ x: 25, y: 2 }, band)).toBe(true);
  expect(pointInPolygon({ x: 25, y: -2 }, band)).toBe(false);
  for (const { n } of cliffSamples(east.line)) expect(n).toEqual({ x: -0, y: 1 });
  // Anticlockwise as the map shows it (north up, y south): east along its south side first.
  const tower = cliff([
    { x: 0, y: 20 },
    { x: 20, y: 20 },
    { x: 20, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 20 },
  ]);
  const ring = cliffBand(tower, 3);
  expect(pointInPolygon({ x: 10, y: 21.5 }, ring)).toBe(true);
  expect(pointInPolygon({ x: 21.5, y: 10 }, ring)).toBe(true);
  expect(pointInPolygon({ x: 10, y: -1.5 }, ring)).toBe(true);
  expect(pointInPolygon({ x: 10, y: 10 }, ring)).toBe(false);
  expect(pointInPolygon({ x: 10, y: 18.5 }, ring)).toBe(false);
});

test("a cliff's height: tagged, else the terrain's drop across it within 2 to 30 m, else 5 m", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
  ];
  expect(cliffHeightM(cliff(line, 15))).toBe(15);
  expect(cliffHeightM(cliff(line))).toBe(5);
  // Ground falling 1 m a metre southward: 12 m from 4 m behind to 8 m in front.
  expect(cliffHeightM(cliff(line), (_, y) => -y)).toBeCloseTo(12, 6);
  expect(cliffHeightM(cliff(line), () => 0)).toBe(2);
  expect(cliffHeightM(cliff(line), (_, y) => -10 * y)).toBe(30);
});

test('landform labels: summits with their elevation, higher first, a ridge at its middle, none unnamed', () => {
  const features: ContextFeature[] = [
    { kind: 'point', class: 'landform', sub: 'peak', pos: { x: 0, y: 0 }, eleM: 648.8 },
    {
      kind: 'point',
      class: 'landform',
      sub: 'peak',
      pos: { x: 100, y: 0 },
      name: 'Weilsberg',
      eleM: 700.7,
    },
    {
      kind: 'point',
      class: 'landform',
      sub: 'peak',
      pos: { x: 200, y: 0 },
      name: 'Großer Feldberg',
      eleM: 879.5,
    },
    { kind: 'point', class: 'landform', sub: 'volcano', pos: { x: 300, y: 0 }, name: 'Kegel' },
    {
      kind: 'line',
      class: 'landform',
      sub: 'ridge',
      name: 'Langer Rücken',
      line: [
        { x: 0, y: 100 },
        { x: 60, y: 100 },
        { x: 60, y: 140 },
      ],
    },
  ];
  const labels = landformCandidates(features, 3e6, 5e6).sort((a, b) => a.rank - b.rank);
  expect(labels.map((l) => l.text)).toEqual([
    'Großer Feldberg 880 m',
    'Weilsberg 701 m',
    'Kegel',
    'Langer Rücken',
  ]);
  expect(labels[0]).toMatchObject({ kind: 'landform', style: 'place', key: 'landform/2' });
  expect(labels[3]!.pos).toEqual({ x: 50, y: 100 });
  expect(labels[3]!.minZoom).toBeGreaterThan(labels[0]!.minZoom);
  // Among the city's labels they come after every place name, on the place names' layer.
  const city = grid5x5();
  city.context = { features };
  const result = compile(city);
  if (!result.ok) throw new Error('invalid city');
  const all = labelCandidates(result.compiled, city);
  const first = all.findIndex((c) => c.kind === 'landform');
  expect(all.filter((c) => c.kind === 'landform')).toHaveLength(4);
  expect(all.slice(first).some((c) => c.kind === 'place')).toBe(false);
});

test("a summit's name comes after the place names, a rock's after the minor streets' too", () => {
  const city = grid5x5();
  city.context = {
    features: [
      { kind: 'point', class: 'landform', sub: 'rock', pos: { x: 10, y: 10 }, name: 'Rabenstein' },
      { kind: 'point', class: 'landform', sub: 'peak', pos: { x: 90, y: 90 }, name: 'Staufen' },
    ],
  };
  for (const road of Object.values(city.roads)) road.name = 'Lindenweg';
  const result = compile(city);
  if (!result.ok) throw new Error('invalid city');
  const all = labelCandidates(result.compiled, city);
  const at = (test: (c: (typeof all)[number]) => boolean) => all.findIndex(test);
  const lastOf = (test: (c: (typeof all)[number]) => boolean) => all.findLastIndex(test);
  const street = (c: (typeof all)[number]) => c.kind === 'street' && c.style === 'minor';
  const place = (c: (typeof all)[number]) => c.kind === 'place';
  expect(at(street)).toBeGreaterThanOrEqual(0);
  expect(at(place)).toBeGreaterThanOrEqual(0);
  const peak = at((c) => c.text === 'Staufen'),
    rock = at((c) => c.text === 'Rabenstein');
  expect(peak).toBeGreaterThan(lastOf(place));
  expect(peak).toBeLessThan(at(street));
  expect(rock).toBeGreaterThan(lastOf(street));
});

test("no tree stands in a cliff's band of rock in a wood", () => {
  const city = grid5x5();
  const line = [
    { x: 1000, y: 1150 },
    { x: 1200, y: 1160 },
    { x: 1400, y: 1150 },
  ];
  city.context = {
    features: [
      {
        kind: 'area',
        class: 'green',
        sub: 'wood',
        rings: [
          [
            { x: 1000, y: 1000 },
            { x: 1400, y: 1000 },
            { x: 1400, y: 1400 },
            { x: 1000, y: 1400 },
            { x: 1000, y: 1000 },
          ],
        ],
      },
      cliff(line, 12),
    ],
  };
  const result = compile(city);
  if (!result.ok) throw new Error('invalid city');
  const trees = placeTrees(result.compiled, city).trees.filter((t) => t.source === 'wood');
  expect(trees.length).toBeGreaterThan(1000);
  const band = cliffBand(cliff(line, 12));
  expect(trees.filter((t) => pointInPolygon(t.pos, band))).toEqual([]);
  // The wood is still there on both sides of the band.
  expect(trees.some((t) => t.pos.y < 1140 && t.pos.y > 1100)).toBe(true);
  expect(trees.some((t) => t.pos.y > 1175 && t.pos.y < 1220)).toBe(true);
});

test('2D: summits, a volcano and saddles as symbols of a fixed size on screen, rocks as discs of their width', () => {
  const features: ContextFeature[] = [
    { kind: 'point', class: 'landform', sub: 'peak', pos: { x: 0, y: 0 }, name: 'Weilsberg' },
    { kind: 'point', class: 'landform', sub: 'volcano', pos: { x: 50, y: 0 }, name: 'Taufstein' },
    { kind: 'point', class: 'landform', sub: 'saddle', pos: { x: 100, y: 0 } },
    { kind: 'point', class: 'landform', sub: 'rock', pos: { x: 150, y: 0 } },
    cliff([
      { x: 0, y: 50 },
      { x: 60, y: 50 },
    ]),
    { kind: 'point', class: 'tree', pos: { x: 0, y: 100 } },
  ];
  expect(drawLandforms(features.slice(-1), mapPalettes.light)).toBeUndefined();
  const layer = drawLandforms(features, mapPalettes.light)!;
  expect(layer.count).toBe(5);
  const [peak, volcano, saddle, rock] = layer.markers.children as Graphics[];
  // The volcano has its own symbol, the notched triangle.
  expect(volcano!.context).not.toBe(peak!.context);
  layer.update(0.2, true);
  expect([peak, volcano, saddle, rock].map((g) => g!.visible)).toEqual([true, true, false, false]);
  expect(peak!.scale.x).toBeCloseTo(8 / 0.2, 6);
  const [, hachures] = layer.ground.children;
  expect(hachures!.visible).toBe(false);
  layer.update(2, true);
  expect(rock!.visible).toBe(true);
  expect(rock!.scale.x).toBeCloseTo(2, 6);
  expect(saddle!.scale.x).toBeCloseTo(6 / 2, 6);
  expect(hachures!.visible).toBe(true);
  layer.update(2, false);
  expect(layer.ground.visible || layer.markers.visible).toBe(false);
  layer.destroy();
});
