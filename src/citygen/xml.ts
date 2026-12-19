import type { StreetPlan, Tags } from './streets';

/**
 * TASK-461: where a generated city lies, a point at sea for each country, which the importer reads
 * as that country (`importers/country.ts`, `schema/marking-theme.ts`): the marking theme, country
 * and driving side follow by its rules. Germany at 54.5 N 6.5 E in the North Sea; the United
 * Kingdom at 53.5 N 1.5 E, in the North Sea off Norfolk (left-hand); the United States at 39 N 73 W
 * in the Atlantic off New Jersey. TASK-565: France at 45.8 N 2.5 W in the Bay of Biscay; Japan at
 * 34 N 141 E in the Pacific south-east of the Boso peninsula; Singapore at 1.95 N 105 E in the South
 * China Sea east of it (left-hand, as Japan). Each lies over 50 km from the coast and 2 km or more
 * inside the country's boxes, so the largest plan stays in both. Coordinates are integers of 1e-7 degrees, so
 * the text is exact on every engine; the constants are the importer's metres per degree at each
 * latitude (`geo/projection.ts`: 1e7 / (6378137 π/180 cos lat)), written out so that the generator
 * needs no trigonometry.
 */
const LAT_UNITS_PER_M = 89.83152841195215;
const ORIGINS = {
  de: { lat: 545_000_000, lon: 65_000_000, lonUnitsPerM: 154.69445699991954 },
  gb: { lat: 535_000_000, lon: 15_000_000, lonUnitsPerM: 151.02233877517062 },
  us: { lat: 390_000_000, lon: -730_000_000, lonUnitsPerM: 115.59157850288327 },
  fr: { lat: 458_000_000, lon: -25_000_000, lonUnitsPerM: 128.8525889264022 },
  jp: { lat: 340_000_000, lon: 1_410_000_000, lonUnitsPerM: 108.35640191203521 },
  sg: { lat: 19_500_000, lon: 1_050_000_000, lonUnitsPerM: 89.8835798104063 },
} as const;
export type OriginCountry = keyof typeof ORIGINS;

/**
 * TASK-556: where a plan point (x east, y north, metres) lies in degrees, as `writeOsm` writes it;
 * for tools that draw the plan over the imported city.
 */
export function planLonLat(
  country: OriginCountry,
  p: { x: number; y: number },
): { lon: number; lat: number } {
  const origin = ORIGINS[country];
  return {
    lon: (origin.lon + Math.round(p.x * origin.lonUnitsPerM)) / 10_000_000,
    lat: (origin.lat + Math.round(p.y * LAT_UNITS_PER_M)) / 10_000_000,
  };
}

/** An integer of 1e-7 degrees as a decimal with seven places. */
function degrees(units: number): string {
  const magnitude = Math.abs(units);
  const whole = Math.trunc(magnitude / 10_000_000);
  const fraction = String(magnitude - whole * 10_000_000).padStart(7, '0');
  return `${units < 0 ? '-' : ''}${whole}.${fraction}`;
}

const tagLines = (tags: Tags, indent: string) =>
  tags.map(([k, v]) => `${indent}<tag k="${k}" v="${v}"/>`);

/** OSM XML 0.6 of a plan: bounds, nodes and ways in id order. Every value is plain ASCII. */
export function writeOsm(
  plan: Pick<StreetPlan, 'nodes' | 'ways' | 'bounds'> & {
    options: { country?: OriginCountry };
  },
): string {
  const origin = ORIGINS[plan.options.country ?? 'de'];
  const lat = (y: number) => degrees(origin.lat + Math.round(y * LAT_UNITS_PER_M));
  const lon = (x: number) => degrees(origin.lon + Math.round(x * origin.lonUnitsPerM));
  const { west, south, east, north } = plan.bounds;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osm version="0.6" generator="CityFlows citygen">',
    `  <bounds minlat="${lat(south)}" minlon="${lon(west)}" maxlat="${lat(north)}" maxlon="${lon(east)}"/>`,
  ];
  for (const node of plan.nodes) {
    const head = `  <node id="${node.id}" lat="${lat(node.y)}" lon="${lon(node.x)}"`;
    if (!node.tags.length) lines.push(`${head}/>`);
    else lines.push(`${head}>`, ...tagLines(node.tags, '    '), '  </node>');
  }
  for (const way of plan.ways)
    lines.push(
      `  <way id="${way.id}">`,
      ...way.nodes.map((id) => `    <nd ref="${id}"/>`),
      ...tagLines(way.tags, '    '),
      '  </way>',
    );
  lines.push('</osm>', '');
  return lines.join('\n');
}
