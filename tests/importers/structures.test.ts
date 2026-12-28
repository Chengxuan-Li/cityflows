import { expect, test } from 'vitest';
import type { Vec2 } from '../../src/geo/vec2';
import { importContext } from '../../src/importers/osm/context';
import { buildQuery } from '../../src/importers/overpass';
import type { OsmData, OsmTags } from '../../src/importers/osm/parse';
import { plainSub, roundness, structureSub } from '../../src/importers/osm/structures';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { citySchema } from '../../src/schema/city.schema';
import type { ContextAreaFeature, ContextFeature } from '../../src/schema';
import { structureOutlines } from '../../src/render/structures';
import { hasWindows } from '../../src/render3d/context';

// Structures (importers/osm/structures.ts): its rules R1 to R6 on synthetic OSM data.

function place() {
  const data: OsmData = { node: [], way: [], relation: [] };
  const positions = new Map<number, Vec2>();
  let next = 1;
  const node = (p: Vec2, tag: OsmTags = {}) => {
    const id = next++;
    positions.set(id, p);
    data.node.push({ id, lon: 0, lat: 0, tag });
    return id;
  };
  /** A closed way through `points`. */
  const way = (points: Vec2[], tag: OsmTags) => {
    const ids = points.map((p) => node(p));
    data.way.push({ id: next++, nd: [...ids, ids[0]!], tag });
  };
  const circle = (c: Vec2, r: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      x: c.x + r * Math.cos((i / n) * 2 * Math.PI),
      y: c.y + r * Math.sin((i / n) * 2 * Math.PI),
    }));
  const rect = (c: Vec2, w: number, h: number) => [
    { x: c.x - w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y - h / 2 },
    { x: c.x + w / 2, y: c.y + h / 2 },
    { x: c.x - w / 2, y: c.y + h / 2 },
  ];
  const run = () =>
    importContext(data, positions, { min: { x: 0, y: 0 }, max: { x: 1000, y: 1000 } });
  return { node, way, circle, rect, run };
}
const structures = (features: ContextFeature[]) =>
  features.filter((f) => f.kind === 'point' && f.class === 'structure');
const buildings = (features: ContextFeature[]) =>
  features.filter((f) => f.kind === 'area' && f.class === 'building');

test('the Feldberg guyed mast node is a structure point with its kind and height', () => {
  const p = place();
  p.node(
    { x: 100, y: 100 },
    {
      man_made: 'mast',
      'tower:type': 'communication',
      'tower:construction': 'guyed_tube',
      height: '116.17',
    },
  );
  expect(p.run()).toEqual([
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 100, y: 100 },
      sub: 'mast:communication:guyed_tube',
      heightM: 116.17,
      ref: 'osm:node/1',
    },
  ]);
});

test('a chimney node in a hall is kept; a bell tower node in a church is the church', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 50, 40), { building: 'industrial' });
  p.node({ x: 110, y: 100 }, { man_made: 'chimney', height: '40' });
  p.way(p.rect({ x: 300, y: 300 }, 30, 15), { building: 'church' });
  p.node({ x: 290, y: 300 }, { man_made: 'tower', 'tower:type': 'bell_tower' });
  // A small outline is the tower a tower node inside it maps; a mast in it is kept.
  p.way(p.rect({ x: 500, y: 500 }, 10, 10), { building: 'yes' });
  p.node({ x: 500, y: 500 }, { man_made: 'tower', 'tower:type': 'communication' });
  p.node({ x: 502, y: 500 }, { man_made: 'mast' });
  expect(structures(p.run())).toEqual([
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 110, y: 100 },
      sub: 'chimney',
      heightM: 40,
      ref: 'osm:node/6',
    },
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 502, y: 500 },
      sub: 'mast:other:tube',
      ref: 'osm:node/19',
    },
  ]);
});

test('a round tank building is also a point with its diameter, and its node is dropped', () => {
  const p = place();
  p.way(p.circle({ x: 200, y: 200 }, 10, 24), { building: 'yes', man_made: 'storage_tank' });
  p.node({ x: 201, y: 200 }, { man_made: 'storage_tank' });
  const features = p.run();
  // The outline stays for the simulation and the walk; the renderer leaves it to the point.
  expect(buildings(features)).toHaveLength(1);
  expect(structureOutlines(features)).toEqual(new Set(buildings(features)));
  const [tank] = structures(features) as Extract<ContextFeature, { kind: 'point' }>[];
  expect(structures(features)).toHaveLength(1);
  expect(tank).toMatchObject({ sub: 'storage_tank', pos: { x: 200, y: 200 } });
  expect(tank!.diameterM).toBeCloseTo(20, 0);
});

test('a square tank without building is a bare building of its kind', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 20, 20), { man_made: 'storage_tank', height: '12' });
  p.way(p.rect({ x: 300, y: 100 }, 6, 4), { man_made: 'cooling' });
  expect(p.run()).toEqual([
    {
      kind: 'area',
      class: 'building',
      rings: [expect.any(Array)],
      sub: 'storage_tank',
      heightM: 12,
      ref: 'osm:way/5',
    },
    {
      kind: 'area',
      class: 'building',
      rings: [expect.any(Array)],
      sub: 'structure_cooling',
      heightM: 5,
      ref: 'osm:way/10',
    },
  ]);
});

test('raised outlines are not points: a tank keeps its min height, a chimney its building', () => {
  const p = place();
  p.way(p.circle({ x: 100, y: 100 }, 4, 16), { man_made: 'storage_tank', min_height: '20' });
  p.way(p.rect({ x: 300, y: 100 }, 2, 2), { man_made: 'chimney', 'building:min_level': '4' });
  const features = p.run();
  expect(structures(features)).toEqual([]);
  expect(buildings(features)).toMatchObject([{ sub: 'storage_tank', minHeightM: 20 }]);
});

test("an outline wider than a structure is drawn at its kind's size", () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 40, 40), { man_made: 'mast' });
  expect(structures(p.run())).toEqual([
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 100, y: 100 },
      sub: 'mast:other:tube',
      ref: 'osm:way/5',
    },
  ]);
});

test('a tower part is left to the building, with plain walls; a crane way is skipped', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 30, 30), { building: 'yes' });
  p.way(p.circle({ x: 100, y: 100 }, 5, 16), {
    'building:part': 'yes',
    man_made: 'tower',
    height: '83',
  });
  // A duplicate node of the part's tower.
  p.node({ x: 100, y: 100 }, { man_made: 'tower', 'tower:type': 'communication' });
  p.way(p.rect({ x: 400, y: 400 }, 30, 5), { man_made: 'crane', 'crane:type': 'gantry_crane' });
  const features = p.run();
  expect(structures(features)).toEqual([]);
  expect(buildings(features)).toHaveLength(1);
  expect(buildings(features)[0]).toMatchObject({
    parts: [{ heightM: 83, sub: 'structure_tower' }],
  });
});

test('an untagged round part round a tower part takes its plain walls; a square one does not', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 40, 40), { building: 'yes' });
  p.way(p.circle({ x: 100, y: 100 }, 6, 16), {
    'building:part': 'yes',
    man_made: 'tower',
    height: '83',
  });
  // The glazed section round the shaft, and a square annex beside it.
  p.way(p.circle({ x: 100, y: 100 }, 11, 8), {
    'building:part': 'yes',
    height: '40',
    min_height: '20',
  });
  p.way(p.rect({ x: 112, y: 112 }, 10, 10), { 'building:part': 'yes', height: '10' });
  const [building] = buildings(p.run()) as ContextAreaFeature[];
  expect(building!.parts!.map((part) => [part.heightM, part.sub])).toEqual(
    expect.arrayContaining([
      [83, 'structure_tower'],
      [40, 'structure_tower'],
      [10, 'yes'],
    ]),
  );
});

test("a church's bell tower part and a building=tower keep their own kind and windows", () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 40, 20), { building: 'church', amenity: 'place_of_worship' });
  p.way(p.rect({ x: 85, y: 100 }, 6, 6), {
    'building:part': 'tower',
    man_made: 'tower',
    'tower:type': 'bell_tower',
    height: '60',
  });
  p.way(p.rect({ x: 300, y: 100 }, 8, 8), { building: 'tower' });
  p.way(p.rect({ x: 500, y: 100 }, 8, 8), {
    building: 'yes',
    man_made: 'tower',
    'tower:type': 'defensive',
  });
  const [church, tower, keep] = buildings(p.run()) as ContextAreaFeature[];
  expect(church!.parts).toMatchObject([{ sub: 'tower' }]);
  expect(tower!.sub).toBe('tower');
  expect(keep!.sub).toBe('yes');
  expect(hasWindows(tower!, 20)).toBe(true);
  expect(hasWindows({ ...tower!, sub: 'structure_tower' }, 20)).toBe(false);
});

test('a round cooling tower building of 141 m is also a cooling tower', () => {
  const p = place();
  p.way(p.circle({ x: 300, y: 300 }, 50, 75), {
    building: 'industrial',
    man_made: 'tower',
    'tower:type': 'cooling',
    height: '141',
  });
  const features = p.run();
  expect(structureOutlines(features)).toEqual(new Set(buildings(features)));
  expect(structures(features)).toEqual([
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 300, y: 300 },
      sub: 'cooling_tower',
      heightM: 141,
      diameterM: expect.closeTo(100, 0),
      ref: 'osm:way/76',
    },
  ]);
});

test('a non-round building of a structure keeps its outline and takes its kind if plain', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 40, 10), { building: 'yes', man_made: 'silo' });
  p.way(p.rect({ x: 300, y: 100 }, 40, 10), { building: 'industrial', man_made: 'silo' });
  p.way(p.rect({ x: 500, y: 100 }, 12, 12), {
    building: 'yes',
    man_made: 'tower',
    'tower:type': 'cooling',
  });
  expect(buildings(p.run()).map((f) => f.kind === 'area' && f.sub)).toEqual([
    'silo',
    'industrial',
    'structure_cooling_tower',
  ]);
});

test('an outline of a chimney or mast without building is a point at its centre', () => {
  const p = place();
  p.way(p.rect({ x: 100, y: 100 }, 4, 4), { man_made: 'chimney', height: '60' });
  p.way(p.rect({ x: 200, y: 100 }, 9, 9), { man_made: 'mast', diameter: '2' });
  expect(structures(p.run())).toEqual([
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 100, y: 100 },
      sub: 'chimney',
      heightM: 60,
      diameterM: 4,
      ref: 'osm:way/5',
    },
    {
      kind: 'point',
      class: 'structure',
      pos: { x: 200, y: 100 },
      sub: 'mast:other:tube',
      diameterM: 2,
      ref: 'osm:way/10',
    },
  ]);
});

test('a demolished, removed or razed structure is not imported', () => {
  const p = place();
  // Staudinger's razed cooling towers (way 145477332).
  p.way(p.circle({ x: 200, y: 200 }, 30, 24), {
    'demolished:building': 'cooling_tower',
    man_made: 'cooling_tower',
    height: '38',
  });
  p.node({ x: 400, y: 400 }, { man_made: 'chimney', 'removed:man_made': 'chimney' });
  p.node({ x: 500, y: 400 }, { man_made: 'mast', 'razed:building': 'yes' });
  p.node({ x: 600, y: 400 }, { man_made: 'chimney' });
  const features = p.run();
  expect(structures(features)).toEqual([expect.objectContaining({ pos: { x: 600, y: 400 } })]);
  expect(buildings(features)).toEqual([]);
});

test('a chimney or cooling tower out of use is idle', () => {
  expect(structureSub('chimney', { disused: 'yes' })).toBe('chimney:idle');
  expect(structureSub('chimney', { abandoned: 'yes' })).toBe('chimney:idle');
  expect(structureSub('chimney', { historic: 'industrial' })).toBe('chimney:idle');
  expect(structureSub('chimney', { 'disused:man_made': 'chimney' })).toBe('chimney:idle');
  expect(structureSub('chimney', { disused: 'no' })).toBe('chimney');
  expect(structureSub('tower', { 'tower:type': 'cooling', 'abandoned:power': 'plant' })).toBe(
    'cooling_tower:idle',
  );
  expect(structureSub('mast', { disused: 'yes' })).toBe('mast:other:tube');
  // A chimney's or cooling tower's building or part keeps its plain walls, marked idle.
  expect(plainSub({ man_made: 'chimney', disused: 'yes', 'building:part': 'yes' })).toBe(
    'structure_chimney_idle',
  );
  expect(plainSub({ man_made: 'cooling_tower', 'disused:power': 'plant', building: 'yes' })).toBe(
    'structure_cooling_tower_idle',
  );
  expect(plainSub({ man_made: 'chimney', 'building:part': 'yes' })).toBe('structure_chimney');
});

test('aliases, turbines and power supports, and the bounds', () => {
  const p = place();
  p.node({ x: 10, y: 10 }, { man_made: 'communications_tower', height: '40' });
  p.node({ x: 20, y: 10 }, { man_made: 'tank' });
  p.node({ x: 30, y: 10 }, { man_made: 'tower', power: 'tower' });
  p.node({ x: 40, y: 10 }, { man_made: 'tower', power: 'generator', 'generator:source': 'wind' });
  p.node({ x: 1200, y: 10 }, { man_made: 'chimney' });
  p.node({ x: 50, y: 10 }, { man_made: 'crane', 'crane:type': 'portal_crane' });
  expect(structures(p.run()).map((f) => f.kind === 'point' && f.sub)).toEqual([
    'tower:communication:lattice',
    'storage_tank',
    'crane:portal',
  ]);
  // The query fetches them as nodes and as outlines (query version 17).
  const query = buildQuery([8.444, 50.223, 8.472, 50.241]);
  expect(query).toContain(
    'node[man_made~"^(chimney|tower|mast|water_tower|silo|storage_tank|tank|',
  );
  expect(query).toContain('way[man_made~"^(chimney|tower|mast|water_tower|silo|storage_tank|tank|');
});

test('kinds and builds follow the tags, else the height', () => {
  expect(structureSub('mast', { 'tower:type': 'siren' })).toBe('mast:other:tube');
  expect(structureSub('mast', {}, 150)).toBe('mast:other:guyed_tube');
  expect(structureSub('mast', { 'tower:construction': 'freestanding' }, 150)).toBe(
    'mast:other:tube',
  );
  expect(
    structureSub('mast', { 'tower:type': 'lighting', 'tower:construction': 'lattice_steel' }),
  ).toBe('mast:lighting:lattice');
  expect(structureSub('tower', { 'tower:type': 'communication' })).toBe(
    'tower:communication:concrete',
  );
  expect(structureSub('tower', { 'tower:type': 'observation' })).toBe('tower:observation:lattice');
  expect(structureSub('tower', { 'tower:type': 'church' })).toBe('tower:other:concrete');
  expect(structureSub('crane', { 'crane:type': 'container_crane' })).toBe('crane:gantry');
  expect(
    roundness(
      Array.from({ length: 5 }, (_, i) => ({ x: [0, 1, 1, 0, 0][i]!, y: [0, 0, 1, 1, 0][i]! })),
    ),
  ).toBeCloseTo(Math.PI / 4);
});

test('the schema takes a structure point and refuses a zero diameter', () => {
  const point = {
    kind: 'point',
    class: 'structure',
    pos: { x: 1, y: 2 },
    sub: 'chimney',
    heightM: 30,
    diameterM: 3,
  };
  const city = (feature: object) =>
    citySchema.safeParse({ ...grid5x5(), context: { features: [feature] } });
  expect(city(point).success).toBe(true);
  expect(city({ ...point, diameterM: 0 }).success).toBe(false);
});

test('the buildings the kerb strips, the walk and the airside see are the same without structures', () => {
  const build = (structuresTagged: boolean) => {
    const p = place();
    const tag = (t: OsmTags) => (structuresTagged ? t : {});
    p.way(p.circle({ x: 200, y: 200 }, 10, 24), {
      building: 'yes',
      ...tag({ man_made: 'storage_tank' }),
    });
    p.way(p.circle({ x: 400, y: 200 }, 40, 60), {
      building: 'industrial',
      ...tag({ man_made: 'tower', 'tower:type': 'cooling', height: '120' }),
    });
    p.way(p.rect({ x: 600, y: 200 }, 40, 10), { building: 'yes', ...tag({ man_made: 'silo' }) });
    p.way(p.rect({ x: 200, y: 600 }, 60, 40), { building: 'industrial' });
    p.node({ x: 200, y: 600 }, tag({ man_made: 'chimney', height: '80' }));
    p.node({ x: 600, y: 600 }, tag({ man_made: 'mast', height: '40' }));
    return p.run();
  };
  // What `safeStripRuns`, `walkGeometry` and `cityAirsideObstacles` read: the buildings' rings.
  const rings = (features: ContextFeature[]) =>
    features.flatMap((f) => (f.kind === 'area' && f.class === 'building' ? [f.rings] : []));
  const tagged = build(true);
  expect(structures(tagged)).toHaveLength(4);
  expect(rings(tagged)).toEqual(rings(build(false)));
});
