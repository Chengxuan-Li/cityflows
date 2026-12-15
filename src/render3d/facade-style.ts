import type { City } from '../schema';

// TASK-543: what the Model city's walls are. A building's wall finish and colour, its age and its
// street storey come from the map where it says and otherwise from rules on its type, size and
// land, by the building's seed, as roof-finish.ts picks roofs. They reach the Model city's
// building shader (style-looks.ts) in the walls' `uv`, which no style's material otherwise reads:
// `uv.x` the colour packed as sRGB 0xRRGGBB (exact in a float), `uv.y` the bits below. A surface
// without a style carries zero, so the shader keeps its own code there.

type Area = Extract<NonNullable<City['context']>['features'][number], { kind: 'area' }>;

/** The bits of `uv.y`. `valid` is set on every styled surface. */
export const styleBits = {
  valid: 1,
  /** The wall stands on a lower part, not the street: no street storey. */
  elevated: 1024,
  /** The storeys come from mapped `building:levels`, not a guess. */
  mappedLevels: 2048,
} as const;

/** A wall's `uv` in the Model city: its colour and its bits. */
export function wallStyle(piece: Pick<Area, 'levels'>, elevated: boolean): [number, number] {
  let code = styleBits.valid;
  if (elevated) code += styleBits.elevated;
  if (piece.levels !== undefined) code += styleBits.mappedLevels;
  return [0, code];
}
