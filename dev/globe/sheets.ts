// Prototype (not for main): the smallest form of the scoped sheets of note C. A world sheet, and
// one named region with a polygon that overrides some of its properties. A sheet fills what the
// facts leave open: a mapped height, floor count or roof shape is never overridden by a rule. A
// patch (patches.ts) wins over both, for the properties it sets.
import { childSeed, hashText, seedOfRef, unit } from '../../src/geo/seed';
import { storeyM } from '../../src/render3d/roofs';
import { countOf, laneRows, type LaneSheet, type LaneStreet } from './lanes';
import { inRange, type LevelRange } from './levels';
import {
  EXTENT,
  WORLD,
  lonLatToUnit,
  tilesRound,
  type BuildingFacts,
  type TileId,
} from './overture';
import type { PatchFile, PatchValues, PlacedPatch } from './patches';
import type { Level } from './select';

export const roofChoices = ['flat', 'gabled', 'hipped', 'pyramidal', 'mansard'] as const;
export type RoofChoice = (typeof roofChoices)[number];

/** Its rules for lanes are absent where the table's hold (lanes.ts). */
export interface Sheet extends Partial<LaneSheet> {
  /** The whole height, roof included, of a building with no height and no floor count. */
  'height.default': number;
  /** The same for an outbuilding (a garage, a shed, a small hut). */
  'height.outbuilding': number;
  /** A storey: a building with a floor count and no height is its floors times this, with the
   * roof on top. */
  'storey.height': number;
  /** The shares of the roof shapes of buildings with no mapped shape. */
  'roof.shape': Partial<Record<RoofChoice, number>>;
  /** From this footprint up, a building with no mapped shape has a flat roof. */
  'roof.flat-above-m2': number;
  /** The shares of the colours (`#rrggbb`) of roofs with no mapped colour; absent, the app's own
   * palette holds. This and the two below only paint (`paintRules`). */
  'roof.colour'?: Partial<Record<string, number>>;
  /** The same for walls. */
  'wall.colour'?: Partial<Record<string, number>>;
  /** The shares of the materials of walls with no mapped one, by OSM's names (`brick`). */
  'wall.material'?: Partial<Record<string, number>>;
  /** The share of urban land cover, off the water, that is built on and not among the footprints a
   * coarse tile (L2 to L5) has. The tile does not hold it: this stands in for it where no zoom-14
   * tile tells (coarse.ts `refined`). It only paints. */
  'urban.built-missing': number;
}
export type Property = keyof Sheet;

/** The values that paint a building and leave its shape alone, and the rule that fills each. */
export const paintRules = {
  roofColour: 'roof.colour',
  wallColour: 'wall.colour',
  wallMaterial: 'wall.material',
} as const satisfies Partial<Record<keyof PatchValues, Property>>;
export type PaintValue = keyof typeof paintRules;
const paintValues = Object.keys(paintRules) as PaintValue[];
const paints = new Set<string>([
  ...paintValues,
  ...Object.values(paintRules),
  'urban.built-missing' satisfies Property,
]);

export interface Region {
  name: string;
  /** Longitude and latitude, open ring. */
  polygon: [number, number][];
  sheet: Partial<Sheet>;
  /** The levels at which a rule of `sheet` holds; one that is not named holds at all of them. */
  levels?: Partial<Record<Property, LevelRange>>;
}

export interface Sheets {
  world: Sheet;
  region?: Region;
}

/** The world sheet: the heights are those the app's builder uses today (roofs.ts), the roof
 * shares a first guess.
 *
 * `urban.built-missing` is a rough estimate for the world from two German cities: the mean by urban
 * area, 13.9 %, of 53 squares (their plain mean is 12.9 %, and they go from 2.2 % at 14/8548/5693 to
 * 25.4 % at 14/8587/5547). A square is a zoom-14 tile, whose footprints on dry urban cover were
 * counted against those that zoom 12 has there (Overture 2026-12-16.0). They are the squares with a
 * twentieth or more of urban cover in four zoom-12 tiles, 12/2136/1423 and 12/2137/1423 in Freiburg,
 * 12/2145/1386 and 12/2146/1386 in Frankfurt: all 64 but 14/8544/5692 to 5695, 14/8545/5695,
 * 14/8548/5692, 14/8550/5694 and 14/8551/5692 to 5695. A built share published with the facts is to
 * take its place. */
export const worldSheet: Sheet = {
  'height.default': 10,
  'height.outbuilding': 3,
  'storey.height': 3,
  'roof.shape': { flat: 0.3, gabled: 0.55, hipped: 0.15 },
  'roof.flat-above-m2': 600,
  'urban.built-missing': 0.14,
};

const outbuildings = new Set([
  'garage',
  'garages',
  'shed',
  'hut',
  'carport',
  'roof',
  'greenhouse',
  'outbuilding',
  'kiosk',
  'toilets',
  'service',
  'allotment_house',
  'cabin',
  'stable',
  'sty',
  'cowshed',
]);

/** The sheets as they hold at a level: the region's rules whose range leaves it out are gone, so
 * the world's hold there. What reads sheets, `sheetKey` included, takes these. */
export function sheetsAt(sheets: Sheets, level: Level): Sheets {
  const { region } = sheets;
  if (!region?.levels) return sheets;
  const { levels, ...rest } = region;
  const sheet = Object.fromEntries(
    Object.entries(region.sheet).filter(([key]) => {
      const range = levels[key as Property];
      return !range || inRange(level, range);
    }),
  );
  return { ...sheets, region: { ...rest, sheet } };
}

const insideRing = (lon: number, lat: number, ring: readonly [number, number][]) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a[1] > lat !== b[1] > lat && lon < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0])
      hit = !hit;
  }
  return hit;
};

/** The sheet that holds at a place, and for each property the scope it came from. */
export interface Scope {
  sheet: Sheet;
  from: Record<Property, string>;
  region?: string;
  /** What it was made from, for an explanation (explain.ts): the version of each sheet. */
  sheets: Sheets;
}

export function scopeAt(sheets: Sheets, lon: number, lat: number): Scope {
  const sheet = { ...sheets.world };
  const from = Object.fromEntries(Object.keys(sheet).map((key) => [key, 'world'])) as Record<
    Property,
    string
  >;
  const region = sheets.region;
  if (!region || region.polygon.length < 3 || !insideRing(lon, lat, region.polygon))
    return { sheet, from, sheets };
  for (const key of Object.keys(region.sheet) as Property[]) {
    if (region.sheet[key] === undefined) continue;
    (sheet as Record<Property, unknown>)[key] = region.sheet[key];
    from[key] = region.name;
  }
  return { sheet, from, region: region.name, sheets };
}

/** The lanes that sheets give a street, both directions together, the count as a sheet has it, and the scope
 * that says so: what `lanesOf` (lanes.ts) comes to with `scopeAt`, from what is kept of the street. */
export function lanesAt(
  { world, region }: Sheets,
  { rule, oneWay, at: [lon, lat] }: Pick<LaneStreet, 'rule' | 'oneWay' | 'at'>,
) {
  const own = region?.sheet[rule];
  const isIn =
    own !== undefined && region!.polygon.length > 2 && insideRing(lon, lat, region!.polygon);
  const { count, holds, lanes } = countOf(rule, isIn ? own : world[rule], oneWay);
  return { lanes, count, scope: isIn && holds ? region!.name : 'world' };
}

/** Whether the region's polygon and a tile share ground. */
export function regionTouches(region: Region | undefined, tile: TileId) {
  if (!region || region.polygon.length < 3) return false;
  const span = WORLD / 2 ** tile.z;
  const x0 = tile.x * span,
    y0 = tile.y * span,
    x1 = x0 + span,
    y1 = y0 + span;
  const ring = region.polygon.map(([lon, lat]) => lonLatToUnit(lon, lat));
  if (ring.some(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)) return true;
  // A corner of the tile inside the polygon.
  const within = (px: number, py: number) => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!,
        b = ring[j]!;
      if (a[1] > py !== b[1] > py && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0])
        hit = !hit;
    }
    return hit;
  };
  if (within(x0, y0) || within(x1, y0) || within(x0, y1) || within(x1, y1)) return true;
  // An edge of the polygon across an edge of the tile.
  const cross = (ax: number, ay: number, bx: number, by: number, c: number[], d: number[]) => {
    const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
      Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
    return (
      o(ax, ay, bx, by, c[0]!, c[1]!) !== o(ax, ay, bx, by, d[0]!, d[1]!) &&
      o(c[0]!, c[1]!, d[0]!, d[1]!, ax, ay) !== o(c[0]!, c[1]!, d[0]!, d[1]!, bx, by)
    );
  };
  const edges = [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    for (const [ax, ay, bx, by] of edges)
      if (cross(ax!, ay!, bx!, by!, ring[i]!, ring[j]!)) return true;
  return false;
}

const stable = (value: unknown): string =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? `{${Object.keys(value)
        .sort()
        .map((key) => `${key}:${stable((value as Record<string, unknown>)[key])}`)
        .join(',')}}`
    : JSON.stringify(value);

const hashOf = (text: string) => hashText(text).toString(16).padStart(8, '0');

/** The version of one sheet's rules: a changed rule changes it. */
export const sheetVersion = (sheet: Partial<Sheet>) => hashOf(stable(sheet));
/** The version of one rule, by its value; a rule that a sheet leaves out has one too. */
export const ruleVersion = (value: Sheet[Property]) => hashOf(stable(value ?? null));
/** The version of a region's outline, which is drawn on the ground. */
export const outlineVersion = ({ polygon }: Region) => hashOf(stable(polygon));
/** The version of patches; of what they say of shapes alone, unless of all. Empty without any. */
export const patchVersion = (patches: readonly PlacedPatch[], paint = false) =>
  patchKey(paint ? patches.map(stable) : partsOf(patches, false));
/** The version of all rules and patches: whoever reads them says by it later what was read (tools.ts). It
 * is a hash of what they say, so an edit that is taken back gives the version from before. */
export function rulingVersion(
  sheets: Sheets,
  files: readonly Pick<PatchFile, 'header' | 'patches'>[] = [],
) {
  const all = [sheets, ...files.map(({ header, patches }) => ({ header, patches }))];
  // Through JSON, which leaves out what is undefined, as a region that was taken away.
  return hashOf(all.map((one) => stable(JSON.parse(JSON.stringify(one)))).join('|'));
}
/** Whether a rule only paints (`paintRules`). */
export const onlyPaints = (rule: Property) => paints.has(rule);

/** The version of the sheets as a tile sees them: the world sheet, and the region where it
 * touches the tile. A tile the region does not touch keeps its key when the region changes. */
export function sheetKey(sheets: Sheets, tile: TileId) {
  const text =
    stable(sheets.world) + (regionTouches(sheets.region, tile) ? stable(sheets.region) : '');
  return hashOf(text);
}

const pickKeys = <T extends object>(record: T, paint: boolean, among = paints) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => among.has(key) === paint)) as T;

/** The rules that a tile's own view and a coarse tile have nothing of in their shape: those that only
 * paint, and those for lanes, which the streets of the near detail alone read. */
const unshaped = new Set<string>([...paints, ...laneRows.map(({ rule }) => rule)]);

/** The sheets without some rules: those that only paint, unless others are named. */
function withoutPaint({ world, region }: Sheets, rules = paints): Sheets {
  if (!region) return { world: pickKeys(world, false, rules) };
  const { levels, ...rest } = region;
  const left = pickKeys(levels ?? {}, false, rules);
  return {
    world: pickKeys(world, false, rules),
    region: {
      ...rest,
      sheet: pickKeys(region.sheet, false, rules),
      ...(Object.keys(left).length > 0 && { levels: left }),
    },
  };
}

/** A patch with those of its values alone that only paint, or with the others alone; none if it has
 * none of them. */
const partOf = (patch: PlacedPatch, paint: boolean): PlacedPatch[] => {
  const set = pickKeys(patch.set, paint);
  return Object.keys(set).length ? [{ ...patch, set }] : [];
};
const partsOf = (patches: readonly PlacedPatch[], paint: boolean) =>
  patches.flatMap((patch) => partOf(patch, paint).map(stable));
/** What a patch says of a building's shape, if it says anything of that. */
export const shapesOf = (patch: PlacedPatch) => partOf(patch, false);
/** What patches add to the key of the sheets: nothing where there are none. */
const patchKey = (patches: readonly string[]) =>
  patches.length ? `+${hashOf(patches.join(''))}` : '';

/** `sheetKey` of all but the rules that leave the shape alone (`unshaped`), and the patches that touch
 * the tile but for what of them only paints: while it stays, so does a tile's geometry. */
export const shapeKey = (sheets: Sheets, tile: TileId, patches: readonly PlacedPatch[] = []) =>
  sheetKey(withoutPaint(sheets, unshaped), tile) + patchKey(partsOf(patches, false));

/** The rules that only the ground of coarse tiles reads. */
const coarseOnly = new Set<string>(['urban.built-missing' satisfies Property]);
/** `sheetKey` for the near detail: its colours are in its geometry, so all but `coarseOnly`. It reads
 * the buildings of the eight tiles beside its own too, but draws none of them: a region that touches
 * one of those and not the tile counts by what it says of shapes. `patches`: `PatchSet.round`. */
export function nearKey(sheets: Sheets, tile: TileId, patches: readonly PlacedPatch[] = []) {
  const { region } = withoutPaint(sheets);
  const beside =
    region !== undefined &&
    Object.keys(region.sheet).length > 0 &&
    !regionTouches(region, tile) &&
    tilesRound(tile).some((at) => regionTouches(region, at));
  return (
    sheetKey(withoutPaint(sheets, coarseOnly), tile) +
    (beside ? `~${hashOf(stable([region.polygon, region.sheet]))}` : '') +
    patchKey(patches.map(stable))
  );
}

/** The version of the rules and patches that only paint, as a tile sees them. `patches`: those that
 * touch the tile (patches.ts `PatchSet.at`). */
export function paintKey(
  { world, region }: Sheets,
  tile: TileId,
  patches: readonly PlacedPatch[] = [],
) {
  const own = regionTouches(region, tile) && region;
  return hashOf(
    stable(pickKeys(world, true)) +
      (own ? stable([own.name, own.polygon]) + stable(pickKeys(own.sheet, true)) : '') +
      partsOf(patches, true).join(''),
  );
}

/** What a tile's buildings are resolved from. */
export interface Ruling {
  sheets: Sheets;
  patches?: readonly PlacedPatch[];
}

/** Whether an edit changes colours and wall materials and nothing else, so that the tiles' own views
 * and boxes keep their geometry and are painted anew (palette.ts `repaint`). False where nothing
 * changed. The near detail has its colours in its geometry and is built again all the same. */
export function colourOnly(before: Ruling, after: Ruling): boolean {
  const shapeOf = ({ sheets, patches = [] }: Ruling) =>
    [stable(withoutPaint(sheets)), ...partsOf(patches, false)].join('|');
  const all = ({ sheets, patches = [] }: Ruling) => [sheets, ...patches].map(stable).join('|');
  return shapeOf(before) === shapeOf(after) && all(before) !== all(after);
}

/** One option by its share. Each option races with its own number for the building (the smallest
 * `-ln(u) / share` wins), so a changed share moves only buildings into or out of that option: no
 * third option's buildings change, as they would with ranges laid end to end. */
export function draw<T extends string>(
  seed: number,
  property: string,
  shares: Partial<Record<T, number>>,
) {
  const own = childSeed(seed, property);
  let best: T | undefined,
    least = Infinity;
  for (const option of Object.keys(shares).sort() as T[]) {
    const share = shares[option] ?? 0;
    if (!(share > 0)) continue;
    const u = unit(own, hashText(option)) + 2 ** -33;
    const time = -Math.log(u) / share;
    if (time < least) {
      least = time;
      best = option;
    }
  }
  return best;
}

export interface Why {
  value: string;
  /** `patch`: a patch file states it. `mapped`: the tiles state it. `rule`: a sheet filled it, so
   * it is an estimate. */
  source: 'patch' | 'mapped' | 'rule';
  rule?: Property;
  scope?: string;
  /** Of a patch: its file's header (licence, credit, source, date), and what it says of itself. */
  patch?: Pick<PlacedPatch, 'file' | 'evidence' | 'confidence'>;
  /** What stands where a patch won: the values it won over, the next best first. */
  lost?: Why[];
}

export interface Resolved {
  /** The whole height, where the building has one patched or mapped or takes the default. */
  heightM?: number;
  /** Floors for the app's builder. Without `heightM` it takes 3 m a storey and sets the roof on
   * top: the floors scaled by the sheet's storey height. With it, the rows of windows under that
   * height: patched floors, or the mapped ones where a patch gave the height the map lacks. */
  levels?: number;
  roofShape: string;
  /** It has no rule yet: patched, else mapped, else absent. */
  roofHeightM?: number;
  /** These three only paint (`resolvePaint`); absent, the app's own palette holds. */
  roofColour?: string;
  wallColour?: string;
  wallMaterial?: string;
  /** Height and roof shape are always explained, the other properties where a patch sets them, those
   * that only paint where a rule does too, and mapped floors where they stand under a patched height. */
  why: { height: Why; roof: Why } & Partial<
    Record<Exclude<keyof PatchValues, 'height' | 'roofShape'>, Why>
  >;
}

/** What `patches` set a property to, over the reason it would have without them; undefined where
 * none sets it. */
const patchedBy =
  (patches: readonly PlacedPatch[]) =>
  <K extends keyof PatchValues>(
    key: K,
    without: Why | undefined,
    show: (value: NonNullable<PatchValues[K]>) => string = String,
  ) => {
    const found = patches.flatMap(({ set, file, evidence, confidence }) => {
      const value = set[key];
      if (value === undefined) return [];
      const patch = {
        file,
        ...(evidence !== undefined && { evidence }),
        ...(confidence !== undefined && { confidence }),
      };
      return [{ value, why: { value: show(value), source: 'patch', patch } satisfies Why }];
    });
    const [won, ...others] = found.reverse();
    if (!won) return undefined;
    const lost = [...others.map(({ why }) => why), ...(without ? [without] : [])];
    return { value: won.value, why: { ...won.why, ...(lost.length && { lost }) } };
  };
const mapped = (value: string | undefined): Why | undefined =>
  value === undefined ? undefined : { value, source: 'mapped' };

export type Paint = Partial<Record<PaintValue, string>>;
const statedPaint = ({ roofColour, colour, material }: BuildingFacts): Paint => ({
  roofColour,
  wallColour: colour,
  wallMaterial: material,
});

/** The part of `resolve` that only paints: a colour or a material a patch sets, else the map's, else
 * a rule's. `why` tells of those a patch or a rule set. */
export function resolvePaint(
  facts: BuildingFacts,
  ref: string,
  { sheet, from }: Scope,
  patches: readonly PlacedPatch[] = [],
): { paint: Paint; why: Partial<Record<PaintValue, Why>> } {
  const patched = patchedBy(patches);
  const paint: Paint = {},
    why: Partial<Record<PaintValue, Why>> = {};
  const stated = statedPaint(facts);
  for (const key of paintValues) {
    const rule = paintRules[key],
      shares = sheet[rule];
    let without = mapped(stated[key]);
    if (!without && shares) {
      const drawn = draw(seedOfRef(ref), rule, shares);
      if (drawn !== undefined) without = { value: drawn, source: 'rule', rule, scope: from[rule] };
    }
    const own = patched(key, without);
    const value = own?.value ?? without?.value;
    if (value !== undefined) paint[key] = value;
    const reason = own?.why ?? (without?.source === 'rule' ? without : undefined);
    if (reason) why[key] = reason;
  }
  return { paint, why };
}

/** The rules a building's drawn values are asked of, whether they decide or not: a change of any
 * other leaves it as it is. `floors`: it has a floor count, from the map or a patch. `partFloors`:
 * so many of its parts have floors and no height. */
export function rulesRead(
  facts: BuildingFacts,
  areaM2: number,
  sheet: Sheet,
  { floors = facts.levels !== undefined, partFloors = 0 } = {},
): Property[] {
  const small = outbuildings.has(facts.sub ?? ''),
    read: Property[] = [];
  const storeys = facts.heightM === undefined && floors;
  if (storeys || partFloors) read.push('storey.height');
  if (facts.heightM === undefined && !storeys)
    read.push(small ? 'height.outbuilding' : 'height.default');
  if (!facts.roofShape) {
    read.push('roof.flat-above-m2');
    if (!small && areaM2 < sheet['roof.flat-above-m2']) read.push('roof.shape');
  }
  const stated = statedPaint(facts);
  for (const key of paintValues) if (stated[key] === undefined) read.push(paintRules[key]);
  return read;
}

const round = (n: number) => String(Math.round(n * 10) / 10);
const metres = (n: number) => `${round(n)} m`;

/** A building's drawn values: a patch's, else the map's, else a rule's. `patches` are those of this
 * building, a later one winning over an earlier (patches.ts, `PatchSet.at`). */
export function resolve(
  facts: BuildingFacts,
  ref: string,
  areaM2: number,
  scope: Scope,
  patches: readonly PlacedPatch[] = [],
): Resolved {
  const { sheet, from } = scope;
  const patched = patchedBy(patches);

  const patchedFloors = patched('levels', mapped(facts.levels?.toString()));
  const floors = patchedFloors?.value ?? facts.levels;
  let heightM: number | undefined, levels: number | undefined, height: Why;
  if (facts.heightM !== undefined) {
    heightM = facts.heightM;
    height = { value: metres(heightM), source: 'mapped' };
  } else if (floors !== undefined) {
    levels = (floors * sheet['storey.height']) / storeyM;
    height = {
      value: `${floors} floors × ${round(sheet['storey.height'])} m, roof on top`,
      source: 'rule',
      rule: 'storey.height',
      scope: from['storey.height'],
    };
  } else {
    const rule: Property = outbuildings.has(facts.sub ?? '')
      ? 'height.outbuilding'
      : 'height.default';
    heightM = sheet[rule];
    height = { value: metres(heightM), source: 'rule', rule, scope: from[rule] };
  }
  const patchedHeight = patched('height', height, metres);
  if (patchedHeight) heightM = patchedHeight.value;
  // Floors the map gives without a height hold under a patched one: the patch did not set them.
  const keptFloors = patchedHeight && facts.heightM === undefined ? facts.levels : undefined;
  if (heightM !== undefined) levels = patchedFloors?.value ?? keptFloors;
  const floorsWhy = patchedFloors?.why ?? mapped(keptFloors?.toString());

  let roofShape: string, roof: Why;
  if (facts.roofShape) {
    roofShape = facts.roofShape;
    roof = { value: roofShape, source: 'mapped' };
  } else if (areaM2 >= sheet['roof.flat-above-m2'] || outbuildings.has(facts.sub ?? '')) {
    roofShape = 'flat';
    roof = {
      value: 'flat',
      source: 'rule',
      rule: 'roof.flat-above-m2',
      scope: from['roof.flat-above-m2'],
    };
    if (areaM2 < sheet['roof.flat-above-m2'])
      roof = { value: 'flat (outbuilding)', source: 'rule', rule: 'height.outbuilding' };
  } else {
    roofShape = draw(seedOfRef(ref), 'roof.shape', sheet['roof.shape']) ?? 'flat';
    roof = { value: roofShape, source: 'rule', rule: 'roof.shape', scope: from['roof.shape'] };
  }
  const patchedShape = patched('roofShape', roof);

  const roofHeight = patched(
    'roofHeight',
    mapped(facts.roofHeightM === undefined ? undefined : metres(facts.roofHeightM)),
    metres,
  );
  const { paint, why: paintWhy } = resolvePaint(facts, ref, scope, patches);
  return {
    heightM,
    levels,
    roofShape: patchedShape?.value ?? roofShape,
    roofHeightM: roofHeight?.value ?? facts.roofHeightM,
    ...paint,
    why: {
      height: patchedHeight?.why ?? height,
      roof: patchedShape?.why ?? roof,
      ...(floorsWhy && { levels: floorsWhy }),
      ...(roofHeight && { roofHeight: roofHeight.why }),
      ...paintWhy,
    },
  };
}

/** How many of `after` differ from `before` in what is drawn, by ref. */
export function countChanges(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
) {
  let changed = 0;
  for (const [ref, value] of after) if (before.get(ref) !== value) changed++;
  return changed;
}

const named = <K extends string>(why: Partial<Record<K, Why>>, keys: readonly K[]) =>
  keys.flatMap((key) => {
    const own = why[key];
    return own ? [`${key}=${own.value}`] : [];
  });
/** How a building is drawn, as text: two that read the same are drawn the same. Its height, floors
 * and roof shape are always said; `shape`: what more of its shape is not as the map has it (assemble.ts
 * `drawnAs`). Of what paints it is named what a patch or a rule gave. */
export const saidOf = ({ why, ...r }: Resolved, shape: readonly string[] = []) =>
  [r.heightM ?? '', r.levels ?? '', r.roofShape, ...shape, ...named(why, paintValues)].join('|');
/** The height, the floors and the roof shape of such a text. */
export function bodyOf(drawn: string) {
  const [heightM, levels, roofShape] = drawn.split('|');
  const number = (text = '') => (text ? Number(text) : undefined);
  return { heightM: number(heightM), levels: number(levels), roofShape };
}
const isPaint = (part: string) => paints.has(part.split('=')[0]!);
/** What `saidOf` says of a building's shape alone. */
export const shapeAs = (drawn: string) =>
  drawn
    .split('|')
    .filter((part) => !isPaint(part))
    .join('|');
/** How a building is drawn (`saidOf`) and why, with other reasons for its paint. */
export const paintedAs = (
  was: { drawn: string; why: Resolved['why'] },
  why: Partial<Record<PaintValue, Why>>,
) => ({
  drawn: [
    ...was.drawn.split('|').filter((part) => !isPaint(part)),
    ...named(why, paintValues),
  ].join('|'),
  why: { ...pickKeys(was.why, false), ...why },
});

export { EXTENT };
