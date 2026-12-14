import type { Vec2 } from '../geo/vec2';
import type { WalkGraph } from './walk';

/**
 * TASK-523: the walk links' lines in two typed arrays, for the engine's worker. As `{x, y}`
 * objects they took 172 MB of the worker's share of the tab's one JS heap on the Lübeck region
 * (about 100 bytes a point once posted); here 16 bytes a point, outside it. Link `i`'s points
 * are `coords[2 * offsets[i]]` up to `coords[2 * offsets[i + 1]]`, x then y.
 */
export interface PackedLines {
  coords: Float64Array;
  offsets: Uint32Array;
}

export function packLines(lines: readonly (readonly Vec2[])[]): PackedLines {
  const offsets = new Uint32Array(lines.length + 1);
  for (let i = 0; i < lines.length; i++) offsets[i + 1] = offsets[i]! + lines[i]!.length;
  const coords = new Float64Array(2 * offsets[lines.length]!);
  let at = 0;
  for (const line of lines)
    for (const p of line) {
      coords[at++] = p.x;
      coords[at++] = p.y;
    }
  return { coords, offsets };
}

/** Line `i` of `packed`, as the points it was packed from (the same numbers, a new array). */
export function unpackLine({ coords, offsets }: PackedLines, i: number): Vec2[] {
  const from = offsets[i]!,
    to = offsets[i + 1]!;
  const line: Vec2[] = new Array(to - from);
  for (let k = from; k < to; k++) line[k - from] = { x: coords[2 * k]!, y: coords[2 * k + 1]! };
  return line;
}

/** TASK-523: lane normals packed (`CompiledCity.packedNormals`): lane `i`'s are line `of[i]` of
 * `lines`, one line for the lanes of a road that share theirs. As `{x, y}` objects they held
 * 39 MB of the Lübeck region's main heap after the build, read again only for the paint. */
export interface PackedNormals {
  lines: PackedLines;
  of: Uint32Array;
}

/** Packs `lanes`' normals, leaving each lane's own empty. */
export function packLaneNormals(lanes: readonly { normals: Vec2[] }[]): PackedNormals {
  const index = new Map<readonly Vec2[], number>();
  const lines: Vec2[][] = [];
  const of = new Uint32Array(lanes.length);
  lanes.forEach((lane, i) => {
    let line = index.get(lane.normals);
    if (line === undefined) {
      index.set(lane.normals, (line = lines.length));
      lines.push(lane.normals);
    }
    of[i] = line;
  });
  for (const lane of lanes) lane.normals = [];
  return { lines: packLines(lines), of };
}

/** Lane `lane`'s normals: unpacked (a new array) where the city packed them, else its own. */
export function laneNormals(
  city: { lanes: readonly { normals: Vec2[] }[]; packedNormals?: PackedNormals },
  lane: number,
): readonly Vec2[] {
  const packed = city.packedNormals;
  return packed ? unpackLine(packed.lines, packed.of[lane]!) : city.lanes[lane]!.normals;
}

/** Walk link `link`'s line: the link's own on the main thread; in the worker, whose links come
 * without them (`simView`), unpacked from `packedLines`. */
export function walkLine(walk: WalkGraph, link: number): readonly Vec2[] {
  return walk.packedLines ? unpackLine(walk.packedLines, link) : walk.links[link]!.line;
}

/** Link `link`'s bounding box [minX, minY, maxX, maxY], without unpacking it. */
export function walkLineBox(walk: WalkGraph, link: number): [number, number, number, number] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const packed = walk.packedLines;
  if (packed) {
    const { coords, offsets } = packed;
    for (let k = offsets[link]!; k < offsets[link + 1]!; k++) {
      const x = coords[2 * k]!,
        y = coords[2 * k + 1]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  } else
    for (const { x, y } of walk.links[link]!.line) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  return [minX, minY, maxX, maxY];
}
