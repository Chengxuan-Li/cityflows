import { DataTexture, FloatType, NearestFilter, RGBAFormat } from 'three';
import { buildingThemes, type BuildingTheme } from '../../schema';
import type { BuildingVerdict, WallMaterial } from '../facade-style';
import type { ThemeRoofFinish } from '../roof-finish';
import { americasJapan } from './americas-japan';
import { continental } from './continental';
import { estates } from './estates';
import { uk } from './uk';
import type { ThemeKit, ThemedBuilding } from './extras';

// TASK-570: the Model city's design themes for generated towns (docs/tasks/TASK-570.md). A theme
// is data: the facade the Model city's building shader draws (style-looks.ts `modelThemed`, which
// reads it from one row of a small float texture, `themeTexture`), the roof finishes, the roof
// props, and an optional hook that adds the theme's own objects (chimney stacks, bay windows, water
// tanks, walls and fences) as instanced boxes and cylinders. A building carries its theme in
// `building:architecture` (src/schema `buildingThemes`); the Model city draws it only where the
// city opts in (`context.themes: 'tagged'`), never in Standard or another style. One file per group
// of themes; this file and the shader are shared and change only with the contract.

/** sRGB, 0xRRGGBB. */
export type Rgb = number;
/** Storeys counted from the first over the street storey: 0 is the first. */
export type Storeys = readonly number[];

/** What the Model city's shader draws on a themed building's walls. Metres; colours sRGB. */
export interface ThemeFacade {
  /** The walls where the map gives no `building:material` or `building:colour`: the finish the
   * shader textures (brick bond, ashlar, panels, metal, siding; facade-style.ts `wallMaterials`) and
   * the colours one of which each building takes by its seed. `halfTimber`: a timber frame drawn
   * over the render of the storeys above the street storey, in `trim`. */
  wall: { material: WallMaterial; colours: readonly Rgb[]; halfTimber?: boolean };
  /** The street storey: how tall, and how many mapped `building:levels` it spans (a ground floor
   * and an entresol under one rusticated base: 2). `shop` draws where the Model city's rules give
   * a shop (facade-style.ts `groundOf`), `base` elsewhere. `rusticated`: deep horizontal joints
   * every 0.45 m across it (refends, bossages). */
  ground: {
    heightM: number;
    levels: 1 | 2;
    shop: ThemeShop;
    base: ThemeBase;
    rusticated?: boolean;
  };
  /** The storey pitch where the map gives no levels; mapped levels win, within 2.8 to 4.2 m. */
  storeyM: number;
  windows: {
    /** Glass and frame, the opening's width; one window centred in each bay of about `bayM`, a whole
     * number of bays to each wall run. */
    widthM: number;
    bayM: number;
    /** Over the storey's floor; and the head's drop from the storey's top. */
    sillM: number;
    headM: number;
    /** The windows' height, times, on the first four storeys over the street storey (the last
     * repeats): an étage noble's taller windows. */
    heightScale?: readonly [number, number, number, number];
    frame: { widthM: number; colour: Rgb };
    /** Glazing bars: panes across and up (0 or 1: none). */
    panes: readonly [number, number];
    /** Storeys whose windows reach the floor (French windows). */
    french?: Storeys;
    /** A surround (architrave) `widthM` round each window in `trim`, and over it a cap `capM` tall:
     * a lintel band, a triangular pediment or a segmental arch. */
    surround?: { widthM: number; capM: number; cap: 'lintel' | 'pediment' | 'arch' };
  };
  /** Surrounds, string courses, cornice and quoins. */
  trim: Rgb;
  /** A string course `heightM` deep at the floor of every storey over the street storey. */
  courseM?: number;
  /** A cornice band `heightM` deep along the top of the wall, its shadow under it. */
  corniceM?: number;
  /** Quoins: alternating blocks `widthM` wide up each wall run's ends. */
  quoinM?: number;
  /** A rail across the French windows of these storeys (balconettes, French balconies). */
  balconettes?: Storeys;
  /** Continuous balconies along every street wall on these storeys, `top`: and on the top storey
   * (built by themes/extras.ts as instanced boxes within `balconyRadiusM`). */
  balconyLines?: {
    storeys: Storeys;
    top: boolean;
    depthM: number;
    rail: Rgb;
    slab: Rgb;
  };
  /** Shutters beside the windows (louvred leaves) or a lattice over them (kōshi), on `share` of
   * the windows, in one of the colours by the building. */
  shutters?: { kind: 'louvred' | 'lattice'; share: number; colours: readonly [Rgb, Rgb] };
}

/** A street storey of shops: units about `unitM` wide, glazed to `glazingM`, each under a fascia in
 * one of the colours (by the unit); `arched`: the openings under round arches; over the glazing to
 * the storey's top, small windows (an entresol) where it leaves 2 m. */
export interface ThemeShop {
  unitM: number;
  glazingM: number;
  fascia: readonly [Rgb, Rgb];
  frame: Rgb;
  arched?: boolean;
}

/** A street storey without shops: `base`, the windows of the storeys over it on a stone base, a
 * door in some bays; `void`, an open void deck (columns, the dark space behind); `garage`, a garage
 * door in each unit; `lattice`, timber lattice fronts (kōshi) with a door. */
export interface ThemeBase {
  kind: 'base' | 'void' | 'garage' | 'lattice';
  colour: Rgb;
  door: Rgb;
}

/** The roof: finishes and colours where the map gives no `roof:material` (roof-finish.ts), and
 * the Model city's roof props on it (roof-accessories.ts) as a share of the region's: chimneys,
 * dormers (on mansards one in each `dormerBayM`), roof windows. */
export interface ThemeRoof extends ThemeRoofFinish {
  items?: { chimney?: number; dormer?: number; window?: number; dormerBayM?: number };
}

export interface Theme {
  /** Absent: the building keeps the Model city's own facade (a theme not yet written). */
  facade?: ThemeFacade;
  roof?: ThemeRoof;
  /** The theme's own objects on one building near the camera (themes/extras.ts). */
  extras?: (building: ThemedBuilding, kit: ThemeKit) => void;
}

/** Every theme, by id: each group's file names its own (TypeScript checks that all are here). */
export const themes: Record<BuildingTheme, Theme> = {
  ...continental,
  ...estates,
  ...uk,
  ...americasJapan,
};

/** A theme's row in the shader's table (`themeTexture`), from 1; 0 is no theme. */
export const themeRow = (id: BuildingTheme) => buildingThemes.indexOf(id) + 1;

/** Something added to a building of a look, in numbers: `kind` names what (parts.ts `partKinds`, which
 * says what sizes it reads, metres), `share` how many of the buildings have it. */
export interface LookPart {
  kind: string;
  share: number;
  colour?: Rgb;
  [size: string]: unknown;
}
/** A look that is data alone and drawn as a theme is: a building type (src/earth/types), by its id. */
export interface Look extends Theme {
  id: string;
  parts?: readonly LookPart[];
}
const added: Look[] = [];
const addedAt = new Map<string, number>();
/** The wall's style has six bits for the row (facade-style.ts `styleBits.theme`). */
const ROWS = 64;

/** Adds looks behind the themes, in the order given. A wall names its look by the row, so the order is
 * to be the same in every worker and on the page, and all are to be there before the first
 * `themeTexture`. One that is there already stays. */
export function addLooks(list: readonly Look[]) {
  for (const look of list) {
    if (addedAt.has(look.id) || look.id in themes) continue;
    if (buildingThemes.length + 1 + added.length >= ROWS)
      throw new Error(`No row left in the table of looks for ${look.id}`);
    addedAt.set(look.id, added.length);
    added.push(look);
  }
}

const isTheme = (id: string): id is BuildingTheme => Object.hasOwn(themes, id);
/** The look of that id, a theme or one that was added; undefined for any other. */
export const lookNamed = (id: string | undefined): (Theme & Pick<Look, 'parts'>) | undefined =>
  id === undefined ? undefined : isTheme(id) ? themes[id] : added[addedAt.get(id) ?? -1];
/** Its row in the shader's table; 0, no theme, for an id that names none. No row leaves src/render3d:
 * what a building carries is the id. */
export const lookRow = (id: string) =>
  isTheme(id) ? themeRow(id) : addedAt.has(id) ? buildingThemes.length + 1 + addedAt.get(id)! : 0;

/** The look a building draws in the Model city: that of its type (`type`, an added look's id) where it
 * has one; else its theme where the city opts in; else none. */
export function themeOf(
  architecture: BuildingTheme | undefined,
  themed: boolean,
  type?: string,
): { id: string; theme: Theme } | undefined {
  const own = type === undefined ? undefined : added[addedAt.get(type) ?? -1];
  if (own) return { id: own.id, theme: own };
  if (!themed || !architecture) return undefined;
  return { id: architecture, theme: themes[architecture] };
}

/** A themed building's verdict (facade-style.ts): the theme draws its walls, so no new-flats
 * facade or penthouse, and a roof the map leaves open is guessed as for any older building. */
export const themedVerdict = (verdict: BuildingVerdict): BuildingVerdict => ({
  ...verdict,
  flats: undefined,
  roof: verdict.roof === 'flat' ? 'pitched' : verdict.roof,
});

/** The storeys the shader draws on a themed wall `wallH` tall (`modelStoreys`' themed branch): the
 * street storey's height, the storeys over it and their pitch. `levels`: mapped `building:levels`;
 * `elevated`: the wall stands on a lower part, with no street storey. */
export function themeLayout(
  facade: ThemeFacade,
  wallH: number,
  levels: number | undefined,
  elevated: boolean,
) {
  let streetH = elevated ? 0 : facade.ground.heightM;
  if (wallH - streetH < 3.1) streetH = Math.max(wallH - 0.4, 0);
  const avail = Math.max(wallH - streetH - 0.3, 0);
  const target =
    levels !== undefined
      ? avail / Math.max(1, levels - (streetH > 0.5 ? facade.ground.levels : 0))
      : facade.storeyM;
  const kMin = Math.ceil(avail / 4.2 - 0.01),
    kMax = Math.floor(avail / 2.8 + 0.01);
  const storeys =
    kMin <= kMax ? Math.min(kMax, Math.max(kMin, Math.floor(avail / target + 0.5))) : kMax;
  return { streetH, storeys, pitch: storeys > 0.5 ? Math.min(avail / storeys, 4.2) : 4.2 };
}

const mask = (storeys: Storeys | undefined, top = false) =>
  (storeys ?? []).reduce((m, s) => m | (1 << s), 0) | (top ? 256 : 0);
const wallCodes: Record<WallMaterial, number> = {
  brick: 1,
  render: 2,
  stone: 3,
  panel: 4,
  metal: 5,
  siding: 6,
  glass: 7,
};
const caps = { lintel: 0, pediment: 1, arch: 2 } as const;
const baseKinds = { base: 0, void: 1, garage: 2, lattice: 3 } as const;
const shutterKinds = { louvred: 1, lattice: 2 } as const;

/** How many vec4 texels a theme's row holds. The layout below and `modelThemed` (style-looks.ts)
 * read the same places. */
export const THEME_TEXELS = 11;

/** One theme's facade as `THEME_TEXELS` vec4s. */
export function themeTexels(f: ThemeFacade): number[] {
  const w = f.windows;
  const s = w.surround;
  const h = w.heightScale ?? [1, 1, 1, 1];
  const line = f.balconyLines;
  return [
    // 0: the wall, the street storey
    wallCodes[f.wall.material],
    f.wall.halfTimber ? 1 : 0,
    f.ground.heightM,
    f.ground.levels,
    // 1: storeys and windows
    f.storeyM,
    w.widthM,
    w.bayM,
    w.sillM,
    // 2
    w.headM,
    w.frame.widthM,
    Math.max(1, w.panes[0]),
    Math.max(1, w.panes[1]),
    // 3: the windows' heights by storey
    ...h,
    // 4: colours and the surround
    w.frame.colour,
    f.trim,
    s?.widthM ?? 0,
    s?.capM ?? 0,
    // 5: cap, courses, cornice, quoins
    s ? caps[s.cap] : 0,
    f.courseM ?? 0,
    f.corniceM ?? 0,
    f.quoinM ?? 0,
    // 6: masks of storeys
    mask(w.french),
    mask(f.balconettes),
    line ? mask(line.storeys, line.top) : 0,
    line?.rail ?? 0x2d3033,
    // 7: shutters
    f.shutters ? shutterKinds[f.shutters.kind] : 0,
    f.shutters?.share ?? 0,
    f.shutters?.colours[0] ?? 0,
    f.shutters?.colours[1] ?? 0,
    // 8: shops
    f.ground.shop.unitM,
    f.ground.shop.glazingM,
    f.ground.shop.fascia[0],
    f.ground.shop.fascia[1],
    // 9: the shops' frames, arches, rustication, the base
    f.ground.shop.frame,
    f.ground.shop.arched ? 1 : 0,
    f.ground.rusticated ? 1 : 0,
    baseKinds[f.ground.base.kind],
    // 10
    f.ground.base.colour,
    f.ground.base.door,
    0,
    0,
  ];
}

/** The shader's table: a row of `THEME_TEXELS` texels per theme (`themeRow`) and per added look
 * (`lookRow`), row 0 empty; those without a facade stay empty (the shader never reads them: their
 * walls carry no theme). */
export function themeTexture() {
  const rows = buildingThemes.length + 1 + added.length;
  const data = new Float32Array(THEME_TEXELS * 4 * rows);
  for (const id of [...buildingThemes, ...added.map((look) => look.id)]) {
    const facade = lookNamed(id)?.facade;
    if (facade) data.set(themeTexels(facade), lookRow(id) * THEME_TEXELS * 4);
  }
  const texture = new DataTexture(data, THEME_TEXELS, rows, RGBAFormat, FloatType);
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}
