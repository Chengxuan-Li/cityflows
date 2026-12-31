import type { RailGraph } from '../network/rail';
import type { TrainRoute } from '../network/trains';
import type { DrivingSide } from '../schema/city';
import type { RailKind } from '../schema/rail';

/** TASK-332: the train models, one per kind of rolling stock, each chosen per route by
 * `trainVariantFor`. All are drawn by one builder (`train-kit.ts`) from the records below. */
export type TrainVariantId =
  | 'tram'
  | 'dlr'
  | 'tube'
  | 'nyc'
  | 'elizabeth'
  | 'sbahn'
  | 'intercity'
  | 'ice'
  | 'doubledeck'
  | 'stadtbahn'
  | 'nightjet'
  | 'flixtrain'
  | 'hlb'
  | 'vias';

/** Positions along a car are `[anchor, offsetM]`: x = anchor × drawn length / 2 + offset, so a
 * part keeps its distance from the end it belongs to (-1 the car's rear end, 0 its middle, 1 its
 * front end) at any drawn length. The car's front is its cab end, if it has one. */
export type CarPosition = readonly [anchor: -1 | 0 | 1, offsetM: number];

/** Colours (sRGB hex) the body shader paints by height and by part. Heights in metres above the
 * rail top. */
export interface Livery {
  body: number;
  /** The band from `skirtTopM` to `bandTopM`. */
  band: number;
  bandTopM: number;
  /** Below `skirtTopM`. */
  skirt: number;
  skirtTopM: number;
  door: number;
  /** Upward-facing surfaces above the cant rail. */
  roof: number;
  /** A cab's front below its windscreen. */
  front: number;
  /** Painted behind and between the side windows, from sill to head; null keeps the body's. */
  windowBand: number | null;
  /** The gangway opening (or end door) in a coupled end wall. */
  gangway: number;
}

/** One kind of car of a variant: a cab car, a middle car, a locomotive. All car types of a
 * variant share its profile, bogie and pantograph designs (one body geometry per variant
 * keeps the near level at two draw calls); they differ in length, cabs, running gear, doors,
 * windows and livery. */
export interface CarType {
  /** Drawn body length, centred in the sim's car pose. Omitted, the pose's own length. At the
   * extract edge the body is limited to the visible pose length. Full poses are 21.8 m (S-Bahn),
   * 24.3 m (main line) and 8.3 m (tram) with 0.7 m between them. */
  lengthM?: number;
  /** Move a short car toward its coupled end, leaving this much to the pose joint. */
  coupledGapM?: number;
  /** A panelled gangway door on any plain end without bellows. */
  closedGangway?: boolean;
  /** Driver's cabs: at the car's front, at both ends, or none. The formation turns a unit's last
   * car round, so its front cab faces the unit's rear. A cab is drawn as the variant's nose. */
  cabs: 'none' | 'front' | 'both';
  /** Bogie centres; at most 3 per car with the joint bogie `TrainVariant.jacobs` adds. */
  bogies: readonly CarPosition[];
  /** Raised pantographs, at most 2. */
  pantographs: readonly CarPosition[];
  /** Roof equipment housings (`TrainVariant.roofBox`), at most 2. */
  roofBoxes: readonly CarPosition[];
  /** Doors on each side, centre and width in metres, at most 6; double-leaf when wider than
   * 1.2 m. */
  doors: readonly (readonly [anchor: -1 | 0 | 1, offsetM: number, widthM: number])[];
  /** Passenger windows along the sides (false for a locomotive). */
  windows: boolean;
  livery: Livery;
}

/** The variant's cross-section, extruded along every car. Metres above the rail top and across
 * the car. */
export interface Profile {
  /** Underside of the body's skirt. */
  bottomM: number;
  /** How far the side curves in at the skirt from the widest point. */
  skirtInsetM: number;
  /** Height of the widest point. */
  waistM: number;
  /** Top of the side wall, where the roof starts. */
  cantM: number;
  /** How far the side has curved in at the cant rail. */
  cantInsetM: number;
  /** Shape of the roof between the cant rails: 2 an ellipse (a tube's roof following its
   * tunnel); higher values flatten the roof and tighten its shoulders. */
  roofSquareness: number;
}

/** A cab end, lofted from the profile: the sides round in towards the front face and the front
 * leans back above `rakeFromM`. */
export interface Nose {
  /** From where the body's side ends to the front face's foot. Must be at least `rakeM` +
   * `cornerM`. A plain end (no driver's cab, TASK-333's DLR) is a short nose. */
  lengthM: number;
  /** How far the top of the front sets back from its foot (the windscreen's lean). */
  rakeM: number;
  rakeFromM: number;
  /** Radius of the front corners in plan. */
  cornerM: number;
  /** Independent plan and elevation stations [distance along nose, half-width, keel, crown].
   * Without stations the cab uses the raked face and round corners above. */
  loft?: readonly (readonly [number, number, number, number])[];
  /** Forward bulge of the centre of the windscreen. */
  bowM?: number;
  /** The windscreen (or a plain end's large window) on the front face. */
  glass: { bottomM: number; topM: number; halfWidthM: number };
  /** Head lamps, white, either side of the centre at `zM`; tail lamps, red, just inside them. */
  lamps: { yM: number; zM: number; radiusM: number };
  /** Height of the coupler's middle, drawn where the car is coupled without bellows. */
  couplerM: number;
  /** Side buffers on coupled ends without bellows, at the coupler height. */
  buffers?: { halfSpacingM: number; reachM: number };
  /** Destination display above the windscreen. */
  display: { bottomM: number; topM: number; halfWidthM: number } | null;
  /** Central door from the floor to `topM`, on cab fronts and coupled end walls. */
  endDoor?: { topM: number; halfWidthM: number };
}

/** How cars make up a train, counted from the route's forward end, so the make-up keeps its
 * order whichever way the train runs (a push-pull train's locomotive stays at one end). */
export interface Formation {
  /** Cars per unit; 0, the whole train is one unit. A train's last unit may be shorter. */
  unitCars: number;
  /** Car types from a unit's front: `first`, the middle cars cycling through `middle`, and
   * `last`, turned round. A one-car unit is `first` with a cab at each end. */
  first: string;
  middle: readonly string[];
  last: string;
}

export interface TrainVariant {
  id: TrainVariantId;
  /** What the model is like, with the reference dimensions it uses. */
  reference: string;
  widthM: number;
  /** Rail top to the roof's top, without the pantograph and roof equipment. */
  heightM: number;
  /** Floor above the rail top: the doors' sills. */
  floorM: number;
  profile: Profile;
  nose: Nose;
  /** Index of the first-class coach in the illustrated formation. */
  firstClassCar?: number;
  product?:
    | 'ice'
    | 'sbahn'
    | 'doubledeck'
    | 'intercity'
    | 'vgf'
    | 'nightjet'
    | 'flixtrain'
    | 'hlb'
    | 'vias';
  cabStyle?: 'express' | 'commuter' | 'regional' | 'ic' | 'street' | 'metro';
  /** Same anchor length as the driving trailer, different contour and glazing. */
  locoNose?: Nose;
  /** Roof of a locomotive shorter in height than the passenger cars. */
  locoHeightM?: number;
  windows: {
    upper?: { sillM: number; headM: number };
    sillM: number;
    headM: number;
    /** Pane pitch along the car, and the pillar between panes. */
    paneM: number;
    pillarM: number;
    /** No panes this close to a car end or behind a cab. */
    endMarginM: number;
  };
  doorTopM: number;
  /** Shaded horizontal ribs below the livery's skirt height, along the sides. */
  flutedSkirt?: boolean;
  /** A painted band along the upper sides, in metres above the rail top. */
  roofBand?: { bottomM: number; topM: number; colour: number };
  bogie: {
    wheelbaseM: number;
    wheelDiameterM: number;
    /** Third- or fourth-rail collector shoes beside the bogie (TASK-333, TASK-334). */
    shoes: boolean;
  };
  /** Pantographs reach the contact wire (`catenaryRule.contactM`); null: the variant has none. */
  pantograph: { baseWidthM: number } | null;
  roofBox: { lengthM: number; widthM: number; heightM: number };
  /** Bellows close the gap between coupled cars of a unit where neither has a cab. */
  bellows: boolean;
  /** Jacobs bogies: one bogie under each joint inside a unit, shared by both cars. */
  jacobs: boolean;
  formation: Formation;
  /** At most four car types. */
  carTypes: Readonly<Record<string, CarType>>;
}

type TrainBrand = 'db' | 'vgf' | 'generic';
export type TrainBrands = Partial<Record<'rail' | 'tram' | 'metro', TrainBrand>>;
export const frankfurtBrands: TrainBrands = { rail: 'db', tram: 'vgf', metro: 'vgf' };

const tramLivery: Livery = {
  body: 0xf3f2ee,
  band: 0xc4161c,
  bandTopM: 0.9,
  skirt: 0x3b3e42,
  skirtTopM: 0.24,
  door: 0xc4161c,
  roof: 0xdedfdc,
  front: 0xc4161c,
  windowBand: 0x1f2226,
  gangway: 0x2a2c2e,
};

/** Resolve paint once per material. Route geometry and destination signs are independent of branding. */
export function trainAppearance(v: TrainVariant, brands: TrainBrands = {}) {
  const mode = v.id === 'tram' ? 'tram' : v.id === 'stadtbahn' ? 'metro' : 'rail';
  const local = brands[mode] === (mode === 'rail' ? 'db' : 'vgf');
  return {
    product: local ? v.product : undefined,
    livery: !local && v.product === 'vgf' ? tramLivery : undefined,
  };
}

const etRed = 0xc8141e;

/** VGF Frankfurt S-Wagen. The game divides its 36 m tram into four modules. */
const vgfLivery: Livery = {
  body: 0x079ca3,
  band: 0x079ca3,
  bandTopM: 0.9,
  skirt: 0x3b3e42,
  skirtTopM: 0.24,
  door: 0x079ca3,
  roof: 0x727a81,
  front: 0x079ca3,
  windowBand: 0x151c21,
  gangway: 0x2a2c2e,
};
const tram: TrainVariant = {
  id: 'tram',
  product: 'vgf',
  cabStyle: 'street',
  reference: 'VGF S-Wagen: 30.04 x 2.40 x 3.49 m over equipment, four 9 m simulation modules',
  widthM: 2.4,
  heightM: 3.2,
  floorM: 0.35,
  profile: {
    bottomM: 0.12,
    skirtInsetM: 0.05,
    waistM: 0.95,
    cantM: 3.03,
    cantInsetM: 0.045,
    roofSquareness: 4,
  },
  nose: {
    lengthM: 2.16,
    bowM: 0.084,
    rakeM: 0.34,
    rakeFromM: 1.1,
    cornerM: 0.37,
    glass: { bottomM: 0.99, topM: 2.57, halfWidthM: 0.974 },
    lamps: { yM: 0.62, zM: 0.87, radiusM: 0.083 },
    couplerM: 0.5,
    display: { bottomM: 2.62, topM: 2.915, halfWidthM: 0.843 },
  },
  windows: { sillM: 0.97, headM: 2.54, paneM: 1.84, pillarM: 0.1, endMarginM: 0.21 },
  doorTopM: 2.54,
  bogie: { wheelbaseM: 1.8, wheelDiameterM: 0.6, shoes: false },
  pantograph: { baseWidthM: 1.1 },
  roofBox: { lengthM: 4.4, widthM: 1.7, heightM: 0.33 },
  bellows: true,
  jacobs: false,
  formation: { unitCars: 0, first: 'cab', middle: ['hung', 'module'], last: 'cab' },
  carTypes: {
    cab: {
      cabs: 'front',
      bogies: [[0, -1.7]],
      pantographs: [],
      roofBoxes: [[0, -1.3]],
      doors: [[1, -3.3, 1.3]],
      windows: true,
      livery: vgfLivery,
    },
    hung: {
      bogies: [],
      cabs: 'none',
      pantographs: [[0, 0]],
      roofBoxes: [],
      doors: [[0, 0, 1.3]],
      windows: true,
      livery: vgfLivery,
    },
    module: {
      cabs: 'none',
      bogies: [[0, 0]],
      pantographs: [],
      roofBoxes: [[0, 0]],
      doors: [[0, 0, 1.3]],
      windows: true,
      livery: vgfLivery,
    },
  },
};

/** S-Bahn EMU like DB's ET 423: a 67.4 m four-car unit, 3.02 m wide, roof 4.0 m above the
 * rail, floor 1.0 m (for 96 cm platforms), on Jacobs bogies. The sim's 135 m train is two such
 * units, 134.8 m: each unit is drawn over three of the sim's 22.5 m car poses, its cabs meeting
 * the other unit's in the middle of the train. Three double doors per side per car, a
 * pantograph per unit on its middle car. Traffic red with light grey doors and sill. */
const etLivery: Livery = {
  body: etRed,
  band: 0xe9e9e6,
  bandTopM: 1.03,
  skirt: 0x3a3d40,
  skirtTopM: 0.72,
  door: 0xe7e9ea,
  roof: 0x9ca1a5,
  front: etRed,
  windowBand: null,
  gangway: 0x2a2c2e,
};
const sbahn: TrainVariant = {
  id: 'sbahn',
  product: 'sbahn',
  cabStyle: 'commuter',
  reference: 'ET 423-like EMU: 67.4 m four-car unit, 3.02 m wide, roof 4.0 m, floor 1.0 m',
  widthM: 3.02,
  heightM: 4.0,
  floorM: 1.0,
  profile: {
    bottomM: 0.5,
    skirtInsetM: 0.14,
    waistM: 1.35,
    cantM: 3.35,
    cantInsetM: 0.12,
    roofSquareness: 3,
  },
  nose: {
    lengthM: 2.62,
    bowM: 0.155,
    rakeM: 0.86,
    rakeFromM: 1.34,
    cornerM: 0.59,
    glass: { bottomM: 1.93, topM: 3.16, halfWidthM: 0.96 },
    lamps: { yM: 1.38, zM: 1.19, radiusM: 0.112 },
    couplerM: 1.0,
    display: { bottomM: 3.27, topM: 3.55, halfWidthM: 0.78 },
  },
  windows: { sillM: 1.68, headM: 2.97, paneM: 2.16, pillarM: 0.15, endMarginM: 0.45 },
  doorTopM: 3.16,
  bogie: { wheelbaseM: 2.5, wheelDiameterM: 0.85, shoes: false },
  pantograph: { baseWidthM: 1.3 },
  roofBox: { lengthM: 3.2, widthM: 1.7, heightM: 0.21 },
  bellows: true,
  jacobs: true,
  formation: { unitCars: 3, first: 'cab', middle: ['middle'], last: 'cab' },
  carTypes: {
    cab: {
      cabs: 'front',
      bogies: [[1, -3.1]],
      pantographs: [],
      roofBoxes: [[0, -1.5]],
      doors: [
        [1, -5.4, 1.48],
        [0, -1.0, 1.48],
        [-1, 3.7, 1.48],
      ],
      windows: true,
      livery: etLivery,
    },
    middle: {
      cabs: 'none',
      bogies: [],
      pantographs: [[0, 0]],
      roofBoxes: [
        [0, -5.2],
        [0, 5.2],
      ],
      doors: [
        [1, -3.7, 1.48],
        [0, 0, 1.48],
        [-1, 3.7, 1.48],
      ],
      windows: true,
      livery: etLivery,
    },
  },
};

/** Driverless light metro with two articulated sections and a shared bogie at the joint. The
 * kit's end shape carries a broad passenger window and end lamps. */
const dlr: TrainVariant = {
  id: 'dlr',
  reference: 'B07-like light metro: two articulated sections, 2.65 m wide, on three bogies',
  widthM: 2.65,
  heightM: 3.45,
  floorM: 1.02,
  profile: {
    bottomM: 0.54,
    skirtInsetM: 0.09,
    waistM: 1.3,
    cantM: 3.01,
    cantInsetM: 0.08,
    roofSquareness: 4,
  },
  nose: {
    lengthM: 0.48,
    rakeM: 0.08,
    rakeFromM: 1.52,
    cornerM: 0.24,
    glass: { bottomM: 1.62, topM: 2.94, halfWidthM: 1.01 },
    lamps: { yM: 1.3, zM: 0.88, radiusM: 0.095 },
    couplerM: 0.66,
    display: null,
  },
  windows: { sillM: 1.68, headM: 2.87, paneM: 2.35, pillarM: 0.31, endMarginM: 0.42 },
  doorTopM: 3.0,
  bogie: { wheelbaseM: 1.9, wheelDiameterM: 0.67, shoes: true },
  pantograph: null,
  roofBox: { lengthM: 3.4, widthM: 1.48, heightM: 0.22 },
  bellows: true,
  jacobs: true,
  formation: { unitCars: 2, first: 'section', middle: [], last: 'section' },
  carTypes: {
    section: {
      cabs: 'front',
      bogies: [[1, -2.9]],
      pantographs: [],
      roofBoxes: [[0, 0]],
      doors: [
        [1, -4.7, 1.55],
        [-1, 4.4, 1.55],
      ],
      windows: true,
      livery: {
        body: 0xf1f2f4,
        band: 0x163d79,
        bandTopM: 1.63,
        skirt: 0xc51830,
        skirtTopM: 1.19,
        door: 0xe4e9ee,
        roof: 0x7a828c,
        front: 0xc51830,
        windowBand: 0x282e34,
        gangway: 0x30363a,
      },
    },
  },
};

const elizabethLivery: Livery = {
  body: 0xf3f3f4,
  band: 0x633796,
  bandTopM: 1.54,
  skirt: 0x3e3d46,
  skirtTopM: 0.91,
  door: 0x653999,
  roof: 0xa7a8ad,
  front: 0x25272c,
  windowBand: 0x34353b,
  gangway: 0x2c2c30,
};
const elizabethTrailer: CarType = {
  cabs: 'none',
  bogies: [
    [1, -3.25],
    [-1, 3.25],
  ],
  pantographs: [],
  roofBoxes: [[0, 0]],
  doors: [
    [1, -4.5, 1.65],
    [0, 0, 1.65],
    [-1, 4.5, 1.65],
  ],
  windows: true,
  livery: elizabethLivery,
};

/** One through-gangway EMU, with cabs at the outer ends and two powered middle cars. */
const elizabeth: TrainVariant = {
  id: 'elizabeth',
  reference: 'Class 345-like EMU: 2.77 m wide, 3.76 m over the rail, 25 m pose pitch on mainline',
  widthM: 2.77,
  heightM: 3.76,
  floorM: 1.1,
  profile: {
    bottomM: 0.55,
    skirtInsetM: 0.14,
    waistM: 1.4,
    cantM: 3.23,
    cantInsetM: 0.09,
    roofSquareness: 3.8,
  },
  nose: {
    lengthM: 2.05,
    rakeM: 0.95,
    rakeFromM: 1.43,
    cornerM: 0.55,
    glass: { bottomM: 1.96, topM: 3.19, halfWidthM: 1.01 },
    lamps: { yM: 1.44, zM: 0.73, radiusM: 0.095 },
    couplerM: 0.93,
    display: { bottomM: 3.23, topM: 3.44, halfWidthM: 0.57 },
  },
  windows: { sillM: 1.76, headM: 3.01, paneM: 2.5, pillarM: 0.16, endMarginM: 0.46 },
  doorTopM: 3.08,
  bogie: { wheelbaseM: 2.45, wheelDiameterM: 0.84, shoes: false },
  pantograph: { baseWidthM: 1.21 },
  roofBox: { lengthM: 4.7, widthM: 1.7, heightM: 0.21 },
  bellows: true,
  jacobs: false,
  formation: {
    unitCars: 0,
    first: 'cab',
    middle: ['powered', 'trailer', 'powered', 'trailer', 'trailer', 'trailer'],
    last: 'cab',
  },
  carTypes: {
    cab: { ...elizabethTrailer, cabs: 'front' },
    trailer: elizabethTrailer,
    powered: { ...elizabethTrailer, pantographs: [[0, -6.5]] },
  },
};

const intercityRed = 0xcc1725;
const intercityWhite = 0xf0eeea;
const intercityLivery: Livery = {
  body: intercityWhite,
  band: intercityRed,
  bandTopM: 1.53,
  skirt: intercityWhite,
  skirtTopM: 1.22,
  door: intercityWhite,
  roof: 0x97999d,
  front: intercityWhite,
  windowBand: null,
  gangway: 0x2b2c2d,
};
const intercityCoach: CarType = {
  // Keep a gap for bellows on the simulation's 25 m pitch.
  lengthM: 24.8,
  closedGangway: true,
  cabs: 'none',
  bogies: [
    [1, -3.45],
    [-1, 3.45],
  ],
  pantographs: [],
  roofBoxes: [],
  doors: [
    [1, -1.5, 0.92],
    [-1, 1.5, 0.92],
  ],
  windows: true,
  livery: intercityLivery,
};

/** Push-pull Intercity set: a BR 101-like electric locomotive, coaches and a control car. */
const intercity: TrainVariant = {
  id: 'intercity',
  firstClassCar: 1,
  product: 'intercity',
  cabStyle: 'ic',
  reference:
    'BR 101 (19.1 m, drawn 19 m), 26.4 m IC coaches drawn 24.8 m on 25 m pitch, 2.93 m wide',
  widthM: 2.93,
  heightM: 4.12,
  floorM: 1.23,
  profile: {
    bottomM: 0.77,
    skirtInsetM: 0.12,
    waistM: 1.45,
    cantM: 3.56,
    cantInsetM: 0.13,
    roofSquareness: 3.4,
  },
  nose: {
    lengthM: 2.68,
    bowM: 0.165,
    rakeM: 1.12,
    rakeFromM: 1.45,
    cornerM: 0.51,
    glass: { bottomM: 2.09, topM: 3.25, halfWidthM: 1.03 },
    lamps: { yM: 1.53, zM: 0.88, radiusM: 0.12 },
    couplerM: 0.99,
    buffers: { halfSpacingM: 0.875, reachM: 0.5 },
    display: { bottomM: 3.31, topM: 3.57, halfWidthM: 0.78 },
  },
  locoNose: {
    lengthM: 2.68,
    rakeM: 0.68,
    rakeFromM: 1.42,
    cornerM: 0.23,
    glass: { bottomM: 2.47, topM: 3.45, halfWidthM: 1.095 },
    lamps: { yM: 1.52, zM: 1.02, radiusM: 0.108 },
    couplerM: 0.99,
    display: null,
  },
  windows: { sillM: 1.98, headM: 3.17, paneM: 1.94, pillarM: 0.41, endMarginM: 0.65 },
  doorTopM: 3.17,
  bogie: { wheelbaseM: 2.65, wheelDiameterM: 1.02, shoes: false },
  pantograph: { baseWidthM: 1.3 },
  roofBox: { lengthM: 3.7, widthM: 1.83, heightM: 0.21 },
  bellows: true,
  jacobs: false,
  formation: { unitCars: 0, first: 'loco', middle: ['coach'], last: 'control' },
  carTypes: {
    loco: {
      lengthM: 19,
      coupledGapM: 1.1,
      cabs: 'both',
      bogies: [
        [0, -5.2],
        [0, 5.2],
      ],
      pantographs: [
        [0, -5.4],
        [0, 5.4],
      ],
      roofBoxes: [
        [0, -1.9],
        [0, 1.9],
      ],
      doors: [
        [1, -3.14, 0.65],
        [-1, 3.14, 0.65],
      ],
      windows: false,
      livery: {
        body: intercityRed,
        band: intercityRed,
        bandTopM: 1.38,
        skirt: 0x414347,
        skirtTopM: 1.2,
        door: intercityRed,
        roof: 0x62676c,
        front: intercityRed,
        windowBand: null,
        gangway: 0x2b2c2d,
      },
    },
    coach: intercityCoach,
    control: {
      ...intercityCoach,
      cabs: 'front',
      doors: [
        [1, -3.8, 0.92],
        [-1, 1.5, 0.92],
      ],
    },
  },
};

const tubeCar: CarType = {
  cabs: 'none',
  bogies: [
    [1, -2.7],
    [-1, 2.7],
  ],
  pantographs: [],
  roofBoxes: [],
  doors: [
    [0, -6.2, 0.9],
    [0, -2.35, 1.45],
    [0, 2.35, 1.45],
    [0, 6.2, 0.9],
  ],
  windows: true,
  livery: {
    body: 0xf2f1eb,
    band: 0x193574,
    bandTopM: 1.02,
    skirt: 0x262b34,
    skirtTopM: 0.44,
    door: 0xcc192a,
    roof: 0xc3c6c9,
    front: 0xcc192a,
    windowBand: null,
    gangway: 0x34363b,
  },
};

const tube: TrainVariant = {
  id: 'tube',
  reference: 'Generic London deep-tube stock: 2.6 m wide, roof 2.9 m, close-coupled cars',
  widthM: 2.6,
  heightM: 2.9,
  floorM: 0.65,
  profile: {
    bottomM: 0.32,
    skirtInsetM: 0.19,
    waistM: 1.02,
    cantM: 1.72,
    cantInsetM: 0.045,
    roofSquareness: 2,
  },
  nose: {
    lengthM: 0.36,
    rakeM: 0.035,
    rakeFromM: 1.15,
    cornerM: 0.26,
    glass: { bottomM: 1.47, topM: 2.4, halfWidthM: 0.94 },
    lamps: { yM: 1.06, zM: 0.82, radiusM: 0.095 },
    couplerM: 0.54,
    display: { bottomM: 2.48, topM: 2.66, halfWidthM: 0.46 },
  },
  windows: { sillM: 1.42, headM: 2.12, paneM: 1.7, pillarM: 0.18, endMarginM: 0.5 },
  doorTopM: 2.4,
  bogie: { wheelbaseM: 1.9, wheelDiameterM: 0.68, shoes: true },
  pantograph: null,
  roofBox: { lengthM: 0, widthM: 0, heightM: 0 },
  bellows: false,
  jacobs: false,
  formation: { unitCars: 0, first: 'cab', middle: ['car'], last: 'cab' },
  carTypes: { cab: { ...tubeCar, cabs: 'front' }, car: tubeCar },
};

const nycCar: CarType = {
  cabs: 'none',
  bogies: [
    [1, -2.55],
    [-1, 2.55],
  ],
  pantographs: [],
  roofBoxes: [],
  doors: [
    [0, -5.75, 1.5],
    [0, -1.92, 1.5],
    [0, 1.92, 1.5],
    [0, 5.75, 1.5],
  ],
  windows: true,
  livery: {
    body: 0xc9cdd0,
    band: 0xbbc0c4,
    bandTopM: 1.47,
    skirt: 0x8e969c,
    skirtTopM: 1.06,
    door: 0xd6d9dc,
    roof: 0xafb4b8,
    front: 0xc5cacd,
    windowBand: null,
    gangway: 0x686f74,
  },
};

const nyc: TrainVariant = {
  id: 'nyc',
  reference: 'Generic R46/R68-style subway stock: 75 ft (22.9 m) reference, 3 m wide, roof 3.65 m',
  widthM: 3,
  heightM: 3.65,
  floorM: 1.08,
  profile: {
    bottomM: 0.48,
    skirtInsetM: 0.085,
    waistM: 1.02,
    cantM: 3.26,
    cantInsetM: 0,
    roofSquareness: 4,
  },
  nose: {
    lengthM: 0.26,
    rakeM: 0.015,
    rakeFromM: 1.3,
    cornerM: 0.16,
    glass: { bottomM: 1.91, topM: 2.94, halfWidthM: 1.19 },
    lamps: { yM: 1.48, zM: 1.02, radiusM: 0.105 },
    couplerM: 0.73,
    display: { bottomM: 3.07, topM: 3.28, halfWidthM: 0.48 },
    endDoor: { topM: 3.02, halfWidthM: 0.37 },
  },
  windows: { sillM: 1.96, headM: 2.9, paneM: 1.92, pillarM: 0.16, endMarginM: 0.61 },
  doorTopM: 3.02,
  flutedSkirt: true,
  roofBand: { bottomM: 3.08, topM: 3.25, colour: 0x556c7a },
  bogie: { wheelbaseM: 2.1, wheelDiameterM: 0.86, shoes: true },
  pantograph: null,
  roofBox: { lengthM: 0, widthM: 0, heightM: 0 },
  bellows: false,
  jacobs: false,
  formation: { unitCars: 0, first: 'cab', middle: ['car'], last: 'cab' },
  carTypes: { cab: { ...nycCar, cabs: 'front' }, car: nycCar },
};

/** TASK-578: an ICE 3-like high-speed EMU for the A2 tiled view's ICE and TGV: eight 25 m cars
 * as one unit, 2.95 m wide, roof 3.89 m, floor 1.26 m, a long raked nose at each end, bellows
 * between the cars, pantographs on two middle cars. White, with a red band below the dark
 * window band. */
const iceLivery: Livery = {
  body: 0xf2f2f0,
  band: 0xd7141f,
  bandTopM: 1.52,
  skirt: 0xe7e8e7,
  skirtTopM: 1.24,
  door: 0xf2f2f0,
  roof: 0xdfdfde,
  front: 0xf2f2f0,
  windowBand: 0x12191c,
  gangway: 0x2b2c2d,
};
const iceCar: CarType = {
  lengthM: 24.3,
  cabs: 'none',
  bogies: [
    [1, -2.6],
    [-1, 2.6],
  ],
  pantographs: [],
  roofBoxes: [[0, 0]],
  doors: [
    [1, -1.9, 0.9],
    [-1, 1.9, 0.9],
  ],
  windows: true,
  livery: iceLivery,
};
const ice: TrainVariant = {
  id: 'ice',
  firstClassCar: 1,
  product: 'ice',
  cabStyle: 'express',
  reference: 'ICE 3-like EMU: eight 24.3 m cars, 2.95 m wide, roof 3.89 m, floor 1.26 m',
  widthM: 2.95,
  heightM: 3.89,
  floorM: 1.26,
  profile: {
    bottomM: 0.55,
    skirtInsetM: 0.1,
    waistM: 1.3,
    cantM: 3.25,
    cantInsetM: 0.2,
    roofSquareness: 2.6,
  },
  nose: {
    // One convex curve from the roof to a blunt nose, as an ICE 3's: no flat snout ahead of the
    // windscreen.
    lengthM: 6.2,
    loft: [
      [0, 1.475, 0.55, 3.89],
      [0.7, 1.475, 0.55, 3.86],
      [1.4, 1.473, 0.55, 3.79],
      [2.1, 1.465, 0.55, 3.67],
      [2.8, 1.45, 0.55, 3.51],
      [3.5, 1.425, 0.55, 3.3],
      [4.15, 1.39, 0.55, 3.07],
      [4.7, 1.34, 0.55, 2.84],
      [5.15, 1.28, 0.55, 2.62],
      [5.5, 1.2, 0.56, 2.42],
      [5.78, 1.08, 0.58, 2.22],
      [5.98, 0.93, 0.62, 2],
      [6.1, 0.75, 0.7, 1.75],
      [6.17, 0.5, 0.82, 1.5],
      [6.2, 0, 1.15, 1.15],
    ],
    rakeM: 2.9,
    rakeFromM: 1.2,
    cornerM: 1.1,
    glass: { bottomM: 2.3, topM: 3.5, halfWidthM: 1 },
    lamps: { yM: 1.72, zM: 0.68, radiusM: 0.07 },
    couplerM: 0.8,
    display: null,
  },
  windows: { sillM: 1.88, headM: 2.92, paneM: 2.04, pillarM: 0.19, endMarginM: 0.39 },
  doorTopM: 3.15,
  bogie: { wheelbaseM: 2.5, wheelDiameterM: 0.92, shoes: false },
  pantograph: { baseWidthM: 1.3 },
  roofBox: { lengthM: 4.0, widthM: 1.8, heightM: 0.13 },
  bellows: true,
  jacobs: false,
  formation: { unitCars: 0, first: 'cab', middle: ['car', 'powered', 'car'], last: 'cab' },
  carTypes: {
    cab: {
      ...iceCar,
      roofBoxes: [],
      bogies: [
        [1, -4.8],
        [-1, 2.6],
      ],
      cabs: 'front',
      // The driving car's entrance is behind the lounge at its front.
      doors: [[1, -6.95, 0.9]],
    },
    car: iceCar,
    powered: { ...iceCar, pantographs: [[0, 0]], roofBoxes: [] },
  },
};

/** The 26 m pitch leaves 0.35 m to the coach joint. The locomotive leaves
 * 0.85 m before the cab reach, putting the two 0.5 m buffers face to face. */
const doubledeckLivery: Livery = {
  body: 0xc8141e,
  band: 0xd9d9d6,
  bandTopM: 0.85,
  skirt: 0x3a3d40,
  skirtTopM: 0.45,
  door: 0xe4e6e7,
  roof: 0x9a9fa3,
  front: 0xc8141e,
  windowBand: null,
  gangway: 0x2a2c2e,
};
const doubledeckCoach: CarType = {
  lengthM: 25.3,
  closedGangway: true,
  cabs: 'none',
  bogies: [
    [1, -2.7],
    [-1, 2.7],
  ],
  pantographs: [],
  roofBoxes: [],
  doors: [
    [0, -6.26, 1.45],
    [0, 6.26, 1.45],
  ],
  windows: true,
  livery: doubledeckLivery,
};
const doubledeck: TrainVariant = {
  id: 'doubledeck',
  firstClassCar: 1,
  product: 'doubledeck',
  cabStyle: 'regional',
  locoHeightM: 4.15,
  reference:
    'DB double-deck regional coaches: 26.8 m with BR 146-like 18.9 m locomotive, 2.78 m wide, roof 4.63 m, floor 0.6 m',
  widthM: 2.78,
  heightM: 4.63,
  floorM: 0.6,
  profile: {
    bottomM: 0.32,
    skirtInsetM: 0.1,
    waistM: 0.9,
    cantM: 4.01,
    cantInsetM: 0.21,
    roofSquareness: 2.8,
  },
  nose: {
    lengthM: 2.85,
    bowM: 0.18,
    rakeM: 1.21,
    rakeFromM: 1.19,
    cornerM: 0.55,
    glass: { bottomM: 2.21, topM: 3.47, halfWidthM: 0.93 },
    lamps: { yM: 1.94, zM: 0.79, radiusM: 0.097 },
    couplerM: 0.95,
    buffers: { halfSpacingM: 0.875, reachM: 0.5 },
    display: { bottomM: 3.56, topM: 3.9, halfWidthM: 0.86 },
  },
  locoNose: {
    lengthM: 2.85,
    rakeM: 0.71,
    rakeFromM: 1.79,
    cornerM: 0.32,
    bowM: 0.075,
    glass: { bottomM: 2.39, topM: 3.57, halfWidthM: 1.11 },
    lamps: { yM: 1.53, zM: 1.025, radiusM: 0.108 },
    couplerM: 0.95,
    display: null,
  },
  windows: {
    sillM: 1.02,
    headM: 2.15,
    upper: { sillM: 2.94, headM: 4.11 },
    paneM: 1.82,
    pillarM: 0.21,
    endMarginM: 0.62,
  },
  doorTopM: 2.6,
  bogie: { wheelbaseM: 2.5, wheelDiameterM: 0.92, shoes: false },
  pantograph: { baseWidthM: 1.32 },
  roofBox: { lengthM: 3.7, widthM: 1.8, heightM: 0.27 },
  bellows: true,
  jacobs: false,
  formation: { unitCars: 0, first: 'control', middle: ['coach'], last: 'loco' },
  carTypes: {
    coach: doubledeckCoach,
    control: { ...doubledeckCoach, cabs: 'front' },
    loco: {
      ...intercity.carTypes.loco!,
      lengthM: 18.9,
      coupledGapM: 0.85,
      doors: [
        [1, -3.31, 0.65],
        [-1, 3.31, 0.65],
      ],
    },
  },
};

const stadtbahn: TrainVariant = {
  cabStyle: 'metro',
  widthM: 2.65,
  profile: {
    bottomM: 0.36,
    skirtInsetM: 0.052,
    waistM: 1.28,
    cantM: 3.14,
    cantInsetM: 0.065,
    roofSquareness: 4.7,
  },
  nose: {
    lengthM: 2.09,
    rakeM: 0.22,
    rakeFromM: 1.24,
    cornerM: 0.4,
    bowM: 0.148,
    glass: { bottomM: 1.48, topM: 2.84, halfWidthM: 1.15 },
    lamps: { yM: 1.021, zM: 0.94, radiusM: 0.09 },
    couplerM: 0.65,
    display: { bottomM: 2.9, topM: 3.19, halfWidthM: 0.976 },
  },
  windows: { sillM: 1.44, headM: 2.91, paneM: 1.77, pillarM: 0.105, endMarginM: 0.19 },
  doorTopM: 2.91,
  roofBox: { lengthM: 4.53, widthM: 1.8, heightM: 0.24 },
  id: 'stadtbahn',
  product: 'vgf',
  reference: 'VGF U5-25: 25 x 2.65 x 3.6 m, floor 0.87 m, articulated over a centre truck',
  heightM: 3.4,
  floorM: 0.87,
  bogie: { wheelbaseM: 1.9, wheelDiameterM: 0.68, shoes: false },
  pantograph: { baseWidthM: 1.1 },
  bellows: false,
  jacobs: false,
  formation: { unitCars: 1, first: 'car', middle: [], last: 'car' },
  carTypes: {
    car: {
      cabs: 'both',
      bogies: [
        [1, -2.85],
        [0, 0],
        [-1, 2.85],
      ],
      pantographs: [[0, -3.58]],
      roofBoxes: [
        [0, 5.7],
        [0, -7.55],
      ],
      doors: [
        [0, -7.6, 1.3],
        [0, -2.6, 1.3],
        [0, 2.6, 1.3],
        [0, 7.6, 1.3],
      ],
      windows: true,
      livery: vgfLivery,
    },
  },
};

/** Long-distance services share the IC set's pose and buffer geometry. */
function longDistance(id: 'nightjet' | 'flixtrain', livery: Livery): TrainVariant {
  return {
    ...intercity,
    firstClassCar: undefined,
    id,
    product: id,
    reference: id + ' livery on ' + intercity.reference,
    windows:
      id === 'nightjet' ? { ...intercity.windows, paneM: 1.85, pillarM: 0.77 } : intercity.windows,
    carTypes: {
      loco: {
        ...intercity.carTypes.loco!,
        livery: { ...livery, skirt: 0x353b41, skirtTopM: 1.18, bandTopM: 1.18, roof: 0x4d545c },
      },
      coach: { ...intercityCoach, livery },
      control: { ...intercity.carTypes.control!, livery },
    },
  };
}
const nightjet = longDistance('nightjet', {
  ...intercityLivery,
  body: 0x182850,
  front: 0x182850,
  skirt: 0x172347,
  roof: 0xa3a9b1,
  door: 0x878d98,
  band: 0xdd233a,
  bandTopM: 1.88,
  skirtTopM: 1.755,
});
const flixtrain = longDistance('flixtrain', {
  ...intercityLivery,
  body: 0x7bcf21,
  front: 0x7bcf21,
  skirt: 0x383d40,
  skirtTopM: 1.01,
  band: 0x7bcf21,
  bandTopM: 1.2,
  door: 0x82cb19,
  windowBand: 0x343941,
  roof: 0xc7cacb,
});

/** FLIRT proportions on the release's unchanged regional car pitches. */
function regionalUnit(id: 'hlb' | 'vias'): TrainVariant {
  const livery: Livery = {
    ...etLivery,
    body: id === 'hlb' ? 0xd2d3d5 : 0xf4f4ee,
    door: 0xe23228,
    skirt: 0x6b7075,
    skirtTopM: 0.79,
    bandTopM: 0.79,
    front: 0xe53525,
    roof: 0x656b72,
  };
  const trailer: CarType = {
    ...sbahn.carTypes.middle!,
    livery,
    doors: [
      [1, -5.45, 1.45],
      [-1, 5.45, 1.45],
    ],
    pantographs: [],
    roofBoxes: [[0, 0]],
  };
  return {
    ...sbahn,
    id,
    product: id,
    reference: id + ' FLIRT-like unit: 2.88 m wide, 4.0 m roof, 0.6 m entrances, 26 m pitch',
    widthM: 2.88,
    floorM: 0.6,
    doorTopM: 2.72,
    nose: { ...sbahn.nose, lengthM: 3.31, rakeM: 1.17, cornerM: 0.61, rakeFromM: 1.3 },
    windows: { sillM: 1.32, headM: 2.81, paneM: 1.74, pillarM: 0.17, endMarginM: 0.47 },
    formation: { unitCars: 0, first: 'cab', middle: ['powered', 'car', 'car'], last: 'cab' },
    carTypes: {
      cab: { ...trailer, cabs: 'front', bogies: [[1, -3.54]] },
      car: trailer,
      powered: { ...trailer, pantographs: [[0, 4.8]] },
    },
  };
}

/** VGF's tram lines in the region's feed, 11 to 21 (`line-badges.ts`): Darmstadt's are 1 to 10,
 * Mainz's 50 and up. */
export const vgfTram = (line: string | null) => /^T? ?(1[1-9]|2[01])$/.test(line ?? '');

/** Only published assignments on the Rhine-Main network. Unrecognised routes
 * retain their category's model. */
export function regionalVariant(line: string | null): 'vias' | 'hlb' | 'doubledeck' {
  switch (line?.replace(/ /g, '')) {
    // https://www.vias-online.de/rheingaulinie/
    // https://www.vias-online.de/rheingau-loreley-express/
    case 'RB10':
    case 'RE19':
      return 'vias';
    // https://hlb-online.de/2023/01/hlb-uebernimmt-mittelhessenexpress-ab-2023/
    // https://hlb-online.de/pressemitteilung/hessische-landesbahn-betreibt-weiterhin-regionalexpress-nach-siegen-und-kassel/
    case 'RB37':
    case 'RB40':
    case 'RB41':
    case 'RB49':
    case 'RE98':
    case 'RE99':
      return 'hlb';
    default:
      return 'doubledeck';
  }
}

/** Every variant, by id. */
export const trainVariants: Partial<Record<TrainVariantId, TrainVariant>> = {
  tram,
  sbahn,
  dlr,
  elizabeth,
  intercity,
  tube,
  nyc,
  ice,
  doubledeck,
  stadtbahn,
  nightjet,
  flixtrain,
  hlb: regionalUnit('hlb'),
  vias: regionalUnit('vias'),
};

/** The variant a route is drawn with, by its kind, the rail kind covering most of its length and
 * the city's driving side (standing in for the country; projects carry none). */
export function trainVariantFor(
  route: TrainRoute,
  rail: RailGraph,
  drivingSide: DrivingSide,
): TrainVariantId {
  if (route.kind === 'tram') return 'tram';
  const lengths = new Map<RailKind, number>();
  for (const s of route.sections) {
    const track = rail.tracks[s.track]!;
    lengths.set(track.kind, (lengths.get(track.kind) ?? 0) + track.lengthM);
  }
  let mostly: RailKind = 'rail',
    most = -1;
  for (const [kind, m] of lengths)
    if (m > most) {
      most = m;
      mostly = kind;
    }
  const left = drivingSide === 'left';
  if (mostly === 'light_rail') return 'dlr';
  if (mostly === 'subway') return left ? 'tube' : 'nyc';
  if (left) return 'elizabeth';
  return route.kind === 'mainline' ? 'intercity' : 'sbahn';
}

/** A built variant; the S-Bahn stands in for one not built yet. */
export const builtVariant = (id: TrainVariantId): TrainVariant =>
  trainVariants[id] ?? trainVariants.sbahn!;
