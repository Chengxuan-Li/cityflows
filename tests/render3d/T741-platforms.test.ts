import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { InstancedMesh, Mesh, type Object3D } from 'three';
import { importOsmCached } from '../../bench/city-cache';
import { compile } from '../../src/network';
import { trainTimetable } from '../../src/network/trains';
import { placeStationFurniture } from '../../src/render/station-furniture';
import {
  platformSlabs,
  platformLevel,
  Platforms3D,
  withPlatformRoofs,
} from '../../src/render3d/platforms';
import { buildCity } from '../../src/fixtures/build-city';
import { trackRise } from '../../src/render3d/track-rise';
import { buildRail, pickRail3D } from '../../src/render3d/rail';
import { placeTramStops } from '../../src/render/tram-stops';
import { TramStops3D } from '../../src/render3d/tram-stops';
import { railBrand } from '../../src/render/rail-brands';
import type { CityGeometry } from '../../src/render/types';
import { createGeoReference } from '../../src/geo/projection';
import { railHeightAt, railHeights } from '../../src/network/rail';
import { railEnvelope, cityHeights } from '../../src/render3d/heights';
import { Stations3D } from '../../src/render3d/stations';
import { cityTest, unitTest as test } from '../tier';

const canvas = (width: number, height: number) =>
  ({
    width,
    height,
    getContext: () =>
      new Proxy(
        {},
        {
          get: (_, k) =>
            k === 'measureText' ? (s: string) => ({ width: s.length * 12 }) : () => {},
          set: () => true,
        },
      ),
  }) as unknown as HTMLCanvasElement;
function cost(root: Object3D) {
  let triangles = 0,
    calls = 0;
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const count = o instanceof InstancedMesh ? o.count : 1;
    if (!count) return;
    triangles += (count * (o.geometry.index?.count ?? o.geometry.attributes.position.count)) / 3;
    calls += Array.isArray(o.material) ? o.geometry.groups.length : 1;
  });
  return { triangles, calls };
}

cityTest('T741 Donnersbergerbrücke station draw budget', () => {
  const imported = importOsmCached(readFileSync('fixtures/osm/munich-donnersberger.osm', 'utf8'), {
    importerVersion: '1',
  });
  if (!imported.ok) throw Error('import');
  const city = imported.city,
    result = compile(city);
  if (!result.ok) throw Error('compile');
  const cc = result.compiled,
    graph = cc.rail!,
    heights = cityHeights(cc, city);
  const source = withPlatformRoofs(city);
  const rail = buildRail(cc, source, heights);
  const slabs = platformSlabs(graph, rail.heights!, trackRise(cc, rail.heights!));
  const furniture = placeStationFurniture(cc, source, slabs);
  const stations = new Stations3D(furniture, graph, trainTimetable(graph), heights, canvas);
  const budget = cost(stations.group);
  console.info('Donnersbergerbrücke', budget);
  expect(budget.calls).toBeLessThanOrEqual(11 + 40);
  expect(stations.displays).toHaveLength(2);
  for (const display of stations.displays) {
    const p = furniture.platforms.find((p) => p.platform === display.platform)!;
    const slab = stations.platforms.byId.get(p.platform)!;
    expect(p.brand).toBe('db');
    expect(p.sbahn).toBe(true);
    expect(platformLevel(slab, p.display!)).toBeCloseTo(0.44 + 0.96);
    expect(display.mesh.position.y).toBeCloseTo(
      heights.terrain.groundAt(p.display!.x, p.display!.y) + 0.44 + 0.96 + 2.98,
    );
    // One bay is inside a station building. All other bays use the imported roof.
    const covered = p.shelters.filter((s) => s.soffitM !== undefined);
    expect(covered.length).toBeGreaterThan(0);
    for (const s of covered) expect(s.soffitM! - platformLevel(slab, s.box)).toBeGreaterThan(3);
    for (const b of [
      ...p.boards,
      ...p.benches,
      ...p.bins,
      ...p.shelters.map((s) => s.box),
      ...p.amenities!.sections,
      ...p.amenities!.lamps,
      p.display!,
      p.amenities!.clock!,
    ]) {
      expect(stations.platforms.at(b, p.layer)?.platform).toBe(p.platform);
    }
  }
  // A tile from before TASK-741 has no profile, brand, service flags or amenities.
  const legacy = new Stations3D(
    {
      platforms: furniture.platforms.map(
        ({ platform, station, name, ref, layer, boards, benches, bins, shelters, display }) => ({
          platform,
          station,
          name,
          ref,
          layer,
          boards,
          benches,
          bins,
          shelters: shelters.map(({ box, mapped }) => ({ box, mapped })),
          display,
        }),
      ),
      entrances: [{ station: 's', name: 'Station', x: 0, y: 0, layer: 0, facing: 0 }],
    },
    graph,
    trainTimetable(graph),
    heights,
    canvas,
  );
  legacy.content = () => ({ header: 'Platform 1', rows: ['S-Bahn E    2 min', '', ''] });
  legacy.displays[0]!.refresh(0);
  expect(legacy.displays[0]!.text).toContain('2 min');
  expect(legacy.panels.length).toBeGreaterThan(0);
  expect(legacy.platforms.slabs).toHaveLength(0);
});
test('T741 brand follows country and service', () => {
  const geo: CityGeometry['geo'] = {
    ...createGeoReference({ lat: 50.11, lon: 8.68 }),
    bbox: [8.6, 50.05, 8.7, 50.15],
    source: {
      kind: 'osm',
      attribution: '',
      importerVersion: '1',
      snapshotDate: null,
      inferredCount: 0,
    },
  };
  expect(railBrand({ geo }, 'tram')).toBe('vgf');
  expect(railBrand({ geo }, 'metro')).toBe('vgf');
  expect(railBrand({ geo }, 'rail')).toBe('db');
  // About 31 km west and 5 km south of Frankfurt: Mainz, in the same region's frame.
  expect(railBrand({ geo }, 'tram', { x: -31000, y: 5000 })).toBe('generic');
  expect(railBrand({ geo }, 'tram', { x: 500, y: 500 })).toBe('vgf');
  expect(railBrand({ country: 'de' }, 'rail')).toBe('db');
  expect(railBrand({ country: 'us' }, 'rail')).toBe('generic');
});
test('T741 cuts back both sides of a crossing track and clears the ends of a stub', () => {
  const { city } = buildCity('Cut', 1);
  const ring = [
    { x: -40, y: -4 },
    { x: 40, y: -4 },
    { x: 40, y: 4 },
    { x: -40, y: 4 },
    { x: -40, y: -4 },
  ];
  city.rail = {
    nodes: {},
    tracks: {},
    platforms: {
      p: {
        id: 'p',
        shape: { kind: 'polygon', ring },
        mode: 'rail',
        layer: 0,
        name: '',
        station: null,
        tracks: [],
      },
    },
  };
  for (const [id, line] of Object.entries({
    along: [
      { x: -50, y: 5 },
      { x: 50, y: 5 },
    ],
    across: [
      { x: 0, y: -9 },
      { x: 0, y: 9 },
    ],
    stub: [
      { x: 24, y: -9 },
      { x: 24, y: 0 },
    ],
  })) {
    for (const [i, pos] of line.entries())
      city.rail.nodes[id + i] = { id: id + i, pos, layer: 0, kind: 'plain' };
    city.rail.tracks[id] = { id, from: id + 0, to: id + 1, line, kind: 'rail', layer: 0 };
  }
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const cc = result.compiled;
  const [slab] = platformSlabs(cc.rail!, railHeights(cc, [], []), () => 0.44);
  expect(slab!.rings.length).toBeGreaterThanOrEqual(2);
  for (const r of slab!.rings)
    for (let i = 1; i < r.length; i++)
      for (const t of [0, 0.5, 1]) {
        const a = r[i - 1]!,
          b = r[i]!;
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        expect(Math.abs(p.x)).toBeGreaterThanOrEqual(railEnvelope.halfM);
        expect(5 - p.y).toBeGreaterThanOrEqual(railEnvelope.halfM);
        expect(Math.hypot(p.x - 24, Math.max(0, p.y))).toBeGreaterThanOrEqual(railEnvelope.halfM);
      }
  expect(platformLevel(slab!, { x: 12, y: 0 })).toBeCloseTo(1.2);
  const platforms = new Platforms3D([slab!], () => 0);
  expect(platforms.at({ x: 0, y: 0 })).toBeUndefined();
  expect(platforms.at({ x: 12, y: 0 })).toBe(slab);
  expect(platformLevel(slab!, { x: 40, y: 0 })).toBeCloseTo(0.13);
  // Oblique projection: a segment drawn directly between the two ramp toes misses this hit.
  const pick = pickRail3D(
    cc,
    railHeights(cc, [], []),
    { x: -125, y: -24 },
    (p, z) => ({ x: p.x * 10, y: p.y - 20 * (z + 0.06) }),
    false,
    platforms,
  );
  expect(pick).toEqual({ kind: 'platform', platform: 0 });
});

test.each(['bridge', 'tunnel', 'tram'] as const)('T741 a 2 m line follows its %s track', (kind) => {
  const { city } = buildCity('Line', 1);
  const layer = kind === 'bridge' ? 1 : kind === 'tunnel' ? -1 : 0;
  const a = { x: 0, y: 0 },
    b = { x: 250, y: 0 };
  city.rail = {
    nodes: {
      a: { id: 'a', pos: a, layer, kind: 'plain' },
      b: { id: 'b', pos: b, layer, kind: 'plain' },
    },
    tracks: {
      t: {
        id: 't',
        line: [a, b],
        from: 'a',
        to: 'b',
        kind: kind === 'tram' ? 'tram' : 'rail',
        layer,
        bridge: kind === 'bridge',
        tunnel: kind === 'tunnel',
      },
    },
    platforms: {
      p: {
        id: 'p',
        name: '',
        layer,
        mode: 'rail',
        station: null,
        tracks: ['t'],
        shape: {
          kind: 'line',
          line: [
            { x: 60, y: 4 },
            { x: 190, y: 4 },
          ],
        },
      },
    },
  };
  if (kind === 'tram')
    city.rail.tramStops = {
      stop: {
        id: 'stop',
        name: 'Stop',
        lines: ['11'],
        layer,
        tracks: ['t'],
        halts: [{ track: 't', pos: { x: 100, y: 0 } }],
        platform: { kind: 'mapped', platform: 'p' },
        osmIds: [],
      },
    };
  const result = compile(city);
  if (!result.ok) throw Error('compile');
  const cc = result.compiled,
    h = railHeights(cc, [], []),
    rise = trackRise(cc, h),
    graph = cc.rail!;
  const [s] = platformSlabs(graph, h, rise);
  if (kind === 'tram') {
    const stops = placeTramStops(cc, city, [s!]);
    expect(stops[0]!.shared).toBe(s);
    const tram = new TramStops3D(stops, cityHeights(cc, city), canvas);
    expect(tram.islandLevel({ x: 100, y: 4 })).toBeUndefined();
    const standalone = new TramStops3D(placeTramStops(cc, city), cityHeights(cc, city), canvas);
    expect(standalone.islandLevel({ x: 100, y: 4 })).toBeCloseTo(0.25);
  }
  const ys = s!.rings[0]!.map((v) => v.y);
  expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2);
  expect(s!.tunnel).toBe(kind === 'tunnel');
  const railTop = railHeightAt(h, graph.tracks[0]!, 125) + rise(0, 125);
  expect(platformLevel(s!, { x: 125, y: 4 }) - railTop).toBeCloseTo(kind === 'tram' ? 0.3 : 0.76);
});
