// TASK-523: how tall a building is drawn, in one place, so the buildings (near and far layers), the
// roofs, the guessed roofs, the rooftop items, the labels and the footbridges all agree.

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
