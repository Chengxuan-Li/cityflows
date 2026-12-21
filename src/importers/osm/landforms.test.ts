import { expect, test } from 'vitest';
import { createGeoReference, localToLonLat, lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { grid5x5 } from '../../fixtures/grid5x5';
import { citySchema } from '../../schema/city.schema';
import type { ContextFeature } from '../../schema';
import { importContext } from './context';
import { elevation } from './landforms';
import type { OsmData, OsmTags } from './parse';

const geo = createGeoReference({ lon: 8.45, lat: 50.23 });
const bounds = { min: { x: -500, y: -500 }, max: { x: 500, y: 500 } };

/** An extract built in the local frame: nodes at metres from the origin, ways through them. */
function extract() {
  const data: OsmData = { node: [], way: [], relation: [] };
  let next = 1;
  const node = (x: number, y: number, tag: OsmTags = {}) => {
    const id = next++;
    data.node.push({ id, ...localToLonLat(geo, { x, y }), tag });
    return id;
  };
  const way = (points: (Vec2 | number)[], tag: OsmTags) => {
    const nd = points.map((p) => (typeof p === 'number' ? p : node(p.x, p.y)));
    data.way.push({ id: next++, nd, tag });
  };
  return { data, node, way };
}
function read(data: OsmData) {
  const positions = new Map(data.node.map((n) => [n.id, lonLatToLocal(geo, n)]));
  return importContext(data, positions, bounds).filter((f) => f.class === 'landform');
}

test('ele reads metres with either decimal mark, negative too, and drops anything else', () => {
  expect(elevation('879,5')).toBe(879.5);
  expect(elevation('879.5')).toBe(879.5);
  expect(elevation(' 410 m')).toBe(410);
  expect(elevation('-12')).toBe(-12);
  expect(elevation('88480')).toBe(9000);
  expect(elevation('-11000')).toBe(-500);
  expect(elevation('approx 500')).toBeUndefined();
  expect(elevation('1200 ft')).toBeUndefined();
  expect(elevation(undefined)).toBeUndefined();
});

test('landforms: summits, rocks, cliffs, ridges and outcrops, clipped and in file order', () => {
  const { data, node, way } = extract();
  node(10, 20, { natural: 'peak', name: 'Großer Feldberg', ele: '879,5' });
  node(30, 20, { natural: 'peak', ele: 'approx 500' });
  node(50, 20, { natural: 'saddle', name: 'Sattel', ele: '640' });
  node(70, 20, { natural: 'rock', name: 'Walterstein', height: '6' });
  node(90, 20, { natural: 'stone' });
  node(900, 20, { natural: 'peak', name: 'Outside', ele: '700' });
  node(110, 20, { natural: 'cliff' });
  // No volcano in the pilot area (the Vogelsberg lies outside it): a hand-made one.
  node(130, 20, { natural: 'volcano', name: 'Taufstein', ele: '773', 'volcano:status': 'extinct' });
  // An east-running cliff: its low side is south (+y), so it keeps its node order.
  way(
    [
      { x: 0, y: 100 },
      { x: 40, y: 100 },
      { x: 80, y: 102 },
    ],
    { natural: 'cliff', name: 'Großer Zacken', height: '15' },
  );
  // A cliff running out of the bounds is cut at them.
  way(
    [
      { x: 400, y: 200 },
      { x: 700, y: 200 },
    ],
    { natural: 'cliff' },
  );
  way(
    [
      { x: -200, y: -100 },
      { x: -100, y: -150 },
      { x: 0, y: -120 },
    ],
    { natural: 'ridge', name: 'Langer Rücken' },
  );
  // A closed rock way 20 m square: one point at its centre, 2·sqrt(400/π) across.
  const ring = [node(200, 300), node(220, 300), node(220, 320), node(200, 320)];
  way([...ring, ring[0]!], { natural: 'rock', height: '9' });
  // An open rock way is left out.
  way(
    [
      { x: 300, y: 300 },
      { x: 310, y: 300 },
    ],
    { natural: 'rock' },
  );
  const features = read(data);
  const near = (p: Vec2, x: number, y: number) =>
    expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(0.11);
  expect(features.map((f) => `${f.kind} ${f.sub}`)).toEqual([
    'point peak',
    'point peak',
    'point saddle',
    'point rock',
    'point stone',
    'point volcano',
    'line cliff',
    'line cliff',
    'line ridge',
    'point rock',
  ]);
  type Point = Extract<ContextFeature, { kind: 'point' }>;
  type Line = Extract<ContextFeature, { kind: 'line' }>;
  const [feldberg, unnamed, saddle, walterstein, stone, volcano] = features as [
    Point,
    Point,
    Point,
    Point,
    Point,
    Point,
  ];
  const [zacken, cut, ridge] = features.slice(6) as [Line, Line, Line];
  const outcrop = features[9] as Point;
  expect(feldberg).toMatchObject({ name: 'Großer Feldberg', eleM: 879.5 });
  near(feldberg.pos, 10, 20);
  expect(unnamed.name).toBeUndefined();
  expect(unnamed.eleM).toBeUndefined();
  expect(saddle).toMatchObject({ name: 'Sattel', eleM: 640 });
  expect(walterstein).toMatchObject({ name: 'Walterstein', heightM: 6 });
  expect(walterstein.eleM).toBeUndefined();
  expect(stone.heightM).toBeUndefined();
  expect(volcano).toMatchObject({ sub: 'volcano', name: 'Taufstein', eleM: 773 });
  expect(zacken).toMatchObject({ name: 'Großer Zacken', heightM: 15 });
  near(zacken.line[0]!, 0, 100);
  near(zacken.line.at(-1)!, 80, 102);
  near(cut.line[0]!, 400, 200);
  expect(cut.line.at(-1)!.x).toBeCloseTo(500, 0);
  expect(ridge).toMatchObject({ name: 'Langer Rücken' });
  expect(ridge.heightM).toBeUndefined();
  near(outcrop.pos, 210, 310);
  expect(outcrop.crownM).toBeCloseTo(2 * Math.sqrt(400 / Math.PI), 1);
  expect(outcrop.heightM).toBe(9);
  // A city holding them round-trips its schema.
  const city = { ...grid5x5(), context: { features } };
  expect(citySchema.parse(city).context?.features).toEqual(features);
  // The same extract reads the same again.
  expect(read(data)).toEqual(features);
});
