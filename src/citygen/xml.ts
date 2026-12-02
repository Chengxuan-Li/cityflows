import type { StreetPlan, Tags } from './streets';

/**
 * TASK-461: where a generated city lies, 54.5 N 6.5 E in the North Sea, which the importer reads
 * as Germany (`importers/country.ts`): the marking theme, country and driving side follow by its
 * rule. Coordinates are integers of 1e-7 degrees, so the text is exact on every engine; the
 * constants are the importer's metres per degree at this latitude (`geo/projection.ts`), written
 * out so that the generator needs no trigonometry.
 */
const ORIGIN = { lat: 545_000_000, lon: 65_000_000 };
const LAT_UNITS_PER_M = 89.83152841195215;
const LON_UNITS_PER_M = 154.69445699991954;

const lat = (y: number) => degrees(ORIGIN.lat + Math.round(y * LAT_UNITS_PER_M));
const lon = (x: number) => degrees(ORIGIN.lon + Math.round(x * LON_UNITS_PER_M));

/** An integer of 1e-7 degrees as a decimal with seven places. */
function degrees(units: number): string {
  const magnitude = Math.abs(units);
  const whole = Math.trunc(magnitude / 10_000_000);
  const fraction = String(magnitude - whole * 10_000_000).padStart(7, '0');
  return `${units < 0 ? '-' : ''}${whole}.${fraction}`;
}

const tagLines = (tags: Tags, indent: string) =>
  tags.map(([k, v]) => `${indent}<tag k="${k}" v="${v}"/>`);

/** OSM XML 0.6 of a plan: bounds, nodes and ways (streets, then the water) in id order. Every value is plain ASCII. */
export function writeOsm(plan: StreetPlan): string {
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
  for (const way of [...plan.ways, ...plan.areas])
    lines.push(
      `  <way id="${way.id}">`,
      ...way.nodes.map((id) => `    <nd ref="${id}"/>`),
      ...tagLines(way.tags, '    '),
      '  </way>',
    );
  lines.push('</osm>', '');
  return lines.join('\n');
}
