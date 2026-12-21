import { landCoverValues } from './osm/land-cover';
import type { ImportOptions } from './types';

export type Bbox = NonNullable<ImportOptions['bbox']>;
export const queryVersion = 17;
export const defaultEndpoint =
  import.meta.env.VITE_OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
let active = false;

export function areaError([west, south, east, north]: Bbox): string | null {
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    west < -180 ||
    east > 180 ||
    south < -85 ||
    north > 85 ||
    west >= east ||
    south >= north
  )
    return 'Enter valid west, south, east and north bounds.';
  const area =
    ((6371 ** 2 * (east - west) * Math.PI) / 180) *
    (Math.sin((north * Math.PI) / 180) - Math.sin((south * Math.PI) / 180));
  return area > 50 ? 'Choose an area of 50 km² or less.' : null;
}

export function buildQuery(bbox: Bbox, context = true): string {
  const error = areaError(bbox);
  if (error) throw new Error(error);
  const [w, s, e, n] = bbox;
  const surroundings = context
    ? [
        '[building][building!=no]',
        // TASK-201: the parts that model a building's tiers, towers and spires in 3D.
        '["building:part"]["building:part"!=no]',
        // TASK-488: the coastline the sea is closed from, beaches and piers over the water; land
        // cover (src/importers/osm/land-cover.ts) and hedges.
        `[natural~"^(water|coastline|${landCoverValues.natural.join('|')})$"]`,
        '[man_made=pier]',
        '[waterway~"^(riverbank|river|stream|canal)$"]',
        `[landuse~"^(reservoir|basin|residential|commercial|retail|industrial|railway|construction|${landCoverValues.landuse.join('|')})$"]`,
        `[leisure~"^(${landCoverValues.leisure.join('|')})$"]`,
        '[golf]',
        '[amenity=grave_yard]',
        '[barrier=hedge]',
        '[amenity=parking]',
        '[highway~"^(footway|path|cycleway|pedestrian|steps|track)$"]',
        '[railway~"^(rail|light_rail|subway|narrow_gauge|tram)$"]',
        // Query version 17, map objects: ground solar parks and arrays (src/importers/osm/solar.ts),
        // structures (structures.ts), substation yards (power.ts), weirs, dams and lock gates.
        '[power=plant]["plant:source"~"solar"]',
        '[power=generator]["generator:source"~"solar"][location!~"roof|overhead"]["generator:place"!=roof][!building]',
        '[man_made~"^(chimney|tower|mast|water_tower|silo|storage_tank|tank|cooling_tower|cooling|crane|communications_tower)$"]',
        '[power=substation]',
        '[waterway~"^(weir|dam|lock_gate)$"]',
      ]
        .map(
          (tags) =>
            'way' +
            tags +
            '(' +
            [s, w, n, e].join(',') +
            ');rel' +
            tags +
            '[type=multipolygon](' +
            [s, w, n, e].join(',') +
            ');',
        )
        .join('') +
      `node[highway=street_lamp](${s},${w},${n},${e});` +
      `node[natural=tree](${s},${w},${n},${e});way[natural=tree_row](${s},${w},${n},${e});` +
      // TASK-273: city walls (either tagging) and their gates, nodes on the road or gatehouses.
      `way[barrier=city_wall](${s},${w},${n},${e});way[historic=citywalls](${s},${w},${n},${e});nwr[historic=city_gate](${s},${w},${n},${e});` +
      // Query version 17, map objects: wind turbines (turbines.ts), structures mapped as nodes,
      // power lines with their supports as nodes, kiosk substations and transformers (power.ts),
      // the airport people mover (monorail.ts), landforms (landforms.ts).
      `nwr[power=generator]["generator:source"=wind](${s},${w},${n},${e});` +
      `node[man_made~"^(chimney|tower|mast|water_tower|silo|storage_tank|tank|cooling_tower|cooling|crane|communications_tower)$"](${s},${w},${n},${e});` +
      `way[power~"^(line|minor_line)$"](${s},${w},${n},${e});node[power~"^(substation|transformer)$"](${s},${w},${n},${e});` +
      `way[railway=monorail](${s},${w},${n},${e});` +
      `node[natural~"^(peak|volcano|saddle|rock|stone)$"](${s},${w},${n},${e});way[natural~"^(cliff|ridge|arete|rock|stone)$"](${s},${w},${n},${e});`
    : '';
  const lots = `way[highway=service][service=parking_aisle](${s},${w},${n},${e});way[amenity=parking](${s},${w},${n},${e});rel[amenity=parking][type=multipolygon](${s},${w},${n},${e});`;
  const entrances = `node[amenity=parking_entrance](${s},${w},${n},${e})->.parkingEntrances;`;
  const garages = `nwr[building~"^(parking|garage|garages)$"](${s},${w},${n},${e});nwr[amenity=parking][parking~"^(underground|multi-storey)$"](${s},${w},${n},${e});node[entrance=garage](${s},${w},${n},${e});.parkingEntrances;way(bn.parkingEntrances)[highway=service][service=driveway];`;
  const walk = `way[highway~"^(footway|pedestrian|path|steps)$"](${s},${w},${n},${e});way[footway=crossing](${s},${w},${n},${e});node[entrance](${s},${w},${n},${e});`;
  // TASK-295: the airside (every aeroway feature) and terminal and hangar buildings.
  const airport = `nwr[aeroway](${s},${w},${n},${e});nwr[building~"^(terminal|hangar)$"](${s},${w},${n},${e});`;
  const rail = `way[railway~"^(rail|light_rail|subway|narrow_gauge|tram)$"](${s},${w},${n},${e});nwr[railway=platform](${s},${w},${n},${e});nwr[public_transport=platform](${s},${w},${n},${e});node[railway=station](${s},${w},${n},${e});node[public_transport=entrance](${s},${w},${n},${e});rel[public_transport=stop_area](${s},${w},${n},${e});node[power=catenary_mast](${s},${w},${n},${e});`;
  return `[out:xml][timeout:60];way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$"][service!~"^(parking_aisle|driveway)$"](${s},${w},${n},${e})->.roads;${entrances}(.roads;rel(bw.roads)[type=restriction];${garages}${lots}${walk}${rail}${surroundings}${airport});(._;>>;);out body;`;
}

export async function fetchOverpass(
  bbox: Bbox,
  signal: AbortSignal,
  endpoint = defaultEndpoint,
  context = true,
) {
  const query = buildQuery(bbox, context);
  if (active) throw new Error('An Overpass request is already running.');
  active = true;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal,
    });
    if (!response.ok)
      throw new Error(
        `Overpass returned ${response.status}. Try again later or choose another endpoint.`,
      );
    return await response.text();
  } finally {
    active = false;
  }
}
