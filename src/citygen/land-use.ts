import { createRandom } from '../geo/random';
import {
  blockFaces,
  layoutBlock,
  lotLine,
  placeLot,
  signedArea,
  type Face,
  type Lot,
  type Point,
  type Style,
} from './buildings';
import { NAME_PARTS } from './names';
import { planStreets, type StreetOptions, type StreetPlan, type Tags } from './streets';
import { riverCrossings } from './water';

/**
 * TASK-462 (GC-2): the land use of a street plan, so that the unchanged importer reads people,
 * jobs and parking at the density asked for.
 *
 * The importer counts people from outlines only: footprint times `building:levels` over 45 m² a
 * resident, 35 an office job, 45 a shop job, 80 an industrial job (`importers/osm/buildings.ts`),
 * one place a block and use. So each block takes one zone, its outlines are laid out
 * (`buildings.ts`), and the levels are solved last: residential levels so that the residents equal
 * the density times the area inside the rim street, office levels so that the jobs equal half the
 * residents once the shops and industry (one level each) are counted. Levels are always written,
 * never left to the importer's defaults.
 *
 * Zones by distance from the centre and the arterials: offices nearest the centre, shops on
 * arterials next out, industry on arterials farthest out, then a few schools and parks, the rest
 * homes. A shop block has one surface lot with aisles on a side street. A park or school makes no
 * trip (as in every imported city). No `landuse` area is written: the importer's place tints show
 * the zones, and a 3D landuse area over a place tint z-fights.
 */

export const DENSITIES = [80, 150, 250] as const;
export type Density = (typeof DENSITIES)[number];
export const DEFAULT_DENSITY: Density = 150;
export const JOBS_PER_RESIDENT = 0.5;
/** The importer's floor area per person (`importers/osm/buildings.ts`). */
export const M2_PER_PERSON = { residential: 45, office: 35, retail: 45, industrial: 80 } as const;
export const MAX_LEVELS = 25;

export type Zone = 'residential' | 'office' | 'retail' | 'industrial' | 'school' | 'park';

export interface CityOptions extends StreetOptions {
  /** Residents a hectare inside the rim street; 150 where absent. */
  density?: Density;
}

/** Shares of the blocks; homes take the rest. */
const SHARE = { retail: 0.08, industrial: 0.07, school: 0.03, park: 0.05 };
/** Offices take more blocks in a denser city, so that their levels stay near those of the homes. */
const OFFICE_SHARE: Record<Density, number> = { 80: 0.15, 150: 0.17, 250: 0.21 };

const building: Record<Exclude<Zone, 'park'>, string> = {
  residential: 'apartments',
  office: 'office',
  retail: 'retail',
  industrial: 'industrial',
  school: 'school',
};

function style(zone: Zone, density: Density): Style {
  switch (zone) {
    case 'residential':
      return density === 80
        ? { depth: 11, front: [14, 22], gap: [5, 10], corners: true, rows: 1 }
        : density === 150
          ? { depth: 14, front: [16, 30], gap: [2, 6], corners: true, rows: 1 }
          : { depth: 15, front: [20, 36], gap: [2, 5], corners: true, rows: 2 };
    case 'office':
      return {
        depth: 18,
        front: [22, 40],
        gap: [2, 5],
        corners: true,
        rows: density === 250 ? 2 : 1,
      };
    case 'retail':
      return { depth: 22, front: [24, 44], gap: [4, 8], corners: false, rows: 1 };
    case 'industrial':
      return { depth: 30, front: [30, 56], gap: [8, 14], corners: false, rows: 1 };
    default:
      return { depth: 14, front: [30, 48], gap: [12, 24], corners: true, rows: 1 };
  }
}

export interface Outline {
  ring: Point[];
  levels: number;
  /** The OSM way id it is written as. */
  way: number;
}

export interface PlannedBlock {
  face: Face;
  zone: Zone;
  /** The lot line, where it makes a simple ring. */
  lotLine: Point[] | null;
  outlines: Outline[];
  lot: Lot | null;
  /** The OSM way id of the block's park or school area, where one is written. */
  area: number | null;
}

export interface CityPlan extends StreetPlan {
  options: CityOptions;
  blocks: PlannedBlock[];
  /** Hectares inside the rim street, and the residents and jobs the levels were solved for. */
  target: { areaHa: number; residents: number; jobs: number };
}

export function planCity(options: CityOptions): CityPlan {
  const density = options.density ?? DEFAULT_DENSITY;
  if (!DENSITIES.includes(density))
    throw new RangeError(`Density must be one of ${DENSITIES.join(', ')} residents a hectare`);
  const streets = planStreets(options);
  const random = createRandom(options.seed).derive('land-use');
  const { faces: all, innerArea } = blockFaces(streets);
  // TASK-461: a face the river runs through (its bridges cross the centreline) holds water: no
  // zone, no outline; its banks stay open.
  const river = streets.river;
  const faces = river
    ? all.filter((face) => !riverCrossings([...face.ring, face.ring[0]!], river).length)
    : all;
  const blocks: PlannedBlock[] = faces.map((face) => ({
    face,
    zone: 'residential',
    lotLine: lotLine(face),
    outlines: [],
    lot: null,
    area: null,
  }));

  // Zones: offices nearest the centre; shops, then industry, on arterials; schools and parks
  // drawn among the blocks with a lot line; homes the rest.
  const distance = (b: PlannedBlock) =>
    b.face.centre.x * b.face.centre.x + b.face.centre.y * b.face.centre.y;
  const count = (share: number, least = 0) => Math.max(least, Math.round(share * blocks.length));
  const free = () => blocks.filter((b) => b.zone === 'residential');
  const take = (list: PlannedBlock[], zone: Zone, n: number) => {
    for (const b of list.slice(0, n)) b.zone = zone;
  };
  const byDistance = (list: PlannedBlock[]) => [...list].sort((p, q) => distance(p) - distance(q));
  take(byDistance(free()), 'office', count(OFFICE_SHARE[density]));
  const onArterial = (b: PlannedBlock) => b.face.classes.has('arterial');
  const retail = byDistance(free().filter(onArterial));
  take(
    [...retail, ...byDistance(free().filter((b) => !onArterial(b)))],
    'retail',
    count(SHARE.retail, 1),
  );
  const industry = byDistance(free().filter(onArterial)).reverse();
  take(
    [...industry, ...byDistance(free().filter((b) => !onArterial(b))).reverse()],
    'industrial',
    count(SHARE.industrial),
  );
  for (const [zone, share] of [
    ['school', SHARE.school],
    ['park', SHARE.park],
  ] as const) {
    const drawRandom = random.derive(zone);
    for (let k = count(share, 1); k > 0; k--) {
      const open = free().filter((b) => b.lotLine);
      if (open.length < 2) break;
      drawRandom.pick(open).zone = zone;
    }
  }

  const usedSegments = new Set<string>();
  for (const [k, block] of blocks.entries()) {
    const blockRandom = random.derive(`block:${k}`);
    if (block.zone === 'park') continue;
    if (block.zone === 'retail') block.lot = placeLot(block.face, streets, usedSegments);
    block.outlines = layoutBlock(
      block.face,
      style(block.zone, density),
      blockRandom,
      block.lot ? [block.lot.ring] : [],
    ).map((ring) => ({ ring, levels: 0, way: 0 }));
  }

  // Levels: integers by error diffusion around the solved mean, varied by up to one level.
  const areaHa = innerArea / 10_000;
  const residents = density * areaHa;
  const jobs = JOBS_PER_RESIDENT * residents;
  const footprint = (zone: Zone) =>
    blocks
      .filter((b) => b.zone === zone)
      .flatMap((b) => b.outlines)
      .reduce((sum, o) => sum + signedArea(o.ring), 0);
  const levelRandom = random.derive('levels');
  const solve = (zone: Zone, mean: number) => {
    if (!(mean >= 1)) throw new Error(`No ${zone} levels for the target: mean ${mean}`);
    // `carry` is the floor area still owed against the mean; the draw only varies the heights.
    let carry = 0;
    for (const o of blocks.filter((b) => b.zone === zone).flatMap((b) => b.outlines)) {
      const area = signedArea(o.ring);
      const want = mean + levelRandom.uniform(-1, 1) + Math.max(-1, Math.min(1, carry / area));
      o.levels = Math.min(MAX_LEVELS, Math.max(1, Math.round(want)));
      carry += (mean - o.levels) * area;
    }
  };
  for (const zone of ['retail', 'industrial'] as const)
    for (const b of blocks.filter((b) => b.zone === zone)) for (const o of b.outlines) o.levels = 1;
  for (const b of blocks.filter((b) => b.zone === 'school'))
    for (const o of b.outlines) o.levels = 3;
  solve('residential', (residents * M2_PER_PERSON.residential) / footprint('residential'));
  const shopJobs = footprint('retail') / M2_PER_PERSON.retail;
  const industryJobs = footprint('industrial') / M2_PER_PERSON.industrial;
  solve('office', ((jobs - shopJobs - industryJobs) * M2_PER_PERSON.office) / footprint('office'));

  const plan: CityPlan = {
    ...streets,
    options: { ...options },
    blocks,
    target: { areaHa, residents, jobs },
  };
  writeLandUse(plan, streets);
  return plan;
}

/** Appends every outline, lot, aisle and zone to the plan's nodes and ways, ids continuing. */
function writeLandUse(plan: CityPlan, streets: StreetPlan) {
  let nextNode = Math.max(...plan.nodes.map((node) => node.id)) + 1;
  let nextWay = Math.max(...plan.ways.map((way) => way.id)) + 1;
  const node = (p: Point) => {
    plan.nodes.push({ id: nextNode, x: p.x, y: p.y, tags: [] });
    return nextNode++;
  };
  const area = (ring: Point[], tags: Tags) => {
    const ids = ring.map(node);
    plan.ways.push({ id: nextWay, class: 'area', stub: false, nodes: [...ids, ids[0]!], tags });
    return nextWay++;
  };
  /** The word of the first named street around a face (the ring has no name). */
  const word = (face: Face) => {
    const name = face.segments
      .map((seg) => streets.ways[seg.way]!.tags.find(([k]) => k === 'name')?.[1])
      .find((n) => n !== undefined)!;
    return Object.values(NAME_PARTS).reduce(
      (w, part) => (w.endsWith(part) ? w.slice(0, -part.length) : w),
      name,
    );
  };
  for (const block of plan.blocks) {
    const { zone, lotLine: line } = block;
    if (zone === 'park') {
      if (line)
        block.area = area(line, [
          ['leisure', 'park'],
          ['name', `${word(block.face)}park`],
        ]);
      continue;
    }
    if (!block.outlines.length) continue;
    if (zone === 'school' && line)
      block.area = area(line, [
        ['amenity', 'school'],
        ['name', `${word(block.face)}schule`],
      ]);
    for (const o of block.outlines)
      o.way = area(o.ring, [
        ['building', building[zone]],
        ['building:levels', String(o.levels)],
        ['roof:shape', 'flat'],
      ]);
    const lot = block.lot;
    if (lot) {
      area(lot.ring, [
        ['amenity', 'parking'],
        ['parking', 'surface'],
        ['access', 'customers'],
      ]);
      // A service road leaves the street from a node put between the segment's two points, so the
      // importer splits the street there (a junction of two drivable ways); the lot's aisle goes on
      // from its end.
      const way = plan.ways[lot.segment.way]!;
      const mouth = node(lot.mouth);
      const at = way.nodes.findIndex(
        (id, k) =>
          (id === lot.segment.from && way.nodes[k + 1] === lot.segment.to) ||
          (id === lot.segment.to && way.nodes[k + 1] === lot.segment.from),
      );
      if (at < 0) throw new Error('A lot mouth lies on no segment of its street');
      way.nodes.splice(at + 1, 0, mouth);
      const entry = node(lot.entry);
      plan.ways.push({
        id: nextWay++,
        class: 'aisle',
        stub: false,
        nodes: [mouth, entry],
        tags: [
          ['highway', 'service'],
          ['lanes', '2'],
          ['lanes:forward', '1'],
          ['lanes:backward', '1'],
          ['oneway', 'no'],
          ['maxspeed', '20'],
          ['sidewalk', 'no'],
        ],
      });
      plan.ways.push({
        id: nextWay++,
        class: 'aisle',
        stub: false,
        nodes: [entry, node(lot.end)],
        tags: [
          ['highway', 'service'],
          ['service', 'parking_aisle'],
          ['lanes', '2'],
          ['lanes:forward', '1'],
          ['lanes:backward', '1'],
          ['oneway', 'no'],
        ],
      });
    }
  }
}
