import { execFileSync } from 'node:child_process';
import { landCoverValues } from '../src/importers/osm/land-cover';
import type { LonLatBox } from './shard-grid';

// Stage 1, the pilot's OSM (docs/decisions/2026-12-20-large-regions-plan.md): every region is read
// from one dated Geofabrik extract through osmium-tool (a separate program, not an npm dependency;
// CITYFLOWS_OSMIUM names it, else `osmium` on the PATH), never public Overpass. The extract is
// filtered once to what the app's Overpass query asks for (src/importers/overpass.ts `buildQuery`,
// version 17) and each shard is cut from that with a margin, as OSM XML for the importer.
//
// osmium's tag filter ORs single-tag expressions, so where the query ANDs two tags (a road that is
// not a parking aisle or driveway, a solar generator not on a roof, an area relation that is a
// multipolygon) the filter keeps the wider set and the importer's own tests decide, as they do for
// any extract a user opens. Objects the matches reference (a way's nodes, a relation's members) come
// with them, as the query's `(._;>>;)` brings them.

export const osmium = () => process.env.CITYFLOWS_OSMIUM ?? 'osmium';

const roads = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
].flatMap((h) => [h, `${h}_link`]);
const structures =
  'chimney,tower,mast,water_tower,silo,storage_tank,tank,cooling_tower,cooling,crane,communications_tower';

/** The query of version 17 as osmium tag-filter expressions. */
export const queryExpressions = (): string[] => [
  `w/highway=${[...roads, 'footway', 'path', 'cycleway', 'pedestrian', 'steps', 'track'].join(',')}`,
  'w/footway=crossing',
  'r/type=restriction',
  'nwr/building',
  'nwr/building:part',
  'nwr/amenity=parking,parking_entrance,grave_yard',
  'n/entrance',
  'nwr/aeroway',
  'w/railway=rail,light_rail,subway,narrow_gauge,tram,monorail',
  'nwr/railway=platform,station',
  'nwr/public_transport=platform,entrance,stop_area',
  'nwr/power=catenary_mast,plant,generator,substation,transformer,line,minor_line',
  `nwr/natural=water,coastline,${landCoverValues.natural.join(',')},tree,tree_row,peak,volcano,saddle,rock,stone,cliff,ridge,arete`,
  `nwr/man_made=pier,${structures}`,
  'nwr/waterway=riverbank,river,stream,canal,weir,dam,lock_gate',
  `nwr/landuse=reservoir,basin,residential,commercial,retail,industrial,railway,construction,${landCoverValues.landuse.join(',')}`,
  `nwr/leisure=${landCoverValues.leisure.join(',')}`,
  'nwr/golf',
  'nwr/barrier=hedge,city_wall',
  'nwr/historic=citywalls,city_gate',
  'n/highway=street_lamp',
];

/** The extract filtered to the query's objects, as PBF. */
export function filterToQuery(input: string, output: string, expressionsFile: string) {
  execFileSync(osmium(), [
    'tags-filter',
    input,
    '--expressions',
    expressionsFile,
    '--overwrite',
    '--no-progress',
    '-o',
    output,
  ]);
}

/** `box` cut from `input` with osmium's smart strategy (whole ways, whole multipolygons, as the
 * query's `>>` gives them) and written as OSM XML without metadata. */
export function clipXml(input: string, box: LonLatBox, output: string) {
  execFileSync(osmium(), [
    'extract',
    '--bbox',
    box.join(','),
    '--strategy',
    'smart',
    input,
    '--overwrite',
    '--no-progress',
    '--output-format',
    'osm,add_metadata=false',
    '-o',
    output,
  ]);
}
