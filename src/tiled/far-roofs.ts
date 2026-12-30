import type { PlainMesh } from './geometry3d';

/**
 * Large regions (docs/decisions/2026-12-20-large-regions-plan.md, "Far tier: roof colours"): the
 * far buildings' tops in the colour of the roofs the near tier draws over them. A far building
 * (render3d/far.ts) is a prism, or a box with a ridge, whose top took one of the style's two roof
 * colours by its slope; the near tier draws each roof in its own colour and, in the model city,
 * its own finish (render3d/roof-finish.ts: clay, slate, gravel, sedum, ...), and puts guessed
 * gables on the small houses the map leaves flat (the `roofs` layer). From the far tier the city
 * then read pale where the near one is red and slate.
 *
 * A pack step of the join gives each far building's vertices the roof found under
 * its middle in its near tiles (the highest up-facing face of the 3D tile's detailed buildings or
 * of the `roofs` layer's guessed roofs there): two attributes, Uint8 each,
 * - `farRoof`: the roof's finish (its `facade.y`, 0 for none) and its colour (`facade.z`, sRGB
 *   bytes), which the model city draws (style-pass.ts);
 * - `farRoofColour`: its vertex colour (as `color` holds it) and, last, 0 where a roof was found,
 *   255 where none (a far building whose middle lies off its roof): the Standard look's.
 * The shaders (context.ts, style-pass.ts, under `CF_FAR_ROOFS`, which the tiled view sets) colour
 * every face of a far building that is not a wall with them; a tile without the attributes reads
 * WebGL's default (0, 0, 0, 1): none found.
 */

/** Bumped whenever the far roofs a pack step derives from the same tiles change (2: TASK-728,
 * the tiles stored by steps). */
export const FAR_ROOFS_VERSION = 2;
/** The faces that are roofs: as the far shader tells a wall (|n.y| < 0.12). */
const ROOF_UP = 0.12;
/** The lookup grid's cell, metres. */
const CELL_M = 16;

interface Faces {
  /** Per face: x and z of its three corners, world. */
  xz: number[];
  /** Per face: its highest y. */
  top: number[];
  /** Per face: finish, colour r, g, b (the model's), vertex colour r, g, b (the Standard's). */
  info: number[];
}

/** The up-facing faces of a near mesh (positions from `origin`) with the attributes of a building
 * mesh (context.ts: `facade`, `color`, `windowInfo`, `uv`), added to `faces`; a mesh of a tile with
 * a palette (TASK-722) has its colours by `colourIndex` in `palette` (the tile's RGBA entries, as
 * `color` holds them). */
export function addRoofFaces(
  mesh: PlainMesh,
  origin: { x: number; z: number },
  faces: Faces,
  palette?: Uint8Array,
) {
  const p = mesh.attributes.position!.array,
    f = mesh.attributes.facade!.array,
    colour = mesh.attributes.color?.array,
    index3 = mesh.attributes.colourIndex?.array,
    w = mesh.attributes.windowInfo?.array,
    uv = mesh.attributes.uv?.array;
  // A vertex's colour channel `k`: its own, else its palette entry's.
  const c = (v: number, k: number) =>
    colour ? colour[v * 3 + k]! : index3 && palette ? palette[index3[v]! * 4 + k]! : 0;
  const index = mesh.index;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t]!,
      b = index[t + 1]!,
      d = index[t + 2]!;
    const ux = p[b * 3]! - p[a * 3]!,
      uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
      uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[d * 3]! - p[a * 3]!,
      vy = p[d * 3 + 1]! - p[a * 3 + 1]!,
      vz = p[d * 3 + 2]! - p[a * 3 + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!len || Math.abs(ny) / len < ROOF_UP) continue;
    for (const v of [a, b, d]) faces.xz.push(p[v * 3]! + origin.x, p[v * 3 + 2]! + origin.z);
    faces.top.push(Math.max(p[a * 3 + 1]!, p[b * 3 + 1]!, p[d * 3 + 1]!));
    // As the model city's shader reads a roof's finish (style-looks.ts `modelBuilding`).
    const fin = (w ? w[a * 3 + 2]! <= 0 : true) && (uv ? uv[a * 2 + 1]! < 0.5 : true);
    const packed = Math.round(f[a * 4 + 2]!);
    faces.info.push(
      fin ? Math.min(255, Math.max(0, Math.round(f[a * 4 + 1]!))) : 0,
      (packed >> 16) & 255,
      (packed >> 8) & 255,
      packed & 255,
      c(a, 0),
      c(a, 1),
      c(a, 2),
    );
  }
}

export const roofFaces = (): Faces => ({ xz: [], top: [], info: [] });

/** Whether (x, z) lies in face `k` (either winding). */
function inFace(faces: Faces, k: number, x: number, z: number) {
  const q = faces.xz;
  const ax = q[k * 6]!,
    az = q[k * 6 + 1]!,
    bx = q[k * 6 + 2]!,
    bz = q[k * 6 + 3]!,
    cx = q[k * 6 + 4]!,
    cz = q[k * 6 + 5]!;
  const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz),
    d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz),
    d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** The highest of `faces` over a point (its index), or -1: by a grid of `CELL_M` cells. */
export function roofLookup(faces: Faces): (x: number, z: number) => number {
  const n = faces.top.length;
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity;
  for (let k = 0; k < faces.xz.length; k += 2) {
    x0 = Math.min(x0, faces.xz[k]!);
    x1 = Math.max(x1, faces.xz[k]!);
    z0 = Math.min(z0, faces.xz[k + 1]!);
    z1 = Math.max(z1, faces.xz[k + 1]!);
  }
  const cols = n ? Math.ceil((x1 - x0) / CELL_M) + 1 : 0,
    rows = n ? Math.ceil((z1 - z0) / CELL_M) + 1 : 0;
  const cells = new Map<number, number[]>();
  for (let k = 0; k < n; k++) {
    let fx0 = Infinity,
      fx1 = -Infinity,
      fz0 = Infinity,
      fz1 = -Infinity;
    for (let v = 0; v < 3; v++) {
      const x = faces.xz[k * 6 + v * 2]!,
        z = faces.xz[k * 6 + v * 2 + 1]!;
      [fx0, fx1, fz0, fz1] = [
        Math.min(fx0, x),
        Math.max(fx1, x),
        Math.min(fz0, z),
        Math.max(fz1, z),
      ];
    }
    for (let r = Math.floor((fz0 - z0) / CELL_M); r <= Math.floor((fz1 - z0) / CELL_M); r++)
      for (let q = Math.floor((fx0 - x0) / CELL_M); q <= Math.floor((fx1 - x0) / CELL_M); q++) {
        const key = r * cols + q;
        let list = cells.get(key);
        if (!list) cells.set(key, (list = []));
        list.push(k);
      }
  }
  const roofAt = (x: number, z: number) => {
    const q = Math.floor((x - x0) / CELL_M),
      r = Math.floor((z - z0) / CELL_M);
    if (q < 0 || r < 0 || q >= cols || r >= rows) return -1;
    let best = -1;
    for (const k of cells.get(r * cols + q) ?? [])
      if ((best < 0 || faces.top[k]! > faces.top[best]!) && inFace(faces, k, x, z)) best = k;
    return best;
  };
  return roofAt;
}

/**
 * The far buildings' `farRoof` and `farRoofColour` (one record a vertex) from the roof faces of
 * their near tiles: each building's (its vertices share `farCentre`'s x and z) the highest face
 * under its middle.
 */
export function farRoofAttributes(far: PlainMesh, faces: Faces) {
  const roofAt = roofLookup(faces);
  const centre = far.attributes.farCentre!;
  const count = far.attributes.position!.array.length / 3;
  const roof = new Uint8Array(count * 4),
    colour = new Uint8Array(count * 4);
  const found = new Map<string, number>();
  let buildings = 0,
    roofed = 0;
  for (let v = 0; v < count; v++) {
    const x = centre.array[v * centre.itemSize]!,
      z = centre.array[v * centre.itemSize + 1]!;
    const key = `${x},${z}`;
    let k = found.get(key);
    if (k === undefined) {
      found.set(key, (k = roofAt(x, z)));
      buildings++;
      if (k >= 0) roofed++;
    }
    if (k < 0) {
      colour[v * 4 + 3] = 255;
      continue;
    }
    for (let i = 0; i < 4; i++) roof[v * 4 + i] = faces.info[k * 7 + i]!;
    for (let i = 0; i < 3; i++) colour[v * 4 + i] = faces.info[k * 7 + 4 + i]!;
  }
  return { roof, colour, buildings, roofed };
}

/** TASK-728: the up-facing faces of a far tile's buildings (positions from `origin`) whose roof
 * was found (`farRoofAttributes`), added to `faces` with that roof's finish and colours, for the
 * coarse levels' boxes (tiles-pack.ts `paintTile`). */
export function addFarRoofFaces(far: PlainMesh, origin: { x: number; z: number }, faces: Faces) {
  const roof = far.attributes.farRoof?.array,
    colour = far.attributes.farRoofColour?.array;
  if (!roof || !colour) return;
  const p = far.attributes.position!.array;
  const index = far.index;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t]!,
      b = index[t + 1]!,
      d = index[t + 2]!;
    if (colour[a * 4 + 3]! >= 128) continue;
    const ux = p[b * 3]! - p[a * 3]!,
      uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
      uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[d * 3]! - p[a * 3]!,
      vy = p[d * 3 + 1]! - p[a * 3 + 1]!,
      vz = p[d * 3 + 2]! - p[a * 3 + 2]!;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!len || Math.abs(ny) / len < ROOF_UP) continue;
    for (const v of [a, b, d]) faces.xz.push(p[v * 3]! + origin.x, p[v * 3 + 2]! + origin.z);
    faces.top.push(Math.max(p[a * 3 + 1]!, p[b * 3 + 1]!, p[d * 3 + 1]!));
    faces.info.push(
      roof[a * 4]!,
      roof[a * 4 + 1]!,
      roof[a * 4 + 2]!,
      roof[a * 4 + 3]!,
      colour[a * 4]!,
      colour[a * 4 + 1]!,
      colour[a * 4 + 2]!,
    );
  }
}

const linear = (byte: number) => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** TASK-728: the colour face `k` of `faces` shows in the model city, linear: its finish's where it
 * has one (sRGB bytes; style-looks.ts `modelRoofFinish` draws that colour), else its vertex
 * colour (linear bytes, as `color` holds it). */
export function roofColourOf(faces: Faces, k: number): [number, number, number] {
  const i = faces.info;
  return i[k * 7]! > 0
    ? [linear(i[k * 7 + 1]!), linear(i[k * 7 + 2]!), linear(i[k * 7 + 3]!)]
    : [i[k * 7 + 4]! / 255, i[k * 7 + 5]! / 255, i[k * 7 + 6]! / 255];
}
