/** What a town looks like from afar under a set of rules: the colours of its roofs with their
 * shares, of its walls, and of the ground it stands on. sRGB, `0xrrggbb`. Pure numbers. */
import { between, dimmed, hexOf, linear, mean } from '../build/mix';
import type { RuleColour, Rules } from '../contract';

export type Tone = readonly [colour: number, share: number];

/** Roofs and walls where the rules leave them to the generators: about what those draw. */
const OWN_PITCHED: Tone[] = [
  [0x94503a, 0.35],
  [0xa9603f, 0.25],
  [0x6e4536, 0.2],
  [0x4b4e55, 0.2],
];
const OWN_FLAT: Tone[] = [
  [0xb8b4ac, 0.51],
  [0x646567, 0.27],
  [0xc7c6c0, 0.15],
  [0x6f7e5e, 0.07],
];
const OWN_WALL = 0xbfa58d;
/** Of a laid roof, how dark it is from far off (../build/colour.ts `finishColour`). */
const LAID = 0.8;
/** And a flat one, with what stands on it and its walls' shadow. */
const LEVEL = 0.6;
/** A town's roofs by the ground under them: houses, blocks of flats (from some 250 m²), and halls (from
 * some 1000 m²). */
export const SIZES = ['houses', 'large', 'halls'] as const;
/** Of the roofs that the rules have pitched, how many the app draws flat all the same: those of low
 * extensions, of halls, schools and shops, and of buildings in rings or of odd shapes. By area, as
 * counted in seven tiles each of Freiburg, Tokyo, Seville and Ithaca. */
const FLAT_ANYWAY = { houses: 0.5, large: 0.4, halls: 0.95 };
/** Of the flat roofs, how many have the generator's own colours, not those of the rules: halls, schools
 * and shops. */
const OWN_FLATS = { houses: 0, large: 0.15, halls: 0.35 };

const tones = (colours: readonly RuleColour[] | undefined, own: Tone[]): Tone[] =>
  colours?.length
    ? colours.map(({ colour, share }) => [parseInt(colour.slice(1), 16), share] as const)
    : own;
const flatShare = (shapes: Rules['roofShapes'] = {}) =>
  (shapes.flat ?? 0) / (Object.values(shapes).reduce((sum, share) => sum + share, 0) || 1);

/** The roofs of a size, pitched and flat ones as many as there are; the shares add up to 1. */
function roofs(rules: Rules, size: (typeof SIZES)[number]): Tone[] {
  const shapes =
    size === 'houses' ? rules.roofShapes : (rules.apartmentRoofShapes ?? rules.roofShapes);
  const flat = 1 - (1 - flatShare(shapes)) * (1 - FLAT_ANYWAY[size]);
  const kinds: [Tone[], number, number][] = [
    [tones(rules.roofColours, OWN_PITCHED), 1 - flat, LAID],
    [
      tones(rules.flatRoofColours ?? rules.roofColours, OWN_FLAT),
      flat * (1 - OWN_FLATS[size]),
      LEVEL,
    ],
    [OWN_FLAT, flat * OWN_FLATS[size], LEVEL],
  ];
  return kinds.flatMap(([list, part, dark]) => {
    const total = list.reduce((sum, [, share]) => sum + share, 0) || 1;
    return part > 0
      ? list.map(([colour, share]) => [dimmed(colour, dark), (share / total) * part] as const)
      : [];
  });
}

/** A colour of the rules as the app's scene shows it: its daylight is warm, and its film takes some of
 * the strength out of a colour. */
const WARMTH = [1.16, 1.0, 0.78] as const;
const STRENGTH = 0.85;
export function inTheApp(colour: number): number {
  const [r, g, b] = [colour >> 16, (colour >> 8) & 255, colour & 255].map((c) => linear[c]!) as [
    number,
    number,
    number,
  ];
  const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const lit = (c: number, warmth: number) => (grey + (c - grey) * STRENGTH) * warmth;
  return hexOf(lit(r, WARMTH[0]), lit(g, WARMTH[1]), lit(b, WARMTH[2]));
}
/** A colour of its ground from the height of a flight: a little darker, with what stands on it. */
export const onTheGround = (colour: number) => dimmed(inTheApp(colour), 0.76);
const shown = (list: Tone[]) => list.map(([colour, share]) => [inTheApp(colour), share] as const);

export interface FarLook {
  /** The roofs of each size. */
  roofs: Record<(typeof SIZES)[number], Tone[]>;
  wall: number;
  houseM: number;
  largeM: number;
  /** Of its blocks where they are flat (map-style.ts): their roofs, with a part of the streets and gardens
   * that are closed in them. */
  blocks: number;
  /** A town's ground from so far that no block is told from the next. */
  ground: number;
}

/** In a town seen from above, how much of what is between its roofs is seen with them: walls, streets
 * and gardens, these two as the app's scene has them (map-style.ts). */
const BETWEEN = 0.45;
const BETWEEN_IN_BLOCKS = 0.2;
const STREETS = 0x857a6a;
const GARDENS = 0x616f3c;

export function farLook(rules: Rules): FarLook {
  const of = (size: (typeof SIZES)[number]) => shown(roofs(rules, size));
  const all = { houses: of('houses'), large: of('large'), halls: of('halls') };
  const wall = inTheApp(mean(...tones(rules.wallColours, [[OWN_WALL, 1]])));
  const part = (size: (typeof SIZES)[number], of: number) =>
    all[size].map(([colour, share]) => [colour, share * of] as const);
  const both = mean(...part('houses', 0.5), ...part('large', 0.25), ...part('halls', 0.25));
  const rest = mean([wall, 0.2], [STREETS, 0.35], [GARDENS, 0.45]);
  return {
    ...{ roofs: all, wall },
    houseM: rules.defaultHeightM,
    largeM: rules.apartmentHeightM ?? rules.defaultHeightM,
    blocks: between(both, rest, BETWEEN_IN_BLOCKS),
    ground: between(both, rest, BETWEEN),
  };
}
