import { beforeAll, expect, test } from 'vitest';
import { luebeckRegionSquare, openBundled } from '../../bench/bundled-cities';
import { lonLatToLocal } from '../../src/geo/projection';
import { compile, type CompiledCity, type Diagnostic } from '../../src/network';
import type { Project } from '../../src/project/types';
import { limit } from '../timeouts';

// TASK-523 (owner item of 2026-12-11): Lübeck and its surroundings, a 22 km square with a plain past its edge,
// as bundled (fixtures/projects/luebeck-region/, a core and 2 km tiles; docs/findings/2026-12-11-523-luebeck-region).
// bundled-cities.city.test.ts checks that the archive is a fresh build of its extract.

let project: Project;
let compiled: CompiledCity;
let diagnostics: Diagnostic[];

beforeAll(async () => {
  project = await openBundled('luebeck-region');
  const result = compile(project.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  ({ compiled, diagnostics } = result);
}, limit(300_000));

test('the extent is a 22 km square, axis-aligned in the local frame, with a plain past it', () => {
  const geo = project.city.geo!;
  expect(geo.boundary).toEqual(luebeckRegionSquare);
  expect(geo.surroundings).toBe('plain');
  const [sw, se, ne, nw] = geo.boundary!.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  expect(se!.x - sw!.x).toBeCloseTo(22_000, -1);
  expect(sw!.y - nw!.y).toBeCloseTo(22_000, -1);
  expect(Math.abs(sw!.x - nw!.x) + Math.abs(se!.x - ne!.x)).toBeLessThan(1e-6);
  expect(Math.abs(sw!.y - se!.y) + Math.abs(nw!.y - ne!.y)).toBeLessThan(1e-6);
  // Everything is inside the square, cut at its edge.
  const inside = ({ x, y }: { x: number; y: number }) =>
    x >= sw!.x - 0.5 && x <= se!.x + 0.5 && y >= nw!.y - 0.5 && y <= sw!.y + 0.5;
  expect(Object.values(project.city.nodes).every(({ pos }) => inside(pos))).toBe(true);
  expect(
    Object.values(project.city.roads).every(({ centerline }) => centerline.every(inside)),
  ).toBe(true);
  for (const feature of project.city.context!.features)
    if (feature.kind === 'area') expect(feature.rings.flat().every(inside)).toBe(true);
});

test('the roads form one network: the drivable network beyond the core joins it', () => {
  // Every street lane is in the main network but for a few dead ends. Car-park aisles reach the
  // streets through their lot's connectors, not by road (5.5 % of the region's lanes, 9.6 % of the
  // Altstadt's).
  const disconnected = new Set(
    diagnostics.find(({ code }) => code === 'disconnected_component')?.refs ?? [],
  );
  const stray = compiled.lanes.filter(
    (lane) =>
      disconnected.has(lane.id) &&
      !project.city.roads[compiled.roads[lane.road]!.id]!.provenance.inferred?.includes(
        'lotAccess',
      ),
  );
  // The rest are dead ends the map makes: a two-way service way between one-way ones (ways
  // 539409442 and 544897238, 2026-12-11), whose one direction has nowhere to go. Each is reported.
  const deadEnds = new Set(
    diagnostics.filter(({ code }) => code === 'dead_end').flatMap(({ refs }) => refs ?? []),
  );
  expect(stray.filter(({ id }) => !deadEnds.has(id)).map(({ id }) => id)).toEqual([]);
  expect(stray.length).toBeLessThanOrEqual(5);
  // The motorways and federal roads that cross the square enter it by gateways.
  const gateways = Object.values(project.city.places).filter(({ kind }) => kind === 'gateway');
  expect(gateways.length).toBeGreaterThan(20);
});

test('Lübeck Altstadt stays as it was: its own polygon, no plain', async () => {
  const { city } = await openBundled('luebeck');
  expect(city.name).toBe('Lübeck Altstadt');
  expect(city.geo!.boundary).toHaveLength(13);
  expect(city.geo!.surroundings).toBeUndefined();
});
