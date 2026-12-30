import { readFileSync } from 'node:fs';
import process from 'node:process';
import Flatbush from 'flatbush';
import { lonLatToLocal } from '../src/geo/projection';
import { pointInPolygon } from '../src/geo/polyline';
import type { Vec2 } from '../src/geo/vec2';
import { polygonCenter } from '../src/importers/osm/places';
import {
  DEFAULT_BUILDING_M,
  mappedHeightM,
  OUTBUILDING_M,
  outbuildings,
  STOREY_M,
} from '../src/render/building-height';
import { buildingHeights } from '../src/render3d/roofs';
import type { City, ContextAreaFeature } from '../src/schema';

// TASK-579: the withholding test for building heights (docs/decisions/2026-12-21-data-sources.md,
// rules 3 and 4). Each fallback in today's order (levels times a storey, the default by type) is
// scored against a better height that is withheld from it: the building's own OSM `height`, or a
// reference file of measured heights (GeoJSON in lon/lat, one height property). A reference that
// may not be redistributed stays on the owner's disk; only the scores are written down.
// The measured fallbacks are calibrated on half the matched buildings and scored on the other half:
// metres per storey, and the median height of each building type.
//
// Two heights are scored, as the roofs are built (`roofPlan`, TASK-554). OSM's `height` is the top
// of the building, roof included; `building:levels` counts the storeys under the roof, and with
// levels alone the roof is drawn on top of them. So a storey is fitted and scored at the eaves,
// on the buildings whose eaves are known (a top and a mapped `roof:height`, or a reference that
// measures the eaves), and the 10 m default and a height by type are scored at the top, since the
// roof fits under them. Dividing `height` by the levels counts the roof into the storeys: it is
// printed for comparison and used for nothing (owner's correction, 2026-12-25).
//   node --experimental-strip-types --import ./bench/register.ts bench/withhold.ts \
//     <place id | project.json> [reference.geojson height-property [top | eaves]]
// The last argument says what the reference's height measures (default `top`; IGN's BD TOPO
// `hauteur`, ground to gutter, is `eaves`).

type Building = ContextAreaFeature & { top?: number; eaves?: number; half: 0 | 1 };
type At = 'top' | 'eaves';

const [place, referenceFile, heightField, measures = 'top'] = process.argv.slice(2);
if (measures !== 'top' && measures !== 'eaves')
  throw new Error(`The reference measures "top" or "eaves", not "${measures}"`);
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
    if (hits.length === 1) building[measures] = polygons[hits[0]!]!.heightM;
  }
  console.log(
    `Reference: ${referenceFile} (${heightField}, the ${measures}), ${polygons.length} footprints with a height`,
  );
} else for (const building of buildings) building.top = building.heightM;
// The other of the two, where the map gives the roof's own height (OSM `roof:height`).
for (const building of buildings) {
  const roofM = building.roof?.heightM;
  if (roofM === undefined) continue;
  if (building.eaves === undefined && building.top !== undefined && building.top > roofM)
    building.eaves = building.top - roofM;
  else if (building.top === undefined && building.eaves !== undefined)
    building.top = building.eaves + roofM;
}

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : NaN;
};
const quantile = (values: number[], q: number) =>
  values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * q)] ?? NaN;

// Calibration on half 0: metres per storey at the eaves, and the median top of each type (types
// with fewer than ten buildings take the median of all).
const known = (at: At) => (b: Building) => b[at] !== undefined;
const train = buildings.filter((b) => b.half === 0);
const storeys = train.filter((b) => b.levels && b.eaves !== undefined);
const fitted = storeys.length >= 5;
const perStorey = fitted ? median(storeys.map((b) => b.eaves! / b.levels!)) : NaN;
const byType = new Map<string, number[]>();
for (const b of train.filter(known('top')))
  byType.set(b.sub ?? 'yes', [...(byType.get(b.sub ?? 'yes') ?? []), b.top!]);
const allMedian = median(train.filter(known('top')).map((b) => b.top!));
const typeHeight = (sub = 'yes') => {
  const heights = byType.get(sub) ?? [];
  return heights.length >= 10 ? median(heights) : allMedian;
};
const outbuilding = (b: Building) => outbuildings.has(b.sub ?? '');
/** The top the 3D view builds: the walls and the roof on them or under the height (`roofPlan`).
 * A roof the Model city guesses for a building without `roof:shape` is not counted. */
const drawnTop = (b: Building) => buildingHeights(b).topM;

type Rung = { name: string; at: At; value: (b: Building) => number | undefined };
const rungs: Rung[] = [
  { name: 'OSM height', at: 'top', value: (b) => (referenceFile ? b.heightM : undefined) },
  {
    name: `OSM levels x ${STOREY_M} m`,
    at: 'eaves',
    value: (b) => (b.levels ? b.levels * STOREY_M : undefined),
  },
  {
    name: `OSM levels x ${perStorey.toFixed(2)} m (measured)`,
    at: 'eaves',
    value: (b) => (b.levels && fitted ? b.levels * perStorey : undefined),
  },
  {
    name: `default ${DEFAULT_BUILDING_M} m`,
    at: 'top',
    value: (b) => (outbuilding(b) ? undefined : DEFAULT_BUILDING_M),
  },
  {
    name: `outbuilding default ${OUTBUILDING_M} m`,
    at: 'eaves',
    value: (b) => (outbuilding(b) ? OUTBUILDING_M : undefined),
  },
  { name: 'measured median by type', at: 'top', value: (b) => typeHeight(b.sub) },
  { name: 'drawn today (walls and mapped roof)', at: 'top', value: drawnTop },
  {
    name: 'drawn with measured fallbacks',
    at: 'top',
    value: (b) =>
      b.heightM ??
      (b.levels
        ? drawnTop(b) + (fitted ? b.levels * (perStorey - STOREY_M) : 0)
        : typeHeight(b.sub)),
  },
];

const test = buildings.filter((b) => b.half === 1);
const count = (list: Building[], at: At) => list.filter(known(at)).length;
console.log(
  `\n${city.name}: ${buildings.length} buildings; with a better top ${count(buildings, 'top')}, with known eaves ${count(buildings, 'eaves')}; OSM height ${buildings.filter((b) => b.heightM).length}, levels ${buildings.filter((b) => b.levels).length}, roof height ${buildings.filter((b) => b.roof?.heightM !== undefined).length}; neither height nor levels ${buildings.filter((b) => mappedHeightM(b) === undefined).length}`,
);
console.log(
  `Scored on the held-out half: ${count(test, 'top')} tops and ${count(test, 'eaves')} eaves; calibrated on ${count(train, 'top')} and ${count(train, 'eaves')}`,
);
const both = buildings.filter((b) => b.levels && b.top !== undefined);
const eaved = buildings.filter((b) => b.levels && b.eaves !== undefined);
console.log(
  `A storey at the eaves: ${eaved.length ? `${median(eaved.map((b) => b.eaves! / b.levels!)).toFixed(2)} m over ${eaved.length} buildings with levels` : 'no building with levels and known eaves'}${fitted ? '' : ` (fewer than 5 in the calibration half, ${storeys.length}: no storey is fitted)`}. For comparison only, the top over the levels, which counts the roof into the storeys: ${both.length ? `${median(both.map((b) => b.top! / b.levels!)).toFixed(2)} m over ${both.length}` : 'none'}\n`,
);
console.log(
  '| Rung | Scored at | Buildings | Median error | P90 error | Bias | Within 1.5 m | Within 3 m |',
);
console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const rung of rungs) {
  // Without a reference file the truth is OSM's own height, so the rungs do not see it.
  const pairs = test.filter(known(rung.at)).flatMap((b) => {
    const v = rung.value(referenceFile ? b : { ...b, heightM: undefined });
    return v === undefined ? [] : [v - b[rung.at]!];
  });
  if (!pairs.length) continue;
  const abs = pairs.map(Math.abs);
  const share = (m: number) =>
    `${((100 * abs.filter((e) => e <= m).length) / abs.length).toFixed(0)}%`;
  console.log(
    `| ${rung.name} | ${rung.at} | ${pairs.length} | ${median(abs).toFixed(2)} m | ${quantile(abs, 0.9).toFixed(2)} m | ${median(pairs) >= 0 ? '+' : ''}${median(pairs).toFixed(2)} m | ${share(1.5)} | ${share(3)} |`,
  );
}

console.log('\nMeasured tops by type (calibration half, types with ten or more):\n');
console.log('| Type | Buildings | Median | P10 to P90 |');
console.log('| --- | ---: | ---: | --- |');
for (const [sub, heights] of [...byType]
  .filter(([, h]) => h.length >= 10)
  .sort((a, b) => b[1].length - a[1].length))
  console.log(
    `| ${sub} | ${heights.length} | ${median(heights).toFixed(1)} m | ${quantile(heights, 0.1).toFixed(1)} to ${quantile(heights, 0.9).toFixed(1)} m |`,
  );
