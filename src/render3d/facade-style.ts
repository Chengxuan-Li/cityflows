import type { Vec2 } from '../geo/vec2';
import type { City } from '../schema';

// TASK-543: what the Model city's walls are. A building's wall finish and colour, its age and its
// street storey come from the map where it says and otherwise from rules on its type, size and
// land, by the building's seed, as roof-finish.ts picks roofs. They reach the Model city's
// building shader (style-looks.ts) in the walls' `uv`, which no style's material otherwise reads:
// `uv.x` the colour packed as sRGB 0xRRGGBB (exact in a float), `uv.y` the bits below. A surface
// without a style carries zero, so the shader keeps its own code there.
//
// The city data carries a building's `building` value, levels, height, colour, material and roof,
// and the land use it stands on; not its `shop`, `amenity`, `start_date` or architecture. The street
// storey and the age are guessed from what there is.

type Area = Extract<NonNullable<City['context']>['features'][number], { kind: 'area' }>;

/** The bits of `uv.y`. `valid` is set on every styled surface; `ground` holds a `Ground` from bit
 * 6. */
export const styleBits = {
  valid: 1,
  ground: 64,
  /** The wall stands on a lower part, not the street: no street storey. */
  elevated: 1024,
  /** The storeys come from mapped `building:levels`, not a guess. */
  mappedLevels: 2048,
  /** A house: one front door, no shop. */
  house: 4096,
} as const;

/** The street storey: none (as the storeys above), shopfronts under a fascia, or a darker stone
 * base with the doors. */
export const grounds = { none: 0, shop: 1, base: 2 } as const;
export type Ground = keyof typeof grounds;

/** What the rules read about a building outline. */
export interface Outline {
  sub: string | undefined;
  heightM: number;
  areaM2: number;
  /** It stands on commercial or retail land. */
  commercialLand: boolean;
  /** The share of the ground within some 50 m that is built on (`builtShare`). */
  built: number;
  seed: number;
}

/** A hash of `seed` in [0, 1): the same building, the same walls. */
export const facadeHash = (seed: number, salt: number) => {
  const x = Math.sin(seed * 0.0131 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

const shopKinds = new Set(['retail', 'commercial', 'kiosk', 'supermarket', 'shop', 'mall']);
const mixedKinds = new Set(['yes', 'apartments', 'residential', 'hotel']);
const houseKinds = new Set([
  'house',
  'detached',
  'semidetached_house',
  'terrace',
  'dwelling_house',
  'bungalow',
  'farm',
]);
const bareKinds = new Set([
  'roof',
  'garage',
  'garages',
  'shed',
  'carport',
  'industrial',
  'warehouse',
  'manufacture',
  'factory',
  'hangar',
  'parking',
  'silo',
  'storage_tank',
  'container',
  'service',
  'transformer_tower',
  'bridge',
]);

/** The street storey: shops in retail and commercial buildings, and in most mixed blocks on
 * commercial land and over half of those in a dense centre; a stone base with doors on the
 * rest that people live or work in. */
export function groundOf(outline: Outline): Ground {
  const sub = outline.sub ?? 'yes';
  if (bareKinds.has(sub)) return 'none';
  if (shopKinds.has(sub)) return 'shop';
  if (mixedKinds.has(sub) && outline.heightM >= 8) {
    const u = facadeHash(outline.seed, 1);
    if (outline.commercialLand ? u < 0.85 : outline.built >= 0.4 && u < 0.55) return 'shop';
  }
  return 'base';
}

/** A wall's `uv` in the Model city: its colour and its bits. */
export function wallStyle(
  outline: Outline,
  piece: Pick<Area, 'levels'>,
  elevated: boolean,
): [number, number] {
  let code = styleBits.valid;
  if (elevated) code += styleBits.elevated;
  else code += styleBits.ground * grounds[groundOf(outline)];
  if (piece.levels !== undefined) code += styleBits.mappedLevels;
  if (houseKinds.has(outline.sub ?? '')) code += styleBits.house;
  return [0, code];
}

/** The share of the ground built on round a point, from the building outlines' areas summed in
 * 32 m cells and read over the 3 by 3 cells about it. */
export function builtShare(outlines: readonly { centre: Vec2; areaM2: number }[]) {
  const cell = 32;
  const cells = new Map<number, number>();
  const key = (i: number, j: number) => i * 1_000_003 + j;
  for (const { centre, areaM2 } of outlines) {
    const k = key(Math.floor(centre.x / cell), Math.floor(centre.y / cell));
    cells.set(k, (cells.get(k) ?? 0) + areaM2);
  }
  return (p: Vec2) => {
    const i = Math.floor(p.x / cell),
      j = Math.floor(p.y / cell);
    let sum = 0;
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) sum += cells.get(key(i + di, j + dj)) ?? 0;
    return Math.min(1, sum / (9 * cell * cell));
  };
}
