import { readFileSync, writeFileSync } from 'node:fs';
import { createGeoReference, lonLatToLocal } from '../../src/geo/projection';
import { polygonSources } from '../../src/importers/osm/buildings';
import { parseOsm } from '../../src/importers/osm/parse';
import { cleanOutline, outlineProblem } from '../../src/ui/lab/footprints';

// TASK-547: the Building lab's real footprints, sampled from the bundled OSM extracts
// (fixtures/osm, ODbL, © OpenStreetMap contributors) into fixtures/lab/real-footprints.json:
// building outlines (ways and multipolygons, with their courtyards) in metres about their own
// centre, with their city, OSM id, `building` value and area; only valid outlines (`outlineProblem`
// after `cleanOutline`). Per city, at most `perStratum` from
// each building group and area band, the lowest hashes of their ids first, so a rerun picks the
// same set.
//
//   node --experimental-strip-types --import ./bench/register.ts dev/lab/real-footprints.ts

const cities = [
  { id: 'freiburg', name: 'Freiburg', file: 'freiburg-altstadt.osm' },
  { id: 'munich', name: 'Munich', file: 'munich-donnersberger.osm' },
  { id: 'luebeck', name: 'Lübeck', file: 'luebeck-altstadt.osm' },
  { id: 'york', name: 'York', file: 'york-walls-v11.osm' },
  { id: 'philadelphia', name: 'Philadelphia', file: 'philadelphia-center-city.osm' },
];
const perStratum = 9;
const groups: Record<string, string[]> = {
  house: ['house', 'detached', 'semidetached_house', 'terrace', 'bungalow'],
  flats: ['apartments', 'residential'],
  work: ['office', 'commercial', 'retail', 'supermarket'],
  industry: ['industrial', 'warehouse', 'manufacture'],
  small: ['shed', 'garage', 'garages', 'hut', 'roof', 'carport'],
  yes: ['yes'],
};
const groupOf = (b: string) => Object.keys(groups).find((g) => groups[g]!.includes(b)) ?? 'other';
const bands = [0, 60, 150, 400, 1000, 3000, Infinity];

const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  return h >>> 0;
};
const area = (ring: { x: number; y: number }[]) =>
  ring.reduce((s, a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return s + a.x * b.y - b.x * a.y;
  }, 0) / 2;

const out: unknown[] = [];
for (const city of cities) {
  const data = parseOsm(readFileSync(`fixtures/osm/${city.file}`, 'utf8'));
  if (typeof data === 'string') throw new Error(`${city.file}: ${data}`);
  const nodes = new Map(data.node.map((n) => [n.id, n]));
  const relations = new Set(data.relation.map((r) => r.id));
  const strata = new Map<string, { h: number; entry: Record<string, unknown> }[]>();
  for (const source of polygonSources(data, (tag) => !!tag.building && tag.building !== 'no')) {
    const rings = source.rings.map(({ role, ids }) => ({
      role,
      lonLat: ids.slice(0, -1).map((id) => nodes.get(id)),
    }));
    // One outer ring only (a multipolygon of several buildings is left out), complete.
    if (rings.filter((r) => r.role === 'outer').length !== 1) continue;
    if (!rings.every((r) => r.lonLat.every((n) => n !== undefined))) continue;
    const ref = createGeoReference({
      lon: rings[0]!.lonLat[0]!.lon,
      lat: rings[0]!.lonLat[0]!.lat,
    });
    const local = rings
      .sort((a, b) => (a.role === 'outer' ? -1 : b.role === 'outer' ? 1 : 0))
      .map((r) => r.lonLat.map((n) => lonLatToLocal(ref, { lon: n!.lon, lat: n!.lat })));
    const outer = local[0]!;
    const xs = outer.map((p) => p.x),
      ys = outer.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const m2 = Math.abs(area(outer)) - local.slice(1).reduce((s, r) => s + Math.abs(area(r)), 0);
    if (
      m2 < 20 ||
      Math.max(...xs) - Math.min(...xs) > 240 ||
      Math.max(...ys) - Math.min(...ys) > 240
    )
      continue;
    // Decimetres about the outline's middle, x east and y south: [x0, y0, x1, y1, ...] per ring.
    const dm = local.map((r) =>
      r.flatMap((p) => [Math.round((p.x - cx) * 10), Math.round((p.y - cy) * 10)]),
    );
    // Only outlines the lab can place as they are: simple rings, the courtyards inside.
    const rounded = dm.map((r) =>
      r.flatMap((v, i) => (i % 2 ? [] : [{ x: v / 10, y: r[i + 1]! / 10 }])),
    );
    if (outlineProblem(cleanOutline(rounded))) continue;
    const building = source.tag.building!;
    const band = bands.findIndex((b, i) => m2 >= b && m2 < bands[i + 1]!);
    const key = `${groupOf(building)}:${band}`;
    const id = `${relations.has(source.id) && source.rings.length > 1 ? 'relation' : 'way'}/${source.id}`;
    const levels = Number(source.tag['building:levels']);
    const height = Number.parseFloat(source.tag.height ?? '');
    const entry = {
      city: city.id,
      id,
      building,
      areaM2: Math.round(m2),
      ...(Number.isFinite(levels) && levels > 0 && { levels }),
      ...(Number.isFinite(height) && height > 0 && { heightM: height }),
      ...(source.tag['roof:shape'] && { roofShape: source.tag['roof:shape'] }),
      rings: dm,
    };
    const list = strata.get(key) ?? [];
    list.push({ h: hash(`${city.id}:${id}`), entry });
    strata.set(key, list);
  }
  let count = 0;
  for (const key of [...strata.keys()].sort()) {
    const picked = strata
      .get(key)!
      .sort((a, b) => a.h - b.h)
      .slice(0, perStratum);
    out.push(...picked.map((p) => p.entry));
    count += picked.length;
  }
  console.log(city.name, count);
}

writeFileSync(
  'fixtures/lab/real-footprints.json',
  JSON.stringify({
    source:
      'OpenStreetMap contributors, ODbL 1.0; sampled from fixtures/osm by dev/lab/real-footprints.ts',
    cities: Object.fromEntries(cities.map((c) => [c.id, c.name])),
    footprints: out,
  }) + '\n',
);
console.log('total', out.length);
