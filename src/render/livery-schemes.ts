import { aircraftTypes } from '../schema/aircraft';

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

/** Where a registration's prefix places it: the airport's country, set by the simulation. */
export const homes = ['uk', 'swiss', 'us', 'elsewhere'] as const;

/** Types a scheme flies, with its relative frequency in each of `homes`; 0 is never seen there. */
export interface LiveryFleet {
  types: string[];
  seen: [uk: number, swiss: number, us: number, elsewhere: number];
}

export interface FlownLivery extends AircraftLivery {
  fleets: LiveryFleet[];
}

export const hull = 0xf0f1f3;

export const schemes: readonly FlownLivery[] = [
  // Airliners: network and long haul
  {
    id: 'navy-belly-red-fin-band',
    body: hull,
    belly: { color: 0x24386b, top: -0.3 },
    stripes: [],
    rear: null,
    fin: 0x24386b,
    finBands: [{ color: 0xb52a35, from: 0.5, to: 0.68, lean: 0.45 }],
    engines: 0x24386b,
    wingtips: 0x24386b,
    fleets: [
      { types: ['A388', 'B77W', 'A359', 'B789'], seen: [8, 2, 4, 3] },
      { types: ['A20N', 'A21N', 'E190'], seen: [8, 3, 0, 2] },
      { types: ['E175'], seen: [4, 0, 0, 0] },
    ],
  },
  {
    id: 'white-body-red-fin',
    body: hull,
    belly: null,
    stripes: [],
    rear: null,
    fin: 0xc4262e,
    finBands: [],
    engines: hull,
    wingtips: 0xc4262e,
    fleets: [
      { types: ['B77W', 'A359', 'A333'], seen: [2, 8, 3, 2] },
      { types: ['A20N', 'A21N', 'BCS3', 'E190'], seen: [3, 9, 0, 2] },
      { types: ['SF34'], seen: [0, 3, 0, 1] },
    ],
  },
  {
    id: 'midnight-swept-rear',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0x1b2a4e, at: -0.25, lean: -0.08 },
    fin: 0x1b2a4e,
    finBands: [],
    engines: hull,
    wingtips: hull,
    fleets: [
      { types: ['A388', 'B748', 'A359', 'A333', 'B789'], seen: [3, 4, 3, 3] },
      { types: ['A20N', 'A21N', 'BCS3', 'E190', 'E175', 'CRJ9'], seen: [3, 4, 0, 3] },
    ],
  },
  {
    id: 'sky-body-white-belly-navy-line',
    body: 0x77afd0,
    belly: { color: hull, top: -0.14 },
    stripes: [{ color: 0x23437c, up: [-0.14, -0.04], along: [-0.5, 0.5] }],
    rear: null,
    fin: 0x77afd0,
    finBands: [],
    engines: 0x77afd0,
    wingtips: 0x77afd0,
    fleets: [
      { types: ['A388', 'B748', 'B77W', 'A333', 'B789'], seen: [2, 2, 3, 3] },
      { types: ['B738', 'A21N', 'E190', 'E175'], seen: [3, 3, 0, 3] },
    ],
  },
  {
    id: 'pearl-grey-burgundy-fin',
    body: 0xcfd0d1,
    belly: null,
    stripes: [],
    rear: null,
    fin: 0x641f3f,
    finBands: [],
    engines: 0xcfd0d1,
    wingtips: 0x641f3f,
    fleets: [{ types: ['A388', 'B748', 'B77W', 'A359', 'B789'], seen: [3, 3, 2, 4] }],
  },
  {
    id: 'white-navy-gold-cheatline',
    body: hull,
    belly: null,
    stripes: [
      { color: 0x25396a, up: [-0.18, 0.04], along: [-0.46, 0.4] },
      { color: 0xc39a45, up: [-0.29, -0.22], along: [-0.46, 0.4] },
    ],
    rear: null,
    fin: 0x25396a,
    finBands: [{ color: 0xc39a45, from: 0.36, to: 0.43, lean: 0.3 }],
    engines: hull,
    wingtips: 0x25396a,
    fleets: [
      { types: ['A388', 'B77W', 'A359'], seen: [3, 3, 2, 4] },
      { types: ['B738'], seen: [0, 0, 0, 2] },
    ],
  },
  {
    id: 'white-black-belly-black-fin',
    body: hull,
    belly: { color: 0x2f3236, top: -0.42 },
    stripes: [],
    rear: null,
    fin: 0x2f3236,
    finBands: [],
    engines: 0x2f3236,
    wingtips: 0x2f3236,
    fleets: [
      { types: ['B77W', 'A333', 'B789'], seen: [3, 3, 3, 2] },
      { types: ['A20N', 'A21N', 'BCS3', 'E190', 'E175', 'DH8D'], seen: [0, 0, 3, 1] },
    ],
  },
  {
    id: 'silver-body-red-fin-red-engines',
    body: 0xd3d6da,
    belly: null,
    stripes: [],
    rear: null,
    fin: 0xbf2030,
    finBands: [],
    engines: 0xbf2030,
    wingtips: 0xbf2030,
    fleets: [
      { types: ['A359', 'A333', 'B789'], seen: [5, 1, 3, 2] },
      { types: ['B738', 'A21N'], seen: [4, 1, 0, 2] },
    ],
  },
  {
    id: 'white-body-teal-fin',
    body: hull,
    belly: { color: 0xdfe5e4, top: -0.5 },
    stripes: [],
    rear: null,
    fin: 0x17807d,
    finBands: [],
    engines: 0x17807d,
    wingtips: 0x17807d,
    fleets: [
      { types: ['A333', 'A21N'], seen: [4, 2, 4, 1] },
      { types: ['A20N', 'AT76'], seen: [4, 2, 0, 1] },
    ],
  },
  {
    id: 'ice-grey-royal-blue-rear',
    body: 0xdde0e2,
    belly: null,
    stripes: [],
    rear: { color: 0x2b4a94, at: -0.33, lean: -0.06 },
    fin: 0x2b4a94,
    finBands: [],
    engines: 0xdde0e2,
    wingtips: 0x2b4a94,
    fleets: [
      { types: ['A333', 'A359'], seen: [2, 2, 2, 3] },
      { types: ['A20N', 'A21N', 'E190', 'CRJ9', 'AT76', 'DH8D', 'SF34'], seen: [2, 3, 0, 3] },
    ],
  },
  {
    id: 'scarlet-fin-navy-root-navy-belly',
    body: hull,
    belly: { color: 0x233a66, top: -0.55 },
    stripes: [],
    rear: null,
    fin: 0xb8293a,
    finBands: [{ color: 0x233a66, from: -1, to: 0.3, lean: -0.35 }],
    engines: 0x233a66,
    wingtips: 0xb8293a,
    fleets: [
      { types: ['A359', 'A333'], seen: [3, 2, 7, 2] },
      {
        types: ['A20N', 'A21N', 'B738', 'BCS3', 'E175', 'CRJ9', 'AT76', 'SF34'],
        seen: [0, 0, 7, 1],
      },
    ],
  },
  {
    id: 'blue-fin-grey-belly-blue-line',
    body: hull,
    belly: { color: 0xc3c9d0, top: -0.3 },
    stripes: [{ color: 0x2a5ca8, up: [-0.3, -0.2], along: [-0.48, 0.47] }],
    rear: null,
    fin: 0x2a5ca8,
    finBands: [{ color: 0x5b93cf, from: 0.9, to: 2, lean: 0.3 }],
    engines: 0x2a5ca8,
    wingtips: 0x2a5ca8,
    fleets: [
      { types: ['B77W', 'B789'], seen: [3, 3, 6, 2] },
      { types: ['A20N', 'A21N', 'B738', 'E175', 'CRJ9', 'DH8D'], seen: [0, 0, 6, 1] },
    ],
  },
  {
    id: 'silver-three-line-cheatline',
    body: 0xbcc2c8,
    belly: null,
    stripes: [
      { color: 0xb72c3a, up: [-0.06, 0.06], along: [-0.48, 0.42] },
      { color: hull, up: [-0.18, -0.06], along: [-0.48, 0.42] },
      { color: 0x2b4680, up: [-0.3, -0.18], along: [-0.48, 0.42] },
    ],
    rear: null,
    fin: 0xbcc2c8,
    finBands: [],
    engines: 0xbcc2c8,
    wingtips: 0xbcc2c8,
    fleets: [
      { types: ['B77W', 'B789'], seen: [4, 2, 5, 2] },
      {
        types: ['A20N', 'A21N', 'B738', 'E190', 'E175', 'CRJ9', 'AT76', 'SF34'],
        seen: [0, 0, 5, 1],
      },
    ],
  },
  // Airliners: low cost
  {
    id: 'orange-swept-rear',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0xe06a1b, at: -0.27, lean: -0.12 },
    fin: 0xe06a1b,
    finBands: [],
    engines: hull,
    wingtips: 0xe06a1b,
    fleets: [{ types: ['A20N', 'A21N'], seen: [7, 5, 0, 3] }],
  },
  {
    id: 'navy-belly-yellow-line',
    body: hull,
    belly: { color: 0x223c78, top: -0.34 },
    stripes: [{ color: 0xdfb52c, up: [-0.34, -0.26], along: [-0.5, 0.5] }],
    rear: null,
    fin: 0x223c78,
    finBands: [],
    engines: hull,
    wingtips: 0x223c78,
    fleets: [{ types: ['B738'], seen: [8, 3, 0, 5] }],
  },
  {
    id: 'magenta-rear-purple-fin',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0xc42d7d, at: -0.2, lean: -0.07 },
    fin: 0x50287a,
    finBands: [],
    engines: 0xc42d7d,
    wingtips: 0xc42d7d,
    fleets: [
      { types: ['A20N', 'A21N'], seen: [3, 1, 0, 3] },
      { types: ['AT76', 'SF34'], seen: [0, 0, 3, 0] },
    ],
  },
  {
    id: 'royal-blue-rear-sky-fin-tip',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0x2450a0, at: -0.06, lean: -0.07 },
    fin: 0x2450a0,
    finBands: [{ color: 0x6aa5dc, from: 0.9, to: 2, lean: 0.35 }],
    engines: 0x2450a0,
    wingtips: 0x2450a0,
    fleets: [
      { types: ['A20N', 'A21N', 'BCS3', 'E190'], seen: [0, 0, 9, 1] },
      { types: ['A21N'], seen: [2, 0, 0, 0] },
    ],
  },
  {
    id: 'cobalt-body-red-belly-warm-fin',
    body: 0x3a58a8,
    belly: { color: 0xc23a37, top: -0.55 },
    stripes: [],
    rear: null,
    fin: 0x3a58a8,
    finBands: [
      { color: 0xc23a37, from: 0.45, to: 0.85, lean: 0.45 },
      { color: 0xe3ad35, from: 0.85, to: 2, lean: 0.45 },
    ],
    engines: 0x3a58a8,
    wingtips: 0xc23a37,
    fleets: [{ types: ['B738'], seen: [0, 0, 5, 0] }],
  },
  // Airliners: regional
  {
    id: 'white-lime-rear-lime-engines',
    body: hull,
    belly: null,
    stripes: [],
    rear: { color: 0xa8bf2e, at: -0.34, lean: -0.05 },
    fin: 0xa8bf2e,
    finBands: [],
    engines: 0xa8bf2e,
    wingtips: hull,
    fleets: [{ types: ['BCS3', 'DH8D'], seen: [3, 3, 0, 4] }],
  },
  {
    id: 'white-slate-fin-red-blue-bands',
    body: hull,
    belly: null,
    stripes: [],
    rear: null,
    fin: 0x39434f,
    finBands: [
      { color: 0xa8323b, from: 0.3, to: 0.42, lean: 0 },
      { color: 0x5c82b3, from: 0.58, to: 0.7, lean: 0 },
    ],
    engines: hull,
    wingtips: 0x39434f,
    fleets: [{ types: ['AT76', 'SF34'], seen: [6, 0, 0, 2] }],
  },
  {
    id: 'white-blue-cheatline-blue-fin',
    body: hull,
    belly: { color: 0xd5d9dd, top: -0.5 },
    stripes: [
      { color: 0x3474ad, up: [-0.1, 0.04], along: [-0.47, 0.38] },
      { color: 0x86b4d6, up: [-0.2, -0.14], along: [-0.47, 0.38] },
    ],
    rear: null,
    fin: 0x3474ad,
    finBands: [],
    engines: hull,
    wingtips: 0x3474ad,
    fleets: [{ types: ['E175', 'CRJ9', 'AT76', 'DH8D', 'SF34'], seen: [4, 5, 3, 4] }],
  },
  // Business jets
  {
    id: 'jet-white-navy-gold-pinstripes',
    body: hull,
    belly: null,
    stripes: [
      { color: 0x2a3d66, up: [-0.22, -0.12], along: [-0.48, 0.44] },
      { color: 0xb8954a, up: [-0.3, -0.26], along: [-0.48, 0.44] },
    ],
    rear: null,
    fin: hull,
    finBands: [
      { color: 0x2a3d66, from: 0.3, to: 0.42, lean: 0.4 },
      { color: 0xb8954a, from: 0.48, to: 0.53, lean: 0.4 },
    ],
    engines: hull,
    wingtips: hull,
    fleets: [{ types: ['C25C', 'PC24', 'GLF6'], seen: [3, 3, 3, 3] }],
  },
  {
    id: 'jet-white-graphite-belly',
    body: hull,
    belly: { color: 0x474e57, top: -0.3 },
    stripes: [{ color: 0x9aa2ab, up: [-0.3, -0.24], along: [-0.5, 0.5] }],
    rear: null,
    fin: hull,
    finBands: [{ color: 0x474e57, from: -1, to: 0.3, lean: 0.5 }],
    engines: 0x474e57,
    wingtips: 0x474e57,
    fleets: [{ types: ['C25C', 'PC24', 'GLF6'], seen: [3, 3, 3, 3] }],
  },
  {
    id: 'jet-white-red-sweep',
    body: hull,
    belly: null,
    stripes: [
      { color: 0xb52b33, up: [-0.4, -0.26], along: [-0.5, 0.36] },
      { color: 0x7d858e, up: [-0.48, -0.44], along: [-0.5, 0.36] },
    ],
    rear: { color: 0xb52b33, at: -0.36, lean: -0.08 },
    fin: 0xb52b33,
    finBands: [],
    engines: hull,
    wingtips: 0xb52b33,
    fleets: [{ types: ['C25C', 'PC24'], seen: [2, 4, 2, 2] }],
  },
  {
    id: 'jet-silver-burgundy-line',
    body: 0xc9cdd1,
    belly: null,
    stripes: [{ color: 0x6e2a3b, up: [-0.2, -0.08], along: [-0.48, 0.46] }],
    rear: null,
    fin: 0xc9cdd1,
    finBands: [{ color: 0x6e2a3b, from: 0.35, to: 0.6, lean: 0.4 }],
    engines: 0xc9cdd1,
    wingtips: 0xc9cdd1,
    fleets: [{ types: ['C25C', 'PC24', 'GLF6'], seen: [2, 2, 3, 2] }],
  },
  {
    id: 'jet-midnight-body-silver-line',
    body: 0x2e3c55,
    belly: null,
    stripes: [{ color: 0xb9bfc6, up: [-0.2, -0.13], along: [-0.48, 0.46] }],
    rear: null,
    fin: 0x2e3c55,
    finBands: [],
    engines: 0x2e3c55,
    wingtips: 0x2e3c55,
    fleets: [
      { types: ['GLF6'], seen: [3, 2, 2, 2] },
      { types: ['C25C', 'PC24'], seen: [1, 1, 1, 1] },
    ],
  },
  // Helicopters
  {
    id: 'heli-red-white-line',
    body: 0xc02a2d,
    belly: null,
    stripes: [{ color: hull, up: [-0.2, 0.0], along: [-0.5, 0.42] }],
    rear: null,
    fin: 0xc02a2d,
    finBands: [],
    engines: 0xc02a2d,
    wingtips: 0xc02a2d,
    fleets: [{ types: ['EC45', 'A139'], seen: [2, 7, 2, 3] }],
  },
  {
    id: 'heli-yellow-red-line',
    body: 0xe5b82b,
    belly: null,
    stripes: [{ color: 0xbb2f2f, up: [-0.25, -0.08], along: [-0.5, 0.42] }],
    rear: null,
    fin: 0xe5b82b,
    finBands: [],
    engines: 0xe5b82b,
    wingtips: 0xe5b82b,
    fleets: [{ types: ['EC45', 'A139'], seen: [5, 1, 1, 4] }],
  },
  {
    id: 'heli-red-crown-yellow-belly',
    body: 0xbd2b2b,
    belly: { color: 0xe5b82b, top: -0.1 },
    stripes: [{ color: hull, up: [-0.1, -0.02], along: [-0.5, 0.5] }],
    rear: null,
    fin: 0xbd2b2b,
    finBands: [{ color: 0xe5b82b, from: 0.65, to: 2, lean: 0.0 }],
    engines: 0xbd2b2b,
    wingtips: 0xbd2b2b,
    fleets: [{ types: ['EC45', 'A139'], seen: [4, 1, 1, 2] }],
  },
  {
    id: 'heli-white-blue-belly',
    body: hull,
    belly: { color: 0x2f5590, top: -0.25 },
    stripes: [{ color: 0x9fb9d6, up: [-0.25, -0.17], along: [-0.5, 0.5] }],
    rear: null,
    fin: 0x2f5590,
    finBands: [],
    engines: hull,
    wingtips: hull,
    fleets: [{ types: ['EC45', 'A139'], seen: [3, 2, 4, 3] }],
  },
  {
    id: 'heli-graphite-silver-line',
    body: 0x4a525b,
    belly: null,
    stripes: [{ color: 0xc3c8cd, up: [-0.18, -0.1], along: [-0.5, 0.42] }],
    rear: null,
    fin: 0x4a525b,
    finBands: [],
    engines: 0x4a525b,
    wingtips: 0x4a525b,
    fleets: [{ types: ['EC45', 'A139'], seen: [2, 2, 3, 2] }],
  },
];

/** An unprefixed registration is four letters and may itself begin with G, H or N. */
function homeIndex(registration: string): number {
  if (registration.startsWith('G-')) return 0;
  if (registration.startsWith('HB-')) return 1;
  return /^N\d/.test(registration) ? 2 : 3;
}

interface Pool {
  liveries: { livery: AircraftLivery; upTo: number }[];
  total: number;
}

/** Per type, the schemes to draw from in each of `homes`, with cumulative weights. */
const pools = new Map<string, Pool[]>(
  aircraftTypes.map(({ id }) => [
    id,
    homes.map((_, home) => {
      const pool: Pool = { liveries: [], total: 0 };
      for (const livery of schemes)
        for (const { types, seen } of livery.fleets)
          if (seen[home]! > 0 && types.includes(id)) {
            pool.total += seen[home]!;
            pool.liveries.push({ livery, upTo: pool.total });
          }
      return pool;
    }),
  ]),
);

/** The scheme an aircraft flies, fixed by its registration and type. */
export function aircraftLivery(registration: string, typeId: string): AircraftLivery {
  const { liveries, total } = pools.get(typeId)![homeIndex(registration)]!;
  let hash = 2166136261;
  for (let i = 0; i < registration.length; i++)
    hash = Math.imul(hash ^ registration.charCodeAt(i), 16777619);
  // FNV-1a mixes the last characters poorly, so finish with murmur3's avalanche.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  const at = (((hash ^ (hash >>> 16)) >>> 0) / 4294967296) * total;
  return liveries.find(({ upTo }) => at < upTo)!.livery;
}
