import { beforeAll, expect, test } from 'vitest';
import { realPlaceBuilds } from '../../bench/bundled-cities';
import { nearestOnPolyline, preparePolygon } from '../../src/geo/polyline';
import type { Vec2 } from '../../src/geo/vec2';
import { compile, type CompiledCity, type CRoad } from '../../src/network';
import { roadMarkingGeometry } from '../../src/render/marking-geometry';
import { openProject } from '../../src/project/open';
import { markingThemes } from '../../src/render/style';
import type { City } from '../../src/schema';
import { limit } from '../timeouts';

// TASK-497: the regressions TASK-440 phase 2's widenings put on the cities (12-06 audit, group W).
// Each test fails on 520aa1e1. The cities are imported as their archives are built (the importer
// records `Road.sideRoomM`, which archives built before TASK-497 lack).

const cities: Record<string, { city: City; net: CompiledCity }> = {};

beforeAll(async () => {
  for (const id of ['freiburg', 'sindelfingen', 'philadelphia']) {
    const opened = await openProject(await realPlaceBuilds[id]!());
    if (!opened.ok) throw new Error(opened.error);
    const { city } = opened.project;
    const result = compile(city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    cities[id] = { city, net: result.compiled };
  }
}, limit(900_000));

const roadOf = (net: CompiledCity, id: string) => net.roads[net.index.road.get(id as never)!]!;

/** Points every half metre along the road's two surface edges. */
function kerbs(road: CRoad): Vec2[][] {
  const half = road.surface.length / 2;
  return [road.surface.slice(0, half), road.surface.slice(half)].map((edge) =>
    edge.flatMap((a, i) => {
      const b = edge[i + 1];
      if (!b) return [a];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
      return Array.from({ length: steps }, (_, j) => ({
        x: a.x + ((b.x - a.x) * j) / steps,
        y: a.y + ((b.y - a.y) * j) / steps,
      }));
    }),
  );
}

test('T497: a widened kerb stays off the buildings (Freiburg x01, Sindelfingen n453)', () => {
  // Freiburg r:2156 (a trunk with no pavement) widened to within 0.3 m of a building's outline;
  // Sindelfingen r:1058's own block stood 0.9 m in a building's corner at the node.
  for (const [id, roads] of [
    ['freiburg', ['r:2156', 'r:1692']],
    ['sindelfingen', ['r:595', 'r:1058']],
  ] as const) {
    const { city, net } = cities[id]!;
    const rings = (city.context?.features ?? []).flatMap((f) =>
      f.kind === 'area' && f.class === 'building' && f.rings[0]
        ? [{ ring: [...f.rings[0], f.rings[0][0]!], inside: preparePolygon(f.rings[0]) }]
        : [],
    );
    for (const road of roads)
      for (const p of kerbs(roadOf(net, road)).flat()) {
        const near = rings.filter(({ ring }) =>
          ring.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 200),
        );
        expect(
          near.some(({ inside }) => inside(p)),
          `${id} ${road}`,
        ).toBe(false);
        const away = Math.min(...near.map(({ ring }) => nearestOnPolyline(ring, p).away));
        expect(away, `${id} ${road}`).toBeGreaterThan(0.35);
      }
  }
});

test('T497: the edge line of a widened road follows its kerb (Philadelphia P35)', () => {
  // South Penn Square (r:1469, three lanes) widens to r:1194's five: its lanes move left while
  // its right kerb widens, and the edge line stayed on the lanes, a 7 m unmarked wedge outside it
  // and a jump at the node (MUTCD 3B.09: the edge line follows the lane-addition taper).
  const { city, net } = cities.philadelphia!;
  const road = roadOf(net, 'r:1469');
  const edges = kerbs(road);
  const lines = roadMarkingGeometry(net, road, city, markingThemes.us).below.filter(
    (s) => s.role === 'edge',
  );
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines)
    for (const p of line.points)
      expect(Math.min(...edges.map((edge) => nearestOnPolyline(edge, p).away))).toBeLessThan(0.3);
});
