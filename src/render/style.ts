import type { Vec2 } from '../geo/vec2';
import type {
  ContextFeature,
  ContextLine,
  MarkingThemeId,
  PlaceKind,
  RoadClass,
  VehicleClass,
} from '../schema';
import { landCoverColours, landCoverOf, landCoverTypes } from './land-cover';

export type MarkingRole =
  'edge' | 'lane' | 'centre' | 'channel' | 'hatch' | 'arrow' | 'stop' | 'bus';
export interface MarkingLineStyle {
  widthM: number;
  dash?: readonly [number, number];
}
export type ArrowKind =
  | 'through'
  | 'left'
  | 'right'
  | 'through-left'
  | 'through-right'
  | 'left-right'
  | 'merge-left'
  | 'merge-right';
export interface MarkingTheme {
  id: string;
  colors: Record<MarkingRole, number>;
  classes: Record<RoadClass, Record<MarkingRole, MarkingLineStyle>>;
  guide: MarkingLineStyle;
  hatch: { widthM: number; townSpacingM: number; highwaySpacingM: number };
  arrows: Record<ArrowKind, Vec2[][]>;
  arrowLengthM: number;
  fastArrowLengthM: number;
  movementArrow: { head: Vec2[]; maxSizeM: number; lengthDivisor: number; widthM: number };
}

const polygon = (points: number[][]): Vec2[] => points.map(([x, y]) => ({ x: x!, y: y! }));
const straight = polygon([
  [-2.5, -0.15],
  [1.1, -0.15],
  [1.1, -0.55],
  [2.5, 0],
  [1.1, 0.55],
  [1.1, 0.15],
  [-2.5, 0.15],
]);
const left = polygon([
  [-2.5, -0.15],
  [1.4, -0.15],
  [1.4, -0.55],
  [0.8, -0.55],
  [1.65, -1.3],
  [2.5, -0.55],
  [1.85, -0.55],
  [1.85, 0.15],
  [-2.5, 0.15],
]);
const right = left.map(({ x, y }) => ({ x, y: -y }));
const mergeLeft = polygon([
  [-2.5, 0.65],
  [-0.8, 0.65],
  [1.1, -0.55],
  [0.8, -0.9],
  [2.5, -1.2],
  [1.7, 0.35],
  [1.4, 0],
  [-0.65, 0.95],
  [-2.5, 0.95],
]);
function germanLines(highway: boolean): Record<MarkingRole, MarkingLineStyle> {
  const widthM = highway ? 0.15 : 0.12;
  return {
    edge: { widthM: 0.3 },
    lane: { widthM, dash: highway ? [6, 12] : [3, 6] },
    centre: { widthM },
    channel: { widthM: 0.3 },
    hatch: { widthM: 0.5 },
    arrow: { widthM },
    bus: { widthM },
    stop: { widthM: 0.28 },
  };
}
const townLines = germanLines(false),
  highwayLines = germanLines(true);
const germanTheme: MarkingTheme = {
  id: 'de',
  colors: {
    edge: 0xfffcf3,
    lane: 0xfffcf3,
    centre: 0xfffcf3,
    channel: 0xfffcf3,
    hatch: 0xfffcf3,
    arrow: 0xfffcf3,
    bus: 0xfffcf3,
    stop: 0xfffcf3,
  },
  classes: {
    motorway: highwayLines,
    trunk: highwayLines,
    primary: townLines,
    secondary: townLines,
    tertiary: townLines,
    residential: townLines,
    service: townLines,
    ramp: highwayLines,
  },
  guide: { widthM: 0.12, dash: [1.5, 1.5] },
  hatch: { widthM: 0.5, townSpacingM: 2, highwaySpacingM: 4 },
  arrows: {
    through: [straight],
    left: [left],
    right: [right],
    'through-left': [straight, left],
    'through-right': [straight, right],
    'left-right': [left, right],
    'merge-left': [mergeLeft],
    'merge-right': [mergeLeft.map(({ x, y }) => ({ x, y: -y }))],
  },
  arrowLengthM: 5,
  fastArrowLengthM: 7.5,
  movementArrow: {
    head: polygon([
      [0, 0],
      [-1, 0.55],
      [-1, -0.55],
    ]),
    maxSizeM: 1.05,
    lengthDivisor: 6,
    widthM: 0.12,
  },
};

const white = 0xfffcf3,
  yellow = 0xf2ca4b;
function arrowSet(straight: Vec2[], left: Vec2[], merge: Vec2[]): Record<ArrowKind, Vec2[][]> {
  const right = left.map(({ x, y }) => ({ x, y: -y }));
  return {
    through: [straight],
    left: [left],
    right: [right],
    'through-left': [straight, left],
    'through-right': [straight, right],
    'left-right': [left, right],
    'merge-left': [merge],
    'merge-right': [merge.map(({ x, y }) => ({ x, y: -y }))],
  };
}
const usStraight = polygon([
  [-2.5, -0.15],
  [0.7, -0.15],
  [0.7, -0.65],
  [2.5, 0],
  [0.7, 0.65],
  [0.7, 0.15],
  [-2.5, 0.15],
]);
const usLeft = polygon([
  [-2.5, -0.15],
  [0.8, -0.15],
  [0.8, -0.55],
  [0.15, -0.55],
  [1.1, -1.4],
  [2.05, -0.55],
  [1.3, -0.55],
  [1.3, 0.15],
  [-2.5, 0.15],
]);
const ukStraight = polygon([
  [-2.5, -0.12],
  [1.05, -0.12],
  [0.65, -0.52],
  [0.95, -0.52],
  [2.5, 0],
  [0.95, 0.52],
  [0.65, 0.52],
  [1.05, 0.12],
  [-2.5, 0.12],
]);
const ukLeft = polygon([
  [-2.5, -0.12],
  [0.9, -0.12],
  [0.9, -0.8],
  [0.35, -0.55],
  [0.35, -0.8],
  [1.1, -1.55],
  [1.85, -0.8],
  [1.85, -0.55],
  [1.3, -0.8],
  [1.3, 0.12],
  [-2.5, 0.12],
]);
function themedLines(id: 'us' | 'uk'): MarkingTheme['classes'] {
  const result = { ...germanTheme.classes };
  for (const key of Object.keys(result) as RoadClass[]) {
    const lines = result[key];
    result[key] = {
      ...lines,
      edge: { widthM: 0.15 },
      lane: { widthM: 0.15, dash: id === 'us' ? [3, 9] : [2, 4] },
      centre: {
        widthM: 0.15,
        ...(id === 'uk'
          ? { dash: ['primary', 'secondary', 'trunk'].includes(key) ? [6, 3] : [3, 6] }
          : {}),
      },
      stop: { widthM: id === 'us' ? 0.3 : 0.2 },
    };
  }
  return result;
}
export const markingThemes: Record<MarkingThemeId, MarkingTheme> = {
  de: germanTheme,
  us: {
    ...germanTheme,
    id: 'us',
    colors: { ...germanTheme.colors, centre: yellow },
    classes: themedLines('us'),
    guide: { widthM: 0.15, dash: [0.6, 1.8] },
    hatch: { widthM: 0.5, townSpacingM: 3, highwaySpacingM: 6 },
    arrows: arrowSet(
      usStraight,
      usLeft,
      mergeLeft.map(({ x, y }) => ({ x, y: y * 1.15 })),
    ),
    arrowLengthM: 5,
    fastArrowLengthM: 7.5,
  },
  uk: {
    ...germanTheme,
    id: 'uk',
    colors: { ...germanTheme.colors, edge: yellow, centre: white },
    classes: themedLines('uk'),
    guide: { widthM: 0.1, dash: [1, 1] },
    hatch: { widthM: 0.5, townSpacingM: 2, highwaySpacingM: 4 },
    arrows: arrowSet(
      ukStraight,
      ukLeft,
      mergeLeft.map(({ x, y }) => ({ x, y: y * 0.85 })),
    ),
    arrowLengthM: 6,
    fastArrowLengthM: 9,
  },
};
export const markingTheme = markingThemes.de;

const local = { color: 0xbcc8c4, vergeM: 0.25 };
const avenue = { color: 0xa6b7b4, vergeM: 0.55 };
const expressway = { color: 0x899fa5, vergeM: 0.9 };
const roads: Record<RoadClass, typeof local> = {
  motorway: expressway,
  trunk: expressway,
  primary: avenue,
  secondary: avenue,
  tertiary: { color: 0xb0bfb9, vergeM: 0.4 },
  residential: local,
  service: { color: 0xcad0c3, vergeM: 0.1 },
  ramp: { color: 0xa1b2b4, vergeM: 0.4 },
};

export function roadStyle(
  road: { roadClass: RoadClass; lanes: readonly number[] },
  roadClasses = false,
) {
  const tone =
    road.roadClass === 'residential' && road.lanes.length > 1 ? avenue : roads[road.roadClass];
  return { ...tone, color: roadClasses ? tone.color : style.asphalt };
}

export function mixColor(a: number, b: number, t: number): number {
  let out = 0;
  for (const shift of [16, 8, 0]) {
    const x = (a >> shift) & 255,
      y = (b >> shift) & 255;
    out |= Math.round(x + (y - x) * t) << shift;
  }
  return out;
}

/** TASK-162: one macOS system colour per place type, drawn as a quiet tint with a thin, slightly
 * darker edge. System blue (#007AFF) is kept for selection. */
const placeHues: Record<PlaceKind, number> = {
  residential: 0x34c759, // green
  work: 0x5856d6, // indigo
  retail: 0xff9500, // orange
  school: 0xffcc00, // yellow
  station: 0x30b0c7, // teal
  airport: 0xaf52de, // purple
  parking: 0x32ade6, // cyan
  gateway: 0xa2845e, // brown
  other: 0xff2d55, // pink
};

/** `base` is the ground the tint is mixed from: white, or the dark appearance's (TASK-166). */
export function placeColors(kind: PlaceKind, base = 0xffffff) {
  const hue = placeHues[kind];
  return { fill: mixColor(base, hue, 0.3), edge: mixColor(base, hue, 0.62) };
}

/** Vehicles take their destination's hue from the macOS system colours, spread per destination
 * so neighbouring destinations of one type still differ. Blue is left out for selection, yellow
 * because it vanishes on light surfaces. */
const vehicleHues = [
  0x34c759, // green
  0xff9500, // orange
  0xff3b30, // red
  0xaf52de, // purple
  0x30b0c7, // teal
  0x5856d6, // indigo
  0xff2d55, // pink
  0xa2845e, // brown
] as const;

export function placeHue(id: string): number {
  // Hash the canonical ID so a place keeps its hue through edits, sorting and reopens.
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return vehicleHues[(hash >>> 0) % vehicleHues.length]!;
}

export const style = {
  stall: 0xf9f7ef,
  walk: { sidewalk: 0xe2ded2, footway: 0xd7d3c5, steps: 0xb2ac9d },
  hillshadeAlpha: 0.3,
  /** TASK-162: an Apple-Maps light canvas; buildings, land use, water and green to match. Roads,
   * markings, paving, rail and street furniture keep their real-world tones. */
  background: 0xf2f1ee,
  context: {
    building: 0xe0ded8,
    buildingEdge: 0xcac7c0,
    water: 0xb3d7f2,
    green: 0xcfe7c5,
    parking: 0xe5e4de,
    landuse: 0xeeede9,
    landuseSub: {
      path: 0xe8e7e3,
      residential: 0xefeeea,
      commercial: 0xf0ecea,
      retail: 0xf2ebe8,
      industrial: 0xebeae7,
      // A substation yard (power.ts): a cool grey a step darker than industrial.
      substation: 0xe1e2e3,
      railway: 0xe9e8e5,
      construction: 0xedeae3,
      // TASK-389: a compact roundabout's mountable apron (setts).
      apron: 0xd2cabc,
      // TASK-488: a pier's deck and a beach, drawn over the water.
      pier: 0xd8d3c8,
      beach: 0xefe3c0,
      // A dam mapped as an area: a grassed embankment, as a grass bank (waterBank).
      dam: 0xb9d6ad,
    } as Record<string, number>,
    /** Land cover by its key (land-cover.ts). */
    cover: landCoverColours('light'),
    ground: landCoverColours('ground'),
    rail: 0xa7aaa5,
    tram: 0xb2b5af,
    // TASK-273: city walls, limestone, and their copings and gate piers.
    wall: 0xc2b498,
    wallEdge: 0x998b70,
    // TASK-488: a quay wall and a grass bank down to the lowered water (3D).
    waterWall: 0x8e897f,
    waterBank: 0xb9d6ad,
    // A quay wall's coping stone, and the damp earth a grass bank turns to at the waterline (3D).
    waterCoping: 0xc4bfb4,
    waterEarth: 0x8c7d64,
  },
  buildings: {
    taggedColourStrength: 0.28,
    windowStrength: 0.32,
    walls: {
      brick: 0xd8bcae,
      plaster: 0xe8e5de,
      concrete: 0xd8d7d3,
      glass: 0xcddae2,
      wood: 0xdbc9ae,
      metal: 0xcfd2d5,
    } as Record<string, number>,
    roofs: {
      tile: 0xcaaea0,
      tiles: 0xcaaea0,
      roof_tiles: 0xcaaea0,
      metal: 0xc5cacf,
      concrete: 0xd3d2ce,
      slate: 0xb9bdc2,
      glass: 0xcfdee6,
      gravel: 0xd3d0c8,
    } as Record<string, number>,
    pitchedRoof: 0xcfb9ab,
    flatRoof: 0xd6d5d1,
    window: 0xa2b3c1,
    windowFadeM: [150, 600] as const,
    // TASK-163: lit windows stay distinct further out than the daytime panes.
    litWindowFadeM: [700, 1600] as const,
  },
  vegetation: {
    canopy: [0xb6d8a6, 0xc1deb2, 0xaad19a],
    trunk: 0x9c8f7a,
    /** TASK-341: bare winter broadleaves in the Map colours. */
    twigs: [0xc9c0b3, 0xbdb4a6, 0xd2cabd],
    palmTrunk: 0xa8987a,
    /** TASK-513's seasonal trees in the Map colours, as light as the canopy. Autumn: yellows,
     * oranges and reds, and a yellow-green for the trees that turn late. Bare branches: bark a
     * step darker than the twigs, so a winter crown reads as a silhouette on the canvas. */
    autumn: [0xe8d27e, 0xebb56c, 0xe2906f, 0xd2d796],
    bark: [0xa39785, 0x988b78, 0xada291],
    /** Blossom on early-flowering fruit and ornamental trees: white and pale pink. */
    blossom: [0xf4f1ea, 0xf3d6df, 0xeec3d0],
  },
  /** TASK-341: Natural leaf colours per tree kit and season, three tones each; Vivid and Muted
   * derive from them. Winter broadleaves are bare: their twigs. */
  foliage: {
    round: {
      spring: [0x8fbf5a, 0x9ccc66, 0x7fb04d],
      summer: [0x5e8c3a, 0x6b9a45, 0x4f7d32],
      autumn: [0xc98a2e, 0xb5652a, 0xd6a53c],
      winter: [0x8a7f72, 0x7d7468, 0x968b7c],
    },
    spreading: {
      spring: [0x9bc463, 0x88b957, 0xa8cc70],
      summer: [0x5a8a3c, 0x66964a, 0x4e7a34],
      autumn: [0xd9a03a, 0xc4402e, 0xe0b34a],
      winter: [0x8c8274, 0x7f766a, 0x998e80],
    },
    columnar: {
      spring: [0xa3c96a, 0x95bf5e, 0xb0d27a],
      summer: [0x648f3e, 0x5a8538, 0x709a48],
      autumn: [0xe0c040, 0xd4ae38, 0xc99a30],
      winter: [0x908676, 0x857b6d, 0x9b9081],
    },
    palm: {
      spring: [0x7a9c44, 0x6a8f3a, 0x86a64e],
      summer: [0x6a8f3a, 0x7a9c44, 0x5e8232],
      autumn: [0x7a9040, 0x6c8638, 0x889a4a],
      winter: [0x6f8a3e, 0x7d9646, 0x627e36],
    },
    cone: {
      spring: [0x46744c, 0x4f7f53, 0x3f6b45],
      summer: [0x3f6b45, 0x46744c, 0x37603e],
      autumn: [0x3d6743, 0x44704a, 0x365e3d],
      winter: [0x37603f, 0x3d6644, 0x31573a],
    },
    cypress: {
      spring: [0x44683f, 0x4c7146, 0x3c5e3a],
      summer: [0x3c5e3a, 0x44683f, 0x355433],
      autumn: [0x3b5c39, 0x42653e, 0x345232],
      winter: [0x355434, 0x3c5c3a, 0x2f4c2f],
    },
    umbrella: {
      spring: [0x587d47, 0x628750, 0x4f7440],
      summer: [0x4f7440, 0x587d47, 0x46693a],
      autumn: [0x4d7140, 0x557a46, 0x45673a],
      winter: [0x476a3c, 0x4f7242, 0x405f36],
    },
  },
  /** TASK-135: tram track forms, apart from the railway palette in `rail-geometry.ts`. */
  tram: {
    // TASK-220: paved is grey stone (was 0xc4b9a8, a warm sand), apart from asphalt and ballast.
    beds: { grass: 0x9dbf88, paved: 0xbab5ab, ballast: 0x9e9c95 },
    sleeper: 0xc6c2b8,
    rail: 0x5b6266,
    groove: 0x4a5054,
    bedWidthM: 3.2,
    railWidthM: 0.16,
    sleeperSpacingM: 0.9,
    sleeperLengthM: 2.3,
    sleeperWidthM: 0.26,
  },
  // TASK-162: a neutral real asphalt gray (main: 0xaebdb8, green-gray) for the neutral canvas.
  asphalt: 0xacb0b3,
  /** TASK-295: airside paving, as roads in both appearances: concrete aprons, taxiways in the
   * road asphalt, runways a darker asphalt. */
  airside: { apron: 0xc9cbcc, taxiway: 0xacb0b3, runway: 0x8e9295 },
  /** TASK-298: aircraft from above (TASK-307's preview palette), and their ground shadow. */
  aircraft: {
    fuselage: 0xf7f9fb,
    wing: 0xb7c2cc,
    tailplane: 0xb7c2cc,
    fin: 0x31657f,
    engine: 0xf7f9fb,
    edge: 0x566474,
    disc: 0x365267,
  },
  /** TASK-315: jet bridges from above. */
  apron: { bridge: 0xb4bbc3, edge: 0x566474 },
  /** TASK-316: airside ground vehicles from above, by kind, with a cab or tank accent. */
  groundVehicle: {
    tug: { body: 0xe8e4db, accent: 0x46505a },
    baggage: { body: 0xf2c230, accent: 0x46505a },
    cart: { body: 0x9aa4ad, accent: 0x5b6670 },
    fuel: { body: 0xf3f4f5, accent: 0xc8372d },
    hydrant: { body: 0xf3f4f5, accent: 0x3f6f9a },
    catering: { body: 0xf3f4f5, accent: 0x2f7d4f },
    bus: { body: 0x2f6db5, accent: 0xeef2f6 },
    edge: 0x3a4550,
  },
  shadow: 0x303d3a,
  deckEdge: 0x6e817b,
  deckEdgeWidthM: 0.35,
  tunnelAlpha: 0.55,
  deckGhostAlpha: 0.35,
  marking: markingTheme.colors.lane,
  connector: 0x6f827a,
  selection: 0x007aff,
  // TASK-389: a dragged roundabout past the largest radius that fits (macOS system red).
  alert: 0xff3b30,
  route: 0x007aff,
  driving: 0x8e8e93,
  // TASK-111: pedestrians, darker than the paving; a warmer tone while waiting at a kerb.
  walker: { walking: 0x3d4a52, waiting: 0xb4683f },
  signalRed: 0xc95656,
  signalAmber: 0xe7a637,
  signalGreen: 0x30926c,
  // TASK-252: an unlit walk light, at a signal crossing no phase serves.
  signalDark: 0x3f4649,
  dividerWidthM: markingTheme.classes.residential.lane.widthM,
  pointRadiusM: 6,
  placeAlpha: 0.72,
  connectorRadiusM: 0.7,
  vehicleClasses: {
    car: { lengthM: 4.5, widthM: 1.8, heightM: 1.5, rearAxleM: 3.6, color: 0x30b0c7 },
    van: { lengthM: 5.5, widthM: 2, heightM: 2.2, rearAxleM: 4.5, color: 0xff9500 },
    truck: { lengthM: 12, widthM: 2.5, heightM: 3.5, rearAxleM: 7.8, color: 0xa2845e },
    bus: { lengthM: 12, widthM: 2.55, heightM: 3.2, rearAxleM: 8.65, color: 0xaf52de },
  } satisfies Record<
    VehicleClass,
    /** `rearAxleM` (TASK-540): from the front bumper to the (tandem's middle) rear axle, as the
     * TASK-533 bodies place their wheels; the drawn body turns about it (`VehiclePoses`). */
    { lengthM: number; widthM: number; heightM: number; rearAxleM: number; color: number }
  >,
  /** TASK-167: map label inks, the interface's (src/ui/app.css): `--ui-text-primary` for names,
   * `--ui-accent` for stations and stops, on a `--ui-bg-base` halo `haloPx` wide. */
  label: {
    street: 0x18202c,
    place: 0x18202c,
    station: 0x125dae,
    halo: 0xffffff,
    haloPx: 2,
  },
  vehicleDotRadiusPx: 1.65,
  vehiclePickRadiusPx: 8,
  detailZoom: 1.45,
  minZoom: 0.00001,
  maxZoom: 32,
} as const;

/** TASK-488: the width a waterway line is drawn at: its tagged `width`, else by class (a stream
 * can be jumped across, a river cannot). */
export function waterwayWidthM(feature: { widthM?: number; sub?: string }): number {
  return (
    feature.widthM ?? ({ river: 6, canal: 8 } as Record<string, number>)[feature.sub ?? ''] ?? 2
  );
}

/** TASK-488: piers, beaches and the like (land-cover.ts) are drawn over the water they reach
 * into; so is a dam mapped as an area. */
export const overWater = (feature: { kind: string; class: string; sub?: string }) =>
  feature.kind === 'area' &&
  feature.class === 'landuse' &&
  (feature.sub === 'pier' ||
    feature.sub === 'dam' ||
    !!landCoverTypes[feature.sub ?? '']?.overWater);

/** The order the flat ground draws its layers in, later over earlier: built land use, land cover
 * (its broad kinds, then the details drawn over them: land-cover.ts `layer`), water, what lies over
 * the water, parking, paths, buildings and lines. */
const contextOrder = {
  tree: -1,
  street_lamp: -1,
  elevator: -1,
  tree_row: -1,
  landuse: 0,
  green: 1,
  water: 2,
  parking: 3,
  building: 4,
  waterway: 5,
  rail: 6,
  tram: 7,
  city_wall: 4.6,
  city_gate: 4.7,
  // Map objects (query version 17): points and object lines draw in their own modules.
  wind_turbine: -1,
  structure: -1,
  power_tower: -1,
  power_portal: -1,
  power_pole: -1,
  power_substation: -1,
  power_transformer: -1,
  power_line: -1,
  monorail: -1,
  landform: -1,
  dam: 4.65,
  weir: 5.1,
  lock_gate: 5.2,
};

/** The line classes drawn as objects of their own (their group's module), never as a ground strip,
 * a terrain ground cut or a 2D context stroke. */
const objectLines = ['power_line', 'monorail', 'weir', 'dam', 'lock_gate', 'landform'] as const;
export type ObjectLine = (typeof objectLines)[number];
export const objectLineClasses: ReadonlySet<ContextLine> = new Set<ContextLine>(objectLines);
/** A context feature the context ground paths draw: an area, or a line of a ground class. */
export type GroundContextFeature =
  | Extract<ContextFeature, { kind: 'area' }>
  | (Extract<ContextFeature, { kind: 'line' }> & {
      class: Exclude<ContextLine, 'tree_row' | ObjectLine>;
    });
/** Whether a context feature is drawn by the context ground paths (2D context layer, 3D ground
 * strips, the terrain ground's cuts, trees' obstacles): areas and the ground lines, not points,
 * tree rows or object lines. */
export function groundFeature(f: ContextFeature): f is GroundContextFeature {
  if (f.kind === 'point') return false;
  if (f.kind === 'line') return f.class !== 'tree_row' && !objectLineClasses.has(f.class);
  return true;
}
export function contextRank(f: ContextFeature): number {
  if (f.kind === 'area' && f.sub === 'path') return 3.5;
  if (overWater(f)) return 2.5;
  if (f.kind === 'area' && (f.class === 'green' || f.class === 'landuse')) {
    const cover = landCoverTypes[f.sub ?? (f.class === 'green' ? 'grass' : '')];
    if (cover) return cover.layer === 2 ? 1.5 : 1;
  }
  return contextOrder[f.class];
}
/** Context features in drawing order (`contextRank`), and within a rank of land cover the larger
 * areas first, so a wetland in a wood or a pitch in a park lies on top. */
export function contextDrawOrder<T extends ContextFeature>(features: readonly T[]): T[] {
  const ranked = features.map((f, i) => ({
    f,
    i,
    rank: contextRank(f),
    size:
      f.kind === 'area' && (f.class === 'green' || f.class === 'landuse')
        ? Math.abs(ringArea(f.rings[0]!))
        : 0,
  }));
  ranked.sort((a, b) => a.rank - b.rank || b.size - a.size || a.i - b.i);
  return ranked.map((r) => r.f);
}
const ringArea = (ring: readonly { x: number; y: number }[]) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return sum / 2;
};

/** The colour an area is drawn in: its land cover's, its land use's, or its class's. */
export function areaColour(
  feature: Extract<ContextFeature, { kind: 'area' }>,
  palette: MapPalette,
  ground = false,
): number {
  if (feature.class === 'green' || feature.class === 'landuse') {
    const cover = landCoverOf(feature);
    if (cover) return palette.context[ground ? 'ground' : 'cover'][cover.key]!;
    if (feature.class === 'landuse')
      return palette.context.landuseSub[feature.sub ?? ''] ?? palette.context.landuse;
  }
  return palette.context[feature.class];
}

/** TASK-166: the map's canvas, land use and buildings for each appearance. Light is TASK-162's
 * palette. Dark (the chosen appearance, at every lighting preset, which then lights or darkens
 * it) follows Apple Maps' dark style: a near-black canvas, buildings a step lighter
 * than the ground, deep water and green, places as quiet tints of that ground, and paving toned
 * down from near-white. Roads, markings, rail, vehicles and street furniture keep their real
 * colours in both. */
export interface MapPalette {
  background: number;
  /** The ground place tints are mixed from (`placeColors`). */
  placeBase: number;
  /** Sidewalk and footway paving, and the step hatching. */
  walk: Record<'sidewalk' | 'footway' | 'steps', number>;
  /** Map label inks and their halo (TASK-167), each ink at least 4.5:1 on the canvas, the place
   * tints and the halo. */
  label: Record<'street' | 'place' | 'station' | 'halo', number>;
  context: Record<
    | 'building'
    | 'buildingEdge'
    | 'water'
    | 'green'
    | 'parking'
    | 'landuse'
    | 'wall'
    | 'wallEdge'
    | 'waterWall'
    | 'waterBank'
    | 'waterCoping'
    | 'waterEarth',
    number
  > & {
    landuseSub: Record<string, number>;
    cover: Record<string, number>;
    /** Land cover on the 3D ground (`LandCoverType.ground`): the dark map's in the dark. */
    ground: Record<string, number>;
  };
  buildings: Record<'pitchedRoof' | 'flatRoof' | 'window', number> & {
    walls: Record<string, number>;
    roofs: Record<string, number>;
  };
}
const darkBuilding = 0x3a3b3f,
  darkFlatRoof = 0x434448,
  darkPitchedRoof = 0x4a4241;
/** A material's dark variant: the dark base with a trace of the material's own hue. */
const darkMaterial = (base: number, colours: Record<string, number>) =>
  Object.fromEntries(Object.entries(colours).map(([k, c]) => [k, mixColor(base, c, 0.14)]));
export const mapPalettes: Record<'light' | 'dark', MapPalette> = {
  light: {
    background: style.background,
    placeBase: 0xffffff,
    walk: style.walk,
    label: style.label,
    context: style.context,
    buildings: style.buildings,
  },
  dark: {
    background: 0x222326,
    placeBase: 0x2b2c30,
    // Concrete in shade: a step below the asphalt so roads lead, light enough for pedestrians.
    walk: { sidewalk: 0x8c8981, footway: 0x7f7c75, steps: 0x9a978f },
    // Light inks on a halo darker than the canvas, so street names also read on the light asphalt:
    // the interface's dark text, and its dark accent (#4da3ff) lightened to read 5:1 on every
    // dark place tint, where the accent itself reads 3.7:1.
    label: { street: 0xe5e5e5, place: 0xe5e5e5, station: 0x99cbff, halo: 0x000000 },
    context: {
      building: darkBuilding,
      buildingEdge: 0x4d4e53,
      water: 0x1b3045,
      green: 0x223628,
      parking: 0x2e2f33,
      landuse: 0x26272a,
      landuseSub: {
        path: 0x2d2e31,
        residential: 0x27282b,
        commercial: 0x2a2729,
        retail: 0x2c2728,
        industrial: 0x28292c,
        substation: 0x2d2f33,
        railway: 0x29292b,
        construction: 0x2b2a27,
        apron: 0x3d3a35,
        pier: 0x3b3935,
        beach: 0x3a3527,
        dam: 0x1d2f22,
      },
      cover: landCoverColours('dark'),
      ground: landCoverColours('dark'),
      wall: 0x5a554b,
      wallEdge: 0x6d675b,
      waterWall: 0x4b4842,
      waterBank: 0x1d2f22,
      waterCoping: 0x5f5b53,
      waterEarth: 0x352f27,
    },
    buildings: {
      walls: darkMaterial(darkBuilding, style.buildings.walls),
      roofs: darkMaterial(darkFlatRoof, style.buildings.roofs),
      pitchedRoof: darkPitchedRoof,
      flatRoof: darkFlatRoof,
      window: 0x23282e,
    },
  },
};
