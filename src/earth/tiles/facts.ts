/** What Overture states about a building or a part of one, in the generator's terms. Nothing is
 * guessed: a value that is not mapped is left out, and the rules of `buildTile` fill it. */
import type { AreaSourced, BuildingPart, RoofShape, SourceRef } from '../../schema/city';
import type { Vec2 } from '../../geo/vec2';

export type Props = Record<string, string | number | boolean>;

const roofShapes: Record<string, RoofShape> = {
  flat: 'flat',
  gabled: 'gabled',
  hipped: 'hipped',
  pyramidal: 'pyramidal',
  skillion: 'skillion',
  mansard: 'mansard',
  gambrel: 'gambrel',
  half_hipped: 'half-hipped',
  round: 'round',
  dome: 'dome',
  onion: 'onion',
  // As the app's importer reads it.
  saltbox: 'gabled',
};

const numberOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
/** No building is as tall, in metres, or has as many floors: more is a slip of the map's. */
const MOST_M = 1000;
const MOST_FLOORS = 250;
const upTo = (most: number) => (value: unknown) => {
  const n = numberOf(value);
  return n !== undefined && n > 0 && n <= most ? n : undefined;
};
/** A height as mapped; one that is no building's counts as not mapped, and is not cut to size. */
export const heightOf = upTo(MOST_M);
const floorsOf = upTo(MOST_FLOORS);
const textOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
const colourOf = (value: unknown) => textOf(value)?.toLowerCase();

interface SourceEntry {
  property?: string;
  provider?: string;
  dataset?: string;
  record_id?: string;
  confidence?: number;
}
/** The generator's field that an Overture property goes to. */
const fieldOf: Record<string, AreaSourced> = {
  geometry: 'rings',
  class: 'sub',
  subtype: 'sub',
  height: 'heightM',
  num_floors: 'levels',
  min_height: 'minHeightM',
  min_floor: 'minHeightM',
  facade_color: 'colour',
  facade_material: 'material',
  roof_shape: 'roof',
  roof_height: 'roof',
  roof_direction: 'roof',
  roof_orientation: 'roof',
  roof_color: 'roof.colour',
  roof_material: 'roof.material',
};
const osmTypes: Record<string, string> = { n: 'node', w: 'way', r: 'relation' };

function sourceRef(entry: SourceEntry): SourceRef | undefined {
  const dataset = textOf(entry.dataset) ?? textOf(entry.provider);
  if (!dataset) return undefined;
  // `w291779618@5`: type, id, version.
  const osm =
    entry.provider === 'osm' || dataset === 'OpenStreetMap'
      ? /^([nwr])(\d+)(?:@\d+)?$/.exec(String(entry.record_id))
      : undefined;
  const confidence = numberOf(entry.confidence);
  return {
    source: osm ? `osm:${osmTypes[osm[1]!]}/${osm[2]}` : dataset,
    ...(confidence !== undefined && { confidence }),
  };
}

/** Where the values came from. `rings` stands for the whole building: the OSM object
 * (`osm:way/291779618`) where Overture names one, else the dataset's name. Another field has an
 * entry only where its value came from elsewhere, and none where the value is not `taken`. */
function sourcesOf(
  props: Props,
  taken: Pick<BuildingPart, 'heightM' | 'levels' | 'minHeightM'>,
): BuildingPart['sources'] {
  let list: unknown;
  try {
    list = JSON.parse(String(props.sources));
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const sources: NonNullable<BuildingPart['sources']> = {};
  for (const entry of list as (SourceEntry | null)[]) {
    if (!entry) continue;
    const property = textOf(entry.property)?.replace(/^\/?properties\//, '');
    const field = property ? fieldOf[property] : 'rings';
    if (field && field in taken && !taken[field as keyof typeof taken]) continue;
    const ref = field && !sources[field] && sourceRef(entry);
    if (ref) sources[field] = ref;
  }
  return Object.keys(sources).length ? sources : undefined;
}

/** Roofs whose shape was filled in: the schema wants one with the rest. */
const filled = new WeakSet<NonNullable<BuildingPart['roof']>>();
/** The refs of those among a building's outline and its parts whose own roof shape is `flat` only
 * because none is mapped (`TileFeatures.roofShapeUnmapped`). */
export const filledShapes = (building: BuildingPart & { parts?: BuildingPart[] }) =>
  [building, ...(building.parts ?? [])]
    .filter(({ roof }) => roof && filled.has(roof))
    .map(({ ref }) => ref!);

export const isUnderground = (props: Props) => props.is_underground === true;

/** A building or a part, but for its outline: all that Overture says of it. */
export function factsOf(props: Props, rings: Vec2[][], ref: string): BuildingPart {
  const sub = textOf(props.class) ?? textOf(props.subtype);
  const heightM = heightOf(props.height),
    levels = floorsOf(props.num_floors);
  const minFloor = floorsOf(props.min_floor);
  // A lowest floor is 3 m a floor up, as the app's importer has it.
  const minHeightM = heightOf(props.min_height) ?? (minFloor && minFloor * 3);
  const colour = colourOf(props.facade_color),
    material = colourOf(props.facade_material);
  const shape = roofShapes[String(props.roof_shape)];
  const roofHeightM = heightOf(props.roof_height),
    directionDeg = numberOf(props.roof_direction),
    roofColour = colourOf(props.roof_color),
    roofMaterial = colourOf(props.roof_material),
    orientation = props.roof_orientation;
  const details = {
    ...(roofHeightM && { heightM: roofHeightM }),
    ...(roofColour && { colour: roofColour }),
    ...(roofMaterial && { material: roofMaterial }),
    ...((orientation === 'along' || orientation === 'across') && { orientation }),
    ...(directionDeg !== undefined && { directionDeg }),
  } satisfies Partial<BuildingPart['roof']>;
  // `flat` where no shape is mapped, as the app's importer has it.
  const roof: BuildingPart['roof'] =
    shape || Object.keys(details).length ? { shape: shape ?? 'flat', ...details } : undefined;
  if (roof && !shape) filled.add(roof);
  const sources = sourcesOf(props, { heightM, levels, minHeightM });
  return {
    rings,
    ref,
    ...(sub && { sub }),
    ...(heightM && { heightM }),
    ...(levels && { levels }),
    ...(minHeightM && { minHeightM }),
    ...(roof && { roof }),
    ...(colour && { colour }),
    ...(material && { material }),
    ...(sources && { sources }),
  };
}
