import { Color } from 'three';
import type { Vec2 } from '../geo/vec2';
import type { City } from '../schema';
import type { RoofRegion } from './roof-finish';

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
  /** A `WallMaterial` from bit 1; 0 keeps the shader's own finishes. */
  material: 2,
  /** An `Age` from bit 4. */
  age: 16,
  ground: 64,
  /** Shutters beside the windows. */
  shutters: 256,
  /** The wall stands on a lower part, not the street: no street storey. */
  elevated: 1024,
  /** The storeys come from mapped `building:levels`, not a guess. */
  mappedLevels: 2048,
  /** A house: one front door, no shop. */
  house: 4096,
  /** The finish is the map's (`building:material` or `building:colour`). */
  mappedFinish: 8192,
  /** A shed or works: cladding, loading doors, a high strip of windows. */
  industrial: 512,
} as const;

/** The street storey: none (as the storeys above), shopfronts under a fascia, or a darker stone
 * base with the doors. */
export const grounds = { none: 0, shop: 1, base: 2 } as const;
export type Ground = keyof typeof grounds;

/** What a wall is faced with, as the shader reads it. */
export const wallMaterials = {
  brick: 1,
  render: 2,
  stone: 3,
  panel: 4,
  metal: 5,
  siding: 6,
  glass: 7,
} as const;
export type WallMaterial = keyof typeof wallMaterials;

/** The facade colours (sRGB), muted as a painted model's, by material and by the region's
 * building tradition: central Europe's pastel render (ochre, salmon, pale green, cream) and
 * sandstone, London stock and red brick and white stucco in Britain, red brick and brownstone
 * in the north-east of the United States. */
const colours = {
  renderPastel: [
    0xd8b779, 0xd9a084, 0xbccaa6, 0xece2c8, 0xe9d690, 0xe8e4da, 0xdcb4a8, 0xc2ccd0, 0xe2c99a,
    0xd7c4a4,
  ],
  stucco: [0xefeae0, 0xe9e2d0, 0xe4dccb, 0xd9d4c6],
  render: [0xe6dfcf, 0xd9cdb5, 0xcfc7b8, 0xe9e4d8, 0xd8b98f, 0xc9c3b5],
  brickRed: [0x9c4a33, 0xa95a3d, 0x8b4231, 0xb76a4c, 0x7f4734],
  brickStock: [0xc9ad7a, 0xbfa06c, 0xd0b88a, 0xb39566],
  brickUs: [0x9a4632, 0x8e3f2d, 0xa5533a, 0x87412f],
  sandstone: [0xc9b79a, 0xbfa88a, 0xa8705a, 0xd2c3a6],
  portland: [0xd3c8b2, 0xc8bca3, 0xdcd3c0],
  brownstone: [0x6b4535, 0x7a5040, 0x5f3c2d],
  limestone: [0xd6cdbb, 0xcfc6b2],
  panel: [0xb5b2aa, 0xa9a7a1, 0xc4c0b6, 0x8e8f8d],
  siding: [0xe9e6de, 0xb9c2c6, 0xd8cfae, 0x8a9a9e, 0xc9d3cf, 0xa9a28f],
  metal: [0xb8bcbf, 0x9aa3a8, 0x7d8a93],
  /** Sheds' cladding: grey and silver, and the makers' blue-grey, sage, cream and oxide red. */
  shedMetal: [0xb8bcbf, 0x9aa3a8, 0x7d8a93, 0x6f8a9a, 0xc9c3b0, 0x8a9a7a, 0x9b5a45, 0xd3d1ca],
  shedPanel: [0xc4c0b6, 0xb5b2aa, 0xd6d3ca],
  glass: [0x2f3742, 0x3a4652],
} satisfies Record<string, number[]>;
type Palette = keyof typeof colours;

type Mix = Partial<Record<Palette, number>>;
/** The finishes' shares by region, for blocks and for houses. */
const blocks: Record<RoofRegion, Mix> = {
  tile: { renderPastel: 0.7, brickRed: 0.12, sandstone: 0.1, panel: 0.08 },
  slate: { brickStock: 0.36, brickRed: 0.36, stucco: 0.2, portland: 0.08 },
  shingle: { brickUs: 0.6, brownstone: 0.18, limestone: 0.08, render: 0.06, panel: 0.08 },
  neutral: { render: 0.45, brickRed: 0.3, sandstone: 0.1, panel: 0.15 },
};
const houses: Record<RoofRegion, Mix> = {
  tile: { renderPastel: 0.8, brickRed: 0.2 },
  slate: { brickRed: 0.5, brickStock: 0.3, stucco: 0.2 },
  shingle: { siding: 0.65, brickUs: 0.35 },
  neutral: { render: 0.6, brickRed: 0.4 },
};
const materialOf: Record<Palette, WallMaterial> = {
  renderPastel: 'render',
  stucco: 'render',
  render: 'render',
  brickRed: 'brick',
  brickStock: 'brick',
  brickUs: 'brick',
  sandstone: 'stone',
  portland: 'stone',
  brownstone: 'stone',
  limestone: 'stone',
  panel: 'panel',
  siding: 'siding',
  metal: 'metal',
  shedMetal: 'metal',
  shedPanel: 'panel',
  glass: 'glass',
};

/** OSM `building:material` values, by the finish they draw as. */
function mappedMaterial(material: string): WallMaterial | undefined {
  switch (material) {
    case 'brick':
    case 'bricks':
    case 'clay':
      return 'brick';
    case 'plaster':
    case 'render':
    case 'stucco':
    case 'cement_block':
      return 'render';
    case 'stone':
    case 'sandstone':
    case 'limestone':
    case 'granite':
    case 'marble':
      return 'stone';
    case 'concrete':
    case 'reinforced_concrete':
    case 'panel':
      return 'panel';
    case 'metal':
    case 'steel':
    case 'aluminium':
    case 'metal_plates':
      return 'metal';
    case 'wood':
    case 'timber':
    case 'timber_framing':
    case 'timber_framed':
      return 'siding';
    case 'glass':
    case 'mirror':
      return 'glass';
  }
  return undefined;
}

/** The palette a mapped material draws from in a region. */
const mappedPalette = (material: WallMaterial, region: RoofRegion): Palette =>
  material === 'brick'
    ? region === 'shingle'
      ? 'brickUs'
      : 'brickRed'
    : material === 'render'
      ? region === 'tile'
        ? 'renderPastel'
        : region === 'slate'
          ? 'stucco'
          : 'render'
      : material === 'stone'
        ? region === 'slate'
          ? 'portland'
          : region === 'shingle'
            ? 'limestone'
            : 'sandstone'
        : material;

/** A mapped colour in the model's key: its hue kept, its saturation and lightness held to what a
 * painted or built wall shows. */
function mutedMapped(colour: string) {
  const c = new Color();
  try {
    c.setStyle(colour);
  } catch {
    return undefined;
  }
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(hsl.s, 0.45), Math.min(0.85, Math.max(0.2, hsl.l)));
  return c.getHex();
}

function pick(mix: Mix, u: number): Palette {
  const entries = Object.entries(mix) as [Palette, number][];
  let at = u * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [name, w] of entries) if ((at -= w) < 0) return name;
  return entries[entries.length - 1]![0];
}

/** A building's age as its facade shows it: older (narrow tall windows in surrounds, string
 * courses, a cornice), post-war (ribbon windows, panel joints) or new (storey-high glazing between
 * fins); none on sheds, garages and the like. */
export const ages = { none: 0, old: 1, postwar: 2, modern: 3 } as const;
export type Age = keyof typeof ages;

/** The age guessed from what the map gives (it has no construction dates): a mapped concrete or
 * glass finish; a pitched roof, a dense centre and a small footprint for older; a tall or big
 * flat-roofed block for new; post-war the rest. */
export function ageOf(outline: Outline, piece: Pick<Area, 'material'>): Age {
  const sub = outline.sub ?? '';
  if (bareKinds.has(sub)) return 'none';
  const mapped = piece.material ? mappedMaterial(piece.material) : undefined;
  if (mapped === 'glass') return 'modern';
  if (mapped === 'panel') return 'postwar';
  const u = facadeHash(outline.seed, 5);
  if (houseKinds.has(sub)) return u < 0.6 ? 'old' : 'postwar';
  let old = outline.pitched === true ? 0.65 : outline.pitched === false ? 0.15 : 0.4;
  if (outline.built >= 0.4) old += 0.15;
  if (outline.areaM2 > 2000) old *= 0.4;
  if (outline.heightM > 25 && outline.pitched !== true) old = 0.05;
  if (mapped === 'brick' || mapped === 'stone') old = Math.max(old, 0.5);
  const modern =
    outline.pitched === true || outline.areaM2 < 400
      ? 0.03
      : outline.heightM >= 30
        ? 0.45
        : outline.areaM2 > 1500
          ? 0.3
          : 0.12;
  return u < old ? 'old' : u < old + modern ? 'modern' : 'postwar';
}

/** A building's wall finish and colour: the mapped material and colour where there are, else a
 * pick by its seed from the region's mix; concrete panels on some post-war and new blocks. */
export function wallFinish(
  outline: Outline,
  piece: Pick<Area, 'colour' | 'material'>,
  region: RoofRegion,
  age: Age = 'none',
): { material: WallMaterial; colour: number } {
  const mapped = piece.material ? mappedMaterial(piece.material) : undefined;
  const house = houseKinds.has(outline.sub ?? '');
  const panels = !house && age !== 'none' && age !== 'old' && facadeHash(outline.seed, 6) < 0.35;
  const shed = industrialKinds.has(outline.sub ?? '');
  const palette = mapped
    ? mappedPalette(mapped, region)
    : shed
      ? facadeHash(outline.seed, 8) < 0.7
        ? 'shedMetal'
        : 'shedPanel'
      : panels
        ? 'panel'
        : pick(house ? houses[region] : blocks[region], facadeHash(outline.seed, 2));
  const list = colours[palette];
  const colour =
    (piece.colour ? mutedMapped(piece.colour) : undefined) ??
    list[Math.floor(facadeHash(outline.seed, 3) * list.length)]!;
  return { material: materialOf[palette], colour };
}

/** Shutters, a central European habit: on most homes and on some older blocks that are not
 * shops or offices. */
export function hasShutters(outline: Outline, age: Age, region: RoofRegion) {
  if (region !== 'tile') return false;
  const sub = outline.sub ?? '';
  const u = facadeHash(outline.seed, 7);
  if (houseKinds.has(sub)) return u < 0.65;
  return age === 'old' && mixedKinds.has(sub) && outline.heightM < 20 && u < 0.4;
}

/** What the rules read about a building outline. */
export interface Outline {
  sub: string | undefined;
  heightM: number;
  areaM2: number;
  /** A mapped roof of it or its parts is pitched (true), else flat (false); undefined where the
   * map gives no shape. */
  pitched?: boolean;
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
/** Sheds and works: clad walls, loading doors, metal roofs (roof-finish.ts), sawtooth roofs on
 * some (guessed-roofs.ts). */
export const industrialKinds = new Set([
  'industrial',
  'warehouse',
  'manufacture',
  'factory',
  'hangar',
  'storage',
]);

/** A retail box: a big low shop hall, flat-roofed in metal with plant on it. */
export const isBigBox = (sub: string | undefined, areaM2: number, heightM: number) =>
  shopKinds.has(sub ?? '') && areaM2 >= 2500 && heightM <= 15;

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
  piece: Pick<Area, 'levels' | 'colour' | 'material'>,
  elevated: boolean,
  region: RoofRegion,
): [number, number] {
  const age = ageOf(outline, piece);
  const { material, colour } = wallFinish(outline, piece, region, age);
  let code =
    styleBits.valid + styleBits.material * wallMaterials[material] + styleBits.age * ages[age];
  if (piece.colour || (piece.material && mappedMaterial(piece.material)))
    code += styleBits.mappedFinish;
  if (elevated) code += styleBits.elevated;
  else code += styleBits.ground * grounds[groundOf(outline)];
  if (piece.levels !== undefined) code += styleBits.mappedLevels;
  if (houseKinds.has(outline.sub ?? '')) code += styleBits.house;
  if (hasShutters(outline, age, region)) code += styleBits.shutters;
  if (industrialKinds.has(outline.sub ?? '')) code += styleBits.industrial;
  return [colour, code];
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
