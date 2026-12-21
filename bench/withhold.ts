import { readFileSync } from 'node:fs';
import process from 'node:process';
import Flatbush from 'flatbush';
import { lonLatToLocal } from '../src/geo/projection';
import { pointInPolygon } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { polygonCenter } from '../src/importers/osm/places';
import { buildingHeightM, mappedHeightM, STOREY_M } from '../src/render/building-height';
import type { City, ContextAreaFeature } from '../src/schema';

// TASK-579: the withholding test for building heights (docs/decisions/2026-12-21-data-sources.md,
// rules 3 and 4). Each fallback in today's order (levels times a storey, the default by type) is
// scored against a better height that is withheld from it: the building's own OSM `height`, or a
// reference file of measured heights (GeoJSON in lon/lat, one height property). A reference that
// may not be redistributed stays on the owner's disk; only the scores are written down.
// The measured fallbacks are calibrated on half the matched buildings and scored on the other half:
// metres per storey, and the median height of each building type.
//   node --experimental-strip-types --import ./bench/register.ts bench/withhold.ts \
//     <place id | project.json> [reference.geojson height-property]

type Building = ContextAreaFeature & { truth?: number; half: 0 | 1 };

const [place, referenceFile, heightField] = process.argv.slice(2);
const project = JSON.parse(
  readFileSync(
    place!.endsWith('.json') ? place! : `fixtures/projects/${place}.cityflows.json`,
    'utf8',
  ),
) as { city: City };
const { city } = project;
const buildings: Building[] = (city.context?.features ?? []).flatMap((f, i) =>
  f.kind === 'area' && f.class === 'building' ? [{ ...f, half: (i % 2) as 0 | 1 }] : [],
);

const area = (ring: readonly Vec2[]) =>
  Math.abs(
    ring.reduce(
      (s, a, i) => s + a.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * a.y,
      0,
    ),
  ) / 2;

if (referenceFile) {
  // A building takes the height of the one reference footprint that holds its centre and is
  // between half and twice its area.
  type Feature = {
    properties: Record<string, unknown>;
    geometry: { type: string; coordinates: unknown };
  };
  const reference = JSON.parse(readFileSync(referenceFile, 'utf8')) as { features: Feature[] };
  const polygons: { ring: Vec2[]; heightM: number; m2: number }[] = [];
  for (const feature of reference.features) {
    const heightM = Number(feature.properties[heightField!]);
    if (!(heightM > 0)) continue;
    const shapes = (
      feature.geometry.type === 'Polygon'
        ? [feature.geometry.coordinates]
        : feature.geometry.coordinates
    ) as [number, number][][][];
    for (const [outer] of shapes) {
      const ring = outer!.map(([lon, lat]) => lonLatToLocal(city.geo!, { lon, lat }));
      polygons.push({ ring, heightM, m2: area(ring) });
    }
  }
  const index = new Flatbush(polygons.length);
  for (const { ring } of polygons) {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    index.add(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  }
  index.finish();
  for (const building of buildings) {
    const outer = building.rings[0]!;
    const centre = polygonCenter(outer.slice(0, -1));
    if (!centre) continue;
    const m2 = area(outer);
    const hits = index
      .search(centre.x, centre.y, centre.x, centre.y)
      .filter(
        (i) =>
          pointInPolygon(centre, polygons[i]!.ring) &&
          polygons[i]!.m2 > m2 / 2 &&
          polygons[i]!.m2 < m2 * 2,
      );
    if (hits.length === 1) building.truth = polygons[hits[0]!]!.heightM;
  }
  console.log(
    `Reference: ${referenceFile} (${heightField}), ${polygons.length} footprints with a height`,
  );
} else for (const building of buildings) building.truth = building.heightM;

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : NaN;
};
const quantile = (values: number[], q: number) =>
  values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * q)] ?? NaN;

// Calibration on half 0: metres per storey, and the median height of each type (types with fewer
// than ten buildings take the median of all).
const train = buildings.filter((b) => b.half === 0 && b.truth !== undefined);
const perStorey = median(train.filter((b) => b.levels).map((b) => b.truth! / b.levels!));
const byType = new Map<string, number[]>();
for (const b of train)
  byType.set(b.sub ?? 'yes', [...(byType.get(b.sub ?? 'yes') ?? []), b.truth!]);
const allMedian = median(train.map((b) => b.truth!));
const typeHeight = (sub = 'yes') => {
  const heights = byType.get(sub) ?? [];
  return heights.length >= 10 ? median(heights) : allMedian;
};

type Rung = { name: string; value: (b: Building) => number | undefined };
const rungs: Rung[] = [
  { name: 'OSM height', value: (b) => (referenceFile ? b.heightM : undefined) },
  {
    name: `OSM levels x ${STOREY_M} m`,
    value: (b) => (b.levels ? b.levels * STOREY_M : undefined),
  },
  {
    name: `OSM levels x ${perStorey.toFixed(2)} m (measured)`,
    value: (b) => (b.levels ? b.levels * perStorey : undefined),
  },
  { name: 'default by type (10 m, 3 m)', value: (b) => buildingHeightM({ sub: b.sub }) },
  { name: 'measured median by type', value: (b) => typeHeight(b.sub) },
  { name: 'drawn today (first of the above)', value: (b) => buildingHeightM(b) },
  {
    name: 'drawn with measured fallbacks',
    value: (b) => b.heightM ?? (b.levels ? b.levels * perStorey : typeHeight(b.sub)),
  },
];

const test = buildings.filter((b) => b.half === 1 && b.truth !== undefined);
console.log(
  `\n${city.name}: ${buildings.length} buildings; with a better height ${buildings.filter((b) => b.truth !== undefined).length}; OSM height ${buildings.filter((b) => b.heightM).length}, levels ${buildings.filter((b) => b.levels).length}; neither ${buildings.filter((b) => mappedHeightM(b) === undefined).length}`,
);
console.log(
  `Scored on the held-out half: ${test.length} buildings; calibrated on ${train.length}\n`,
);
console.log('| Rung | Buildings | Median error | P90 error | Bias | Within 1.5 m | Within 3 m |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const rung of rungs) {
  // Without a reference file the truth is OSM's own height, so the rungs do not see it.
  const pairs = test.flatMap((b) => {
    const v = rung.value(referenceFile ? b : { ...b, heightM: undefined });
    return v === undefined ? [] : [v - b.truth!];
  });
  if (!pairs.length) continue;
  const abs = pairs.map(Math.abs);
  const share = (m: number) =>
    `${((100 * abs.filter((e) => e <= m).length) / abs.length).toFixed(0)}%`;
  console.log(
    `| ${rung.name} | ${pairs.length} | ${median(abs).toFixed(2)} m | ${quantile(abs, 0.9).toFixed(2)} m | ${median(pairs) >= 0 ? '+' : ''}${median(pairs).toFixed(2)} m | ${share(1.5)} | ${share(3)} |`,
  );
}

console.log('\nMeasured heights by type (calibration half, types with ten or more):\n');
console.log('| Type | Buildings | Median | P10 to P90 |');
console.log('| --- | ---: | ---: | --- |');
for (const [sub, heights] of [...byType]
  .filter(([, h]) => h.length >= 10)
  .sort((a, b) => b[1].length - a[1].length))
  console.log(
    `| ${sub} | ${heights.length} | ${median(heights).toFixed(1)} m | ${quantile(heights, 0.1).toFixed(1)} to ${quantile(heights, 0.9).toFixed(1)} m |`,
  );
