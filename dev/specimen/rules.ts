import { buildingSeed } from '../../src/render/lighting';
import { facadeKinds, footprint, outlineFacts, type FacadeKind } from '../../src/render3d/context';
import { balconyStyleOf, type BalconyStyle } from '../../src/render3d/balconies';
import {
  ages,
  buildingVerdict,
  builtShare,
  grounds,
  styleBits,
  wallFinish,
  wallMaterials,
  wallStyle,
  type Age,
  type ApartmentStyle,
  type BuildingVerdict,
  type Ground,
  type Outline,
  type WallMaterial,
} from '../../src/render3d/facade-style';
import { greenRoofOf, roofRegion, type RoofRegion } from '../../src/render3d/roof-finish';
import { buildingPieces } from '../../src/render3d/roofs';
import type { City, ContextAreaFeature } from '../../src/schema';

// TASK-545: what the Model city's rules choose for a specimen building, from the exported rule
// functions on the building as the app holds it (src/render3d: context.ts, facade-style.ts,
// roof-finish.ts, balconies.ts). The walls are read back from `wallStyle`, the value the building
// shader gets; TASK-544's new flats, green roofs and balconies from its rule functions.

type Area = ContextAreaFeature;

export interface Facts {
  region: RoofRegion;
  outline: Outline;
  /** The facade kind (`facadeKind`): plain, ribbon, curtain, stone, church or chapel. */
  kind: FacadeKind;
  age: Age;
  ground: Ground;
  wall: { material: WallMaterial | 'none'; colour: number; mapped: boolean };
  shutters: boolean;
  industrial: boolean;
  house: boolean;
  /** Its facade is an office's (ribbon, curtain or stone; context.ts). */
  office: boolean;
  /** TASK-544: a new apartment block's look (`apartmentStyleOf`). */
  flats?: ApartmentStyle;
  /** TASK-544: a flat roof's greening (`greenRoofOf`), as the Model city reads it. */
  green?: 'extensive' | 'intensive';
  /** TASK-544: its balconies' kind (`balconyStyleOf`). */
  balcony?: BalconyStyle;
  /** TASK-546: the verdict its walls and its guessed roof share (`buildingVerdict`). */
  verdict: BuildingVerdict;
  /** TASK-546: a retail box's walls (`isBigBox`): cladding, a fascia band, one entrance. */
  bigBox: boolean;
}

const contexts = new WeakMap<City, { commercial: Area[]; built: ReturnType<typeof builtShare> }>();

/** As context.ts reads a city's buildings: the commercial land and the built share. */
function cityContext(city: City) {
  let found = contexts.get(city);
  if (found) return found;
  const features = city.context?.features ?? [];
  const areas = features.filter((f): f is Area => f.kind === 'area');
  found = {
    commercial: areas.filter(
      (f) => f.class === 'landuse' && ['commercial', 'retail'].includes(f.sub ?? ''),
    ),
    built: builtShare(
      areas.flatMap((f) => (f.class === 'building' && f.rings[0] ? [footprint(f.rings[0])] : [])),
    ),
  };
  contexts.set(city, found);
  return found;
}

export const regionOf = (city: City) => roofRegion(city.country, city.geo?.origin);

const nameOf = <T extends string>(table: Record<T, number>, value: number) =>
  (Object.keys(table) as T[]).find((key) => table[key] === value);

/** A building's facts, as the Model city's walls take them. */
export function buildingFacts(city: City, feature: Area): Facts {
  const region = regionOf(city);
  const { commercial, built } = cityContext(city);
  const { kind, outline } = outlineFacts(feature, buildingPieces(feature), commercial, built);
  const facade = Math.floor(kind);
  const office = facade >= facadeKinds.ribbon && facade <= facadeKinds.stone;
  const verdict = buildingVerdict(outline, feature, region);
  const [, code] = wallStyle(outline, feature, false, region, office, verdict);
  const field = (bit: number, size: number) => Math.floor(code / bit) % size;
  const material = nameOf(wallMaterials, field(styleBits.material, 8)) ?? 'none';
  const age = nameOf(ages, field(styleBits.age, 4))!;
  const flats = verdict.flats;
  // The shader gets the colour packed with the storey classes; the rule gives it whole.
  const { colour } = wallFinish(outline, feature, region, age, !!flats);
  const flat = !feature.roof?.shape || feature.roof.shape === 'flat';
  const green = flat ? greenRoofOf(feature, outline.areaM2, age, region, outline.seed) : undefined;
  const balcony = balconyStyleOf(
    { sub: feature.sub, heightM: outline.heightM, seed: outline.seed },
    age,
    region,
    {
      house: field(styleBits.house, 2) === 1,
      industrial: field(styleBits.industrial, 2) === 1,
      office,
      glass: material === 'glass',
    },
  );
  return {
    region,
    outline,
    kind: nameOf(facadeKinds, facade)!,
    age,
    ground: nameOf(grounds, field(styleBits.ground, 4))!,
    wall: { material, colour, mapped: field(styleBits.mappedFinish, 2) === 1 },
    shutters: field(styleBits.shutters, 2) === 1,
    industrial: field(styleBits.industrial, 2) === 1,
    house: field(styleBits.house, 2) === 1,
    office,
    ...(flats && { flats }),
    ...(green && { green }),
    ...(balcony && { balcony }),
    verdict,
    bigBox: field(styleBits.bigBox, 2) === 1,
  };
}

export const seedOf = (feature: Area) => buildingSeed(feature.rings[0]!);
