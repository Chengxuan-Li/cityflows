import { expect, test } from 'vitest';
import { buildCity } from '../../fixtures/build-city';
import { createGeoReference, localToLonLat } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { OsmData, OsmTags } from './parse';
import { compile } from '../../network';
import type { City } from '../../schema';
import { busElement, readBusStops } from './bus-stops';

const ref = createGeoReference({ lon: 7.85, lat: 48 });
const corner = (p: Vec2) => localToLonLat(ref, p);

/** A two-way street 600 m east of the origin (OSM way 1), with a one-way loop back to its start to
 * the south and one to its end to the north. */
function city(drivingSide: City['drivingSide'] = 'right') {
  const { city, node, road, street } = buildCity('stops', 1);
  city.drivingSide = drivingSide;
  const at = [0, 200, 400, 600].map((x) => node(x, 0));
  const south = [0, 600].map((x) => node(x, 200));
  for (let i = 1; i < at.length; i++)
    for (const r of street(at[i - 1]!, at[i]!)) r.provenance = { source: 'osm', osmIds: [1] };
  road(at[3]!, south[1]!);
  road(south[1]!, south[0]!);
  road(south[0]!, at[0]!);
  const north = [0, 600].map((x) => node(x, -200));
  road(at[0]!, north[0]!);
  road(north[0]!, north[1]!);
  road(north[1]!, at[3]!);
  const [nw, se] = [corner({ x: -200, y: -200 }), corner({ x: 800, y: 400 })];
  city.geo = {
    ...ref,
    bbox: [nw.lon, se.lat, se.lon, nw.lat],
    source: {
      kind: 'osm',
      snapshotDate: null,
      attribution: '',
      importerVersion: '1',
      inferredCount: 0,
    },
  };
  return city;
}

const pole = (id: number, x: number, y: number, name?: string, tag: OsmTags = {}) => ({
  id,
  ...corner({ x, y }),
  tag: { highway: 'bus_stop', ...(name && { name }), ...tag },
});
const position = (id: number, x: number, y: number, name: string) =>
  pole(id, x, y, name, { public_transport: 'stop_position', bus: 'yes' });

function read(node: OsmData['node'], of = city(), way: OsmData['way'] = []) {
  const result = compile(of);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return readBusStops({ node, way, relation: [] }, of, result.compiled);
}

test('a pole serves the direction it stands on the kerb side of', () => {
  const poles = [pole(11, 300, 6, 'Market'), pole(12, 320, -6, 'market ')];
  const right = read(poles);
  expect(right.stops.map((s) => Math.round(s.heading.x))).toEqual([1, -1]);
  expect(right.stops.map((s) => s.opposite)).toEqual(['bs:12', 'bs:11']);
  expect(right.places).toHaveLength(1);
  expect(right.stops[0]!.point.x).toBeCloseTo(300, 0);

  const left = read(poles, city('left'));
  expect(left.stops.map((s) => Math.round(s.heading.x))).toEqual([-1, 1]);
});

test('a pole on the far side of a one-way road, or without a road, is reported', () => {
  const { stops, unused, mapped } = read([
    pole(1, 300, 206, 'Inside'), // the loop runs west here: its kerb is to the north
    pole(2, 300, 194, 'Kerb'),
    pole(3, 300, 100, 'Field'),
    pole(4, 300, 6),
    pole(5, 1500, 0, 'Away'),
  ]);
  expect(mapped).toBe(5);
  expect(stops.map((s) => s.name)).toEqual(['Kerb']);
  expect(unused.map((u) => [u.osmId, u.reason])).toEqual([
    [1, 'wrong_side'],
    [3, 'no_road'],
    [4, 'unnamed'],
    [5, 'outside'],
  ]);
});

test('private roads take no stop, and a road no bus can leave is cut off', () => {
  const closed = city();
  for (const road of Object.values(closed.roads))
    if (!road.streetGroupId) road.access = { all: 'private' };
  expect(read([pole(1, 300, 194, 'Yard')], closed).unused[0]!.reason).toBe('no_bus_access');

  const dead = city();
  const ids = Object.values(dead.roads).filter((r) => !r.streetGroupId);
  delete dead.roads[ids[2]!.id]; // the south loop's way back
  expect(read([pole(1, 300, 194, 'Dead end')], dead).unused[0]!.reason).toBe('cut_off');
});

test('a stop position joins its platforms, and alone serves both directions of its way', () => {
  const way = [{ id: 1, nd: [30, 31], tag: { highway: 'residential' } }];
  const joined = read([pole(11, 300, 6, 'A'), position(30, 300, 0, 'A')], city(), way);
  expect(joined.stops.map((s) => [s.id, s.osmIds])).toEqual([['bs:11', [11, 30]]]);

  const alone = read([position(30, 300, 0, 'A')], city(), way);
  expect(alone.stops.map((s) => s.id)).toEqual(['bs:30', 'bs:30b']);
  expect(alone.stops[0]!.inferred).toEqual(['platform', 'side']);
  expect(alone.stops[0]!.opposite).toBe('bs:30b');
  expect(alone.stops[0]!.heading.x).toBeCloseTo(-alone.stops[1]!.heading.x, 6);
});

test('a stop clears the junctions at the ends of its road', () => {
  const [stop] = read([pole(11, 198, 6, 'Corner')]).stops;
  expect(stop!.at.positionM).toBeGreaterThan(11);
});

test('bus stops are told from tram and rail platforms', () => {
  expect(busElement({ public_transport: 'platform', bus: 'yes', tram: 'yes' })).toBe('platform');
  expect(busElement({ public_transport: 'platform', railway: 'platform' })).toBeNull();
  expect(busElement({ public_transport: 'platform', tram: 'yes' })).toBeNull();
  expect(busElement({ public_transport: 'stop_position', tram: 'yes' })).toBeNull();
  expect(busElement({ public_transport: 'stop_position', trolleybus: 'yes' })).toBe('position');
  expect(busElement({ highway: 'bus_stop' })).toBe('platform');
});
