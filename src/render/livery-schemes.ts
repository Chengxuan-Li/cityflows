// Airliner colour schemes: real airlines' colours, as plain data, without names, logos or tail
// emblems, including simplified ones. A scheme's id describes its look, never whose it is.
//
// Fuselage places are fractions: `along` runs from -0.5 (tail end) to 0.5 (nose) of the length,
// `up` from -1 (keel) to 1 (crown) of the mid-cabin section, so that lines run straight along the
// cabin. Fin places run from 0 (root) to 1 (tip). Colours are 0xrrggbb.

/** A band along the fuselage, drawn in order over the body and belly. */
export interface LiveryStripe {
  color: number;
  up: [low: number, high: number];
  along: [aft: number, fore: number];
}

/** Colour aft of a line across the fuselage: painted where along < at + lean * up. */
export interface LiveryRear {
  color: number;
  at: number;
  lean: number;
}

/** A band across the fin where `from < height + lean * chord < to`; chord runs from 0 at the fin
 * root's leading edge aft, in fin heights. Lean 0 is level, 1 rises forward at 45 degrees. */
export interface FinBand {
  color: number;
  from: number;
  to: number;
  lean: number;
}

export interface AircraftLivery {
  id: string;
  body: number;
  /** The underside up to `top` (an `up` fraction), or null for the body's colour. */
  belly: { color: number; top: number } | null;
  /** At most three. */
  stripes: LiveryStripe[];
  rear: LiveryRear | null;
  fin: number;
  /** At most three, drawn in order over `fin`. */
  finBands: FinBand[];
  engines: number;
  wingtips: number;
}

export const hull = 0xf0f1f3;

export const schemes: readonly AircraftLivery[] = [
  {
    id: 'navy-fin-grey-belly',
    body: hull,
    belly: { color: 0xc9ced4, top: -0.45 },
    stripes: [{ color: 0x1f3f78, up: [-0.12, -0.04], along: [-0.44, 0.39] }],
    rear: null,
    fin: 0x1f3f78,
    finBands: [{ color: 0xb3202a, from: 0.55, to: 0.75, lean: 0.4 }],
    engines: 0x1f3f78,
    wingtips: 0x1f3f78,
  },
  {
    id: 'red-swept-rear',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0xb3202a, at: -0.27, lean: -0.08 },
    fin: 0xb3202a,
    finBands: [],
    engines: 0xb3202a,
    wingtips: hull,
  },
];

/** The scheme an aircraft flies, fixed by its registration and type. */
export function aircraftLivery(registration: string, _typeId: string): AircraftLivery {
  let hash = 2166136261;
  for (let i = 0; i < registration.length; i++)
    hash = Math.imul(hash ^ registration.charCodeAt(i), 16777619);
  return schemes[(hash >>> 0) % schemes.length]!;
}
