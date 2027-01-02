/** Which type a building gets: the steps of "How a type is chosen", docs/building-types.md. */
import { stream } from '../../geo/seed';
import { buildingSeed } from '../../render/lighting';
import type { BuildingFacts, Shares, TypedBuilding } from '.';

export type LonLat = [lon: number, lat: number];
/** Both ends count as within; `null` is open. */
export type Range = [from: number | null, to: number | null];
const measures = [
  ...(['areaM2', 'widthM', 'lengthM', 'fills', 'touches', 'built'] as const),
  ...(['heightM', 'floors'] as const),
];
type Measure = (typeof measures)[number];
/** All that are given must hold. */
export type Where = Partial<Record<Measure, Range>> & { use?: string[]; inside?: string[] };

export interface PlaceType {
  /** The id of a type of the library. */
  type: string;
  /** All of these must hold. A fact that is not known passes. */
  where?: Where;
  /** At least one of these must hold, and all of its facts must be known. */
  required?: Where[];
  /** How common it is among the types that fit the same building. */
  share: number;
  /** In place of the type's own. */
  floors?: Shares;
}
/** A place file: which types a place uses. */
export interface PlaceTypes {
  name: string;
  at: { outline: LonLat[] };
  areas?: Record<string, { outline: LonLat[]; source: string }>;
  types: PlaceType[];
}

/** For the choice alone: where only the height or only the floors are known, the other follows. */
const FLOOR_M = 3.2;

/** The kinds that get a type: homes, shops and offices, and what is mapped as a building and no more.
 * Any other kind, such as a school or a church, looks like itself and not like its street. */
export const typed: ReadonlySet<string> = new Set([
  ...['yes', 'residential', 'apartments', 'dormitory', 'house', 'detached', 'terrace', 'bungalow'],
  ...['semidetached_house', 'semi', 'dwelling_house', 'farm'],
  ...['commercial', 'office', 'hotel', 'retail', 'shop'],
]);
export const typedKind = (sub = 'yes') => typed.has(sub);

const isWithin = ([lon, lat]: LonLat, outline: readonly LonLat[]) => {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[i]!,
      [bx, by] = outline[j]!;
    if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
};
const sizeOf = (outline: readonly LonLat[]) =>
  Math.abs(
    outline.reduce((sum, [ax, ay], i) => {
      const [bx, by] = outline[(i + 1) % outline.length]!;
      return sum + ax * by - bx * ay;
    }, 0),
  );

/** The place whose types a building has: of those it stands in, the smallest. */
export function placeAt(
  { lon, lat }: Pick<BuildingFacts, 'lon' | 'lat'>,
  places: readonly PlaceTypes[],
): PlaceTypes | undefined {
  let best: PlaceTypes | undefined;
  for (const place of places)
    if (
      isWithin([lon, lat], place.at.outline) &&
      (!best || sizeOf(place.at.outline) < sizeOf(best.at.outline))
    )
      best = place;
  return best;
}

type Known = Partial<Record<Measure, number>> & { use?: string; at: LonLat };
const mostOf = (values: readonly (number | undefined)[]) => {
  const known = values.filter((value) => value !== undefined);
  return known.length ? Math.max(...known) : undefined;
};
/** What is known of a building for the choice. One that is mapped in parts is as tall as the tallest. */
export function knownOf(building: TypedBuilding, facts: BuildingFacts): Known {
  const { sub, parts = [] } = building;
  const heightM = building.heightM ?? mostOf(parts.map((part) => part.heightM));
  const floors = building.levels ?? mostOf(parts.map((part) => part.levels));
  return {
    ...facts,
    ...(sub && sub !== 'yes' && { use: sub }),
    heightM: heightM ?? (floors === undefined ? undefined : floors * FLOOR_M),
    floors: floors ?? (heightM === undefined ? undefined : Math.round(heightM / FLOOR_M)),
    at: [facts.lon, facts.lat],
  };
}

/** Whether all conditions hold; `unknown`: what one comes to whose fact is not known. */
function holds(where: Where, known: Known, areas: PlaceTypes['areas'], unknown: boolean) {
  const { use, inside } = where;
  if (use && !(known.use === undefined ? unknown : use.includes(known.use))) return false;
  if (inside && !inside.some((name) => areas?.[name] && isWithin(known.at, areas[name].outline)))
    return false;
  return measures.every((measure) => {
    const range = where[measure],
      value = known[measure];
    if (!range) return true;
    if (value === undefined) return unknown;
    return value >= (range[0] ?? -Infinity) && value <= (range[1] ?? Infinity);
  });
}
const isOpen = ({ where, required }: PlaceType) => !where && !required;

/** The types of a place that fit a building; without any, the one that has no conditions. */
export function fitting({ types, areas }: PlaceTypes, known: Known): PlaceType[] {
  const fit = types.filter(
    (type) =>
      !isOpen(type) &&
      holds(type.where ?? {}, known, areas, true) &&
      (type.required?.some((where) => holds(where, known, areas, false)) ?? true),
  );
  return fit.length ? fit : types.filter(isOpen);
}

/** The one of them that the seed picks. Each draws for itself, so a type that is added takes some
 * buildings for itself and changes no others. */
export function picked(types: readonly PlaceType[], seed: number): PlaceType | undefined {
  let best: PlaceType | undefined,
    least = Infinity;
  for (const one of types) {
    const drawn = -Math.log(stream(`type ${one.type}`)(seed)) / one.share;
    if (drawn > least || (drawn === least && best && best.type < one.type)) continue;
    [best, least] = [one, drawn];
  }
  return best;
}

const floorsOn = stream('type floors');
/** The number of floors that the seed takes from a list. */
export function floorsFrom(list: Shares, seed: number): number {
  let at = floorsOn(seed) * list.reduce((sum, [, share]) => sum + share, 0);
  for (const [floors, share] of list) if ((at -= share) < 0) return floors;
  return list.at(-1)![0];
}

/** What a building gets of the places' types; undefined where it gets none. */
export function choose(
  building: TypedBuilding,
  places: readonly PlaceTypes[],
): { chosen: PlaceType; place: PlaceTypes } | undefined {
  const { facts, sub } = building;
  if (!facts || !typedKind(sub)) return undefined;
  const place = placeAt(facts, places);
  const chosen = place && picked(fitting(place, knownOf(building, facts)), buildingSeed(building));
  return chosen && { chosen, place };
}
