// Prototype (not for main): some buildings of a tile's own view made anew and put in the place of what
// they were, in the buffers the tile has. The worker makes them alone (`replacementOf`), the page
// writes them (tile-layer.ts `putIn`): what is drawn then is what a build of all would draw.
//
// A building's vertices are ranges of the mesh (ids.ts), its triangles are a stretch of the index for
// each, and its surfaces (layout.ts) and rows of colours (palette.ts) are its own. All of that is its
// room. What it is now goes in there if it needs no more; what is left over draws nothing. No DOM.
import type { Terrain } from '../../src/render3d/terrain';
import { footprint } from '../../src/render3d/context';
import type { ContextAreaFeature } from '../../src/schema/city';
import type { Pick as Picked } from './assemble';
import { rangesOf, type IdTable } from './ids';
import { buildingMesh, type Packed } from './job-build';
import type { TileFrame } from './overture';
import { FIRST_ROW, rowsAfter, type PaintedBuilding } from './palette';

/** Four numbers a range: the first of its triangles' corners in the index and how many they are, the
 * first of the surfaces that begin with it and how many. */
const ROOM = 4;
/** In place of how many surfaces: some of them are another building's too. */
const SHARED = 0xffffffff;
/** The numbers of a surface; the first is its row. */
const SURFACE = 8;

/** What a tile's buildings were packed into, as a job is told. */
export interface LayerTable {
  ids: IdTable;
  rooms: Uint32Array;
  /** The first row of each building, in the order of the tile's `picks`, and the row after the last. */
  rows: Uint32Array;
}

/** More of a tile's buildings than this share are not put in place: to make them all is as quick, and
 * writes as much. */
const MOST_SHARE = 1 / 4;
/** Why buildings are not put in the place of what they were: they are too many, one needs more room than
 * it had (or has none of its own), or the page has no table of where they are. All are made then. */
export type Unfit = 'many' | 'room' | 'table';
/** Two walls shade one another's corner within the same 5 cm (facade-normals.ts), metres. */
const TOUCH_M = 0.1;
/** The cells in which the app sums how built up a place is (facade-style.ts `builtShare`), metres. */
const SHARE_CELL_M = 32;

/** Where each range of a tile's buildings has its triangles and its surfaces. */
export function roomsOf({ ids, index, attributes, surfaces }: Packed): Uint32Array {
  const ranges = ids ? rangesOf(ids) : [];
  const rooms = new Uint32Array(ranges.length * ROOM);
  const corners = index as Uint32Array,
    surface = attributes.surface?.array as Float32Array | undefined;
  /** The ref that each surface came with, and those that share one. */
  const owner: (string | undefined)[] = [],
    entangled = new Set<string | undefined>();
  let corner = 0;
  ranges.forEach(({ ref, start, count }, r) => {
    const from = corner,
      first = owner.length;
    while (corner < corners.length && corners[corner]! < start + count) corner++;
    if (surface)
      for (let i = start; i < start + count; i++) {
        const at = surface[i]!;
        if (at === owner.length) owner.push(ref);
        else if (owner[at] !== ref) entangled.add(ref).add(owner[at]);
      }
    rooms.set([from, corner - from, first, owner.length - first], r * ROOM);
  });
  if (surfaces)
    ranges.forEach(({ ref }, r) => {
      if (entangled.has(ref)) rooms[r * ROOM + 3] = SHARED;
    });
  return rooms;
}

/** What the page has of a tile's buildings, for a job; nothing of a mesh that came without rooms. */
export function tableFor({
  ids,
  rooms,
  painting,
}: Pick<Packed, 'ids' | 'rooms' | 'painting'>): LayerTable | undefined {
  if (!ids || !rooms || !painting) return undefined;
  const { buildings } = painting;
  return {
    ids,
    rooms,
    rows: Uint32Array.from([...buildings.map(({ first }) => first), rowsAfter(buildings)]),
  };
}

/** Numbers for stretches of a buffer, one stretch after the other. */
export interface Stretches<T extends ArrayLike<number> = ArrayLike<number>> {
  /** Two numbers a stretch: its first element and how many. */
  at: number[];
  values: T;
}

/** Buildings to be put in place. An element is a vertex, a corner of a triangle, a surface, a row. */
export interface Replacement {
  attributes: Record<string, Stretches>;
  index: Stretches;
  surfaces?: Stretches;
  rows: Stretches;
  /** What their rows are worked out from, by the building's place in the tile's list. */
  buildings: { at: number; painted: PaintedBuilding }[];
  /** What they reach from and to: x, y, z of the mesh. */
  from: [number, number, number];
  to: [number, number, number];
}

type Box = [number, number, number, number];
/** A building with its parts. */
function boxOf({ rings, parts = [] }: ContextAreaFeature): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of [rings, ...parts.map((part) => part.rings)])
    for (const { x, y } of ring[0]!) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  return box;
}
const touch = (a: Box, b: Box) =>
  a[0] <= b[2] + TOUCH_M &&
  b[0] <= a[2] + TOUCH_M &&
  a[1] <= b[3] + TOUCH_M &&
  b[1] <= a[3] + TOUCH_M;

/** Which of a tile's buildings are to be made for those that changed: `put` in place are they and what
 * touches them, since the smooth light of a corner is of all walls that meet in it; what touches those
 * in turn is `made` for that light. Undefined if they are too many. */
function neededFor(features: readonly ContextAreaFeature[], changed: readonly number[]) {
  const boxes = features.map(boxOf);
  const round = (some: Iterable<number>) => {
    const list = [...some].map((i) => boxes[i]!);
    return new Set(boxes.flatMap((box, i) => (list.some((own) => touch(own, box)) ? [i] : [])));
  };
  const most = features.length * MOST_SHARE;
  if (changed.length > most) return undefined;
  const put = round(changed);
  return put.size > most ? undefined : { put, made: round(put) };
}

/** Of the buildings that are not made, those whose footprints count for how built up it is round one
 * that is: as low boxes, which cost little and are left out again. */
function standIns(
  features: readonly ContextAreaFeature[],
  put: ReadonlySet<number>,
  made: ReadonlySet<number>,
) {
  const cellOf = ({ rings }: ContextAreaFeature) => {
    const { x, y } = footprint(rings[0]!).centre;
    return [Math.floor(x / SHARE_CELL_M), Math.floor(y / SHARE_CELL_M)] as const;
  };
  const cells = new Set<string>();
  for (const i of put) {
    const [x, y] = cellOf(features[i]!);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) cells.add(`${x + dx},${y + dy}`);
  }
  return new Set(
    features.flatMap((feature, i) =>
      !made.has(i) && cells.has(cellOf(feature).join()) ? [i] : [],
    ),
  );
}

/** Makes the `changed` buildings of a tile, by their places in its list, and fits them into the rooms of
 * `table`. The rest as for `buildingMesh`. Undefined if they are to be made with all the others: they
 * are many, or one of them needs more room than it has. */
export function replacementOf(
  frame: TileFrame,
  { features, picks }: { features: readonly ContextAreaFeature[]; picks: readonly Picked[] },
  terrain: Terrain,
  detail: 'near' | 'far',
  key: string,
  changed: readonly number[],
  table: LayerTable | undefined,
): Replacement | Unfit {
  if (!table || table.rows.length !== features.length + 1) return 'table';
  const needed = neededFor(features, changed);
  if (!needed) return 'many';
  const { put, made } = needed,
    low = standIns(features, put, made);
  // One alone would have its walls and its plinth, which come after all walls, as one range.
  if (made.size + low.size === 1) low.add(made.has(0) ? 1 : 0);
  // In the tile's order, on which the sums over neighbours depend to the last bit.
  const taken = features.flatMap((_, i) => (made.has(i) || low.has(i) ? [i] : []));
  const { packed } = buildingMesh(
    frame,
    {
      features: taken.map((i): ContextAreaFeature => {
        const { rings, ref } = features[i]!;
        if (made.has(i)) return features[i]!;
        const plain = { sub: 'yes', heightM: 3, roof: { shape: 'flat' as const } };
        return { kind: 'area', class: 'building', rings, ref, ...plain };
      }),
      picks: taken.map((i) => picks[i]!),
    },
    terrain,
    detail,
    key,
  );
  const list = taken.flatMap((at, from) => (put.has(at) ? [{ at, from }] : []));
  return fitted(packed, list, table) ?? 'room';
}

/** Ranges and rooms by ref. */
function roomsByRef(ids: IdTable, rooms: Uint32Array) {
  const byRef = new Map<string, { start: number; count: number; room: number[] }[]>();
  rangesOf(ids).forEach(({ ref = '', start, count }, r) => {
    const own = { start, count, room: [...rooms.subarray(r * ROOM, (r + 1) * ROOM)] };
    const list = byRef.get(ref);
    if (list) list.push(own);
    else byRef.set(ref, [own]);
  });
  return byRef;
}

/** Buildings of a small mesh with their numbers as the tile's mesh has them. `list`: where each is in
 * the tile's list, and in the small mesh's. */
function fitted(
  { attributes, index, ids, painting, surfaces }: Packed,
  list: readonly { at: number; from: number }[],
  { ids: tileIds, rooms, rows }: LayerTable,
): Replacement | undefined {
  if (!painting || !ids || !index) return undefined;
  const small = { attributes, index, ids, surfaces };
  const olds = roomsByRef(tileIds, rooms),
    news = roomsByRef(ids, roomsOf(small));
  const corners = index as Uint32Array;
  const position = attributes.position!.array as Float32Array;
  const vertices: { from: number; to: number; count: number }[] = [];
  const triangles: Stretches<number[]> = { at: [], values: [] },
    tables: Stretches<number[]> = { at: [], values: [] },
    texels: Stretches<number[]> = { at: [], values: [] };
  /** What stands for a number of the attribute `surface`, or for the row in `wall`, by vertex. */
  const numbers = new Map<number, number>();
  const buildings: Replacement['buildings'] = [];
  const reach: Pick<Replacement, 'from' | 'to'> = {
    from: [Infinity, Infinity, Infinity],
    to: [-Infinity, -Infinity, -Infinity],
  };
  for (const { at, from } of list) {
    const painted = painting.buildings[from]!,
      { ref, first, pieces } = painted;
    const old = olds.get(ref),
      now = news.get(ref);
    if (!old || !now || old.length !== now.length) return undefined;
    // Two buildings of one ref: there is no telling their ranges apart.
    if (painting.buildings.filter((other) => other.ref === ref).length > 1) return undefined;
    const row = rows[at]!,
      after = first + 2 * pieces.length;
    if (rows[at + 1]! - row !== after - first) return undefined;
    if (old.some(({ room }) => room[3] === SHARED)) return undefined;
    /** The row of the tile that a row of the small mesh is; the plinths' is one for all. */
    const rowOf = (of: number) =>
      of < FIRST_ROW ? of : of >= first && of < after ? of - first + row : NaN;
    // The surfaces it had, one after the other, for those it has now.
    const free = old.flatMap(({ room: [, , start, count] }) =>
      Array.from({ length: count! }, (_, i) => start! + i),
    );
    const placeOf = new Map<number, number>();
    for (const [r, { start, count, room }] of now.entries()) {
      const { start: to, count: most, room: space } = old[r]!;
      if (count > most || room[1]! > space[1]!) return undefined;
      vertices.push({ from: start, to, count });
      triangles.at.push(space[0]!, space[1]!);
      for (let i = 0; i < space[1]!; i++)
        // What is left over are triangles of no size.
        triangles.values.push(i < room[1]! ? corners[room[0]! + i]! - start + to : to);
      for (let i = start; i < start + count; i++) {
        if (!surfaces) {
          const own = rowOf((attributes.wall!.array as Uint16Array)[i * 2]!);
          if (Number.isNaN(own)) return undefined;
          numbers.set(i, own);
          continue;
        }
        const surface = (attributes.surface!.array as Uint16Array)[i]!;
        let place = placeOf.get(surface);
        if (place === undefined) {
          place = free[placeOf.size];
          const said = surfaces.subarray(surface * SURFACE, (surface + 1) * SURFACE);
          const own = rowOf(said[0]!);
          if (place === undefined || Number.isNaN(own)) return undefined;
          placeOf.set(surface, place);
          tables.at.push(place, 1);
          tables.values.push(own, ...said.subarray(1));
        }
        numbers.set(i, place);
      }
      for (let i = start; i < start + count; i++)
        for (let k = 0; k < 3; k++) {
          reach.from[k] = Math.min(reach.from[k]!, position[i * 3 + k]!);
          reach.to[k] = Math.max(reach.to[k]!, position[i * 3 + k]!);
        }
    }
    buildings.push({ at, painted: { ...painted, first: row } });
    texels.at.push(row, after - first);
    texels.values.push(...painting.texels.subarray(first * 4, after * 4));
  }
  const total = vertices.reduce((sum, { count }) => sum + count, 0);
  const numbered = surfaces ? 'surface' : 'wall';
  return {
    attributes: Object.fromEntries(
      Object.entries(attributes).map(([name, { array, itemSize }]) => {
        const source = array as Float32Array;
        // Rows and surfaces are numbers of the tile: it may have more of them than 16 bits hold.
        const values =
          name === numbered
            ? new Float32Array(total * itemSize)
            : new (source.constructor as Float32ArrayConstructor)(total * itemSize);
        let next = 0;
        for (const { from, count } of vertices) {
          values.set(source.subarray(from * itemSize, (from + count) * itemSize), next * itemSize);
          if (name === numbered)
            for (let i = 0; i < count; i++) values[(next + i) * itemSize] = numbers.get(from + i)!;
          next += count;
        }
        return [name, { at: vertices.flatMap(({ to, count }) => [to, count]), values }];
      }),
    ),
    index: { at: triangles.at, values: Uint32Array.from(triangles.values) },
    ...(surfaces && { surfaces: { at: tables.at, values: Float32Array.from(tables.values) } }),
    rows: { at: texels.at, values: Float32Array.from(texels.values) },
    buildings,
    ...reach,
  };
}

/** Writes stretches into the buffer they are for, of `size` numbers an element. `each` is told of every
 * one, in numbers. */
export function writeStretches(
  into: { set(values: ArrayLike<number>, at: number): void },
  { at, values }: Stretches,
  size: number,
  each?: (start: number, count: number) => void,
) {
  const list = values as Float32Array;
  for (let i = 0, next = 0; i < at.length; i += 2) {
    const count = at[i + 1]! * size,
      start = at[i]! * size;
    into.set(list.subarray(next, next + count), start);
    each?.(start, count);
    next += count;
  }
}

/** Puts buildings in place in a mesh that is all at hand. Tests alone use it, to compare what comes of
 * a replacement with a build of the whole, byte by byte: on the page the numbers are the GPU's, and
 * `TileLayers.putIn` sends it the same stretches. */
export function putInPlace(
  { attributes, index, surfaces, painting }: Packed,
  replacement: Replacement,
) {
  for (const [name, stretches] of Object.entries(replacement.attributes))
    writeStretches(attributes[name]!.array as Float32Array, stretches, attributes[name]!.itemSize);
  writeStretches(index as Uint32Array, replacement.index, 1);
  if (replacement.surfaces) writeStretches(surfaces!, replacement.surfaces, SURFACE);
  writeStretches(painting!.texels, replacement.rows, 4);
  for (const { at, painted } of replacement.buildings) painting!.buildings[at] = painted;
}
