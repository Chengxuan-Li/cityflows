// Prototype (not for main): the makers that the local half of a near detail has of its own, beside those of
// the app that they are copies of (dev/globe/near-copies.ts).
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { InstancedMesh, type BufferGeometry, type Mesh } from 'three';
import { expect, it, vi } from 'vitest';
import { full, west } from './globe-pack-fixture';
import { cityOf } from '../../dev/globe/near-city';
import { beaconMeshes, pavingOf } from '../../dev/globe/near-copies';
import type { Streets } from '../../dev/globe/near-live';
import { within } from '../../dev/globe/past-edge';
import { createRandom } from '../../src/geo/random';
import { importOsm } from '../../src/importers/osm';
import { clip } from '../../src/importers/osm/buildings';
import { compile } from '../../src/network';
import { zebraBeacons } from '../../src/render/marking-geometry';
import { markingThemes } from '../../src/render/style';
import type { CityGeometry } from '../../src/render/types';
import { buildAirside, buildGeometry } from '../../src/render3d/geometry';
import { roadSurfaceAt } from '../../src/render3d/heights';
import { buildBeacons } from '../../src/render3d/markings';
import { createTerrain } from '../../src/render3d/terrain';
import type { Airport } from '../../src/schema/airport';
import type { ContextFeature } from '../../src/schema/city';

/** The streets of which the last summary was made, with the heights of the app. */
const last = vi.hoisted(() => ({ streets: undefined as Streets | undefined }));
vi.mock('../../dev/globe/near-live', async (original) => {
  const real = await original<typeof import('../../dev/globe/near-live')>();
  return {
    ...real,
    summaryOf: (...asked: Parameters<typeof real.summaryOf>) => {
      last.streets = asked[0];
      return real.summaryOf(...asked);
    },
  };
});

const numbersOf = ({ attributes, index }: BufferGeometry) => ({
  ...Object.fromEntries(Object.entries(attributes).map(([name, { array }]) => [name, [...array]])),
  index: index && [...index.array],
});

it('the beacons of zebra crossings are the app’s', () => {
  const imported = importOsm(readFileSync('tests/importers/osm/york-piccadilly.osm', 'utf8'), {
    importerVersion: 'test',
    drivingSide: 'left',
  });
  if (!imported.ok) throw new Error('no import');
  const source = { ...imported.city, markingTheme: 'uk' as const };
  const made = compile(source);
  if (!made.ok) throw new Error('no compile');
  const city = made.compiled;
  const { heights } = buildGeometry(city, source);
  const beacons = zebraBeacons(city, source, markingThemes.uk).map(({ pos, road }) => ({
    pos,
    baseM: roadSurfaceAt(city.roads[road]!, heights.roads[road]!, pos),
  }));
  expect(beacons.length).toBeGreaterThan(1);
  const said = (group: ReturnType<typeof buildBeacons>) =>
    (group.children as Mesh[]).map((mesh) => ({
      ...{ shadow: mesh.castShadow, material: { ...mesh.material, uuid: '' } },
      shape: numbersOf(mesh.geometry),
      places: mesh instanceof InstancedMesh && [...mesh.instanceMatrix.array],
    }));
  expect(said(beaconMeshes(beacons))).toEqual(said(buildBeacons(city, source, heights)));
  expect(beaconMeshes([]).children).toEqual([]);
});

it('the paving of an airport is the app’s, on uneven ground with a pond in it', () => {
  const box = (x: number, y: number, w: number, h: number) => [
    ...[
      { x, y },
      { x: x + w, y },
    ],
    ...[
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  ];
  const edge = (id: string, kind: string, widthM: number, line: { x: number; y: number }[]) => ({
    ...{ id, kind, widthM, line },
  });
  const airport = {
    surfaces: [
      { kind: 'apron', rings: [box(60, 60, 120, 90), box(100, 90, 20, 20).reverse()] },
      { kind: 'helipad', rings: [box(10, 10, 20, 20)] },
    ],
    edges: {
      taxi: edge('taxi', 'taxiway', 15, [
        { x: 120, y: 140 },
        { x: 130, y: 240 },
      ]),
      run: edge('run', 'runway', 30, [
        { x: 20, y: 240 },
        { x: 280, y: 250 },
      ]),
    },
    runways: { one: { id: 'one', edges: ['run'], stopways: [], widthM: 30 } },
  } as unknown as Airport;
  const [cols, rows] = [31, 31];
  const grid = {
    ...{ source: '', originM: { x: 0, y: 0 }, cellM: 10, cols, rows, baseM: 300 },
    heights: '',
  };
  const heights = Float64Array.from({ length: cols * rows }, (_, i) => (i % 7) / 3 + (i % 11) / 5);
  const pond = { kind: 'area', class: 'water', rings: [box(70, 130, 60, 40)] } as ContextFeature;
  const terrain = createTerrain(grid, [pond], heights);
  expect(terrain.patches).toHaveLength(1);
  const theirs = buildAirside(
    { airport, terrain: grid } as unknown as CityGeometry,
    { terrain } as Parameters<typeof buildAirside>[1],
  );
  const said = (parts: typeof theirs) =>
    parts.map(({ kind, geometry }) => ({ kind, ...numbersOf(geometry) }));
  expect(theirs.map(({ kind }) => kind)).toEqual(['apron', 'taxiway', 'runway']);
  expect(said(pavingOf(airport, terrain))).toEqual(said(theirs));
});

it('the heights by a summary are the app’s: of roads by a footbridge, of what is spanned, of what stands', () => {
  const { summary } = full(west);
  const { city, heights: theirs } = last.streets!;
  const { heights: ours, city: small } = cityOf(summary, summary.land);
  const steps = Array.from({ length: 11 }, (_, i) => i / 10);

  const kinds = { spans: 0, raised: 0, level: 0 };
  ours.roads.forEach((own, i) => {
    if (!own) return;
    const app = theirs.roads[i]!;
    const { reference, stations, grade } = city.roads[i]!;
    kinds[own.spans ? 'spans' : grade ? 'raised' : 'level']++;
    const from = reference[0]!;
    // A little past its ends too, and beside it.
    for (const s of steps.map((part) => (part * 1.2 - 0.1) * app.lengthM)) {
      const p = { x: from.x + s, y: from.y + stations[0]! + 2 };
      expect(own.ground!(s)).toBe(app.ground!(s));
      expect(own.crossfall?.(s, p)).toBe(app.crossfall?.(s, p));
      expect(own.surface?.(p)).toBe(app.surface?.(p));
      expect(roadSurfaceAt(small.roads[i]!, own, p)).toBe(roadSurfaceAt(city.roads[i]!, app, p));
    }
  });
  expect(Math.min(...Object.values(kinds)), JSON.stringify(kinds)).toBeGreaterThan(0);

  let spanned = 0;
  small.walk.links.forEach(({ line, layer, lengthM }, i) => {
    const own = ours.walkGround[i];
    const { idx } = city.walk.links.find(
      (link) => link.layer === layer && isDeepStrictEqual(link.line, line),
    )!;
    const app = theirs.walkGround[idx];
    expect(!own).toBe(!app);
    if (!own) return;
    spanned++;
    for (const part of steps) expect(own(part * lengthM)).toBeCloseTo(app!(part * lengthM), 9);
  });
  expect(spanned).toBeGreaterThan(0);

  // Over the whole block, and so over the pond.
  let wet = 0;
  for (let x = -1200; x <= 1200; x += 37)
    for (let y = -1200; y <= 1200; y += 41) {
      const foot = theirs.foundationAt(x, y);
      wet += Number(foot < theirs.terrain.groundAt(x, y));
      expect(ours.foundationAt(x, y)).toBe(foot);
    }
  expect(wet).toBeGreaterThan(5);
});

it('a ring is cut by a square as the importer cuts it', () => {
  const { uniform } = createRandom(7);
  let cut = 0;
  for (let i = 0; i < 200; i++) {
    const ring = Array.from({ length: 3 + (i % 9) }, () => ({
      x: uniform(-150, 150),
      y: uniform(-150, 150),
    }));
    const [min, max] = [-1, 1].map((side) => ({ x: side * 100, y: side * 100 }));
    const theirs = clip(ring, { min, max } as Parameters<typeof clip>[1]);
    expect(within(ring, 100)).toEqual(theirs);
    cut += Number(theirs.length > 0 && theirs.length !== ring.length);
  }
  expect(cut).toBeGreaterThan(50);
});
