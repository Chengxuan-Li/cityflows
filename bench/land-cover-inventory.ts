import { readFileSync } from 'node:fs';
import { createGeoReference, lonLatToLocal } from '../src/geo/projection';
import type { Vec2 } from '../src/geo/vec2';
import { clip, polygonSources } from '../src/importers/osm/buildings';
import { landCover } from '../src/importers/osm/land-cover';
import { parseOsm, type OsmTags } from '../src/importers/osm/parse';
import { extractOf } from './bundled-cities';

// The land-cover tagging of an extract (docs/findings/2026-12-12-land-cover): areas by their
// `landuse`, `natural`, `leisure` and `golf` value, with the refinements the importer reads and the
// land cover key it makes, clipped to a box; hedges and tree rows by length. Areas are summed per
// tag, so nested areas (a wetland in a wood) count in both.
//   node --experimental-strip-types --import ./bench/register.ts bench/land-cover-inventory.ts \
//     <place id | file.osm> <west> <south> <east> <north>

const [source, ...box] = process.argv.slice(2);
const [west, south, east, north] = box.map(Number) as [number, number, number, number];
const xml = source!.endsWith('.osm') ? readFileSync(source!, 'utf8') : extractOf(source!);
const data = parseOsm(xml);
if (typeof data === 'string') throw new Error(data);
const ref = createGeoReference({ lon: (west + east) / 2, lat: (south + north) / 2 });
const positions = new Map(data.node.map((n) => [n.id, lonLatToLocal(ref, n)]));
const min = lonLatToLocal(ref, { lon: west, lat: north }),
  max = lonLatToLocal(ref, { lon: east, lat: south });
const bounds = { min, max };
const ringArea = (ring: Vec2[]) =>
  Math.abs(
    ring.reduce((sum, a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return sum + a.x * b.y - b.x * a.y;
    }, 0) / 2,
  );
const primary = (tag: OsmTags) =>
  tag.golf
    ? `golf=${tag.golf}`
    : tag.landuse
      ? `landuse=${tag.landuse}`
      : tag.natural
        ? `natural=${tag.natural}`
        : tag.leisure
          ? `leisure=${tag.leisure}`
          : `amenity=${tag.amenity}`;
const refinements = [
  'crop',
  'produce',
  'trees',
  'leaf_type',
  'leaf_cycle',
  'wetland',
  'meadow',
  'orchard',
  'surface',
];
const tally = new Map<string, { count: number; m2: number; refined: Map<string, number> }>();
const keys = new Map<string, { count: number; m2: number }>();
for (const shape of polygonSources(
  data,
  (tag) =>
    Boolean(
      tag.landuse || tag.natural || tag.leisure || tag.golf || tag.amenity === 'grave_yard',
    ) && !tag.building,
)) {
  let m2 = 0;
  for (const { role, ids } of shape.rings) {
    const ring = ids.slice(0, -1).map((id) => positions.get(id));
    if (!ring.every((p): p is Vec2 => p !== undefined)) continue;
    const clipped = clip(ring, bounds);
    if (clipped.length >= 3) m2 += (role === 'outer' ? 1 : -1) * ringArea(clipped);
  }
  if (m2 <= 0) continue;
  const name = primary(shape.tag);
  if (name.startsWith('natural=tree') || name === 'natural=water') continue;
  const entry = tally.get(name) ?? { count: 0, m2: 0, refined: new Map() };
  entry.count++;
  entry.m2 += m2;
  for (const k of refinements)
    if (shape.tag[k]) {
      const label = `${k}=${shape.tag[k]}`;
      entry.refined.set(label, (entry.refined.get(label) ?? 0) + 1);
    }
  tally.set(name, entry);
  const key = landCover(shape.tag)?.key ?? '(none)';
  const k = keys.get(key) ?? { count: 0, m2: 0 };
  k.count++;
  k.m2 += m2;
  keys.set(key, k);
}
const lines = new Map<string, { count: number; m: number }>();
for (const way of data.way) {
  const name =
    way.tag.barrier === 'hedge'
      ? 'barrier=hedge'
      : way.tag.natural === 'tree_row'
        ? 'natural=tree_row'
        : undefined;
  if (!name) continue;
  let m = 0;
  for (let i = 1; i < way.nd.length; i++) {
    const a = positions.get(way.nd[i - 1]!),
      b = positions.get(way.nd[i]!);
    if (a && b && a.x >= min.x && a.x <= max.x && a.y >= min.y && a.y <= max.y)
      m += Math.hypot(b.x - a.x, b.y - a.y);
  }
  if (!m) continue;
  const entry = lines.get(name) ?? { count: 0, m: 0 };
  entry.count++;
  entry.m += m;
  lines.set(name, entry);
}
const boxHa = ((max.x - min.x) * (max.y - min.y)) / 1e4;
console.info(`Box ${box.join(', ')}: ${boxHa.toFixed(0)} ha\n`);
console.info('| Tag | Areas | Hectares | Share of box | Refinements (count) |');
console.info('| --- | ---: | ---: | ---: | --- |');
for (const [name, e] of [...tally].sort((a, b) => b[1].m2 - a[1].m2))
  console.info(
    `| ${name} | ${e.count} | ${(e.m2 / 1e4).toFixed(1)} | ${((e.m2 / 1e4 / boxHa) * 100).toFixed(1)}% | ${[
      ...e.refined,
    ]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, n]) => `${k} (${n})`)
      .join(', ')} |`,
  );
console.info('\n| Land cover key | Areas | Hectares |');
console.info('| --- | ---: | ---: |');
for (const [key, e] of [...keys].sort((a, b) => b[1].m2 - a[1].m2))
  console.info(`| ${key} | ${e.count} | ${(e.m2 / 1e4).toFixed(1)} |`);
console.info('\n| Line | Ways | Kilometres |');
console.info('| --- | ---: | ---: |');
for (const [name, e] of lines)
  console.info(`| ${name} | ${e.count} | ${(e.m / 1000).toFixed(1)} |`);
