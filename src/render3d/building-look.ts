import { stream } from '../geo/seed';
import type { RuleColour, RuleRoof, Rules } from '../earth/contract';

/** What a visitor's or a region's rules say of the buildings the map says nothing of
 * (src/earth/rules): the part of `Rules` that the generators of roofs and walls read. Absent, they
 * keep their own look. Heights are filled in before (src/earth/rules/apply.ts). */
export type BuildingLook = Pick<
  Rules,
  | 'roofShapes'
  | 'apartmentRoofShapes'
  | 'roofPitchDeg'
  | 'roofColours'
  | 'flatRoofColours'
  | 'wallColours'
> & {
  /** The look of a building type (src/earth/types): its shapes are meant for every building of it, so
   * the generator's own limits of height and size for a guessed roof do not hold, and a block round a
   * courtyard takes the shape too. */
  typed?: boolean;
};

/** The order in which the shares lie on 0 to 1. It never changes: so a share that moves redraws
 * only the buildings between its old and its new bounds. */
export const roofOrder = [
  ...(['flat', 'skillion', 'gabled', 'half-hipped'] as const),
  ...(['hipped', 'pyramidal', 'gambrel', 'mansard'] as const),
] satisfies RuleRoof[];

/** The rules' own stream of a building's seed. */
const roll = stream('rules');

/** The look of `rules`, or undefined where they leave all to the generators. */
export function lookOf(rules: Rules): BuildingLook | undefined {
  const { roofShapes, apartmentRoofShapes, roofPitchDeg } = rules;
  const { roofColours, flatRoofColours, wallColours } = rules;
  return hasShapes(rules, false) ||
    hasShapes(rules, true) ||
    roofPitchDeg > 0 ||
    roofColours.length ||
    flatRoofColours?.length ||
    wallColours.length
    ? {
        ...{ roofShapes, roofPitchDeg, roofColours, wallColours },
        ...(apartmentRoofShapes && { apartmentRoofShapes }),
        ...(flatRoofColours && { flatRoofColours }),
      }
    : undefined;
}

/** The shares of the roof shapes for a block (building-height.ts `isBlock`) or a house. */
const sharesOf = (look: Pick<Rules, 'roofShapes' | 'apartmentRoofShapes'>, block: boolean) =>
  (block ? look.apartmentRoofShapes : undefined) ?? look.roofShapes;
export const hasShapes = (
  look: Pick<Rules, 'roofShapes' | 'apartmentRoofShapes'> | undefined,
  block: boolean,
) => !!look && roofOrder.some((shape) => (sharesOf(look, block)[shape] ?? 0) > 0);

/** Kinds the rules leave to the generators: halls, works, civic buildings, churches, shops and
 * offices, and what is no house. Homes, blocks of flats and untagged buildings follow the rules. */
const own = new Set([
  ...['roof', 'industrial', 'warehouse', 'manufacture', 'factory', 'hangar', 'storage', 'silo'],
  ...['storage_tank', 'retail', 'commercial', 'office', 'supermarket', 'shop', 'mall', 'hotel'],
  ...['church', 'cathedral', 'chapel', 'basilica', 'mosque', 'temple', 'synagogue', 'shrine'],
  ...['hospital', 'school', 'university', 'college', 'public', 'civic', 'government'],
  ...['parking', 'train_station', 'transportation', 'stadium', 'sports_hall', 'elevator'],
  ...['service', 'transformer_tower', 'container', 'greenhouse', 'bridge', 'kiosk', 'canopy'],
]);
export const ruledKind = (sub: string | undefined) =>
  !own.has(sub ?? '') && !sub?.startsWith('structure_');

function pick<T>(entries: readonly (readonly [T, number])[], u: number): T | undefined {
  let at = u * entries.reduce((sum, [, share]) => sum + share, 0);
  for (const [value, share] of entries) if ((at -= share) < 0) return value;
  return entries.at(-1)?.[0];
}

/** The roof shape that the building with `seed` takes from the shares. */
export const ruledShape = (look: BuildingLook, seed: number, block: boolean) =>
  pick(
    roofOrder.flatMap((shape) => {
      const share = sharesOf(look, block)[shape] ?? 0;
      return share > 0 ? [[shape, share] as const] : [];
    }),
    roll(seed, 1),
  );

const colourOf = (list: readonly RuleColour[] | undefined, u: number) => {
  const colour = pick(
    (list ?? []).filter(({ share }) => share > 0).map(({ colour, share }) => [colour, share]),
    u,
  );
  return colour === undefined ? undefined : parseInt(colour.slice(1), 16);
};
/** The wall and roof colours it takes, `0xrrggbb`; undefined where the rules name none. */
export const ruledWall = (look: BuildingLook | undefined, seed: number) =>
  colourOf(look?.wallColours, roll(seed, 2));
export const ruledRoof = (look: BuildingLook | undefined, flat: boolean, seed: number) =>
  colourOf(flat ? (look?.flatRoofColours ?? look?.roofColours) : look?.roofColours, roll(seed, 3));

/** What the facades (facade-style.ts `facadeLayout`) need for one storey with windows and for two, m. */
export const storeysM = (storeys: number) => storeys * 2.8 + 0.3;
/** The height of one building where the rules say `heightM`, a mean: under two storeys it is one for
 * some buildings and two for the others, as many as keep the mean, since a height between is a storey
 * with a blank wall over it; and never less than one. */
export function ruledHeightM(heightM: number, seed: number) {
  const [one, two] = [storeysM(1), storeysM(2)];
  if (heightM >= two) return heightM;
  return roll(seed, 4) < (heightM - one) / (two - one) ? two : one;
}

/** How far a pitched roof rises over its depth at the rules' pitch; undefined at none. The ridge
 * lies in the middle, so it is half the slope. */
export const ruledSlope = (look: BuildingLook | undefined) =>
  look && look.roofPitchDeg > 0 ? Math.tan((look.roofPitchDeg * Math.PI) / 180) / 2 : undefined;
