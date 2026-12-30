import { stream } from '../geo/seed';
import { Color } from 'three';
import type { City, RoofShape } from '../schema';
import { ruledKind, ruledRoof, type BuildingLook } from './building-look';
import { industrialKinds, isBigBox, type Age } from './facade-style';
import { tagTopM } from './roofs';

// TASK-541: what the model city's roofs are covered with. A roof's finish (clay tile, slate,
// concrete tile, standing-seam metal, asphalt shingle, copper; gravel, bitumen, membrane or a green
// roof when flat) and its colour come from the map where it says (`roof:material`,
// `roof:colour`), and otherwise from a small palette, picked by the building's seed and weighted
// by the city's roofing region. The model city's building shader (style-looks.ts) draws each
// finish's courses, seams or grain from them; the other styles never read them.

type Area = Extract<NonNullable<City['context']>['features'][number], { kind: 'area' }>;

/** The roofing tradition the guesses follow: red-brown clay tile in central Europe, slate in the
 * British Isles, asphalt shingle in North America, a neutral mix elsewhere. */
export type RoofRegion = 'tile' | 'slate' | 'shingle' | 'neutral';

const tileCountries = new Set(
  'de at ch li cz sk pl hu si hr it es pt fr be nl lu dk se no fi'.split(' '),
);

/** The city's region, from its country when the city carries one, otherwise from where it lies
 * (coarse boxes, as importers/country.ts infers a country). */
export function roofRegion(
  country: string | undefined,
  origin: { lon: number; lat: number } | undefined,
): RoofRegion {
  if (country) {
    if (country === 'gb' || country === 'ie') return 'slate';
    if (country === 'us' || country === 'ca') return 'shingle';
    return tileCountries.has(country) ? 'tile' : 'neutral';
  }
  if (!origin) return 'neutral';
  const { lon, lat } = origin;
  if (lon >= -10.7 && lon <= 1.8 && lat >= 49.8 && lat <= 61) return 'slate';
  if (lon >= -170 && lon <= -52 && lat >= 24 && lat <= 72) return 'shingle';
  if (lon >= -10 && lon <= 32 && lat >= 35 && lat <= 71) return 'tile';
  return 'neutral';
}

/** The finishes, as the shader reads them (`facade.y` on a surface without windows; 0 leaves the
 * surface to the style's own code). `glass` and `solar` are the roof windows and panels. */
export const finishes = {
  tile: 1,
  slate: 2,
  concrete: 3,
  metal: 4,
  shingle: 5,
  copper: 6,
  gravel: 7,
  bitumen: 8,
  membrane: 9,
  green: 10,
  glass: 11,
  solar: 12,
  plain: 13,
  ribbed: 14,
  /** TASK-546: a roof terrace round a penthouse: concrete pavers or timber decking. */
  pavers: 15,
  deck: 16,
} as const;
export type FinishName = keyof typeof finishes;
/** TASK-544: a finish's name by its code. */
export const finishNames = Object.fromEntries(
  Object.entries(finishes).map(([name, code]) => [code, name]),
) as Partial<Record<number, FinishName>>;

/** Colours per finish (sRGB). Muted, as a painted model's: the model city's building saturation
 * and tone curve take them down a little further. */
const palette: Record<Exclude<FinishName, 'plain'>, readonly number[]> = {
  tile: [0x9e4e37, 0xa95d3f, 0x924833, 0x85503d, 0xb16b4b, 0x7a4a3a, 0x9a5641],
  slate: [0x4b4e55, 0x565a61, 0x42464d, 0x5d6067],
  concrete: [0x6d6762, 0x7b5249, 0x58544f, 0x83786c],
  metal: [0x8e9397, 0x737a80, 0x50565c],
  shingle: [0x5b5957, 0x6f6b65, 0x76655a, 0x4c4f54, 0x665248],
  copper: [0x5f8574, 0x6b8f7e],
  gravel: [0xa9a6a0, 0xb8b4ac, 0xc6c2ba],
  bitumen: [0x5d5e61, 0x6a6a6b],
  membrane: [0xcfcbc3, 0xbfc0bd],
  green: [0x66785a, 0x6f7f5e, 0x748262],
  glass: [0x2c3640],
  solar: [0x1f2a3a, 0x252c38],
  ribbed: [0x9aa0a5, 0x8a9096, 0xb3b6b8, 0x6f7a82, 0x7d8a80, 0xa8a49a],
  pavers: [0xb9b4aa, 0xa8a39a, 0xc4beb2, 0x9e9a93],
  deck: [0x8a6a4c, 0x7a5f45, 0x9b7a58, 0x6f6458],
};
/** In the British Isles, plain clay tiles weather browner than central Europe's. */
const slateRegionTile = [0x8a5242, 0x7a4b3d, 0x94604b];

type Weights = Partial<Record<FinishName, number>>;
/** TASK-570: a design theme's roofs (themes/index.ts): the finishes by shape, and their colours,
 * where the map gives no `roof:material`; the region's for what it leaves out. */
export interface ThemeRoofFinish {
  pitched?: Weights;
  mansard?: Weights;
  flat?: Weights;
  colours?: Partial<Record<FinishName, readonly number[]>>;
}
const pitchedWeights: Record<RoofRegion, Weights> = {
  tile: { tile: 0.73, concrete: 0.1, slate: 0.07, metal: 0.08, copper: 0.02 },
  slate: { slate: 0.6, tile: 0.24, concrete: 0.1, metal: 0.05, copper: 0.01 },
  shingle: { shingle: 0.72, metal: 0.13, slate: 0.06, tile: 0.05, copper: 0.01, concrete: 0.03 },
  neutral: { tile: 0.42, slate: 0.2, concrete: 0.14, metal: 0.13, shingle: 0.1, copper: 0.01 },
};
const flatWeights: Record<RoofRegion, Weights> = {
  tile: { gravel: 0.52, bitumen: 0.26, membrane: 0.14, green: 0.08 },
  slate: { gravel: 0.46, bitumen: 0.36, membrane: 0.14, green: 0.04 },
  shingle: { gravel: 0.3, bitumen: 0.3, membrane: 0.35, green: 0.05 },
  neutral: { gravel: 0.51, bitumen: 0.29, membrane: 0.15, green: 0.05 },
};
/** TASK-544: the flat roofs not greened (`greenRoofOf` decides that). */
const bareFlatWeights = Object.fromEntries(
  Object.entries(flatWeights).map(([r, w]) => [
    r,
    Object.fromEntries(Object.entries(w).filter(([name]) => name !== 'green')),
  ]),
) as Record<RoofRegion, Weights>;
/** Mansards are slate or zinc; lean-tos, sheds' metal or felt. */
const mansardWeights: Weights = { slate: 0.55, metal: 0.3, tile: 0.15 };
const skillionWeights: Weights = { metal: 0.45, bitumen: 0.2, concrete: 0.15, tile: 0.2 };

/** OSM `roof:material` values, by the finish they draw as (flat or pitched). */
function mappedFinish(material: string, pitched: boolean): FinishName | undefined {
  switch (material) {
    case 'roof_tiles':
    case 'tile':
    case 'tiles':
    case 'clay':
    case 'ceramic':
      return 'tile';
    case 'slate':
    case 'stone':
      return 'slate';
    case 'concrete':
      return pitched ? 'concrete' : 'membrane';
    case 'metal':
    case 'metal_sheet':
    case 'tin':
    case 'zinc':
    case 'steel':
    case 'aluminium':
      return 'metal';
    case 'copper':
      return 'copper';
    case 'asphalt':
    case 'asphalt_shingle':
    case 'tar_paper':
    case 'bitumen':
    case 'roofing_felt':
      return pitched ? 'shingle' : 'bitumen';
    case 'wood':
    case 'wood_shingle':
      return 'shingle';
    case 'gravel':
    case 'pebbles':
      return 'gravel';
    case 'grass':
    case 'plants':
    case 'vegetation':
      return 'green';
    case 'glass':
    case 'acrylic_glass':
      return 'glass';
  }
  return undefined;
}

/** A hash of `seed` in [0, 1): the same building, the same roof. */
export const roofHash = stream('roof');

function pick(weights: Weights, u: number): FinishName {
  const entries = Object.entries(weights) as [FinishName, number][];
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let at = u * total;
  for (const [name, w] of entries) if ((at -= w) < 0) return name;
  return entries[entries.length - 1]![0];
}

/** A mapped colour in the model's key: its hue kept, its saturation and lightness held to what a
 * roof material shows. */
function mutedMapped(colour: string) {
  const c = new Color();
  try {
    c.setStyle(colour);
  } catch {
    return undefined;
  }
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(hsl.s, 0.42), Math.min(0.68, Math.max(0.18, hsl.l)));
  return c.getHex();
}

export interface RoofFinish {
  finish: FinishName;
  /** sRGB, 0xRRGGBB. */
  colour: number;
  /** In [0, 1): offsets the courses' per-tile tones, so neighbours differ. */
  tone: number;
}

/** TASK-543: sheds' and retail boxes' roofs, unless the map says: trapezoidal metal sheet on
 * most, a membrane or standing seams on the rest. */
const shedWeights: Weights = { ribbed: 0.75, membrane: 0.15, bitumen: 0.1 };
const boxWeights: Weights = { ribbed: 0.55, membrane: 0.35, gravel: 0.1 };
const shedPitchedWeights: Weights = { ribbed: 0.6, metal: 0.3, concrete: 0.1 };
/** TASK-546: an older shed's pitched roof (facade-style.ts ages it): the region's tile or slate on
 * most, sheet on the rest. */
const oldShedPitchedWeights: Record<RoofRegion, Weights> = {
  tile: { tile: 0.55, concrete: 0.2, ribbed: 0.25 },
  slate: { slate: 0.6, tile: 0.15, ribbed: 0.25 },
  shingle: { shingle: 0.3, metal: 0.35, ribbed: 0.35 },
  neutral: { tile: 0.4, concrete: 0.2, ribbed: 0.4 },
};

/** The direction of a ring's longest edge, as a fraction of a half turn in [0, 1). */
function longAxis(ring: readonly { x: number; y: number }[]) {
  let best = 0,
    angle = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l > best) [best, angle] = [l, Math.atan2(b.y - a.y, b.x - a.x)];
  }
  const t = angle / Math.PI;
  return t - Math.floor(t);
}

/** TASK-544: the flat roofs greened, as a share of those the age guess (facade-style.ts) makes
 * new, post-war or older: most often on new buildings in central Europe, where codes ask for
 * them, rarer in Britain and North America; seldom on sheds and retail boxes. */
const greenShare: Record<Age, number> = { modern: 0.38, postwar: 0.07, old: 0.03, none: 0.03 };
const greenRegion: Record<RoofRegion, number> = {
  tile: 1,
  slate: 0.45,
  shingle: 0.4,
  neutral: 0.6,
};

/** TASK-544: a flat roof's greening: extensive sedum (a thin mat, gravel round the edge) or, on
 * the odd large one, an intensive roof garden with shrubs; undefined for a bare roof. By region,
 * age guess, type and size, by `seed`; the map's `roof:material` wins (`grass`, `plants` or
 * `vegetation` green it, any other keeps it bare). */
export function greenRoofOf(
  piece: Pick<Area, 'roof'> & Partial<Pick<Area, 'sub'>>,
  areaM2: number,
  age: Age,
  region: RoofRegion,
  seed: number,
): 'extensive' | 'intensive' | undefined {
  const material = piece.roof?.material;
  const shed = industrialKinds.has(piece.sub ?? '') || isBigBox(piece.sub, areaM2, 10);
  if (material) {
    if (mappedFinish(material, false) !== 'green') return undefined;
  } else if (
    areaM2 < 60 ||
    roofHash(seed, 7) >= (shed ? 0.04 : greenShare[age]) * greenRegion[region]
  )
    return undefined;
  return !shed && areaM2 >= 250 && age !== 'old' && roofHash(seed, 8) < 0.15
    ? 'intensive'
    : 'extensive';
}

/** TASK-544: the chance a roof carries solar panels: high in central Europe (tile), lower in the
 * British Isles and North America (slate, shingle). On a pitched roof by how squarely its best
 * face turns to the sun (`facing`, the cosine from the sun's side; none under 0.45), on a flat
 * roof by its size; sheds, barns and retail boxes most, new blocks more. Mapped glass, green or
 * solar roofs and churches get none (a mapped solar roof is panels all over already). */
const solarRegion: Record<RoofRegion, number> = {
  tile: 0.24,
  slate: 0.09,
  shingle: 0.07,
  neutral: 0.13,
};
export function solarShare(
  region: RoofRegion,
  roof: {
    pitched: boolean;
    sub?: string | undefined;
    finish?: FinishName;
    areaM2: number;
    facing?: number;
    newer?: boolean;
  },
) {
  if (['glass', 'green', 'solar', 'pavers', 'deck'].includes(roof.finish ?? '')) return 0;
  const sub = roof.sub ?? '';
  if (['church', 'cathedral', 'chapel'].includes(sub)) return 0;
  const big =
    industrialKinds.has(sub) ||
    ['barn', 'farm_auxiliary'].includes(sub) ||
    isBigBox(sub, roof.areaM2, 10);
  let share = solarRegion[region] * (big ? 1.9 : roof.newer ? 1.3 : 1);
  if (roof.pitched) {
    const facing = roof.facing ?? 0;
    if (facing < 0.45) return 0;
    share *= facing > 0.85 ? 1.35 : 0.8;
    // TASK-546: a garage's or a supermarket's flat roof takes panels whatever its size.
  } else if (roof.areaM2 < (smallSolarKinds.has(sub) ? 12 : 150)) return 0;
  return Math.min(share, 0.75);
}

const smallSolarKinds = new Set(['garage', 'garages', 'carport', 'supermarket']);

/** TASK-546: a roof terrace round a penthouse: concrete pavers on three in five, timber decking on
 * the rest; the boards run along the building (the tone, as a ribbed roof's). */
export function terraceFinish(ring: readonly { x: number; y: number }[], seed: number): RoofFinish {
  const finish = roofHash(seed, 9) < 0.6 ? 'pavers' : 'deck';
  const colours = palette[finish];
  return {
    finish,
    colour: colours[Math.floor(roofHash(seed, 10) * colours.length)]!,
    tone: finish === 'deck' ? longAxis(ring) : roofHash(seed, 3),
  };
}

/** TASK-546: a penthouse's own flat roof, as other new flat roofs: green by `greenRoofOf`'s share
 * for a new block (its own draw), else gravel, bitumen or a dark membrane in mid and dark tones,
 * never the pale membrane. TASK-552: in the colours they read in, not only as named: a flat roof
 * faces the sun squarely, and the Model city's high-range sun and warm grade lift a mid grey on
 * it to a light tan (0x7f7b75 drew as #9e8774 in sunshine, as light as the pavement). Dark basalt
 * chippings and cool dark greys read mid and dark grey there; bitumen stays the darkest. TASK-555:
 * still warm grey to the owner (luma 90 to 110, red over blue); the grade and tone curve warm a
 * grey by about 25 in red less blue, so the inputs lean blue and dark: they draw neutral cool
 * dark grey (luma 55 to 67) and near black (bitumen 36 to 45), under the tiled and flat roofs
 * around them (85 to 185) in every Model city preset. */
const penthouseRoofs: Partial<Record<FinishName, readonly number[]>> = {
  gravel: [0x344152, 0x384556, 0x313e4f],
  bitumen: [0x252e3f, 0x293243],
  membrane: [0x2e3b4d, 0x2b384a],
};
export function penthouseRoofFinish(region: RoofRegion, seed: number, areaM2: number): RoofFinish {
  const green = greenRoofOf({ roof: undefined }, Math.max(areaM2, 60), 'modern', region, seed + 7);
  const finish: FinishName = green
    ? 'green'
    : pick({ gravel: 0.45, bitumen: 0.35, membrane: 0.2 }, roofHash(seed, 11));
  const colours = green ? palette.green : penthouseRoofs[finish]!;
  return {
    finish,
    colour: colours[Math.floor(roofHash(seed, 12) * colours.length)]!,
    tone: roofHash(seed, 13),
  };
}

/** TASK-546: a sawtooth's slopes (guessed-roofs.ts): the mapped `roof:material` where it names a
 * finish, else ribbed metal; the colour mapped or picked as `roofFinish` gives it. Not by the
 * shed's age: an older shed's tiles are for a gabled roof, not the teeth. */
export function sawtoothFinish(
  piece: Pick<Area, 'roof'> & Partial<Pick<Area, 'sub' | 'rings' | 'heightM' | 'levels'>>,
  region: RoofRegion,
  seed: number,
): RoofFinish {
  const finish = roofFinish(piece, 'skillion', region, seed);
  const mapped = piece.roof?.material ? mappedFinish(piece.roof.material, true) : undefined;
  return mapped ? finish : { ...finish, finish: 'ribbed' };
}

/** A roof's finish: the mapped material and colour where there are, else a pick by `seed`.
 * TASK-543: a shed's or a retail box's (facade-style.ts) roof is mostly ribbed metal; a ribbed
 * flat roof's tone carries the direction of its ribs, along the building's long side. TASK-570:
 * `theme`, a design theme's finishes and colours, in place of the region's where it names them. */
export function roofFinish(
  piece: Pick<Area, 'roof'> & Partial<Pick<Area, 'sub' | 'rings' | 'heightM' | 'levels'>>,
  shape: RoofShape,
  region: RoofRegion,
  seed: number,
  age?: Age,
  theme?: ThemeRoofFinish,
  look?: BuildingLook,
): RoofFinish {
  const pitched = shape !== 'flat';
  const mapped = piece.roof?.material ? mappedFinish(piece.roof.material, pitched) : undefined;
  const ring = piece.rings?.[0];
  const shed = industrialKinds.has(piece.sub ?? '');
  const box = !shed && !pitched && !!ring && isBigBox(piece.sub, ringArea(ring), tagTopM(piece));
  // TASK-544: with the building's age, a flat roof's greening follows `greenRoofOf`.
  const green =
    !pitched && age !== undefined && !!ring
      ? greenRoofOf(piece, ringArea(ring), age, region, seed)
      : undefined;
  const finish =
    mapped ??
    (green ? 'green' : undefined) ??
    (shed || box
      ? pick(
          pitched
            ? shed && age === 'old'
              ? oldShedPitchedWeights[region]
              : shedPitchedWeights
            : shed
              ? shedWeights
              : boxWeights,
          roofHash(seed, 1),
        )
      : undefined) ??
    pick(
      (!pitched ? theme?.flat : shape === 'mansard' ? theme?.mansard : theme?.pitched) ??
        (!pitched
          ? age !== undefined
            ? bareFlatWeights[region]
            : flatWeights[region]
          : shape === 'mansard'
            ? mansardWeights
            : shape === 'skillion'
              ? skillionWeights
              : pitchedWeights[region]),
      roofHash(seed, 1),
    );
  const colours =
    theme?.colours?.[finish] ??
    (finish === 'tile' && region === 'slate'
      ? slateRegionTile
      : palette[finish === 'plain' ? 'membrane' : finish]);
  const colour =
    (piece.roof?.colour ? mutedMapped(piece.roof.colour) : undefined) ??
    (!green && roofRuled(piece, look) ? ruledRoof(look, !pitched, seed) : undefined) ??
    colours[Math.floor(roofHash(seed, 2) * colours.length)]!;
  return {
    finish,
    colour,
    tone: finish === 'ribbed' && !pitched && ring ? longAxis(ring) : roofHash(seed, 3),
  };
}

/** Whether the rules' roof colours reach this building: the map gives its roof neither a colour nor a
 * material, and it is of a kind that follows the rules. */
export const roofRuled = (
  piece: Partial<Pick<Area, 'roof' | 'sub'>>,
  look: BuildingLook | undefined,
) =>
  !!look &&
  ruledKind(piece.sub) &&
  !(piece.roof?.colour && mutedMapped(piece.roof.colour) !== undefined) &&
  !(piece.roof?.material && mappedFinish(piece.roof.material, true));

function ringArea(ring: readonly { x: number; y: number }[]) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

/** The `facade` attribute's four values on a roof surface: the facade kind, the finish, the colour
 * packed as 0xRRGGBB (exact in a float) and the tone. */
export const finishFacade = (kind: number, { finish, colour, tone }: RoofFinish) => [
  kind,
  finishes[finish],
  colour,
  tone,
];
