import Flatbush from 'flatbush';
import { pointInPolygon } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { ContextAreaFeature, ContextFeature } from '../../schema';
import type { OsmData, OsmTags } from './parse';
import { polygonCenter } from './places';
import { osmRef } from './ref';

// Structures (`man_made`): chimneys, towers, masts, water towers, silos, storage tanks, cooling
// towers and cranes, as `structure` points (`sub` their kind, `heightM`, `diameterM`) for the
// renderer's parametric shapes (render/structures.ts). Every building outline stays as it was, so
// the simulation, the walk and the terrain see the same buildings; the renderer leaves out the
// outline a point stands for (`structureOutlines`). The rules, in order:
// R1. An outline that is a `building:part` is drawn as a part already; it is left alone (a
//     chimney's or tower's part takes `plainSub` for plain walls).
// R2. A round outline (4πA/P² at least `roundMin`, 1 to 15,000 m², a pentagon or better) of a
//     chimney, water tower, silo, storage tank or cooling tower, with or without `building`,
//     not raised off the ground (`min_height`, `building:min_level`), is also a point at its
//     centre with its diameter; a building outline must have no parts.
// R3. Any other outline of a silo, storage tank or `man_made=cooling` without `building` is a
//     building of that kind (`sub`): a bare-walled prism, raised by `min_height` if tagged.
// R4. Any other outline without `building`, on the ground, is a point at its centre, its diameter
//     √A (none over `outlineMaxM`: the kind's own). Crane outlines are left out (a gantry along
//     its rails needs a direction).
// R5. A non-round building outline stays a building; tagged `building=yes`, it takes the
//     structure's kind as its `sub` (`structure_<kind>`, or OSM's own `silo` and `storage_tank`:
//     bare walls, no office windows). Church and defensive towers keep theirs.
// R6. Nodes are points, except (a) one inside a structure's outline (R1 to R5), a duplicate;
//     (b) a tower other than a communication or lighting tower inside any building (a church's
//     bell tower, a keep, a hose tower: the building draws it); (c) a water tower, silo, storage
//     tank or tower inside a building under `smallOutlineM2` (the outline is that structure).
//     Chimneys, masts and cranes in a hall are kept; the renderer stands them on its roof.

const kinds = [
  'chimney',
  'tower',
  'mast',
  'water_tower',
  'silo',
  'storage_tank',
  'cooling_tower',
  'cooling',
  'crane',
] as const;
export type StructureKind = (typeof kinds)[number];
const aliases: Record<string, StructureKind> = {
  communications_tower: 'tower',
  tank: 'storage_tank',
};
/** A wind turbine and a power line's support are drawn by their own modules. */
const powerObjects = new Set(['generator', 'tower', 'pole', 'portal', 'terminal', 'catenary_mast']);

/** A lifecycle prefix of a structure that no longer stands (Staudinger's five razed cooling
 * towers keep `man_made=cooling_tower` beside `demolished:building`). */
const gone = (tag: OsmTags) => Object.keys(tag).some((k) => /^(demolished|removed|razed):/.test(k));

/** The structure a feature's tags describe, if any: none for one tagged as demolished, removed or
 * razed. */
export function structureKind(tag: OsmTags): StructureKind | undefined {
  const value = tag.man_made;
  if (!value || powerObjects.has(tag.power ?? '') || tag['tower:type'] === 'power' || gone(tag))
    return;
  const kind = aliases[value] ?? value;
  return (kinds as readonly string[]).includes(kind) ? (kind as StructureKind) : undefined;
}

const towerType = (tag: OsmTags) =>
  tag.man_made === 'communications_tower' ? 'communication' : tag['tower:type'];
const coolingTower = (kind: StructureKind, tag: OsmTags) =>
  kind === 'cooling_tower' || (kind === 'tower' && towerType(tag) === 'cooling');

const worship = new Set([
  'church',
  'chapel',
  'cathedral',
  'mosque',
  'synagogue',
  'temple',
  'shrine',
]);
/** A church's or a castle's tower: its own building draws it as it always has. */
const churchOrKeep = (tag: OsmTags) =>
  ['bell_tower', 'defensive', 'minaret'].includes(towerType(tag) ?? '') ||
  tag.amenity === 'place_of_worship' ||
  !!tag.religion ||
  worship.has(tag.building ?? '') ||
  worship.has(tag['building:part'] ?? '') ||
  !!tag.historic;

/** R5 and R1: the plain-walled `sub` a structure's building or part takes, if any: a kind OSM's
 * `building` never uses (`structure_<kind>`, `structure_chimney_idle` and
 * `structure_cooling_tower_idle` for one out of use, as the points' `:idle`), or its own `silo`
 * and `storage_tank`. */
export function plainSub(tag: OsmTags): string | undefined {
  const kind = structureKind(tag);
  if (!kind || kind === 'mast' || kind === 'crane' || churchOrKeep(tag)) return;
  if (kind === 'silo' || kind === 'storage_tank') return kind;
  const sub = `structure_${coolingTower(kind, tag) ? 'cooling_tower' : kind}`;
  return (sub === 'structure_chimney' || sub === 'structure_cooling_tower') && idle(tag)
    ? `${sub}_idle`
    : sub;
}
/** R5: the `sub` a `building=yes` outline of a structure takes. */
export const structurePromotion = (tag: OsmTags) =>
  tag.building === 'yes' ? plainSub(tag) : undefined;

/** A length in metres or feet, as the context's `measurement`. */
function metres(value: string | undefined): number | undefined {
  const match = value && /^\s*(\d+(?:\.\d+)?)\s*(m|ft|')?\s*$/.exec(value);
  if (!match) return;
  const n = Number(match[1]) * (match[2] === 'ft' || match[2] === "'" ? 0.3048 : 1);
  // The tallest structures stand about 650 m (a broadcast mast); a taller value is a typo.
  return Number.isFinite(n) && n > 0 ? Math.min(n, maxHeightM) : undefined;
}

const towerTypes = new Set(['communication', 'observation', 'lighting', 'bell_tower', 'defensive']);
const builds: Record<string, string> = {
  lattice: 'lattice',
  lattice_steel: 'lattice',
  guyed_lattice: 'guyed_lattice',
  guyed_tube: 'guyed_tube',
  guyed: 'guyed_tube',
  tube: 'tube',
  monopole: 'tube',
  pole: 'tube',
  steel: 'tube',
  mast: 'tube',
  concrete: 'concrete',
};

/** Out of use: `disused` or `abandoned` (other than `no`), `historic`, or a `disused:` or
 * `abandoned:` key. Such a chimney or cooling tower is drawn but gives off no plume. */
export const idle = (tag: OsmTags) =>
  (!!tag.disused && tag.disused !== 'no') ||
  (!!tag.abandoned && tag.abandoned !== 'no') ||
  !!tag.historic ||
  Object.keys(tag).some((k) => /^(disused|abandoned):/.test(k));

/** The point's `sub`: the kind, or `mast:<type>:<build>`, `tower:<type>:<build>`,
 * `crane:<type>`, and `chimney:idle` or `cooling_tower:idle` for one out of use (render/
 * structures.ts reads it). An untagged build follows the height: a mast of 100 m or more is
 * guyed, a communication tower under 60 m (tagged) is a lattice. */
export function structureSub(kind: StructureKind, tag: OsmTags, heightM?: number): string {
  if (coolingTower(kind, tag)) return idle(tag) ? 'cooling_tower:idle' : 'cooling_tower';
  if (kind === 'chimney' && idle(tag)) return 'chimney:idle';
  const construction = tag['tower:construction']?.trim();
  if (kind === 'mast') {
    const type = towerType(tag);
    const build =
      construction === 'freestanding'
        ? 'tube'
        : (builds[construction ?? ''] ?? ((heightM ?? 0) >= 100 ? 'guyed_tube' : 'tube'));
    return `mast:${type === 'communication' || type === 'lighting' ? type : 'other'}:${build}`;
  }
  if (kind === 'tower') {
    const raw = towerType(tag) ?? '';
    const type = towerTypes.has(raw) || raw === 'diving' ? raw : 'other';
    const build =
      construction === 'freestanding'
        ? 'concrete'
        : (builds[construction ?? ''] ??
          (type === 'communication'
            ? heightM === undefined || heightM >= 60
              ? 'concrete'
              : 'lattice'
            : type === 'observation'
              ? 'lattice'
              : type === 'lighting'
                ? 'tube'
                : 'concrete'));
    return `tower:${type}:${build}`;
  }
  if (kind === 'crane') {
    const type = tag['crane:type'];
    return `crane:${
      type === 'portal_crane'
        ? 'portal'
        : type === 'gantry_crane' || type === 'container_crane'
          ? 'gantry'
          : type === 'floor-mounted_crane' || type === 'travel_lift'
            ? 'floor'
            : 'tower'
    }`;
  }
  return kind;
}

const ringArea = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 1; i < ring.length; i++)
    sum += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return Math.abs(sum) / 2;
};
/** 4πA/P² of a closed ring: 1 for a circle, π/4 for a square. */
export function roundness(ring: readonly Vec2[]): number {
  let perimeter = 0;
  for (let i = 1; i < ring.length; i++)
    perimeter += Math.hypot(ring[i]!.x - ring[i - 1]!.x, ring[i]!.y - ring[i - 1]!.y);
  return perimeter ? (4 * Math.PI * ringArea(ring)) / perimeter ** 2 : 0;
}
const maxHeightM = 650;
/** R4: the widest a non-round outline gives a point; a wider one (a yard, a whole plant) is drawn
 * at its kind's own size. */
export const outlineMaxM = 25;
/** R2: a regular pentagon gives 0.865, a square 0.785. */
const roundMin = 0.82;
/** R6 (c): the largest building read as the structure a node inside it maps. */
export const smallOutlineM2 = 400;
const roundKinds = new Set<StructureKind>([
  'chimney',
  'water_tower',
  'silo',
  'storage_tank',
  'cooling_tower',
]);

/** An outline (clipped and rounded, closed) with its tags. */
export interface StructureOutline {
  tag: OsmTags;
  rings: Vec2[][];
  /** TASK-593: the outline's map object. */
  ref?: string;
}

/** Applies R1 to R6 to the context's `features` in place: adds the structures' points and gives
 * R1's parts and R5's buildings their plain-walled kind. `buildings` are the building outlines
 * (with `area`, smallest first) and `buildingBoxes` their index by box; `outlines(accepts)` lists
 * the polygon sources whose tags `accepts`, clipped and rounded as the context's areas are;
 * `pointAt` is a node's position in the bounds. */
export function importStructures(
  data: OsmData,
  features: ContextFeature[],
  buildings: readonly { feature: ContextAreaFeature; area: number }[],
  buildingBoxes: (min: Vec2, max: Vec2) => number[],
  pointAt: (id: number) => Vec2 | undefined,
  outlines: (accepts: (tag: OsmTags) => boolean) => StructureOutline[],
) {
  /** The outlines a structure node inside is a duplicate of (R6 a). */
  const owned: Vec2[][] = [];
  const points: ContextFeature[] = [];
  const round = (v: number) => Math.round(v * 10) / 10;
  const point = (
    kind: StructureKind,
    tag: OsmTags,
    pos: Vec2,
    outlineM: number | undefined,
    ref: string | undefined,
  ) => {
    const heightM = metres(tag.height);
    const tagged = metres(tag.diameter);
    const diameterM =
      tagged !== undefined && tagged >= 0.3 && tagged <= 150
        ? tagged
        : outlineM !== undefined
          ? round(outlineM)
          : undefined;
    points.push({
      kind: 'point',
      class: 'structure',
      pos: { x: round(pos.x), y: round(pos.y) },
      ...(ref && { ref }),
      sub: structureSub(kind, tag, heightM),
      ...(heightM !== undefined && { heightM }),
      ...(diameterM !== undefined && diameterM > 0 && { diameterM }),
    });
  };
  const raised = (tag: OsmTags) => !!(tag.min_height || tag['building:min_level']);
  /** R2: the diameter of a round outline of a kind that may be round, else undefined. */
  const roundDiameter = (kind: StructureKind, tag: OsmTags, ring: Vec2[]) => {
    const area = ringArea(ring);
    if (!(roundKinds.has(kind) || coolingTower(kind, tag)) || raised(tag)) return;
    if (area < 1 || area > 15_000 || ring.length < 6 || roundness(ring) < roundMin) return;
    return 2 * Math.sqrt(area / Math.PI);
  };
  const added: ContextAreaFeature[] = [];
  const key = (ring: Vec2[]) => ring.map((p) => `${p.x},${p.y}`).join(';');
  const partKinds = new Map<string, string>();
  for (const { tag, rings, ref } of outlines(
    (tag) => !!structureKind(tag) && (!tag.building || tag.building === 'no'),
  )) {
    const ring = rings[0]!;
    const kind = structureKind(tag)!;
    // A crane's outline is not drawn, so its node is.
    if (kind === 'crane') continue;
    owned.push(ring);
    // R1: a part (it carries no `building`, so it is no building outline either).
    if (tag['building:part'] && tag['building:part'] !== 'no') {
      const sub = plainSub(tag);
      if (sub) partKinds.set(key(ring), sub);
      continue;
    }
    const centre = polygonCenter(ring);
    if (!centre) continue;
    const diameter = roundDiameter(kind, tag, ring);
    if (diameter !== undefined) point(kind, tag, centre, diameter, ref);
    else if (kind === 'silo' || kind === 'storage_tank' || kind === 'cooling') {
      // R3; small cooling units (often on a roof) are 5 m unless tagged (owner's default).
      const heightM = metres(tag.height) ?? (kind === 'cooling' ? 5 : undefined);
      const minLevel = metres(tag['building:min_level']);
      const minHeightM =
        metres(tag.min_height) ?? (minLevel !== undefined ? minLevel * 3 : undefined);
      added.push({
        kind: 'area',
        class: 'building',
        rings,
        ...(ref && { ref }),
        sub: kind === 'cooling' ? 'structure_cooling' : kind,
        ...(heightM !== undefined && { heightM }),
        ...(minHeightM !== undefined && { minHeightM }),
      });
    } else if (!raised(tag)) {
      // R4; one raised off the ground (on a roof) is left to its building.
      const side = Math.sqrt(ringArea(ring));
      point(kind, tag, centre, side <= outlineMaxM ? side : undefined, ref);
    }
  }
  // R2 and R5 for the building outlines, matched to their sources by their rounded outer ring.
  const sources = outlines(
    (tag) => !!tag.building && tag.building !== 'no' && !!structureKind(tag),
  );
  if (sources.length) {
    const byRing = new Map(sources.map((s) => [key(s.rings[0]!), s.tag]));
    const firsts = new Set(sources.map((s) => key([s.rings[0]![0]!])));
    for (const { feature } of buildings) {
      const ring = feature.rings[0]!;
      if (!firsts.has(key([ring[0]!]))) continue;
      const tag = byRing.get(key(ring));
      if (!tag) continue;
      owned.push(ring);
      const kind = structureKind(tag)!;
      const diameter = feature.parts ? undefined : roundDiameter(kind, tag, ring);
      const centre = polygonCenter(ring);
      if (diameter !== undefined && centre) point(kind, tag, centre, diameter, feature.ref);
      else {
        const promoted = structurePromotion(tag);
        if (promoted) feature.sub = promoted;
      }
    }
  }
  if (partKinds.size)
    for (const { feature } of buildings) {
      const parts = feature.parts ?? [];
      for (const part of parts) {
        const sub = partKinds.get(key(part.rings[0]!));
        if (sub) part.sub = sub;
      }
      // An untagged round part round or inside a tower's or chimney's part of the same building
      // (the Feldberg tower's glazed section round its shaft) is that structure's too.
      for (const tower of parts) {
        if (
          !['structure_tower', 'structure_chimney', 'structure_chimney_idle'].includes(tower.sub!)
        )
          continue;
        const ring = tower.rings[0]!;
        const centre = polygonCenter(ring);
        for (const part of parts) {
          if (part === tower || (part.sub && part.sub !== 'yes')) continue;
          const other = part.rings[0]!;
          if (other.length < 6 || roundness(other) < roundMin) continue;
          const at = polygonCenter(other);
          if ((centre && pointInPolygon(centre, other)) || (at && pointInPolygon(at, ring)))
            part.sub = tower.sub;
        }
      }
    }
  // R6: the nodes.
  const nodes = data.node.filter((node) => structureKind(node.tag));
  if (nodes.length) {
    const inOwned = ringIndex(owned);
    for (const node of nodes) {
      const kind = structureKind(node.tag)!;
      if (kind === 'cooling') continue;
      const pos = pointAt(node.id);
      if (!pos || inOwned(pos).length) continue;
      const around = buildingBoxes(pos, pos)
        .map((i) => buildings[i]!)
        .filter(({ feature }) => pointInPolygon(pos, feature.rings[0]!));
      if (around.length) {
        const type = towerType(node.tag);
        if (kind === 'tower' && type !== 'communication' && type !== 'lighting') continue;
        if (
          ['water_tower', 'silo', 'storage_tank', 'tower'].includes(kind) &&
          around[0]!.area < smallOutlineM2
        )
          continue;
      }
      point(kind, node.tag, pos, undefined, osmRef('node', node.id));
    }
  }
  features.push(...added, ...points);
}

/** The indices (ascending) of the closed rings that hold `p`. */
function ringIndex(rings: readonly (readonly Vec2[])[]) {
  if (!rings.length) return (): number[] => [];
  const index = new Flatbush(rings.length);
  for (const ring of rings) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    index.add(minX, minY, maxX, maxY);
  }
  index.finish();
  return (p: Vec2) =>
    index
      .search(p.x, p.y, p.x, p.y)
      .filter((i) => pointInPolygon(p, rings[i]!))
      .sort((a, b) => a - b);
}
