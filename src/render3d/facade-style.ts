import { stream } from '../geo/seed';
import { Color } from 'three';
import type { Vec2 } from '../geo/vec2';
import type { City, RoofShape } from '../schema';
import { isBlock, outlineM2 } from '../render/building-height';
import { hasShapes, ruledKind, ruledShape, ruledWall, type BuildingLook } from './building-look';
import type { RoofRegion } from './roof-finish';
import type { ThemeFacade } from './themes';

// TASK-543: what the Model city's walls are. A building's wall finish and colour, its age and its
// street storey come from the map where it says and otherwise from rules on its type, size and
// land, by the building's seed, as roof-finish.ts picks roofs. They reach the Model city's
// building shader (style-looks.ts) in the walls' `uv`, which no style's material otherwise reads:
// `uv.x` the colour packed in 16 bits with the storey classes over it (`packStyleX`, TASK-544),
// `uv.y` the bits below. A surface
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
  /** TASK-544: a new apartment block's facade (`apartmentStyleOf`). */
  apartment: 16384,
  /** Its `ApartmentVariant` from bit 15. */
  apartmentVariant: 32768,
  /** Its cladding's accent tone, 0 to 7, from bit 17. */
  accent: 131072,
  /** A set-back top storey (`penthouseOf`): its walls glazed floor to ceiling. */
  penthouse: 1048576,
  /** TASK-546: a retail box (`isBigBox`): cladding, a fascia band in its brand's colour (`accent`,
   * `bigBoxBrand`), a glazed entrance on its first wall run. */
  bigBox: 2097152,
  /** TASK-570: a design theme draws the walls (themes/index.ts), its row in the shader's table in
   * the six bits from 14 (`themeRow`), where a new block's and a retail box's bits are otherwise:
   * a themed wall is neither. */
  themed: 4194304,
  theme: 16384,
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
  flatsBase: [0xe9e7e1, 0xdedbd3, 0xd2d0cb, 0xc8c3b8, 0xe4ddd0],
  /** TASK-546: new houses: white or anthracite render, timber boards, fibre-cement panels. */
  houseRender: [0xf1efea, 0xe9e7e2, 0xdcdad5, 0x55585b],
  houseTimber: [0x9c7a55, 0x8a6a4a, 0xb08d68, 0x6e5a48],
  houseCement: [0x5f6366, 0x7d8285, 0xa3a7a8],
  /** TASK-546: new sheds' sandwich panels and retail boxes' cladding: pale greys, the odd colour. */
  shedNew: [0xd6d7d5, 0xc9ccce, 0xe4e3df, 0xb3b8bb, 0x9aa2a8, 0x6f7b84],
  boxClad: [0xdedcd6, 0xcfd0cf, 0xe8e5de, 0xbfc2c3, 0xa7adb1],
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
  flatsBase: 'render',
  shedMetal: 'metal',
  shedPanel: 'panel',
  glass: 'glass',
  houseRender: 'render',
  houseTimber: 'siding',
  houseCement: 'panel',
  shedNew: 'metal',
  boxClad: 'metal',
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
/** TASK-544: the age a walls' style code carries (`wallStyle`). */
export const ageOfStyle = (code: number) =>
  (Object.keys(ages) as Age[])[Math.floor(code / styleBits.age) % 4]!;

/** The age guessed from what the map gives (it has no construction dates): a mapped concrete or
 * glass finish; a pitched roof, a dense centre and a small footprint for older; a tall or big
 * flat-roofed block for new; post-war the rest.
 *
 * TASK-546: houses and terraces are new in `newHouseShare` of cases, half of them where the map
 * gives them a flat roof; sheds and works get a band too (`shedAge`). The city data carries no
 * `start_date` (the importer keeps no dates), so no date can push a building either way. */
export function ageOf(
  outline: Outline,
  piece: Pick<Area, 'material'>,
  region: RoofRegion = 'neutral',
): Age {
  const sub = outline.sub ?? '';
  const shed = industrialKinds.has(sub);
  if (bareKinds.has(sub) && !shed) return 'none';
  const mapped = piece.material ? mappedMaterial(piece.material) : undefined;
  if (mapped === 'glass') return 'modern';
  if (mapped === 'panel') return 'postwar';
  const u = facadeHash(outline.seed, 5);
  if (shed) return shedAge(outline, mapped, u);
  if (houseKinds.has(sub)) {
    const flat = outline.pitched === false;
    const modern = flat ? 0.5 : outline.pitched === true ? 0.05 : newHouseShare;
    const old = flat ? (mapped === 'brick' || mapped === 'stone' ? 0.3 : 0.15) : 0.6;
    return u < old ? 'old' : u < old + modern ? 'modern' : 'postwar';
  }
  let old = outline.pitched === true ? 0.65 : outline.pitched === false ? 0.15 : 0.4;
  if (outline.built >= 0.4) old += 0.15;
  if (outline.areaM2 > 2000) old *= 0.4;
  if (outline.heightM > 25 && outline.pitched !== true) old = 0.05;
  if (mapped === 'brick' || mapped === 'stone') old = Math.max(old, 0.5);
  // TASK-544: flat-roofed apartment blocks are often new, most of all in central Europe.
  const flats = apartmentKinds.has(sub) && outline.pitched !== true && outline.heightM >= 9;
  const modern = flats
    ? newFlatsShare[region]
    : outline.pitched === true || outline.areaM2 < 400
      ? 0.03
      : outline.heightM >= 30
        ? 0.45
        : outline.areaM2 > 1500
          ? 0.3
          : 0.12;
  return u < old ? 'old' : u < old + modern ? 'modern' : 'postwar';
}

/** TASK-546: the share of houses and terraces that are new where the map says nothing of their
 * roof: about one in eight, as a city's housing stock built since 2000 runs. */
export const newHouseShare = 0.12;

/** TASK-546: a shed's or works' age: older brick halls (more in a dense town, under a mapped
 * pitched roof or brick walls), post-war concrete and sheet, new sandwich-panel halls (more on the
 * biggest footprints, the logistics sheds of the last decades). */
function shedAge(outline: Outline, mapped: WallMaterial | undefined, u: number): Age {
  let old = outline.pitched === true ? 0.45 : 0.22,
    modern = outline.pitched === true ? 0.15 : 0.33;
  if (outline.built >= 0.4) old += 0.15;
  if (outline.areaM2 > 5000) {
    old *= 0.5;
    modern += 0.2;
  }
  if (mapped === 'brick' || mapped === 'stone') [old, modern] = [Math.max(old, 0.7), 0.1];
  if (mapped === 'metal') old = Math.min(old, 0.08);
  return u < old ? 'old' : u < old + modern ? 'modern' : 'postwar';
}

/** A building's wall finish and colour: the mapped material and colour where there are, else a
 * pick by its seed from the region's mix; concrete panels on some post-war and new blocks.
 * TASK-546: sheds by their age (brick, concrete or sheet, sandwich panels), retail boxes clad, new
 * houses in render, timber or fibre cement. */
export function wallFinish(
  outline: Outline,
  piece: Pick<Area, 'colour' | 'material'>,
  region: RoofRegion,
  age: Age = 'none',
  flats = false,
  look?: BuildingLook,
): { material: WallMaterial; colour: number } {
  const mapped = piece.material ? mappedMaterial(piece.material) : undefined;
  const house = houseKinds.has(outline.sub ?? '');
  // TASK-544: new flats in pale render or fibre-cement under their accent panels.
  const panels = !house && age !== 'none' && age !== 'old' && facadeHash(outline.seed, 6) < 0.35;
  const shed = industrialKinds.has(outline.sub ?? '');
  const v = facadeHash(outline.seed, 8);
  const palette: Palette = mapped
    ? mappedPalette(mapped, region)
    : shed
      ? age === 'old'
        ? region === 'slate'
          ? v < 0.5
            ? 'brickStock'
            : 'brickRed'
          : region === 'shingle'
            ? 'brickUs'
            : 'brickRed'
        : age === 'modern'
          ? 'shedNew'
          : v < 0.55
            ? 'shedMetal'
            : 'shedPanel'
      : isBigBox(outline.sub, outline.areaM2, outline.heightM)
        ? 'boxClad'
        : flats
          ? 'flatsBase'
          : house && age === 'modern'
            ? pick({ houseRender: 0.5, houseTimber: 0.3, houseCement: 0.2 }, v)
            : panels
              ? 'panel'
              : pick(house ? houses[region] : blocks[region], facadeHash(outline.seed, 2));
  const list = colours[palette];
  const colour =
    (piece.colour ? mutedMapped(piece.colour) : undefined) ??
    (wallRuled(outline, piece, look) ? ruledWall(look, outline.seed) : undefined) ??
    list[Math.floor(facadeHash(outline.seed, 3) * list.length)]!;
  return { material: materialOf[palette], colour };
}

/** Whether the rules' wall colours, where they name any, reach this building: the map gives its
 * walls neither a colour nor a material, and it is of a kind that follows the rules. */
export const wallRuled = (
  outline: Pick<Outline, 'sub'>,
  piece: Pick<Area, 'colour' | 'material'>,
  look: BuildingLook | undefined,
) =>
  !!look?.wallColours.length &&
  ruledKind(outline.sub) &&
  !(piece.colour && mutedMapped(piece.colour) !== undefined) &&
  !(piece.material && mappedMaterial(piece.material));

/** Shutters, a central European habit: on most homes and on some older blocks that are not
 * shops or offices. */
export function hasShutters(outline: Outline, age: Age, region: RoofRegion) {
  if (region !== 'tile') return false;
  const sub = outline.sub ?? '';
  const u = facadeHash(outline.seed, 7);
  if (houseKinds.has(sub)) return age !== 'modern' && u < 0.65;
  return age === 'old' && mixedKinds.has(sub) && outline.heightM < 20 && u < 0.4;
}

/** TASK-544: residential blocks; and the share of the flat-roofed ones that are new, by region. */
const apartmentKinds = new Set(['apartments', 'residential']);
const newFlatsShare: Record<RoofRegion, number> = {
  tile: 0.32,
  slate: 0.22,
  shingle: 0.18,
  neutral: 0.22,
};

/** TASK-544: how a new apartment block's facade is made: window bays set back in deep reveals,
 * boxed out in frames, coloured panels beside them, or bands along the floors. */
export const apartmentVariants = ['recessed', 'projecting', 'panels', 'banded'] as const;
export type ApartmentVariant = (typeof apartmentVariants)[number];
export interface ApartmentStyle {
  variant: ApartmentVariant;
  /** The cladding's accent, 0 to 7 (anthracite, warm grey, terracotta, ochre, sage, timber,
   * petrol, white). */
  accent: number;
  /** Floor-to-ceiling windows with a French balcony in every other bay column, this one first
   * (0 or 1); every column when `allTall`. */
  tallParity: number;
  allTall: boolean;
  /** A set-back top storey on the roof (`penthouseOf` draws it). */
  penthouse: boolean;
}

/** TASK-544: a new residential block's look (post-2000): new (`ageOf`), flat-roofed, 9 m or more,
 * tagged apartments or residential, or an untagged block of the same size off commercial land
 * (half of those). Undefined for any other building. */
export function apartmentStyleOf(outline: Outline, age: Age): ApartmentStyle | undefined {
  const sub = outline.sub ?? 'yes';
  if (age !== 'modern' || outline.pitched === true || outline.heightM < 9) return undefined;
  const untagged =
    sub === 'yes' &&
    !outline.commercialLand &&
    outline.heightM <= 30 &&
    outline.areaM2 >= 200 &&
    outline.areaM2 <= 3000 &&
    facadeHash(outline.seed, 10) < 0.5;
  if (!apartmentKinds.has(sub) && !untagged) return undefined;
  const u = facadeHash(outline.seed, 11);
  return {
    variant: apartmentVariants[Math.floor(u * 4)]!,
    accent: Math.floor(facadeHash(outline.seed, 12) * 8),
    tallParity: facadeHash(outline.seed, 14) < 0.5 ? 0 : 1,
    allTall: facadeHash(outline.seed, 15) < 0.25,
    penthouse:
      outline.heightM >= 12 &&
      outline.areaM2 >= 200 &&
      outline.areaM2 <= 4000 &&
      facadeHash(outline.seed, 13) < 0.55,
  };
}

/** TASK-544: a storey pitch class, 0 to 7, for a target of 2.8 + 0.2 × class metres: offices 3.8 m;
 * older buildings 3.6 to 4 m, post-war 2.8 to 3 m, new 3.2 to 3.4 m, new flats 3 to 3.2 m, the
 * rest 3 to 3.4 m. The shader and `facadeLayout` both read it, so the storeys the facade draws
 * and the balconies on them agree. */
export function storeyClass(outline: Outline, office: boolean, age: Age, flats: boolean) {
  const u = facadeHash(outline.seed, 16);
  if (office) return 5;
  if (flats) return 1 + Math.floor(u * 2);
  if (age === 'old') return 4 + Math.floor(u * 3);
  if (age === 'postwar') return Math.floor(u * 2);
  if (age === 'modern') return 2 + Math.floor(u * 2);
  return 1 + Math.floor(u * 3);
}
/** TASK-544: a shop's street storey class, 0 to 3, for 4.1 + 0.3 × class metres. */
export const streetClass = (outline: Outline) => Math.floor(facadeHash(outline.seed, 17) * 4);

/** TASK-544: a wall's storeys as the Model city's shader lays them out (`modelStoreys`): the
 * street storey's height (a shop's; 0 for the rest), the number of storeys over it and their
 * pitch, the band under the eaves left over. `levels`: the mapped `building:levels`. */
export function facadeLayout(
  wallH: number,
  levels: number | undefined,
  shop: boolean,
  pitchClass: number,
  streetCls: number,
) {
  let streetH = 0;
  if (shop) {
    streetH = 4.1 + 0.3 * streetCls;
    if (wallH - streetH < 3.1) streetH = Math.max(wallH - 0.4, 0);
  }
  const avail = Math.max(wallH - streetH - 0.3, 0);
  const target =
    levels !== undefined
      ? avail / Math.max(1, levels - (streetH > 0.5 ? 1 : 0))
      : 2.8 + 0.2 * pitchClass;
  const kMin = Math.ceil(avail / 4.2 - 0.01),
    kMax = Math.floor(avail / 2.8 + 0.01);
  const storeys =
    kMin <= kMax ? Math.min(kMax, Math.max(kMin, Math.floor(avail / target + 0.5))) : kMax;
  return { streetH, storeys, pitch: storeys > 0.5 ? Math.min(avail / storeys, 4.2) : 4.2 };
}

/** TASK-544: a wall run's window bays as the shader lays them (`modelBays`, `modelApartment`):
 * their count and width, and where the first starts along the run. */
export function bayGrid(runL: number, age: Age, flats: boolean) {
  if (flats) {
    const n = runL >= 3 ? Math.max(1, Math.floor(runL / 3.6 + 0.5)) : 0;
    return { count: n, width: runL / Math.max(n, 1), start: 0 };
  }
  if (age === 'postwar' || age === 'modern') {
    const bay = age === 'postwar' ? 1.45 : 1.8;
    const n = Math.floor((runL - 1) / bay + 0.5);
    return { count: Math.max(n, 0), width: (runL - 1) / Math.max(n, 1), start: 0.5 };
  }
  const ww = age === 'old' ? 1.1 : 1.4,
    bay = age === 'old' ? 2.6 : 2.8;
  const n = Math.min(Math.floor(runL / bay + 0.5), Math.floor(runL / (ww + 0.7)));
  return { count: Math.max(n, 0), width: runL / Math.max(n, 1), start: 0 };
}

/** TASK-544: the colour as the walls' style carries it: 5, 6 and 5 bits of red, green and blue,
 * under the storey classes (bits 16 to 18 the pitch class, 19 and 20 the street class). */
export const packStyleX = (colour: number, pitchClass: number, streetCls: number) =>
  (((colour >> 19) & 31) << 11) +
  (((colour >> 10) & 63) << 5) +
  ((colour >> 3) & 31) +
  65536 * (pitchClass + 8 * streetCls);

/** TASK-544: a penthouse: a storey of `heightM` set back from the walls on a new block's flat roof,
 * an oriented box (centre, angle, width along (cos a, -sin a) and depth across), the roof round it
 * a terrace. Undefined where the block is not one (`apartmentStyleOf`), is under 12 m or has a
 * courtyard, or no box of 5 by 4.5 m or more fits 1.8 m in from every wall. Its walls are glass
 * nearly all along (the shader's `penthouse` bit); the walls under it stop a storey lower. */
export const penthouseM = 3.4;
export function penthouseOf(
  rings: readonly (readonly Vec2[])[],
  heightM: number,
  style: ApartmentStyle | undefined,
) {
  if (!style?.penthouse || rings.length !== 1 || heightM < 12) return undefined;
  const ring = rings[0]!;
  const n = ring.length - (ring[0]!.x === ring.at(-1)!.x && ring[0]!.y === ring.at(-1)!.y ? 1 : 0);
  if (n < 3 || n > 24) return undefined;
  // The smallest box round the outline along one of its walls.
  let best: { angle: number; x0: number; x1: number; y0: number; y1: number } | undefined;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 2) continue;
    const angle = -Math.atan2(b.y - a.y, b.x - a.x);
    const ux = Math.cos(angle),
      uy = -Math.sin(angle);
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (let k = 0; k < n; k++) {
      const p = ring[k]!;
      const u = p.x * ux + p.y * uy,
        v = -p.x * uy + p.y * ux;
      x0 = Math.min(x0, u);
      x1 = Math.max(x1, u);
      y0 = Math.min(y0, v);
      y1 = Math.max(y1, v);
    }
    if (!best || (x1 - x0) * (y1 - y0) < (best.x1 - best.x0) * (best.y1 - best.y0))
      best = { angle, x0, x1, y0, y1 };
  }
  if (!best) return undefined;
  const setback = 1.8;
  const L = best.x1 - best.x0,
    D = best.y1 - best.y0;
  const ux = Math.cos(best.angle),
    uy = -Math.sin(best.angle);
  // The outline's centroid in the box's frame.
  let area = 0,
    gx = 0,
    gy = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!;
    const cross = a.x * b.y - b.x * a.y;
    area += cross;
    gx += (a.x + b.x) * cross;
    gy += (a.y + b.y) * cross;
  }
  if (Math.abs(area) < 1e-6) return undefined;
  gx /= 3 * area;
  gy /= 3 * area;
  const centres = [
    { u: (best.x0 + best.x1) / 2, v: (best.y0 + best.y1) / 2 },
    { u: gx * ux + gy * uy, v: -gx * uy + gy * ux },
  ];
  // Along the block, three quarters of it at most; across, the depth less the terraces; smaller
  // where the outline is not a plain box, till one fits.
  for (const scale of [1, 0.85, 0.7, 0.6])
    for (const c of centres) {
      const w = scale * Math.min(L - 2 * setback, 0.75 * L),
        d = scale * (D - 2 * setback);
      if (w < 5 || d < 4.5) continue;
      // Off centre along the block by the seed's side, toward one end.
      const cu = c.u + ((L - 2 * setback - w) / 2) * (style.tallParity ? 0.5 : -0.5);
      const box = {
        x: cu * ux - c.v * uy,
        y: cu * uy + c.v * ux,
        angle: best.angle,
        w,
        d,
      };
      const corners = boxCorners(box);
      // Every corner and mid-wall point inside the outline, `setback` or more from its walls.
      const probes = corners.flatMap((p, i) => {
        const e = corners[(i + 1) % 4]!;
        return [p, { x: (p.x + e.x) / 2, y: (p.y + e.y) / 2 }];
      });
      if (probes.every((p) => insideRing(p, ring, n) && edgeDistance(p, ring, n) >= setback - 0.01))
        return { ...box, heightM: penthouseM };
    }
  return undefined;
}

/** TASK-544: an oriented box's corners, anticlockwise in the city's x/y. */
export function boxCorners(b: { x: number; y: number; angle: number; w: number; d: number }) {
  const ux = Math.cos(b.angle),
    uy = -Math.sin(b.angle);
  const vx = Math.sin(b.angle),
    vy = Math.cos(b.angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([s, t]) => ({
    x: b.x + (s! * b.w * ux + t! * b.d * vx) / 2,
    y: b.y + (s! * b.w * uy + t! * b.d * vy) / 2,
  }));
}

function insideRing(p: Vec2, ring: readonly Vec2[], n: number) {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

function edgeDistance(p: Vec2, ring: readonly Vec2[], n: number) {
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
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
export const facadeHash = stream('facade');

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

/** A retail box: a big low shop hall, flat-roofed in metal with plant on it. TASK-546: a store or
 * supermarket of 1,000 m² up to 9 m tall is one too (the discount supermarkets of 1,000 to
 * 1,800 m²); other shops and commercial halls from 2,500 m², as before. */
const boxKinds = new Set(['retail', 'supermarket', 'mall']);
export const isBigBox = (sub: string | undefined, areaM2: number, heightM: number) =>
  (boxKinds.has(sub ?? '') && areaM2 >= 1000 && heightM <= 9) ||
  (shopKinds.has(sub ?? '') && areaM2 >= 2500 && heightM <= 15);

/** TASK-546: a retail box's entrance on its wall run (`runL` long, the wall `wallH` tall): glazing
 * `widthM` wide and `heightM` tall in the run's middle under a fascia band `bandM` deep along the
 * top of every wall. The shader (style-looks.ts) draws them by the same numbers, and rooftops.ts
 * the canopy over the glazing and the sign over that. */
export const bigBoxEntrance = (wallH: number, runL: number) => {
  const bandM = Math.min(1.8, Math.max(1, 0.2 * wallH));
  return {
    widthM: Math.min(12, 0.4 * runL),
    heightM: Math.max(2.4, Math.min(4.2, wallH - bandM - 0.8)),
    bandM,
  };
};

/** TASK-546: a retail box's brand colour, 0 to 7 (red, blue, green, orange, yellow, purple,
 * teal, charcoal): its fascia band (the shader) and the sign over its entrance (rooftops.ts). */
export const bigBoxBrand = (seed: number) => Math.floor(facadeHash(seed, 26) * 8);
export const brandColours = [
  0xa8382f, 0x2d4f7a, 0x3f6e45, 0xc77a2e, 0xd2a93a, 0x5a3f6b, 0x2f6f6c, 0x3a3d42,
] as const;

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
  // A structure's building or part (importers/osm/structures.ts `plainSub`).
  'structure_chimney',
  'structure_chimney_idle',
  'structure_tower',
  'structure_water_tower',
  'structure_cooling',
  'structure_cooling_tower',
  'structure_cooling_tower_idle',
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
  // TASK-546: a retail box draws its own entrance and fascia.
  if (isBigBox(sub, outline.areaM2, outline.heightM)) return 'none';
  if (shopKinds.has(sub)) return 'shop';
  if (mixedKinds.has(sub) && outline.heightM >= 8) {
    const u = facadeHash(outline.seed, 1);
    if (outline.commercialLand ? u < 0.85 : outline.built >= 0.4 && u < 0.55) return 'shop';
  }
  return 'base';
}

/** TASK-546: what the Model city's roof guess (guessed-roofs.ts `guessRoof`) may put on a piece:
 * `mapped` the map gives its shape; `flat` it stays flat (a new block's facade, and its penthouse,
 * stand on a flat roof); `modern` a new house: flat or mono-pitch mostly; `pitched` the region's
 * pitched roofs wherever the guess's own kind and size rules allow. */
export type RoofCall = 'mapped' | 'flat' | 'modern' | 'pitched';
/** TASK-546: one decision the walls and the roof both read, so they cannot disagree: the age, a
 * new block's look and the roof call. A mapped pitched roof keeps its roof and the walls never
 * take the new-flats facade under it (`apartmentStyleOf` sees the mapped roof); where the walls
 * take that facade the guess keeps the roof flat. */
export interface BuildingVerdict {
  age: Age;
  flats: ApartmentStyle | undefined;
  roof: RoofCall;
}
export function buildingVerdict(
  outline: Outline,
  piece: Pick<Area, 'material'> & Partial<Pick<Area, 'roof' | 'sub' | 'rings'>>,
  region: RoofRegion,
  look?: BuildingLook,
): BuildingVerdict {
  const age = ageOf(outline, piece, region);
  let flats = apartmentStyleOf(outline, age);
  // A new block's facade stands under a flat roof: not where the rules give it another.
  const block =
    !!look &&
    (piece.rings
      ? isBlock(piece.sub, outlineM2(piece.rings))
      : isBlock(outline.sub, outline.areaM2));
  if (
    flats &&
    look &&
    hasShapes(look, block) &&
    ruledKind(outline.sub) &&
    !mappedRoofShape(piece.roof) &&
    ruledShape(look, outline.seed, block) !== 'flat'
  )
    flats = undefined;
  const roof: RoofCall = mappedRoofShape(piece.roof)
    ? 'mapped'
    : flats
      ? 'flat'
      : age === 'modern' && houseKinds.has(outline.sub ?? '')
        ? 'modern'
        : 'pitched';
  return { age, flats, roof };
}

/** TASK-546: the roof shape the map gives, or undefined. The importer files a roof's tags under a
 * shape even where the map gives none (`flat`, with `roof:material`, `roof:colour`, `roof:height`
 * or `roof:levels` but no `roof:shape`), and the city data cannot tell that from a mapped flat
 * roof (a schema change would). What it can tell: a flat roof never carries tiles, slates or
 * shingles, nor storeys or a height of its own; such a roof is unmapped and its shape is guessed.
 * A roof with only a colour stays a mapped flat roof. */
export function mappedRoofShape(roof: Area['roof'] | undefined): RoofShape | undefined {
  if (!roof?.shape || (roof as { unmapped?: true }).unmapped) return undefined;
  if (
    roof.shape === 'flat' &&
    ((roof.material !== undefined && pitchedMaterials.has(roof.material)) ||
      (roof.levels ?? 0) > 0 ||
      (roof.heightM ?? 0) > 0.5)
  )
    return undefined;
  return roof.shape;
}
const pitchedMaterials = new Set([
  'roof_tiles',
  'tile',
  'tiles',
  'clay',
  'ceramic',
  'slate',
  'asphalt_shingle',
  'wood_shingle',
  'wood',
  'shingle',
  'shingles',
]);

/** TASK-570: a theme's walls: the map's finish where it gives one, else the theme's material and
 * one of its colours by the building's seed. */
function themedFinish(
  outline: Outline,
  piece: Pick<Area, 'colour' | 'material'>,
  region: RoofRegion,
  facade: ThemeFacade,
): { material: WallMaterial; colour: number } {
  const mapped = piece.material ? mappedMaterial(piece.material) : undefined;
  const list = mapped ? colours[mappedPalette(mapped, region)] : facade.wall.colours;
  return {
    material: mapped ?? facade.wall.material,
    colour:
      (piece.colour ? mutedMapped(piece.colour) : undefined) ??
      list[Math.floor(facadeHash(outline.seed, 3) * list.length)]!,
  };
}

/** A wall's `uv` in the Model city: its colour and its bits. TASK-546: `verdict`, the building's
 * shared verdict (context.ts gives it; computed here otherwise). TASK-570: `theme`, the design
 * theme that draws its walls (its row in the shader's table and its facade), except on sheds,
 * works and retail boxes, which keep their own. */
export function wallStyle(
  outline: Outline,
  piece: Pick<Area, 'levels' | 'colour' | 'material'> & { roof?: Area['roof'] },
  elevated: boolean,
  region: RoofRegion,
  office = false,
  verdict: BuildingVerdict = buildingVerdict(outline, piece, region),
  theme?: { row: number; facade: ThemeFacade },
  look?: BuildingLook,
): [number, number] {
  const { age, flats } = verdict;
  if (
    theme &&
    !industrialKinds.has(outline.sub ?? '') &&
    !isBigBox(outline.sub, outline.areaM2, outline.heightM)
  ) {
    const { material, colour } = themedFinish(outline, piece, region, theme.facade);
    let code =
      styleBits.valid +
      styleBits.material * wallMaterials[material] +
      styleBits.age * ages[age] +
      styleBits.themed +
      styleBits.theme * theme.row;
    if (piece.colour || (piece.material && mappedMaterial(piece.material)))
      code += styleBits.mappedFinish;
    if (elevated) code += styleBits.elevated;
    else code += styleBits.ground * grounds[groundOf(outline) === 'shop' ? 'shop' : 'base'];
    if (piece.levels !== undefined) code += styleBits.mappedLevels;
    if (houseKinds.has(outline.sub ?? '')) code += styleBits.house;
    return [packStyleX(colour, 0, 0), code];
  }
  const { material, colour } = wallFinish(outline, piece, region, age, !!flats, look);
  let code =
    styleBits.valid + styleBits.material * wallMaterials[material] + styleBits.age * ages[age];
  if (piece.colour || (piece.material && mappedMaterial(piece.material)))
    code += styleBits.mappedFinish;
  const ground = elevated ? 'none' : groundOf(outline);
  if (elevated) code += styleBits.elevated;
  else code += styleBits.ground * grounds[ground];
  if (piece.levels !== undefined) code += styleBits.mappedLevels;
  if (houseKinds.has(outline.sub ?? '')) code += styleBits.house;
  if (hasShutters(outline, age, region)) code += styleBits.shutters;
  if (industrialKinds.has(outline.sub ?? '')) code += styleBits.industrial;
  if (flats)
    code +=
      styleBits.apartment +
      styleBits.apartmentVariant * apartmentVariants.indexOf(flats.variant) +
      styleBits.accent * flats.accent;
  else if (isBigBox(outline.sub, outline.areaM2, outline.heightM))
    code += styleBits.bigBox + styleBits.accent * bigBoxBrand(outline.seed);
  const x = packStyleX(colour, storeyClass(outline, office, age, !!flats), streetClass(outline));
  return [x + 65536 * 32 * (flats ? flats.tallParity + 2 * +flats.allTall : 0), code];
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
