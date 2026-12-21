// Power lines, their supports and substations read into the context (query version 17). The
// excerpt is the box round the 380 kV Umspannwerk Karben, 2026-12-21 (ODbL, see its note).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import type { Vec2 } from '../../src/geo/vec2';
import type { Diagnostic } from '../../src/network';
import { importContext } from '../../src/importers/osm/context';
import type { Bounds } from '../../src/importers/osm/clip';
import { parseOsm, type OsmData } from '../../src/importers/osm/parse';
import type { ContextFeature } from '../../src/schema';

type Line = Extract<ContextFeature, { kind: 'line' }>;
type Point = Extract<ContextFeature, { kind: 'point' }>;
const karben = parseOsm(readFileSync('tests/importers/karben-power.osm', 'utf8')) as OsmData;
const geo = createGeoReference({ lon: 8.8105, lat: 50.2037 });
const at = (lon: number, lat: number) => lonLatToLocal(geo, { lon, lat });
const box = (w: number, s: number, e: number, n: number): Bounds => ({
  min: { x: at(w, n).x, y: at(w, n).y },
  max: { x: at(e, s).x, y: at(e, s).y },
});
const bounds = box(8.7965, 50.1947, 8.8245, 50.2127);

function read(data: OsmData, within = bounds) {
  const positions = new Map(data.node.map((node) => [node.id, lonLatToLocal(geo, node)]));
  const diagnostics: Diagnostic[] = [];
  const features = importContext(data, positions, within, diagnostics);
  return { features, positions, diagnostics };
}
const lines = (features: ContextFeature[]) =>
  features.filter((f): f is Line => f.kind === 'line' && f.class === 'power_line');
const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < 0.1;
/** The power lines drawn from one OSM way of more than two nodes: those whose inner vertices are
 * all that way's nodes. */
function linesOf(features: ContextFeature[], positions: Map<number, Vec2>, way: number) {
  const nodes = karben.way.find((w) => w.id === way)!.nd.map((id) => positions.get(id)!);
  return lines(features).filter(
    (f) => f.line.length > 2 && f.line.slice(1, -1).every((p) => nodes.some((q) => near(p, q))),
  );
}
const withTags = (data: OsmData, way: number, tag: Record<string, string>): OsmData => ({
  ...data,
  way: data.way.map((w) => (w.id === way ? { ...w, tag: { ...w.tag, ...tag } } : w)),
});
const inside = (p: Vec2, b = bounds) =>
  p.x >= b.min.x && p.x <= b.max.x && p.y >= b.min.y && p.y <= b.max.y;

test("Karben's lines: kept ways, every vertex inside the bounds, voltages, cables and bundles", () => {
  const { features, positions } = read(karben);
  const power = lines(features);
  // 29 line ways: 13 bays and busbars in the yard are dropped, the 16 others are drawn.
  expect(power).toHaveLength(16);
  // No vertex is simplified away: each line keeps every node of its way inside the bounds, plus
  // a cut on the boundary where the way leaves it.
  for (const way of karben.way.filter(
    (w) => (w.tag.power === 'line' || w.tag.power === 'minor_line') && !w.tag.line,
  )) {
    const nodes = way.nd.map((id) => positions.get(id)!);
    const kept = nodes.filter((p) => inside(p));
    const line = power.find((f) => kept.every((p) => f.line.some((q) => near(p, q))))!;
    expect(line, `way ${way.id}`).toBeDefined();
    expect(line.line.length, `way ${way.id}`).toBe(
      kept.length + (inside(nodes[0]!) ? 0 : 1) + (inside(nodes.at(-1)!) ? 0 : 1),
    );
    expect(line.sub).toBe(way.tag.power);
  }
  const ltg3023 = linesOf(features, positions, 129640792);
  expect(ltg3023).toHaveLength(1);
  expect(ltg3023[0]).toMatchObject({ voltageKv: 380, cables: 6, circuits: 2, bundle: 4 });
  // "Ltg 3011 und 1148": 380000;110000, 12 cables, quad;double.
  const shared = power.find((f) => f.cables === 12)!;
  expect(shared).toMatchObject({ voltageKv: 380, bundle: 4 });
  // The minor lines carry no voltage tag; the renderer applies its defaults.
  expect(power.filter((f) => f.sub === 'minor_line').map((f) => f.voltageKv)).toEqual([
    undefined,
    undefined,
  ]);
});

test("Karben's supports: one point a node, inside the bounds, by kind, design and material", () => {
  const { features } = read(karben);
  const supports = features.filter(
    (f): f is Point =>
      f.kind === 'point' &&
      (f.class === 'power_tower' || f.class === 'power_portal' || f.class === 'power_pole'),
  );
  // Counted from the excerpt: the tower, portal and pole nodes of the kept ways in the box.
  expect(supports.filter((f) => f.class === 'power_tower')).toHaveLength(10);
  expect(supports.filter((f) => f.class === 'power_portal')).toHaveLength(9);
  expect(supports.filter((f) => f.class === 'power_pole')).toHaveLength(7);
  const keys = supports.map((f) => `${f.pos.x},${f.pos.y}`);
  expect(new Set(keys).size).toBe(keys.length);
  expect(supports.every((f) => inside(f.pos))).toBe(true);
  expect(supports.filter((f) => f.class === 'power_pole' && f.sub === 'concrete').length).toBe(
    supports.filter((f) => f.class === 'power_pole' && f.sub).length,
  );
  const designed = supports.filter((f) => f.class === 'power_tower' && f.sub);
  expect(designed.length).toBeGreaterThan(0);
  expect(designed.every((f) => f.structure === 'lattice')).toBe(true);
});

test('substations: a yard is land use with its voltage, kiosk buildings stay buildings', () => {
  const { features, positions } = read(karben);
  const yards = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' && f.sub === 'substation',
  );
  expect(yards.map((f) => [f.class, f.voltageKv]).sort()).toEqual([
    ['landuse', 110],
    ['landuse', 380],
  ]);
  // Way 24042358, Umspannwerk Karben: the 380 kV yard holds the mapped transformers.
  const umspannwerk = karben.way.find((w) => w.id === 24042358)!;
  const corner = positions.get(umspannwerk.nd[0]!)!;
  const yard = yards.find((f) => f.voltageKv === 380)!;
  expect(yard.rings[0]!.some((p) => Math.hypot(p.x - corner.x, p.y - corner.y) < 0.2)).toBe(true);
  expect(features.filter((f) => f.class === 'power_transformer').length).toBeGreaterThan(0);
  // The kiosks tagged building=service (and one building=yes) are buildings, not yards.
  const kiosks = karben.way.filter((w) => w.tag.power === 'substation' && w.tag.building);
  const buildings = features.filter((f) => f.kind === 'area' && f.class === 'building');
  expect(kiosks.length).toBe(5);
  expect(buildings.length).toBe(kiosks.length);
});

test('a mistyped conductor count is dropped, the line kept', () => {
  const { features, positions } = read(
    withTags(karben, 129640792, { cables: '4000', circuits: '2;400' }),
  );
  const [ltg] = linesOf(features, positions, 129640792);
  expect(ltg).toMatchObject({ voltageKv: 380, bundle: 4 });
  expect(ltg!.cables).toBeUndefined();
  expect(ltg!.circuits).toBeUndefined();
});

test('an underground line is left out, and a line cut by tight bounds ends on the boundary', () => {
  const underground = read(withTags(karben, 129640792, { location: 'underground' }));
  expect(lines(underground.features)).toHaveLength(15);
  expect(underground.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringContaining('1 underground power line'),
  );
  // A box round the yard's south-west: the lines crossing its edges end on them.
  const tight = box(8.8, 50.199, 8.81, 50.206);
  const { features } = read(karben, tight);
  const cut = lines(features);
  expect(cut.length).toBeGreaterThan(0);
  const snappedEdge = (v: number, edges: number[]) => edges.some((e) => Math.abs(v - e) <= 0.11);
  for (const f of cut)
    for (const p of [f.line[0]!, f.line.at(-1)!]) {
      expect(inside(p, tight)).toBe(true);
    }
  const onEdge = cut
    .flatMap((f) => [f.line[0]!, f.line.at(-1)!])
    .filter(
      (p) =>
        snappedEdge(p.x, [tight.min.x, tight.max.x]) ||
        snappedEdge(p.y, [tight.min.y, tight.max.y]),
    );
  expect(onEdge.length).toBeGreaterThan(0);
});
