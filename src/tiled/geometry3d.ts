import type { MeshoptDecoder as Decoder } from 'meshoptimizer/decoder';
import type { MeshoptEncoder as Encoder } from 'meshoptimizer/encoder';
import { decodeTiled, encodeTiled, type TiledArray, type TiledFile } from './format';

/**
 * Tiled region (docs/decisions/2026-12-20-tiled-region.md), phase C1: a 3D tile's geometry in the
 * tiled format. A near tile (500 m) holds what the 3D view's tile build makes for it
 * (render3d/geometry.ts `buildGeometrySteps` with a tile's focus): the road surfaces, slabs, paint,
 * crossings, both building sets and the piers; a far tile (2 km) holds the far layer's prisms and
 * ribbons (render3d/far.ts) whose middle lies in it. Each mesh keeps every attribute its geometry
 * carries, so each kind's material reads what it reads in the app:
 *
 * - positions relative to the tile's corner (`meta.origin`, x and z), Float32 (the mesh is placed
 *   at the corner);
 * - `normal` and `smoothNormal` as Int8, normalised (1/127, half a degree);
 * - `color` as Uint8, normalised (1/255, linear), as the far layer's buildings already carry it;
 * - everything else (uv, paintLine, windowInfo, windowSeed, facade, farCentre) as built: Float32,
 *   `farCentre` in world metres (the far shader compares it with the focus's world box), the
 *   buildings' `uv` the Model city's wall style (facade-style.ts, TASK-543: the building
 *   shader's `vStyle`);
 * - the vertices welded: a vertex equal in every attribute (after the above) to an earlier one is
 *   that one, through an index (Uint16 under 65,536 vertices, else Uint32). The triangles are
 *   unchanged, in order. The index is stored a byte plane after another (all its values' low
 *   bytes, then the next ones'): gzip finds the slowly rising numbers there, a third of their size.
 * - TASK-712 (additive, no version bump): optionally, which object drew which triangles, per mesh
 *   (`Tile3dMeta.ids`, `<mesh>:ids`): the objects' refs, and runs of triangles a ref. A reader that
 *   does not know the field reads the tile as before; a tile without it has no `ids`.
 * - TASK-722 (additive, no version bump; TASK-713's colour lookup): optionally, a palette of the
 *   tile's building colours (`Tile3dMeta.palette`, `palette`, `palette:owners`): RGBA Uint8 an
 *   entry (1/255, linear, as `color`), entry 0 none, and each owner's (a building outline with its
 *   parts, by its ref) consecutive entries. The building meshes then carry `colourIndex`, an entry
 *   a vertex (Uint8 under 256 entries, else Uint16, not normalised), in place of `color`; a vertex
 *   of index 0 keeps its own `color`. The index is stored as each value's step from the one before
 *   (a building's vertices run through its few entries), zigzagged, in byte planes. A tile without
 *   it has no `palette` and its vertex colours.
 *
 * Neither the encoder nor the decoder needs three: a mesh is given and returned as plain arrays
 * (`MeshSource`, which a three `BufferGeometry` is by its fields; `PlainMesh`). three-adapter.ts
 * makes a decoded mesh's geometry for the browser and cuts a far layer into tiles.
 */

export const TILE3D_KIND = 'cityflows-tiled-3d';
export const FAR3D_KIND = 'cityflows-tiled-far';

/** A near tile's meshes, by the key the 3D view gives each (scene.ts `pooledKinds`). */
export const NEAR_MESHES = [
  'surfaces',
  'slabs',
  'markings',
  'crossings',
  'buildings',
  'detailedBuildings',
] as const;
export const FAR_MESHES = ['farBuildings', 'farRoads'] as const;
export type MeshKind = (typeof NEAR_MESHES)[number] | (typeof FAR_MESHES)[number];

/** What each kind's material reads, with its item size (scene.ts `addMesh`, `addPaint`, context.ts
 * `buildingMaterial`, markings.ts `thinPaint`, style-pass.ts, far.ts). A tile's mesh carries at
 * least these; a building mesh of a tile with a palette (TASK-722) `colourIndex` (1) in place of
 * `color`. */
export const MATERIAL_ATTRIBUTES: Record<MeshKind, Record<string, number>> = {
  surfaces: { position: 3, normal: 3, uv: 2 },
  slabs: { position: 3, normal: 3 },
  markings: { position: 3, normal: 3, color: 3, paintLine: 3 },
  crossings: { position: 3, normal: 3 },
  buildings: {
    position: 3,
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  },
  detailedBuildings: {
    position: 3,
    normal: 3,
    color: 3,
    windowInfo: 3,
    windowSeed: 1,
    facade: 4,
    smoothNormal: 3,
    uv: 2,
  },
  farBuildings: { position: 3, color: 3, farCentre: 4, windowSeed: 1, facade: 1 },
  farRoads: { position: 3, color: 3, farCentre: 2 },
};

/** An attribute as a tile's meta lists it; `step`, a Float32 one stored by steps (`toSteps`);
 * `oct` (TASK-731), normals stored octahedral (`toOct`). */
export interface StoredAttribute {
  name: string;
  itemSize: number;
  normalized: boolean;
  step?: number;
  oct?: true;
}

/** A mesh as plain arrays: its attributes and its index. */
export interface PlainMesh {
  attributes: Record<string, { array: TiledArray; itemSize: number; normalized: boolean }>;
  index: Uint16Array | Uint32Array;
}

export interface Tile3dMeta {
  /** The tile's corner, world x (east) and z (south), metres: add it to the positions. */
  origin: { x: number; z: number };
  /** Its place in the grid: (i, j) of 500 m for a near tile, (c, r) of 2 km for a far one. */
  tile: [number, number];
  meshes: Record<
    string,
    {
      vertices: number;
      triangles: number;
      /** 2 or 4: the index's bytes a value (`<mesh>:index`, byte planes). */
      indexBytes: number;
      /** TASK-728: stored by steps (`storedMesh`): the index in `<mesh>:index:steps`, and each
       * attribute with a `step` in `<mesh>:<attribute>:steps`. */
      steps?: boolean;
      /** TASK-736: the index of a mesh stored by steps as meshoptimizer's (`<mesh>:index:meshopt`,
       * `storedMesh`) in place of its steps. */
      meshopt?: MeshoptIndex;
      attributes: StoredAttribute[];
    }
  >;
  /** Piers (near tiles): x, z (world), height, base, Float32 each, in `piers`. */
  piers: number;
  /** The box of every position, world metres, y up; absent for an empty tile. */
  box?: { min: [number, number, number]; max: [number, number, number] };
  /** TASK-712: which object drew which triangles; absent when the build gave none. `refs` are
   * the objects' refs in code-unit order; `ranges`, by mesh, how many runs `<mesh>:ids` holds,
   * the runs in triangle order and apart: n Uint32 values each of the runs' ref indices, then of
   * the triangles before each run since the last one ended (0 where they meet), then of their
   * triangle counts, stored a byte plane after another (as the index: all the values' low bytes,
   * then the next ones'). Triangles in no run are no object's. */
  ids?: { refs: string[]; ranges: Record<string, number> };
  /** TASK-722: the building colours' palette; absent when the build gave none. `entries` RGBA
   * Uint8 in `palette` (entry 0 none: zeros), the meshes' `colourIndex` its entries (stored as
   * `indexSteps`: Uint16 zigzagged steps in byte planes). `owners` rows in `palette:owners`, in
   * entry order: n Uint32 values each of their refs (an index into `ids.refs`, then on into
   * `refs`, the owners' refs the table does not name), of the entries before each since the last
   * one ended (0 where they meet), and of their counts, a byte plane after another (as the index).
   * An owner's entries are consecutive; those of an owner with no ref are in no row. */
  palette?: { entries: number; owners: number; refs: string[] };
}

/** TASK-722: a tile's building palette as a build gives it (render3d/building-palette.ts): RGBA
 * an entry, linear 0-1 (entry 0 none), and its owners' consecutive entries in order, by the ref
 * where they have one. The meshes' `colourIndex` index it. */
export interface PaletteSource {
  colours: ArrayLike<number>;
  owners: readonly { ref?: string; first: number; count: number }[];
}

/** TASK-722: a decoded tile's palette: RGBA Uint8 an entry (entry 0 none), and its owners with a
 * ref: `first[k]` and `count[k]` the entries of `refs[k]`. */
export interface Tile3dPalette {
  colours: Uint8Array;
  refs: string[];
  first: Uint32Array;
  count: Uint32Array;
}

/** TASK-722: the entries of `ref`'s owner in a tile's palette, or null. */
export function paletteOf(palette: Tile3dPalette | undefined, ref: string) {
  const k = palette?.refs.indexOf(ref) ?? -1;
  return k < 0 ? null : { first: palette!.first[k]!, count: palette!.count[k]! };
}

/** TASK-712: `count` triangles from `first` of a mesh (in its triangle order) drawn by `ref`. */
export interface RefRange {
  ref: string;
  first: number;
  count: number;
}
/** The runs of each mesh, as a build gives them (any order; runs of a ref that meet are joined). */
export type RefRanges = Partial<Record<MeshKind, readonly RefRange[]>>;

/** A decoded tile's table (`Tile3dMeta.ids`): the refs, and each mesh's runs: n ref indices, n
 * first triangles, n triangle counts. */
export interface Tile3dIds {
  refs: string[];
  ranges: Partial<Record<MeshKind, Uint32Array>>;
}

/** The ref that drew triangle `triangle` of `mesh`, or null (no table, or no object's). */
export function refAt(ids: Tile3dIds | undefined, mesh: MeshKind, triangle: number) {
  const runs = ids?.ranges[mesh];
  if (!runs) return null;
  const n = runs.length / 3;
  // The last run starting at or before it.
  let lo = 0,
    hi = n - 1,
    at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (runs[n + mid]! <= triangle) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (at < 0 || triangle >= runs[n + at]! + runs[2 * n + at]!) return null;
  return ids!.refs[runs[at]!] ?? null;
}

/** The runs a ref drew in each mesh: `[first, count]` pairs. */
export function rangesOf(ids: Tile3dIds | undefined, ref: string) {
  const out: Partial<Record<MeshKind, [number, number][]>> = {};
  const k = ids?.refs.indexOf(ref) ?? -1;
  if (k < 0) return out;
  for (const [mesh, runs] of Object.entries(ids!.ranges) as [MeshKind, Uint32Array][]) {
    const n = runs.length / 3;
    for (let r = 0; r < n; r++)
      if (runs[r] === k) (out[mesh] ??= []).push([runs[n + r]!, runs[2 * n + r]!]);
  }
  return out;
}

/** The table's refs and each mesh's runs, sorted and joined; throws on runs that overlap or pass
 * the mesh's triangles. */
function idsTable(ranges: RefRanges, triangles: Record<string, number>) {
  const byMesh: [string, RefRange[]][] = [];
  const refs = new Set<string>();
  for (const [mesh, given] of Object.entries(ranges)) {
    const total = triangles[mesh];
    if (total === undefined || !given?.length) continue;
    const runs = given.filter((r) => r.count > 0).sort((a, b) => a.first - b.first);
    const joined: RefRange[] = [];
    for (const run of runs) {
      const last = joined.at(-1);
      if (!Number.isInteger(run.first) || !Number.isInteger(run.count) || run.first < 0)
        throw new Error(`geometry3d: ${mesh} run ${run.first}+${run.count} is not whole`);
      if (last && run.first < last.first + last.count)
        throw new Error(`geometry3d: ${mesh} runs overlap at triangle ${run.first}`);
      if (run.first + run.count > total)
        throw new Error(`geometry3d: ${mesh} run ${run.first}+${run.count} passes ${total}`);
      if (last && last.ref === run.ref && last.first + last.count === run.first)
        last.count += run.count;
      else joined.push({ ...run });
    }
    if (!joined.length) continue;
    for (const run of joined) refs.add(run.ref);
    byMesh.push([mesh, joined]);
  }
  if (!byMesh.length) return null;
  const sorted = [...refs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const index = new Map(sorted.map((ref, k) => [ref, k]));
  const arrays: Record<string, Uint8Array> = {};
  const counts: Record<string, number> = {};
  for (const [mesh, runs] of byMesh) {
    const n = runs.length;
    const out = new Uint32Array(3 * n);
    let end = 0;
    runs.forEach((run, r) => {
      out[r] = index.get(run.ref)!;
      out[n + r] = run.first - end;
      out[2 * n + r] = run.count;
      end = run.first + run.count;
    });
    // Gaps of 0 and byte planes: a third of the bytes gzipped of absolute firsts in place.
    arrays[`${mesh}:ids`] = planes(out);
    counts[mesh] = n;
  }
  return { meta: { refs: sorted, ranges: counts }, arrays };
}

/**
 * TASK-722: the palette of the entries `meshes` use (their `colourIndex`), numbered again from 1 in
 * order; each mesh's index renumbered, Uint8 under 256 entries, else Uint16. Owners keep their
 * entries in order; one without any left, or without a ref, is in no row. Throws on an index past
 * the palette or more than 65,535 entries used.
 */
function compactPalette(source: PaletteSource, meshes: readonly MeshSource[]) {
  const total = source.colours.length / 4;
  const used = new Uint8Array(total);
  const indices = meshes.map((m) => m.attributes.colourIndex?.array);
  for (const index of indices)
    if (index)
      for (let v = 0; v < index.length; v++) {
        const e = index[v]!;
        if (!(e < total)) throw new Error(`geometry3d: colour index ${e} past ${total} entries`);
        used[e] = 1;
      }
  used[0] = 0;
  const newOf = new Uint32Array(total);
  let entries = 1;
  for (let e = 1; e < total; e++) if (used[e]) newOf[e] = entries++;
  if (entries > 65536) throw new Error(`geometry3d: ${entries - 1} palette entries`);
  const colours = new Uint8Array(4 * entries);
  for (let e = 1; e < total; e++)
    if (used[e])
      for (let k = 0; k < 4; k++)
        colours[4 * newOf[e]! + k] = Math.max(
          0,
          Math.min(255, Math.round(source.colours[4 * e + k]! * 255)),
        );
  const owners: { ref: string; first: number; count: number }[] = [];
  for (const { ref, first, count } of source.owners) {
    let from = 0,
      n = 0;
    for (let e = first; e < first + count && e < total; e++)
      if (used[e]) {
        if (!n) from = newOf[e]!;
        n++;
      }
    if (n && ref) owners.push({ ref, first: from, count: n });
  }
  const index = indices.map((array) => {
    if (!array) return undefined;
    const out = entries <= 256 ? new Uint8Array(array.length) : new Uint16Array(array.length);
    for (let v = 0; v < array.length; v++) out[v] = newOf[array[v]!]!;
    return out;
  });
  return { entries, colours, owners, index };
}

/** TASK-722: the owners' rows (`Tile3dMeta.palette`): each one's ref as an index into the table's
 * refs (`tableRefs`), then on into the refs it does not name (returned), its first entry as the gap
 * since the last row ended, and its count; three Uint32 planes in byte planes. */
function ownerRows(
  owners: readonly { ref: string; first: number; count: number }[],
  tableRefs: readonly string[],
) {
  const known = new Map(tableRefs.map((ref, k) => [ref, k]));
  const extra: string[] = [];
  const n = owners.length;
  const rows = new Uint32Array(3 * n);
  let end = 0;
  owners.forEach(({ ref, first, count }, k) => {
    let at = known.get(ref);
    if (at === undefined) {
      at = tableRefs.length + extra.length;
      known.set(ref, at);
      extra.push(ref);
    }
    rows[k] = at;
    rows[n + k] = first - end;
    rows[2 * n + k] = count;
    end = first + count;
  });
  return { refs: extra, rows: planes(rows) };
}

/** TASK-722: a colour index as stored: each value's step from the one before (mod 2^16, as a
 * signed step), zigzagged (0, -1, 1, -2, ... as 0, 1, 2, 3, ...), Uint16 in byte planes. A
 * building's vertices run through its few entries: the steps are small and mostly 0. */
export function indexSteps(index: ArrayLike<number>): Uint8Array {
  const out = new Uint16Array(index.length);
  for (let v = 0, last = 0; v < index.length; v++) {
    const step = (((index[v]! - last) & 0xffff) << 16) >> 16;
    out[v] = step >= 0 ? 2 * step : -2 * step - 1;
    last = index[v]!;
  }
  return planes(out);
}

/** TASK-722: `indexSteps` read back: Uint8 values for a palette under 256 entries, else Uint16. */
export function unindexSteps(bytes: Uint8Array, entries: number): Uint8Array | Uint16Array {
  const steps = unplanes(bytes, 2);
  const out = entries <= 256 ? new Uint8Array(steps.length) : new Uint16Array(steps.length);
  for (let v = 0, last = 0; v < steps.length; v++) {
    const z = steps[v]!;
    last = (last + (z & 1 ? -(z + 1) / 2 : z / 2)) & 0xffff;
    out[v] = last;
  }
  return out;
}

/** A geometry's attributes and index as plain arrays: a three BufferGeometry (by its fields:
 * `attributes`, `index`), or one decoded. */
export interface MeshSource {
  attributes: Record<string, { array: ArrayLike<number>; itemSize: number; normalized: boolean }>;
  index: { array: ArrayLike<number> } | null;
  /** TASK-736: line segments (the index's values in pairs), not triangles. */
  lines?: boolean;
}

function quantised(
  name: string,
  attribute: MeshSource['attributes'][string],
  origin: { x: number; z: number },
  stepM?: number,
): { array: TiledArray; normalized: boolean } {
  const values = attribute.array;
  // To the step on the world's grid, so a vertex two tiles share stays one (a tile's corner is on
  // no grid of the step).
  const round = (v: number) => (stepM && STEPPED.has(name) ? Math.round(v / stepM) * stepM : v);
  if (name === 'position') {
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += 3) {
      out[i] = round(values[i]!) - origin.x;
      out[i + 1] = round(values[i + 1]!);
      out[i + 2] = round(values[i + 2]!) - origin.z;
    }
    return { array: out, normalized: false };
  }
  if (stepM && STEPPED.has(name))
    return { array: Float32Array.from(values, round), normalized: attribute.normalized };
  if ((name === 'normal' || name === 'smoothNormal') && !attribute.normalized) {
    const out = new Int8Array(values.length);
    for (let i = 0; i < values.length; i++)
      out[i] = Math.max(-127, Math.min(127, Math.round(values[i]! * 127)));
    return { array: out, normalized: true };
  }
  if (name === 'color' && !attribute.normalized) {
    const out = new Uint8Array(values.length);
    for (let i = 0; i < values.length; i++)
      out[i] = Math.max(0, Math.min(255, Math.round(values[i]! * 255)));
    return { array: out, normalized: true };
  }
  // (Int8: normals as a decoded tile holds them, stored again.)
  if (values instanceof Float32Array || values instanceof Uint8Array || values instanceof Int8Array)
    return { array: values.slice(), normalized: attribute.normalized };
  // TASK-722: a palette's index (`compactPalette`).
  if (name === 'colourIndex' && values instanceof Uint16Array)
    return { array: values.slice(), normalized: false };
  throw new Error(`geometry3d: ${name} is a ${values.constructor.name}`);
}

/** An array's bytes a plane at a time: byte k of every value, for k = 0, 1, ... */
export function planes(array: Uint16Array | Uint32Array): Uint8Array {
  const size = array.BYTES_PER_ELEMENT,
    n = array.length;
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[k * n + i] = bytes[i * size + k]!;
  return out;
}

export function unplanes(bytes: Uint8Array, size: number): Uint16Array | Uint32Array {
  const n = bytes.length / size;
  const out = size === 2 ? new Uint16Array(n) : new Uint32Array(n);
  const view = new Uint8Array(out.buffer);
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) view[i * size + k] = bytes[k * n + i]!;
  return out;
}

/** TASK-728: the far tiers' meshes (the far tiles, the far water) are stored by steps
 * (`storedMesh`): their positions and the far buildings' and roads' middles (`farCentre`) to this
 * many metres, on the world's grid. Seen from where those tiers show (hundreds of metres out at
 * the nearest; the far tier's error is 5 m, lod.ts), 6 cm is nothing; the far water also lies
 * under the near water (its own tile's, the same triangles), where it moves by 3 cm at most. */
export const FAR_STEP_M = 1 / 16;
/** TASK-728: the terrain ground (layer `ground`, drawn near) stored by steps to this many metres:
 * 4 mm, where its x and z were on a 1/1024 m grid already (ground/build.ts `snapped`) and the
 * paths and roads lie 5 cm and more over it. A third of its bytes. */
export const GROUND_STEP_M = 1 / 256;
/** TASK-731 (docs/decisions/2026-12-30-mesh-steps.md): every other mesh (the near 3D tiles and
 * the near layers, the rail) stored by steps to this many metres: half a step is 7.8 mm, under
 * what a pixel covers at the nearest the camera comes, and 1/64 m keeps the few-millimetre lifts
 * between kinds drawn on their own ground tiers apart in their tiers. */
export const NEAR_STEP_M = 1 / 64;
/** The Float32 attributes rounded to the step; the others are stored by steps exactly (their
 * bits). */
const STEPPED = new Set(['position', 'farCentre']);
/** TASK-731: the Int8 normals stored octahedral by steps. */
const OCT = new Set(['normal', 'smoothNormal']);

/** A unit vector's octahedral pair, both in [-1, 1], from its three components. */
function octOf(x: number, y: number, z: number): [number, number] {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = x / s,
    v = y / s;
  if (z < 0)
    [u, v] = [(1 - Math.abs(v)) * (u >= 0 ? 1 : -1), (1 - Math.abs(u)) * (v >= 0 ? 1 : -1)];
  return [u, v];
}

/** An octahedral pair (Int8, of 127) as the Int8 normal the page draws. */
function fromOct(a: number, b: number, out: Int8Array, at: number) {
  let x = a / 127,
    y = b / 127;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0)
    [x, y] = [(1 - Math.abs(y)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)];
  const s = 127 / Math.hypot(x, y, z);
  out[at] = Math.round(x * s);
  out[at + 1] = Math.round(y * s);
  out[at + 2] = Math.round(z * s);
}

/**
 * TASK-731: Int8 normals (three a vertex, of 127) as octahedral pairs, two Int8 a vertex: of the
 * four roundings of the pair, the one whose normal (`fromOct`) lies nearest (0.73 degrees at most
 * from the Int8 one). A zero normal (a degenerate triangle's) is (-128, -128), off the pairs'
 * range, and comes back zero.
 */
export function toOct(normals: Int8Array): Int8Array {
  const n = normals.length / 3;
  const out = new Int8Array(2 * n);
  const back = new Int8Array(3);
  for (let v = 0; v < n; v++) {
    const x = normals[3 * v]!,
      y = normals[3 * v + 1]!,
      z = normals[3 * v + 2]!;
    if (!x && !y && !z) {
      out[2 * v] = out[2 * v + 1] = -128;
      continue;
    }
    const [u, w] = octOf(x, y, z);
    const l = Math.hypot(x, y, z);
    let best = -Infinity;
    for (const a of [Math.floor(u * 127), Math.ceil(u * 127)])
      for (const b of [Math.floor(w * 127), Math.ceil(w * 127)]) {
        fromOct(a, b, back, 0);
        // The cosine to the given normal: the largest is the nearest.
        const c = (back[0]! * x + back[1]! * y + back[2]! * z) / (Math.hypot(...back) * l);
        if (c > best) {
          best = c;
          out[2 * v] = a;
          out[2 * v + 1] = b;
        }
      }
  }
  return out;
}

/** `toOct` read back: Int8 normals, three a vertex. */
export function fromOctArray(pairs: Int8Array): Int8Array {
  const n = pairs.length / 2;
  const out = new Int8Array(3 * n);
  for (let v = 0; v < n; v++) {
    const a = pairs[2 * v]!,
      b = pairs[2 * v + 1]!;
    if (a !== -128) fromOct(a, b, out, 3 * v);
  }
  return out;
}

const zigzag = (d: number) => ((d << 1) ^ (d >> 31)) >>> 0;
const unzigzag = (z: number) => (z >>> 1) ^ -(z & 1);

/**
 * TASK-728: a Float32 attribute by steps: each component in turn (every vertex's x, then every
 * y, ...) as its step from the vertex before, in whole `stepM` (0: the float's bits, exactly),
 * zigzagged, Uint32 in byte planes. Neighbouring vertices lie close and a building's share its
 * middle, seed and facade: the steps are small or 0, a third to a half of the bytes gzipped of the
 * floats as they are (Frankfurt's centre).
 */
export function toSteps(
  values: Float32Array,
  itemSize: number,
  stepM: number,
  offsets: readonly number[] = [],
): Uint8Array {
  const n = values.length / itemSize;
  const bits = new Int32Array(values.buffer, values.byteOffset, values.length);
  const out = new Uint32Array(values.length);
  for (let c = 0; c < itemSize; c++)
    for (let v = 0, last = 0; v < n; v++) {
      const k = stepM
        ? Math.round((values[v * itemSize + c]! - (offsets[c] ?? 0)) / stepM)
        : bits[v * itemSize + c]!;
      out[c * n + v] = zigzag((k - last) | 0);
      last = k;
    }
  return planes(out);
}

/** `toSteps` read back. */
export function fromSteps(
  bytes: Uint8Array,
  itemSize: number,
  stepM: number,
  offsets: readonly number[] = [],
): Float32Array {
  const steps = unplanes(bytes, 4);
  const n = steps.length / itemSize;
  const out = new Float32Array(steps.length);
  const bits = new Int32Array(out.buffer);
  for (let c = 0; c < itemSize; c++)
    for (let v = 0, last = 0; v < n; v++) {
      last = (last + unzigzag(steps[c * n + v]!)) | 0;
      if (stepM) out[v * itemSize + c] = last * stepM + (offsets[c] ?? 0);
      else bits[v * itemSize + c] = last;
    }
  return out;
}

/** TASK-728: an index by steps: each value's distance below one past the highest before it (a
 * welded mesh takes its vertices in order: 0 at each one's first use), zigzagged, Uint32 in byte
 * planes. */
export function indexToSteps(index: ArrayLike<number>): Uint8Array {
  const out = new Uint32Array(index.length);
  for (let k = 0, next = 0; k < index.length; k++) {
    const v = index[k]!;
    out[k] = zigzag(next - v);
    if (v >= next) next = v + 1;
  }
  return planes(out);
}

/** `indexToSteps` read back, Uint16 for a mesh under 65,536 vertices (as `welded` keeps it). */
export function indexFromSteps(bytes: Uint8Array, vertices: number): Uint16Array | Uint32Array {
  const steps = unplanes(bytes, 4);
  const out = vertices < 65536 ? new Uint16Array(steps.length) : new Uint32Array(steps.length);
  for (let k = 0, next = 0; k < steps.length; k++) {
    const v = next - unzigzag(steps[k]!);
    out[k] = v;
    if (v >= next) next = v + 1;
  }
  return out;
}

/** Where the world's grid of `stepM` lies from a tile's corner (`origin`), by position component:
 * its positions are on it (`quantised`). */
const gridOffsets = (origin: { x: number; z: number }, stepM: number) =>
  stepM
    ? [
        Math.round(origin.x / stepM) * stepM - origin.x,
        0,
        Math.round(origin.z / stepM) * stepM - origin.z,
      ]
    : [];

/**
 * TASK-736 (docs/decisions/2026-12-30-mesh-meshopt-index.md): a stepped mesh's index may be stored
 * as meshoptimizer's (`meshopt` in the mesh's entry, the bytes in `<mesh>:index:meshopt`): its
 * index buffer codec for triangles, its index sequence codec for line segments. The triangles stay
 * in their order; the codec may turn a triangle's corners (a, b, c as b, c, a or c, a, b), which
 * keeps its winding and changes only what a corner alone gives (a flat varying's provoking vertex,
 * far-roofs.ts's first corner); a pair of a line stays as it was. Its encoder is a build's
 * (`setMeshoptEncoder`; without it, a stepped index is stored by steps, format 3), its decoder the
 * decode worker's (`loadMeshoptDecoder`, awaited before the first tile it reads).
 */
export type MeshoptIndex = 'triangles' | 'lines';
type IndexEncoder = Pick<typeof Encoder, 'encodeIndexBuffer' | 'encodeIndexSequence'>;
type IndexDecoder = Pick<typeof Decoder, 'decodeIndexBuffer' | 'decodeIndexSequence'>;
let meshoptEncoder: IndexEncoder | undefined;
let meshoptDecoder: IndexDecoder | undefined;
let decoderLoading: Promise<void> | undefined;

/** TASK-736: stepped meshes' indices stored as meshoptimizer's from now on (a build's; its
 * `ready` awaited), or by steps again (`undefined`). */
export function setMeshoptEncoder(encoder: IndexEncoder | undefined) {
  meshoptEncoder = encoder;
}

/** TASK-736: meshoptimizer's decoder, loaded once (its own chunk, with its WebAssembly). */
export function loadMeshoptDecoder(): Promise<void> {
  return (decoderLoading ??= import('meshoptimizer/decoder').then(async ({ MeshoptDecoder }) => {
    await MeshoptDecoder.ready;
    meshoptDecoder = MeshoptDecoder;
  }));
}

/** TASK-728: a welded mesh's stored arrays (by name, from `prefix`, e.g. `farBuildings:`) and its
 * attributes' entries: by steps where `stepM` is given (`toSteps`: its Float32 attributes, with
 * `STEPPED` ones in whole `stepM`, the positions on the world's grid from the tile's corner
 * `origin`; `indexToSteps`, or TASK-736 meshoptimizer's index with `setMeshoptEncoder`, `lines` a
 * mesh of line segments; TASK-731: its Int8 normals octahedral, `toOct`), else as they are (the
 * index in byte planes). */
export function storedMesh(
  mesh: PlainMesh,
  prefix: string,
  origin: { x: number; z: number },
  stepM?: number,
  lines = false,
) {
  const arrays: Record<string, TiledArray> = {};
  const attributes: StoredAttribute[] = [];
  for (const [name, a] of Object.entries(mesh.attributes)) {
    const entry: StoredAttribute = { name, itemSize: a.itemSize, normalized: a.normalized };
    if (stepM !== undefined && OCT.has(name) && a.array instanceof Int8Array && a.itemSize === 3) {
      entry.oct = true;
      arrays[`${prefix}${name}:oct`] = toOct(a.array);
    } else if (stepM !== undefined && a.array instanceof Float32Array) {
      entry.step = STEPPED.has(name) ? stepM : 0;
      arrays[`${prefix}${name}:steps`] = toSteps(
        a.array,
        a.itemSize,
        entry.step,
        name === 'position' ? gridOffsets(origin, entry.step) : [],
      );
    } else arrays[`${prefix}${name}`] = a.array;
    attributes.push(entry);
  }
  let meshopt: MeshoptIndex | undefined;
  if (stepM !== undefined && meshoptEncoder) {
    const index = mesh.index;
    if (index.length % (lines ? 2 : 3))
      throw new Error(`geometry3d: ${prefix} has ${index.length} indices`);
    meshopt = lines ? 'lines' : 'triangles';
    const bytes = new Uint8Array(index.buffer, index.byteOffset, index.byteLength);
    arrays[`${prefix}index:meshopt`] = (
      lines ? meshoptEncoder.encodeIndexSequence : meshoptEncoder.encodeIndexBuffer
    )(bytes, index.length, index.BYTES_PER_ELEMENT);
  } else if (stepM !== undefined) arrays[`${prefix}index:steps`] = indexToSteps(mesh.index);
  else arrays[`${prefix}index`] = planes(mesh.index);
  // What the steps add or save against the arrays as they decode (`decoded`, encodeTile3d).
  let extra = 0;
  for (const a of Object.values(mesh.attributes)) extra += a.array.byteLength;
  extra += mesh.index.byteLength;
  for (const a of Object.values(arrays)) extra -= a.byteLength;
  return {
    arrays,
    attributes,
    extra,
    ...(stepM !== undefined && { steps: true as const }),
    ...(meshopt && { meshopt }),
  };
}

/** TASK-736: a meshoptimizer index read back (`count` values; Uint16 under 65,536 vertices). */
function indexFromMeshopt(bytes: Uint8Array, kind: MeshoptIndex, count: number, vertices: number) {
  if (!meshoptDecoder)
    throw new Error('geometry3d: meshoptimizer is not loaded (loadMeshoptDecoder)');
  const out = vertices < 65536 ? new Uint16Array(count) : new Uint32Array(count);
  (kind === 'lines' ? meshoptDecoder.decodeIndexSequence : meshoptDecoder.decodeIndexBuffer)(
    new Uint8Array(out.buffer),
    count,
    out.BYTES_PER_ELEMENT,
    bytes,
  );
  return out;
}

/** A stored mesh read back (`storedMesh`, its tile's corner `origin`): its index and attributes
 * from `arrays`, those by steps decoded; `what` names it in an error. */
export function readMesh(
  arrays: Record<string, TiledArray>,
  prefix: string,
  m: {
    vertices: number;
    triangles: number;
    indexBytes: number;
    steps?: boolean;
    meshopt?: MeshoptIndex;
    attributes: StoredAttribute[];
  },
  origin: { x: number; z: number },
  what: string,
): PlainMesh {
  const bytesOf = (name: string) => {
    const array = arrays[name];
    if (!(array instanceof Uint8Array)) throw new Error(`${what}: no ${name}`);
    return array;
  };
  const mesh: PlainMesh = {
    attributes: {},
    index: m.meshopt
      ? // (A mesh of lines: `triangles` is its indices / 3, not whole.)
        indexFromMeshopt(
          bytesOf(`${prefix}index:meshopt`),
          m.meshopt,
          Math.round(m.triangles * 3),
          m.vertices,
        )
      : m.steps
        ? indexFromSteps(bytesOf(`${prefix}index:steps`), m.vertices)
        : unplanes(bytesOf(`${prefix}index`), m.indexBytes),
  };
  for (const { name, itemSize, normalized, step, oct } of m.attributes) {
    if (oct) {
      const pairs = arrays[`${prefix}${name}:oct`];
      if (!(pairs instanceof Int8Array)) throw new Error(`${what}: no ${prefix}${name}:oct`);
      mesh.attributes[name] = { array: fromOctArray(pairs), itemSize, normalized };
      continue;
    }
    if (step !== undefined) {
      mesh.attributes[name] = {
        array: fromSteps(
          bytesOf(`${prefix}${name}:steps`),
          itemSize,
          step,
          name === 'position' ? gridOffsets(origin, step) : [],
        ),
        itemSize,
        normalized,
      };
      continue;
    }
    const array = arrays[`${prefix}${name}`];
    if (!array) throw new Error(`${what}: no ${prefix}${name}`);
    mesh.attributes[name] = { array, itemSize, normalized };
  }
  return mesh;
}

/** The mesh's attributes (as `quantised` keeps them) and its vertices welded: equal ones made one
 * through the index, the triangles as they were; with `stepM`, its positions and `farCentre` to
 * that many metres on the world's grid first (`FAR_STEP_M`, `GROUND_STEP_M`). */
export function welded(
  mesh: MeshSource,
  origin: { x: number; z: number },
  stepM?: number,
): PlainMesh {
  const names = Object.keys(mesh.attributes).sort();
  const position = mesh.attributes.position;
  if (!position) throw new Error('geometry3d: a mesh without positions');
  const count = position.array.length / 3;
  const kept = names.map((name) => {
    const attribute = mesh.attributes[name]!;
    if (attribute.array.length !== count * attribute.itemSize)
      throw new Error(`geometry3d: ${name} has ${attribute.array.length} values for ${count}`);
    const { array, normalized } = quantised(name, attribute, origin, stepM);
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    return {
      name,
      array,
      normalized,
      itemSize: attribute.itemSize,
      bytes,
      stride: bytes.length / count,
    };
  });
  // An open-addressed table of the new vertices, by a hash of each one's bytes.
  let size = 1;
  while (size < count * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const first: number[] = [];
  const newOf = new Uint32Array(count);
  const same = (a: number, b: number) => {
    for (const { bytes, stride } of kept)
      for (let k = 0; k < stride; k++)
        if (bytes[a * stride + k] !== bytes[b * stride + k]) return false;
    return true;
  };
  for (let v = 0; v < count; v++) {
    let h = 0x811c9dc5;
    for (const { bytes, stride } of kept)
      for (let k = v * stride, end = k + stride; k < end; k++)
        h = Math.imul(h ^ bytes[k]!, 0x01000193);
    let slot = (h >>> 0) & (size - 1);
    for (;;) {
      const at = table[slot]!;
      if (at < 0) {
        table[slot] = first.length;
        newOf[v] = first.length;
        first.push(v);
        break;
      }
      if (same(first[at]!, v)) {
        newOf[v] = at;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  const vertices = first.length;
  const attributes: PlainMesh['attributes'] = {};
  for (const { name, array, normalized, itemSize } of kept) {
    const out = new (array.constructor as new (n: number) => TiledArray)(vertices * itemSize);
    for (let n = 0; n < vertices; n++)
      for (let k = 0; k < itemSize; k++) out[n * itemSize + k] = array[first[n]! * itemSize + k]!;
    attributes[name] = { array: out, itemSize, normalized };
  }
  const source = mesh.index?.array;
  const length = source ? source.length : count;
  const index = vertices < 65536 ? new Uint16Array(length) : new Uint32Array(length);
  for (let k = 0; k < length; k++) index[k] = newOf[source ? source[k]! : k]!;
  return { attributes, index };
}

/** TASK-736: the container version of a file written with `stepM`: 2 without, 3 by steps
 * (TASK-731), 4 with a meshoptimizer index (any of `meshes`). */
export const versionOf = (
  stepM: number | undefined,
  meshes: Record<string, { meshopt?: unknown }>,
) => (Object.values(meshes).some((m) => m.meshopt) ? 4 : stepM === undefined ? 2 : 3);

/** A tile's file (before gzip): its meshes by kind (empty ones left out), and its piers; with
 * `ids` (TASK-712), which object drew which triangles of them (runs on a mesh left out are
 * dropped; none left: no table); with `palette` (TASK-722), the colours the meshes' `colourIndex`
 * index (only the entries the written meshes use, numbered again; none used: no palette). */
export function encodeTile3d(
  kind: typeof TILE3D_KIND | typeof FAR3D_KIND,
  tile: [number, number],
  origin: { x: number; z: number },
  meshes: Partial<Record<MeshKind, MeshSource>>,
  piers: readonly { x: number; y: number; height: number; base: number }[] = [],
  ids?: RefRanges,
  palette?: PaletteSource,
  stepM?: number,
): { bytes: Uint8Array; meta: Tile3dMeta; decoded: number } {
  const arrays: Record<string, TiledArray> = {};
  const meta: Tile3dMeta = { origin, tile, meshes: {}, piers: piers.length };
  let compact: ReturnType<typeof compactPalette> | undefined;
  if (palette) {
    const written = Object.entries(meshes).filter(
      ([, m]) => m?.attributes.position?.array.length && m.attributes.colourIndex,
    ) as [string, MeshSource][];
    const c = compactPalette(
      palette,
      written.map(([, m]) => m),
    );
    if (c.entries > 1) {
      compact = c;
      meshes = { ...meshes };
      written.forEach(([name, m], k) => {
        const index = c.index[k]!;
        meshes[name as MeshKind] = {
          ...m,
          attributes: {
            ...m.attributes,
            colourIndex: { array: index, itemSize: 1, normalized: false },
          },
        };
      });
    }
  }
  const min: [number, number, number] = [Infinity, Infinity, Infinity],
    max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let decodedExtra = 0;
  for (const [name, source] of Object.entries(meshes)) {
    if (!source?.attributes.position?.array.length) continue;
    const mesh = welded(source, origin, stepM);
    const p = mesh.attributes.position!.array;
    for (let i = 0; i < p.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const v = p[i + k]! + (k === 0 ? origin.x : k === 2 ? origin.z : 0);
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    const stored = storedMesh(mesh, `${name}:`, origin, stepM);
    meta.meshes[name] = {
      vertices: p.length / 3,
      triangles: mesh.index.length / 3,
      indexBytes: mesh.index.BYTES_PER_ELEMENT,
      ...(stored.steps && { steps: true }),
      ...(stored.meshopt && { meshopt: stored.meshopt }),
      attributes: stored.attributes,
    };
    if (compact && mesh.attributes.colourIndex)
      stored.arrays[`${name}:colourIndex`] = indexSteps(mesh.attributes.colourIndex.array);
    Object.assign(arrays, stored.arrays);
    decodedExtra += stored.extra;
  }
  if (piers.length)
    arrays.piers = new Float32Array(piers.flatMap((p) => [p.x, p.y, p.height, p.base]));
  if (min[0] <= max[0]) meta.box = { min, max };
  const table =
    ids &&
    idsTable(
      ids,
      Object.fromEntries(Object.entries(meta.meshes).map(([name, m]) => [name, m.triangles])),
    );
  if (table) {
    meta.ids = table.meta;
    Object.assign(arrays, table.arrays);
  }
  if (compact) {
    const { refs, rows } = ownerRows(compact.owners, table?.meta.refs ?? []);
    meta.palette = { entries: compact.entries, owners: compact.owners.length, refs };
    arrays.palette = compact.colours;
    arrays['palette:owners'] = rows;
  }
  // TASK-731: stored by steps, format 3 (a reader of 2 alone cannot read the normals); TASK-736:
  // with a meshoptimizer index, 4.
  const bytes = encodeTiled(kind, meta, arrays, versionOf(stepM, meta.meshes));
  // TASK-728: `decoded`, about its size as decoded (its arrays as the page holds them; the file's
  // own size where nothing is stored by steps): what a manifest's `raw` gives the budgets.
  return { bytes, meta, decoded: bytes.length + decodedExtra };
}

/** A tile's meshes and piers from its file (after gunzip): the attributes are views on its
 * bytes, the indices made again from their byte planes. */
export function decodeTile3d(file: TiledFile | Uint8Array) {
  const tiled =
    file instanceof Uint8Array ? decodeTiled<Tile3dMeta>(file) : (file as TiledFile<Tile3dMeta>);
  if (tiled.kind !== TILE3D_KIND && tiled.kind !== FAR3D_KIND)
    throw new Error(`Not a 3D tile: ${tiled.kind}`);
  const meta = tiled.meta;
  const meshes: Partial<Record<MeshKind, PlainMesh>> = {};
  for (const [name, m] of Object.entries(meta.meshes)) {
    const mesh = readMesh(tiled.arrays, `${name}:`, m, meta.origin, '3D tile');
    // TASK-722: a palette's index, stored as its steps.
    const index = mesh.attributes.colourIndex;
    if (meta.palette && index?.array instanceof Uint8Array)
      index.array = unindexSteps(index.array, meta.palette.entries);
    meshes[name as MeshKind] = mesh;
  }
  const piers = tiled.arrays.piers;
  // TASK-712: the table, where the tile has one.
  let ids: Tile3dIds | undefined;
  if (meta.ids) {
    ids = { refs: meta.ids.refs, ranges: {} };
    for (const [name, n] of Object.entries(meta.ids.ranges)) {
      const stored = tiled.arrays[`${name}:ids`];
      if (!(stored instanceof Uint8Array) || stored.length !== 12 * n)
        throw new Error(`3D tile: no table for ${name}`);
      const runs = unplanes(stored, 4) as Uint32Array;
      // The gaps back to first triangles.
      for (let r = 0, end = 0; r < n; r++) {
        runs[n + r]! += end;
        end = runs[n + r]! + runs[2 * n + r]!;
      }
      ids.ranges[name as MeshKind] = runs;
    }
  }
  // TASK-722: the palette, where the tile has one.
  let palette: Tile3dPalette | undefined;
  if (meta.palette) {
    const { entries, owners: n, refs: extra } = meta.palette;
    const colours = tiled.arrays.palette,
      owners = tiled.arrays['palette:owners'];
    if (
      !(colours instanceof Uint8Array) ||
      colours.length !== 4 * entries ||
      !(owners instanceof Uint8Array) ||
      owners.length !== 12 * n
    )
      throw new Error('3D tile: no palette');
    const rows = unplanes(owners, 4) as Uint32Array;
    const named = [...(meta.ids?.refs ?? []), ...extra];
    const first = rows.slice(n, 2 * n);
    // The gaps back to first entries.
    for (let k = 0, end = 0; k < n; k++) {
      first[k]! += end;
      end = first[k]! + rows[2 * n + k]!;
    }
    palette = {
      colours,
      refs: Array.from(rows.subarray(0, n), (at) => named[at]!),
      first,
      count: rows.slice(2 * n),
    };
  }
  return {
    kind: tiled.kind,
    meta,
    meshes,
    piers: piers instanceof Float32Array ? piers : new Float32Array(0),
    ...(ids && { ids }),
    ...(palette && { palette }),
  };
}
