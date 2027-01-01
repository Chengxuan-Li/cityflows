// TASK-523: how tall a building is drawn, in one place, so the buildings, the roofs, the guessed
// roofs, the rooftop items, the labels and the footbridges all agree.

/** Single-storey outbuildings (OSM `building=*`): with neither height nor levels mapped they stand
 * one storey, 3 m to the eaves, rather than the 10 m any other building takes. */
export const outbuildings: ReadonlySet<string> = new Set([
  'garage',
  'garages',
  'shed',
  'carport',
  'hut',
  'cabin',
  'allotment_house',
  'greenhouse',
  'container',
  'kiosk',
  'toilets',
  'shelter',
  'pavilion',
  'gazebo',
  'outbuilding',
  'static_caravan',
  'conservatory',
]);

/** A storey's height, m, for `building:levels`. */
export const STOREY_M = 3;
/** The height of an outbuilding with neither height nor levels mapped, m. */
export const OUTBUILDING_M = 3;
/** The height of any other building with neither mapped, m. */
export const DEFAULT_BUILDING_M = 10;

type Tagged = { heightM?: number; levels?: number; sub?: string };

/** The height the map gives: `height`, else the levels a storey each; undefined with neither. */
export const mappedHeightM = (building: Tagged) =>
  building.heightM ?? (building.levels === undefined ? undefined : building.levels * STOREY_M);

/** The height a building is drawn: the mapped one, else a storey for an outbuilding and 10 m for
 * the rest. */
export const buildingHeightM = (building: Tagged) =>
  mappedHeightM(building) ??
  (outbuildings.has(building.sub ?? '') ? OUTBUILDING_M : DEFAULT_BUILDING_M);

/** Kinds without a height of a house: canopies, shafts and works' structures, and churches, which
 * keep `DEFAULT_BUILDING_M`. */
const ownHeight = new Set([
  ...['roof', 'canopy', 'carport', 'elevator', 'silo', 'storage_tank', 'bridge'],
  ...['church', 'cathedral', 'chapel', 'basilica', 'mosque', 'temple', 'synagogue', 'shrine'],
]);
const homes = new Set([
  ...['house', 'detached', 'semidetached_house', 'terrace', 'dwelling_house', 'bungalow', 'farm'],
]);
/** An untagged building with an outline this large counts as a block, m². */
export const BLOCK_M2 = 250;

/** What the `heightM` of a building or a part reaches, where src/earth/rules/apply.ts has said so:
 * `eaves`, with the mapped roof on top of it, or `ridge`, with a guessed roof in it too. Unsaid, as in
 * the app's own cities, a mapped roof is in the height and a guessed one on top of it. */
export type HeightTo = 'eaves' | 'ridge';
export const heightTo = (piece: object) => (piece as { heightTo?: HeightTo }).heightTo;

type Outlined = Tagged & { rings: readonly (readonly { x: number; y: number }[])[] };

/** The area within the outer ring, m². */
export function outlineM2([ring = []]: Outlined['rings']) {
  let twice = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    twice += a.x * b.y - b.x * a.y;
  });
  return Math.abs(twice) / 2;
}

/** Whether the rules (src/earth/rules) count a building as a block, which has a height and roofs of
 * its own there; else it is a house. */
export const isBlock = (sub: string | undefined, areaM2: number) =>
  sub === undefined || sub === 'yes'
    ? areaM2 >= BLOCK_M2
    : !homes.has(sub) && !outbuildings.has(sub);

/** The height that rules (src/earth/rules) give a building; undefined where the map gives one or
 * its kind has its own. */
export function ruleHeightM(
  building: Outlined,
  rules: { defaultHeightM: number; apartmentHeightM?: number },
): number | undefined {
  const sub = building.sub ?? 'yes';
  if (mappedHeightM(building) !== undefined || outbuildings.has(sub)) return undefined;
  if (ownHeight.has(sub) || sub.startsWith('structure_')) return undefined;
  return isBlock(sub, outlineM2(building.rings))
    ? (rules.apartmentHeightM ?? rules.defaultHeightM)
    : rules.defaultHeightM;
}
