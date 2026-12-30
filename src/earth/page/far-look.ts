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
  [0xa9a6a0, 0.5],
  [0xc8c4bc, 0.5],
];
const OWN_WALL = 0xbfa58d;
/** Of a laid roof, how dark it is from far off (../build/colour.ts `finishColour`). */
const LAID = 0.92;
/** Without rules, so many roofs are flat: of houses, and of large buildings. */
const FLAT = { houses: 0.1, large: 0.75 };

const tones = (colours: readonly RuleColour[] | undefined, own: Tone[]): Tone[] =>
  colours?.length
    ? colours.map(({ colour, share }) => [parseInt(colour.slice(1), 16), share] as const)
    : own;
const flatShare = (shapes: Rules['roofShapes'] | undefined, own: number) => {
  const shares = Object.values(shapes ?? {}) as number[];
  const total = shares.reduce((sum, share) => sum + share, 0);
  return total > 0 ? (shapes!.flat ?? 0) / total : own;
};

/** The roofs of two kinds together, as many as their shares; the shares add up to 1. */
function roofs(rules: Rules, flat: number): Tone[] {
  const kinds: [Tone[], number, number][] = [
    [tones(rules.roofColours, OWN_PITCHED), 1 - flat, LAID],
    [tones(rules.flatRoofColours ?? rules.roofColours, OWN_FLAT), flat, 1],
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
const WARMTH = [1.03, 0.89, 0.71] as const;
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
const shown = (list: Tone[]) => list.map(([colour, share]) => [inTheApp(colour), share] as const);

export interface FarLook {
  /** The roofs of houses, and of blocks of flats and halls. */
  houses: Tone[];
  large: Tone[];
  wall: number;
  houseM: number;
  largeM: number;
  /** A town's ground from so far that no block is told from the next. */
  ground: number;
}

/** In a town seen from above, how much of what is between its roofs is seen with them: walls, streets
 * and gardens, these two as the app's scene has them (map-style.ts). */
const BETWEEN = 0.45;
const STREETS = 0x978677;
const GARDENS = 0x84984c;

export function farLook(rules: Rules): FarLook {
  const houses = shown(roofs(rules, flatShare(rules.roofShapes, FLAT.houses)));
  const large = shown(
    roofs(rules, flatShare(rules.apartmentRoofShapes ?? rules.roofShapes, FLAT.large)),
  );
  const wall = inTheApp(mean(...tones(rules.wallColours, [[OWN_WALL, 1]])));
  return {
    ...{ houses, large, wall },
    houseM: rules.defaultHeightM,
    largeM: rules.apartmentHeightM ?? rules.defaultHeightM,
    ground: between(
      mean(
        ...houses.map(([c, s]) => [c, s * 0.75] as const),
        ...large.map(([c, s]) => [c, s * 0.25] as const),
      ),
      mean([wall, 0.2], [STREETS, 0.35], [GARDENS, 0.45]),
      BETWEEN,
    ),
  };
}
