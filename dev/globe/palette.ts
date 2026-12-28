// Prototype (not for main): the colours of a tile's walls and roofs, as rows of a small texture. A
// vertex carries the number of its row and no colour, so a rule or a patch that only paints
// (sheets.ts `colourOnly`) changes rows and leaves the geometry as it is.
//
// Each piece of a building (`buildingPieces`) has two rows, its walls' and its roof's. A row holds
// what the app bakes into its vertices (src/render3d/context.ts): the plain look's colour, and the
// Model look's wall style or roof finish. They are worked out here from a few facts of the piece,
// with the app's own rules, in the worker and on the page alike; `takeColours` checks them against
// what was baked. No DOM.
import {
  Color,
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
  type IUniform,
  type Material,
} from 'three';
import { featureSeed } from '../../src/geo/seed';
import { facadeKinds, footprint, outlineFacts, type SourceRange } from '../../src/render3d/context';
import { isElevator } from '../../src/render3d/elevators';
import {
  apartmentStyleOf,
  builtShare,
  buildingVerdict,
  packStyleX,
  penthouseOf,
  styleBits,
  wallMaterials,
  wallStyle,
  type Outline,
} from '../../src/render3d/facade-style';
import {
  finishes,
  roofFinish,
  terraceFinish,
  type RoofRegion,
} from '../../src/render3d/roof-finish';
import { buildingHeights, buildingPieces, tagTopM } from '../../src/render3d/roofs';
import { mapPalettes, style } from '../../src/render/style';
import type { ContextAreaFeature, RoofShape } from '../../src/schema/city';
import type { Pick as Picked } from './assemble';
import { repeats } from './cache';
import type { Packed } from './job-build';
import { unitToLonLat, type BuildingFacts, type TileFrame } from './overture';
import { indexed, shortNormals } from './pack';
import type { PlacedPatch } from './patches';
import { paintedAs, resolvePaint, scopeAt, type Paint, type Sheets } from './sheets';

/** Row 0 is empty: a vertex that has no row, as a box in a test. */
export const NO_ROW = 0;
/** The one row of every plinth. */
export const PLINTH_ROW = 1;
const FIRST_ROW = 2;
/** Rows side by side in the texture. */
export const ROWS_ACROSS = 512;

/** What the colours of a piece depend on, besides what paints it. */
interface PaintedPiece {
  /** A mapped part's own colour and material, which win over its building's. */
  own?: { colour?: string; material?: string };
  sub?: string;
  levels?: number;
  heightM?: number;
  minHeightM?: number;
  /** As mapped or by rule; its colour only where the piece is a mapped part. */
  roof?: ContextAreaFeature['roof'];
  /** As built: `flat` where the asked shape found no room. */
  shape: RoofShape;
  areaM2: number;
  /** Which way its longest wall runs, as a fraction of a half turn. */
  axis: number;
  /** A roof on posts: it has no walls. */
  canopy?: true;
  /** It stands on another piece, so it has no street storey. */
  raised?: true;
  /** A penthouse fits on it, should its walls be a new block's. */
  penthouse?: true;
}

/** A building's part in a `Painting`: plain data, sent and stored with the tile. */
export interface PaintedBuilding {
  ref: string;
  /** The first of its rows: a wall row and a roof row a piece, in the order of `pieces`. */
  first: number;
  /** What the map says of it, where its scope is asked for (longitude and latitude), and the paint
   * it has now: what its rows are worked out from again after an edit. */
  facts: BuildingFacts;
  at: [number, number];
  paint: Paint;
  /** `featureSeed`. */
  seed: number;
  /** As `facade.x` carries it. */
  kind: number;
  outline: Outline;
  pieces: PaintedPiece[];
}

/** The rows of a tile, and what they are worked out from. */
export interface Painting {
  /** `paintKey` of the rules it is painted by. */
  key: string;
  region: RoofRegion;
  buildings: PaintedBuilding[];
  /** The rows after the buildings': colours found in the mesh that no building's row holds, for
   * example an elevator shaft's. An edit does not reach them. */
  fixed: Float32Array;
  /** Four numbers a row; what they mean is said at `rowShader`. */
  texels: Float32Array;
}

const palette = mapPalettes.light;
const hexOf = (hex: number, times: number) => new Color(hex).multiplyScalar(times).getHex();
const plinthTexel = [
  packStyleX(0x8d8981, 0, 0),
  styleBits.valid + styleBits.material * wallMaterials.stone + styleBits.mappedFinish,
  -(hexOf(palette.context.buildingEdge, 0.55) + 1),
  0,
];

// --- The facts ------------------------------------------------------------------------------

/** What `buildContext` says of a piece it built (`roofs`). */
interface Built {
  outline: ContextAreaFeature;
  roof: ContextAreaFeature;
  topM: number;
  wallM?: number;
}

function longAxis(ring: readonly { x: number; y: number }[]) {
  let best = 0,
    angle = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > best) [best, angle] = [length, Math.atan2(b.y - a.y, b.x - a.x)];
  }
  const t = angle / Math.PI;
  return t - Math.floor(t);
}

function pieceOf(
  feature: ContextAreaFeature,
  piece: ContextAreaFeature,
  part: ContextAreaFeature | undefined,
  outline: Outline,
  built: Built | undefined,
): PaintedPiece {
  const { sub, levels, heightM, minHeightM } = piece;
  const canopy = sub === 'roof';
  const asked = piece.roof?.shape ?? 'flat';
  const pitched =
    asked !== 'flat' &&
    (built && !canopy
      ? built.topM > (built.wallM ?? 0)
      : buildingHeights(built?.roof ?? piece).roofM > 0);
  const shape = pitched ? asked : 'flat';
  const block =
    piece === feature && !canopy && shape === 'flat' && apartmentStyleOf(outline, 'modern');
  const roof = piece.roof && { ...piece.roof };
  if (roof && !part) delete roof.colour;
  return {
    ...(part && {
      own: {
        ...(part.colour && { colour: part.colour }),
        ...(part.material && { material: part.material }),
      },
    }),
    ...(sub !== undefined && { sub }),
    ...(levels !== undefined && { levels }),
    ...(heightM !== undefined && { heightM }),
    ...(minHeightM !== undefined && { minHeightM }),
    ...(roof && { roof }),
    shape,
    areaM2: footprint(piece.rings[0]!).areaM2,
    axis: longAxis(piece.rings[0]!),
    ...(canopy && { canopy }),
    ...(piece !== feature && (minHeightM ?? (canopy ? 3 : 0)) > 1 && { raised: true }),
    ...(block && penthouseOf(piece.rings, tagTopM(piece), block) && { penthouse: true }),
  };
}

/** The buildings of a tile as their rows need them, numbered from row `first` in the order they are
 * given: the same facts give a ref the same rows. `picks` go with `features`, one each. `roofs`: what
 * `buildContext` made of them, which saves working out the roofs' shapes. `keep` says which of the
 * features have rows at all; the others only count for how built up their neighbourhood is. */
export function paintedBuildings(
  frame: TileFrame,
  { features, picks }: { features: readonly ContextAreaFeature[]; picks: readonly Picked[] },
  {
    first = FIRST_ROW,
    roofs = [],
    keep,
  }: { first?: number; roofs?: readonly Built[]; keep?: ReadonlySet<ContextAreaFeature> } = {},
): PaintedBuilding[] {
  const built = builtShare(features.map(({ rings }) => footprint(rings[0]!)));
  let row = first,
    next = 0;
  return features.flatMap((feature, i) => {
    if (keep && !keep.has(feature)) return [];
    const pieces = buildingPieces(feature) as ContextAreaFeature[];
    const { kind, outline } = outlineFacts(feature, pieces, [], built);
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const { x, y } of feature.rings[0]!) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const { lon, lat } = unitToLonLat(
      frame.cx + (minX + maxX) / 2 / frame.mPerUnit,
      frame.cy + (minY + maxY) / 2 / frame.mPerUnit,
    );
    const building: PaintedBuilding = {
      ref: feature.ref!,
      first: row,
      facts: picks[i]!.facts,
      at: [lon, lat],
      paint: {
        ...(feature.roof?.colour && { roofColour: feature.roof.colour }),
        ...(feature.colour && { wallColour: feature.colour }),
        ...(feature.material && { wallMaterial: feature.material }),
      },
      seed: featureSeed(feature),
      kind,
      outline,
      pieces: pieces.map((piece, k) => {
        // An elevator has a shaft in place of a roof, and is not among `roofs`.
        const own =
          isElevator(piece) || roofs[next]?.outline !== feature ? undefined : roofs[next++];
        return pieceOf(feature, piece, feature.parts?.[k] as ContextAreaFeature, outline, own);
      }),
    };
    row += 2 * pieces.length;
    return [building];
  });
}

/** The row after a list's last. */
export const rowsAfter = (buildings: readonly PaintedBuilding[]) => {
  const last = buildings.at(-1);
  return last ? last.first + 2 * last.pieces.length : FIRST_ROW;
};

/** The rows of a building, by its ref: its walls' and its roof's, a piece each. */
export const rowsOf = ({ buildings }: Painting, ref: string) =>
  buildings
    .filter((building) => building.ref === ref)
    .flatMap(({ first, pieces }) =>
      pieces.map((_, i) => ({ wall: first + 2 * i, roof: first + 2 * i + 1 })),
    );

// --- The colours ----------------------------------------------------------------------------

/** The mean colour of a glass wall's panes in the Model look. */
const paneColour = 0x6b7594;
/** The colour in the first number of a wall's style (`packStyleX`). */
const hexOfStyle = (x: number) => {
  const rgb = x % 65536;
  const [r, g, b] = [rgb >> 11, (rgb >> 5) & 63, rgb & 31];
  return (
    (Math.round((r * 255) / 31) << 16) |
    (Math.round((g * 255) / 63) << 8) |
    Math.round((b * 255) / 31)
  );
};

const muted = (colour: string, base: number) =>
  new Color(base).lerp(new Color(colour), style.buildings.taggedColourStrength).getHex();
const listed = (colours: Record<string, number>, material: string | undefined) =>
  material !== undefined && Object.hasOwn(colours, material) ? colours[material] : undefined;
const officeOf = (kind: number) =>
  Math.floor(kind) >= facadeKinds.ribbon && Math.floor(kind) <= facadeKinds.stone;

/** The wall and the roof texel of a piece, as `buildContext` bakes them. */
function paintPiece(
  { kind, seed, outline }: PaintedBuilding,
  paint: Paint,
  piece: PaintedPiece,
  region: RoofRegion,
) {
  const { own, shape, areaM2, axis, canopy } = piece;
  const colour = own?.colour ?? paint.wallColour,
    material = own?.material ?? paint.wallMaterial;
  const roof: PaintedPiece['roof'] =
    piece.roof &&
    (own || !paint.roofColour ? piece.roof : { ...piece.roof, colour: paint.roofColour });
  // Of the outline only the area is read, and the longest wall, which is put right below.
  const ring = [
    { x: 0, y: 0 },
    { x: areaM2, y: 0 },
    { x: areaM2, y: 1 },
    { x: 0, y: 1 },
  ];
  const facts = {
    ...piece,
    rings: [ring],
    ...(colour !== undefined && { colour }),
    ...(material !== undefined && { material }),
    ...(roof && { roof }),
  };
  const { context, buildings } = palette;
  const wallColour = colour
    ? muted(colour, context.building)
    : (listed(buildings.walls, material) ?? hexOf(context.building, 0.96 + (seed % 9) / 100));
  const plainRoof = shape === 'flat' ? buildings.flatRoof : buildings.pitchedRoof;
  const roofColour = roof?.colour
    ? muted(roof.colour, plainRoof)
    : (listed(buildings.roofs, roof?.material) ?? plainRoof);

  const verdict = buildingVerdict(outline, facts, region);
  const walls = wallStyle(outline, facts, !!piece.raised, region, officeOf(kind), verdict);
  const wall = [...walls, -(wallColour + 1), kind];
  if (canopy || Math.floor(kind) >= facadeKinds.church)
    return { wall, roof: [0, kind, roofColour + 1, 0] };
  const terrace = piece.penthouse && !!verdict.flats?.penthouse;
  const { finish, ...finished } = terrace
    ? terraceFinish(ring, outline.seed)
    : roofFinish(facts, shape, region, outline.seed, verdict.age);
  const along = finish === 'deck' || (finish === 'ribbed' && shape === 'flat');
  const tone = along ? axis : finished.tone;
  return { wall, roof: [finishes[finish], finished.colour, roofColour + 1, tone] };
}

type Facts = Pick<Painting, 'buildings' | 'region' | 'fixed'>;

/** The rows that no building has; the buildings' are still to be painted. */
function bareRows({ buildings, fixed }: Facts) {
  const after = rowsAfter(buildings);
  const texels = new Float32Array(after * 4 + fixed.length);
  texels.set(plinthTexel, PLINTH_ROW * 4);
  texels.set(fixed, after * 4);
  return texels;
}

/** Writes a building's rows. */
function paintBuilding(
  texels: Float32Array,
  building: PaintedBuilding,
  paint: Paint,
  region: RoofRegion,
) {
  building.pieces.forEach((piece, i) => {
    const { wall, roof } = paintPiece(building, paint, piece, region);
    texels.set([...wall, ...roof], (building.first + 2 * i) * 4);
  });
}

function paintRows(facts: Facts) {
  const texels = bareRows(facts);
  for (const building of facts.buildings)
    paintBuilding(texels, building, building.paint, facts.region);
  return texels;
}

/** Buildings painted as their facts say. `key`: the `paintKey` of the rules the facts come from. */
export function paintingOf(
  key: string,
  region: RoofRegion,
  buildings: PaintedBuilding[],
): Painting {
  const facts = { region, buildings, fixed: new Float32Array(0) };
  return { key, ...facts, texels: paintRows(facts) };
}

/** Buildings painted between two pauses of `repaintSteps`. */
const STEP = 32;

/** Paints a tile by other rules and patches, in place; the shapes they would give are not looked at
 * (`colourOnly` says whether that is all right). `sheets` as they hold at the tile's level
 * (`sheetsAt`), `key` their `paintKey`. `picks`, if given, are the tile's: they tell from then on
 * why each building has the colours it has. Gives how many of those are drawn otherwise than before.
 *
 * It pauses after every few buildings, so that the work can go over several frames. Nothing of the
 * painting or the picks changes before the last step, which changes all of it. */
export function* repaintSteps(
  painting: Painting,
  picks: readonly Picked[],
  sheets: Sheets,
  key: string,
  patches: readonly PlacedPatch[] = [],
): Generator<void, number> {
  const patchesOf = new Map<string, PlacedPatch[]>();
  for (const patch of patches) {
    const list = patchesOf.get(patch.ref);
    if (list) list.push(patch);
    else patchesOf.set(patch.ref, [patch]);
  }
  const { buildings, region } = painting;
  const texels = bareRows(painting);
  const resolved: { paint: Paint; now?: ReturnType<typeof paintedAs> }[] = [];
  let changed = 0;
  for (const [i, building] of buildings.entries()) {
    const { ref, facts, at } = building;
    // One object's outlines are told apart by a number after its ref (assemble.ts).
    const own = patchesOf.get(ref.replace(/#\d+$/, ''));
    const { paint, why } = resolvePaint(facts, ref, scopeAt(sheets, ...at), own);
    paintBuilding(texels, building, paint, region);
    const pick = picks[i];
    const now = pick?.ref === ref ? paintedAs(pick, why) : undefined;
    if (now && now.drawn !== pick!.drawn) changed++;
    if (resolved.push({ paint, ...(now && { now }) }) % STEP === 0) yield;
  }
  // All the working out is done: what is left is short however many buildings there are.
  resolved.forEach(({ paint, now }, i) => {
    buildings[i]!.paint = paint;
    if (now) Object.assign(picks[i]!, now);
  });
  painting.key = key;
  // The texture reads these very numbers (`rowTexture`).
  painting.texels.set(texels);
  return changed;
}

/** `repaintSteps`, all at once. */
export function repaint(...args: Parameters<typeof repaintSteps>): number {
  const steps = repaintSteps(...args);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Buildings that speak for all those of a tile's towns (coarse.ts `townOf`). */
export interface Town {
  painting: Painting;
  /** How much of the tile's footprints each of them stands for. */
  weights: number[];
  /** What each shows from the side, on the mean over all sides, to its footprint. */
  sides: number[];
}
type Rgb = [number, number, number];

/** What a town looks like from afar, on the mean over its buildings (linear colours). */
export interface TownLook {
  /** Its roofs by their area and its walls by theirs, as the Model look draws them. */
  roof: Rgb;
  wall: Rgb;
  /** Its roofs in the plain look. */
  plainRoof: Rgb;
  /** Its walls seen from the side, to its footprints. */
  sides: number;
}

const meanOf = (parts: readonly { hex: number; share: number }[]) => {
  const sum: Rgb = [0, 0, 0],
    colour = new Color();
  let all = 0;
  for (const { hex, share } of parts) {
    colour
      .setHex(hex)
      .toArray()
      .forEach((v, ch) => (sum[ch]! += v * share));
    all += share;
  }
  return sum.map((v) => v / (all || 1)) as Rgb;
};

export function townLook({ painting, weights, sides }: Town): TownLook {
  const { buildings, texels } = painting;
  const pieces = buildings.flatMap(({ first, pieces: { length } }, i) =>
    Array.from({ length }, (_, k) => {
      const at = (first + 2 * k) * 4;
      const [styleX, style, wall, kind] = texels.subarray(at, at + 4) as unknown as number[] as [
        number,
        number,
        number,
        number,
      ];
      const [finish, tint, roof] = texels.subarray(at + 4, at + 7) as unknown as Rgb;
      const share = weights[i]! / length;
      const material = Math.floor(style / styleBits.material) % 8;
      return {
        share,
        side: share * sides[i]!,
        roof: finish > 0 ? tint : roof - 1,
        plainRoof: roof - 1,
        wall:
          // As `cfPlainRow` has it.
          material === wallMaterials.glass || Math.floor(kind + 0.01) === facadeKinds.curtain
            ? paneColour
            : material > 0
              ? hexOfStyle(styleX)
              : Math.abs(wall) - 1,
      };
    }),
  );
  const total = (of: 'share' | 'side') => pieces.reduce((sum, piece) => sum + piece[of], 0);
  return {
    roof: meanOf(pieces.map(({ roof: hex, share }) => ({ hex, share }))),
    wall: meanOf(pieces.map(({ wall: hex, side: share }) => ({ hex, share }))),
    plainRoof: meanOf(pieces.map(({ plainRoof: hex, share }) => ({ hex, share }))),
    sides: total('side') / (total('share') || 1),
  };
}

/** About how many bytes plain data takes in memory, by how V8 keeps it with compressed pointers: a
 * head and a word a field, and its numbers that are no small integers and its texts beside it. */
function weightOf(value: unknown): number {
  if (typeof value === 'string') return 12 + value.length;
  if (typeof value === 'number')
    return Number.isInteger(value) && Math.abs(value) < 2 ** 30 ? 0 : 12;
  if (typeof value !== 'object' || value === null) return 0;
  const list = Array.isArray(value);
  let bytes = list ? 24 : 12;
  for (const own of list ? (value as unknown[]) : Object.values(value)) bytes += 4 + weightOf(own);
  return bytes;
}

/** Bytes a painting holds for as long as its tile does: the rows, on the GPU and in memory, and the
 * facts they are worked out from (estimated). */
export const paintingBytes = ({ texels, buildings }: Painting) =>
  2 * texels.byteLength + weightOf(buildings);

// --- The vertices ---------------------------------------------------------------------------

/** Row numbers for `count` vertices, in as few bytes as hold them. Never 32-bit integers: three.js
 * binds those as such, and the shader reads a float, which holds every row below 2 ** 24. */
export const rowArray = (count: number, rows: number) =>
  rows > 0x10000 ? new Float32Array(count) : new Uint16Array(count);

/** Takes the baked colours out of a tile's buildings and gives each vertex its row instead. `sources`
 * say which building made which vertices, in the order the app builds them: for each piece its roof,
 * then its walls, and at the end all plinths. `plain`: the blocks of `buildContext`'s `buildings`,
 * whose colours say only what is top and what is side. */
export function takeColours(
  attributes: Packed['attributes'],
  sources: readonly SourceRange[],
  painting: Painting,
  plain: boolean,
) {
  const of = (name: string) => attributes[name]!.array as Float32Array;
  const [colour, uv, facade] = [of('color'), of('uv'), of('facade')];
  const { texels } = painting;
  const count = colour.length / 3,
    after = texels.length / 4;
  const rows = new Uint32Array(count);
  const byRef = new Map<string, number[]>(),
    canopies = new Set<number>();
  for (const { ref, first, pieces } of painting.buildings) {
    let list = byRef.get(ref);
    if (!list) byRef.set(ref, (list = []));
    pieces.forEach(({ canopy }, i) => {
      list.push(first + 2 * i);
      if (canopy) canopies.add(first + 2 * i);
    });
  }
  const fixed: number[] = [],
    fixedRows = new Map<string, number>();
  const texel = new Float32Array(4),
    mixed = new Color();
  /** What is baked at a vertex, as a texel. */
  const read = (i: number) => {
    const hex = mixed.fromArray(colour, i * 3).getHex() + 1;
    const [kind, finish, tint, tone] = facade.subarray(i * 4, i * 4 + 4) as unknown as number[];
    if (uv[i * 2 + 1]! > 0) texel.set([uv[i * 2]!, uv[i * 2 + 1]!, -hex, kind!]);
    else texel.set(finish ? [finish, tint!, hex, tone!] : [0, kind!, hex, 0]);
  };
  const holds = (row: number) => {
    for (let k = 0; k < 4; k++) if (texels[row * 4 + k] !== texel[k]) return false;
    return true;
  };
  const fix = () => {
    const name = texel.join();
    let row = fixedRows.get(name);
    if (row === undefined) {
      row = after + fixed.length / 4;
      fixedRows.set(name, row);
      fixed.push(...texel);
    }
    return row;
  };
  const same = (list: Float32Array, size: number, i: number, from = 0) => {
    for (let k = from; k < size; k++)
      if (list[i * size + k] !== list[(i - 1) * size + k]) return false;
    return true;
  };
  const { building: top, buildingEdge: side } = palette.context;

  for (const { ref, start, count: length } of sources) {
    const walls = (ref !== undefined && byRef.get(ref)) || [];
    let piece = 0,
      wasWall = false,
      row = NO_ROW;
    for (let i = start; i < start + length; i++) {
      const isWall = uv[i * 2 + 1]! > 0;
      if (i > start && same(colour, 3, i) && same(uv, 2, i) && (isWall || same(facade, 4, i))) {
        rows[i] = row;
        continue;
      }
      read(i);
      if (plain) {
        // A block: its two ends, then its sides; the next one begins with ends again.
        const hex = Math.abs(texel[2]!) - 1;
        if (hex === top) {
          if (wasWall) piece++;
          row = walls[piece] === undefined ? fix() : walls[piece]! + 1;
          // A canopy's block has the colour of its roof all round.
        } else if (hex === side)
          row =
            walls[piece] === undefined
              ? fix()
              : walls[piece]! + Number(canopies.has(walls[piece]!));
        else row = PLINTH_ROW;
        wasWall = hex === side;
      } else {
        const offset = isWall ? 0 : 1;
        // Past a piece's walls the next piece begins.
        let at = wasWall && !isWall ? piece + 1 : piece;
        while (at < walls.length && !holds(walls[at]! + offset)) at++;
        if (at < walls.length) {
          piece = at;
          row = walls[at]! + offset;
        } else row = holds(PLINTH_ROW) ? PLINTH_ROW : fix();
        wasWall = isWall;
      }
      rows[i] = row;
    }
  }

  // A finish is in the row too: what is left of it here would be a second copy.
  if (!plain)
    for (let i = 0; i < count; i++) if (!(uv[i * 2 + 1]! > 0)) facade.fill(0, i * 4 + 1, i * 4 + 4);
  if (fixed.length) {
    painting.fixed = new Float32Array(fixed);
    painting.texels = paintRows(painting);
  }
  const array = rowArray(count, after + fixed.length / 4);
  array.set(rows);
  delete attributes.color;
  delete attributes.uv;
  attributes.row = { array, itemSize: 1, normalized: false };
}

// The layout of a tile's vertices, in place of the app's attributes. Those that say one thing of a
// whole wall or roof are in a table of the tile's surfaces, a number of it a vertex; those that say
// nothing are gone.
//   position   as the app has it: rounded to a centimetre it shows, the heights above all;
//   normal     four Int16: the normal, and how far the smooth normal is turned from it; of a plain
//              block, whose faces look sideways, up or down, two: `plainNormals`;
//   wall       with windows, where on the wall it is (`windowInfo.xy`) as two floats; of a plain
//              block its row and its height over the building's foot;
//   surface    with windows alone: its place in `surfaces`.

/** The most the smooth normal of a wall is turned from its own, radians, which the fourth number of a
 * normal is a share of: `smoothFacadeNormals` takes corners up to 32 degrees for a curve. */
export const BEND_MOST = 0.6;
/** The second number of a plain block's normal is that turn as a share of this; over it, the face
 * looks up, and under its negative, down. */
export const UPRIGHT = 0.9;
/** Steps to a metre of a plain block's heights. */
export const HEIGHT_STEPS = 64;

/** The normals of plain blocks, sideways, up or down, as the way they face (a share of half a turn,
 * from east by south) and the turn of the smooth normal (`UPRIGHT`). */
export function plainNormals(normals: ArrayLike<number>, turn?: (vertex: number) => number) {
  const count = normals.length / 3,
    array = new Int16Array(count * 2);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!];
    const up = Math.abs(y) > 0.5;
    if (!up) array[i * 2] = Math.round((Math.atan2(z, x) / Math.PI) * 32767);
    array[i * 2 + 1] = Math.round((up ? Math.sign(y) : (turn?.(i) ?? 0) * UPRIGHT) * 32767);
  }
  return { array, itemSize: 2, normalized: true };
}

/** A plain block's vertices: the row of each, and its height over the building's foot, metres. */
export function plainWalls(rows: ArrayLike<number>, heights: (vertex: number) => number) {
  let most = 0;
  for (let i = 0; i < rows.length; i++) most = Math.max(most, rows[i]!);
  const array = rowArray(rows.length * 2, most + 1);
  for (let i = 0; i < rows.length; i++) {
    array[i * 2] = rows[i]!;
    array[i * 2 + 1] = Math.min(65535, Math.max(0, Math.round(heights(i) * HEIGHT_STEPS)));
  }
  return { array, itemSize: 2, normalized: false };
}

/** Lays a tile's buildings out in as few bytes as draw the same: after `takeColours`, with the
 * smooth normals. `plain` as there. `hidden`: vertices of triangles that are left out, not 0. */
export function lighten(
  { attributes, ids }: Packed,
  plain: boolean,
  hidden?: Uint8Array,
): Omit<Packed, 'painting'> {
  const of = (name: string) => attributes[name]!.array as Float32Array;
  const [normal, smooth, info, row] = ['normal', 'smoothNormal', 'windowInfo', 'row'].map(of) as [
    Float32Array,
    Float32Array,
    Float32Array,
    Float32Array,
  ];
  const turn = (i: number) => {
    const [x, z, u, w] = [normal[i * 3]!, normal[i * 3 + 2]!, smooth[i * 3]!, smooth[i * 3 + 2]!];
    return Math.atan2(x * w - z * u, x * u + z * w) / BEND_MOST;
  };
  const position = attributes.position!;
  if (plain) {
    const wall = plainWalls(row, (i) => info[i * 3 + 1]!);
    return indexed(
      { attributes: { position, normal: plainNormals(normal, turn), wall }, ids },
      hidden,
    );
  }

  const count = row.length;
  const seed = of('windowSeed'),
    facade = of('facade');
  // Its row, seed, kind (`facade.x`) and storey height, then the wall's height, and where its run of
  // windows starts and how long it is: every bit of them, since the windows are drawn by hashes.
  const all = new Float32Array(count * 8),
    wall = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    all[i * 8] = row[i]!;
    all[i * 8 + 1] = seed[i]!;
    all[i * 8 + 2] = facade[i * 4]!;
    all[i * 8 + 3] = info[i * 3 + 2]!;
    for (let k = 1; k < 4; k++) all[i * 8 + 3 + k] = facade[i * 4 + k]!;
    wall[i * 2] = info[i * 3]!;
    wall[i * 2 + 1] = info[i * 3 + 1]!;
  }
  const { codes, distinct } = repeats(new Int32Array(all.buffer), 8);
  // Whole lines of the texture (`surfaceTexture`).
  const line = ROWS_ACROSS * 4;
  const surfaces = new Float32Array(Math.ceil(distinct.length / line) * line);
  surfaces.set(
    new Float32Array(distinct.buffer as ArrayBuffer, distinct.byteOffset, distinct.length),
  );
  const surface = rowArray(count, distinct.length / 8);
  let seen = 0;
  for (let i = 0; i < count; i++) surface[i] = codes[i] ? seen - codes[i]! : seen++;
  const packed = indexed(
    {
      attributes: {
        position,
        normal: { array: shortNormals(normal, turn), itemSize: 4, normalized: true },
        wall: { array: wall, itemSize: 2, normalized: false },
        surface: { array: surface, itemSize: 1, normalized: false },
      },
      ids,
    },
    hidden,
  );
  return { ...packed, surfaces };
}

// --- The material ---------------------------------------------------------------------------

/** The rows as a texture, or one empty row for what has none. `painting.texels` is from then on a
 * view of the texture's own numbers: after `repaint` the texture only needs to be sent again. */
export function rowTexture(painting?: Painting): DataTexture {
  const rows = painting ? painting.texels.length / 4 : 1;
  const width = painting ? ROWS_ACROSS : 1,
    height = Math.ceil(rows / width);
  const data = new Float32Array(width * height * 4);
  if (painting) {
    data.set(painting.texels);
    painting.texels = data.subarray(0, painting.texels.length);
  }
  const texture = new DataTexture(data, width, height, RGBAFormat, FloatType);
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

/** The surfaces of a tile as a texture, two texels each. Its copy in memory goes once it is sent. */
export function surfaceTexture(surfaces: Float32Array<ArrayBuffer>): DataTexture {
  const height = surfaces.length / 4 / ROWS_ACROSS;
  const texture = new DataTexture(surfaces, ROWS_ACROSS, height, RGBAFormat, FloatType);
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  texture.onUpdate = () => {
    (texture.image as { data: Float32Array }).data = new Float32Array(0);
  };
  return texture;
}
/** What a plain block has in their place. */
const noSurfaces = rowTexture();

// A row, by its third number, which is a colour (0xRRGGBB) and one more:
//   over 0    a roof: its finish, the finish's colour, the plain look's colour, the finish's tone;
//             with finish 0 the second number is the facade kind (`facade.x`);
//   under 0   walls: their style (the two numbers of `uv`), the plain look's colour, the kind.
// The app's walls and the style pass (style-pass.ts) read attributes that a tile does not have: each
// name is defined here as what the row, the surface and the vertex say of it.
//
// Walls without windows (`paintPlain`): the Model look takes a glass wall's colour from its panes, and
// draws a retail box's and a hall's band against the wall's height, which plain walls do not say. So
// a glass wall is drawn as a rendered one in the panes' mean colour, as the quick walls are (warm.ts),
// and a box and a hall in their cladding alone.
/** The mean colour of a glass wall's panes as a wall's style has it. */
export const paneRgb565 = packStyleX(paneColour, 0, 0);
const float = (n: number) => n.toFixed(1);
/** What it makes of `cfRow`; globe-warm.test.ts runs it. */
export const plainRow = `
vec4 cfPlainRow() {
  if (cfRow.z >= 0.0) return cfRow;
  if (floor(cfRow.w + 0.01) == 2.0 || mod(floor(cfRow.y / 2.0), 8.0) == 7.0)
    return vec4(${float(paneRgb565)}, 4.0, cfRow.z, 0.0);
  float code = cfRow.y;
  code -= ${float(styleBits.bigBox)} * mod(floor(code / ${float(styleBits.bigBox)}), 2.0);
  code -= ${float(styleBits.industrial)} * mod(floor(code / ${float(styleBits.industrial)}), 2.0);
  return vec4(cfRow.x, code, cfRow.zw);
}
`;
const rowShader = `
attribute vec4 bend;
attribute vec2 wall;
attribute float surface;
uniform highp sampler2D paintRows, paintSurfaces;
uniform float paintPlain;
vec4 cfRow, cfWall;
vec3 cfInfo, cfNormal;
float cfSeed, cfTurn;
${plainRow}
vec4 cfTexel(highp sampler2D table, int at) {
  return texelFetch(table, ivec2(at % ${ROWS_ACROSS}, at / ${ROWS_ACROSS}), 0);
}
void cfReadWall() {
  if (paintPlain > 0.5) {
    cfRow = cfTexel(paintRows, int(wall.x + 0.5));
    cfRow = cfPlainRow();
    cfInfo = vec3(0.0, wall.y / ${float(HEIGHT_STEPS)}, 0.0);
    cfWall = vec4(0.0);
    cfSeed = 0.0;
    float way = bend.x * ${Math.PI.toFixed(7)};
    bool upright = abs(bend.y) > ${UPRIGHT};
    cfNormal = upright ? vec3(0.0, sign(bend.y), 0.0) : vec3(cos(way), 0.0, sin(way));
    cfTurn = upright ? 0.0 : bend.y / ${UPRIGHT};
    return;
  }
  cfNormal = normal;
  cfTurn = bend.w;
  int at = 2 * int(surface + 0.5);
  vec4 one = cfTexel(paintSurfaces, at);
  cfRow = cfTexel(paintRows, int(one.x + 0.5));
  cfSeed = one.y;
  cfInfo = vec3(wall, one.w);
  cfWall = vec4(one.z, cfTexel(paintSurfaces, at + 1).xyz);
}
vec3 cfRowColour(float n) {
  vec3 c = vec3(floor(n / 65536.0), mod(floor(n / 256.0), 256.0), mod(n, 256.0)) / 255.0;
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec4 cfFacade() {
  if (cfRow.z < 0.0) return vec4(cfWall.x > 0.0 ? cfWall.x : cfRow.w, cfWall.yzw);
  return cfRow.x > 0.0 ? vec4(cfWall.x, cfRow.xyw) : vec4(cfRow.y, 0.0, 0.0, 0.0);
}
vec3 cfSmoothNormal() {
  float turn = cfTurn * ${BEND_MOST.toFixed(4)}, c = cos(turn), s = sin(turn);
  return vec3(cfNormal.x * c - cfNormal.z * s, cfNormal.y, cfNormal.z * c + cfNormal.x * s);
}
`;
/** The app's attributes, by what stands for them. */
const stands = {
  windowInfo: 'cfInfo',
  windowSeed: 'cfSeed',
  facade: 'cfFacade()',
  // The churches' floodlights, which this page never lights.
  floodInfo: 'vec2(0.0)',
  smoothNormal: 'cfSmoothNormal()',
  normal: 'cfNormal',
  uv: '(cfRow.z < 0.0 ? cfRow.xy : vec2(0.0))',
};
const declared = new RegExp(`attribute \\w+ (?:${Object.keys(stands).join('|')});`, 'g');

/** Makes the app's walls and roofs (`buildingMaterial`) draw a tile's buildings (`lighten`): their
 * colours from `rows`, the rest from `surfaces`; without these they are plain blocks. All such
 * materials have one program. */
export function paintedWalls<M extends Material>(
  material: M,
  rows: IUniform<DataTexture>,
  surfaces?: DataTexture,
): M {
  const key = material.customProgramCacheKey();
  const app = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    app.call(material, shader, renderer);
    shader.uniforms.paintRows = rows;
    shader.uniforms.paintSurfaces = { value: surfaces ?? noSurfaces };
    shader.uniforms.paintPlain = { value: Number(!surfaces) };
    shader.vertexShader =
      rowShader +
      shader.vertexShader.replace(declared, '').replace(
        '#include <color_vertex>',
        `#include <color_vertex>
cfReadWall();
vColor.rgb = cfRowColour(max(abs(cfRow.z) - 1.0, 0.0));
${Object.entries(stands)
  .map(([name, by]) => `#define ${name} ${by}`)
  .join('\n')}`,
      );
  };
  material.customProgramCacheKey = () => `${key} rows`;
  return material;
}
