import type { PlanWay, Tags } from '../streets';
import type { Point } from './geometry';
import { mph } from './network';
import { kerbTags } from './parking-kerb';
import { morphologies } from './registry';
import type { Generated } from './types';

/**
 * TASK-560: the parking as OSM, in the tagging the importer reads.
 *
 *  - A drive: `highway=service`, two-way, from its mouth (a node of its street) to the lot's
 *    aisles, the court's end or the car park's entrance; a public road, so that a lot's aisles
 *    meeting it are its entries (`importers/osm/lots.ts`).
 *  - Aisles: `highway=service` + `service=parking_aisle`, two-way (6 m), meeting each other and
 *    the drive at shared nodes.
 *  - Areas by their tags: a surface lot `amenity=parking` + `parking=surface`; a basement
 *    `parking=underground`, `layer=-1`; a garage court's ground `landuse=garages`; its rows and a
 *    multistorey car park as buildings (`building=garages`, `building=parking`), which the
 *    importer reads as garages (`importers/osm/parking.ts`).
 *  - A car park building's entrance: `amenity=parking_entrance` with its `parking` type at the
 *    drive's end, within 8 m of the facility, at grade.
 *  - Kerb parking: the street's own tags (`kerbTags`).
 */

const DRIVE: Tags = [
  ['highway', 'service'],
  ['lanes', '2'],
  ['lanes:forward', '1'],
  ['lanes:backward', '1'],
  ['oneway', 'no'],
];
const AISLE: Tags = [
  ['highway', 'service'],
  ['service', 'parking_aisle'],
  ['lanes', '2'],
  ['lanes:forward', '1'],
  ['lanes:backward', '1'],
  ['oneway', 'no'],
];

export interface OsmOut {
  node(p: Point, tags?: Tags): number;
  way(refs: number[], tags: Tags, cls?: PlanWay['class']): void;
  /** The node of a network point. */
  point(index: number): number;
}

/** Each street's kerb parking tags, by its index. */
export function streetParkingTags(g: Generated): Tags[] {
  const rules = morphologies.find((m) => m.id === g.options.morphology)?.build?.parkingRules ?? {};
  return g.network.streets.map((s) => kerbTags(s.role, rules));
}

/** Writes every parking area but kerb bands (their streets carry them). */
export function writeParking(g: Generated, out: OsmOut): void {
  const speed: Tags = [['maxspeed', mph(g.country) ? '10 mph' : '20']];
  for (const area of g.parking) {
    // Points shared within an area (the drive's end on an aisle, aisles at their junctions).
    const shared = new Map<string, number>();
    const at = (p: Point, tags: Tags = []) => {
      const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
      let id = shared.get(key);
      if (id === undefined) shared.set(key, (id = out.node(p, tags)));
      return id;
    };
    const ring = (r: Point[]) => {
      const refs = r.map((p) => out.node(p));
      return [...refs, refs[0]!];
    };
    if (area.access) {
      // Phase 1's drive and aisle.
      const entry = at(area.access.entry);
      const mouth = g.network.points.indexOf(area.access.mouth);
      out.way([out.point(mouth), entry], [...DRIVE, ...speed, ['sidewalk', 'no']], 'aisle');
      out.way([entry, at(area.access.end)], AISLE, 'aisle');
    }
    if (area.entrance) {
      const parking = area.tags ?? area.structures?.[0]?.tags ?? [];
      const type = new Map(parking).get('parking');
      const access = new Map(parking).get('access');
      at(area.entrance, [
        ['amenity', 'parking_entrance'],
        ...(type ? ([['parking', type]] as Tags) : []),
        ...(access ? ([['access', access]] as Tags) : []),
      ]);
    }
    if (area.drive) {
      const rest = area.drive.line.slice(1).map((p) => at(p));
      out.way(
        [out.point(area.drive.mouth), ...rest],
        [...DRIVE, ...speed, ['sidewalk', 'no']],
        'aisle',
      );
    }
    for (const aisle of area.aisles ?? [])
      out.way(
        aisle.map((p) => at(p)),
        AISLE,
        'aisle',
      );
    if (area.tags) out.way(ring(area.ring), area.tags);
    for (const s of area.structures ?? []) out.way(ring(s.ring), s.tags);
    // A young tree whose crown (2.4 m) fits its 2.5 m island: the renderer keeps a mapped
    // tree's crown off a lot (`render/vegetation.ts`).
    for (const t of area.trees ?? [])
      out.node(t, [
        ['natural', 'tree'],
        ['diameter_crown', '2.4'],
      ]);
  }
}
