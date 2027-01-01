/** What of a plain tile lies on the ground, laid on its slopes. No DOM: it runs in the tile's worker. */
import { BufferAttribute, BufferGeometry } from 'three';
import { drape, type Terrain } from '../../render3d/terrain';
import { mergeVertices } from '../../render3d/buffers';
import { arraysOf, geometryOf, type Arrays } from './arrays';

/** Loose triangles cut at the folds of the ground and laid on it: their corners. */
export function draped(corners: Float32Array, terrain: Terrain): Float32Array {
  if (!corners.length) return corners;
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(corners, 3));
  return drape(geometry, terrain, 0).getAttribute('position').array as Float32Array;
}
/** The same as a mesh. */
export const laid = (corners: Float32Array, terrain: Terrain) =>
  sloped({ position: { array: draped(corners, terrain), itemSize: 3 } }, terrain);

/** A mesh of loose triangles on the ground with the light of its slopes, each corner once: cut by the
 * ground they are many. */
export function sloped(mesh: Arrays, { grid, groundAt }: Terrain): Arrays {
  const normal = slopesAt(mesh.position!.array, grid!.cellM, groundAt);
  const loose = geometryOf({ ...mesh, normal: { array: normal, itemSize: 4, normalized: true } });
  return arraysOf(mergeVertices(loose));
}

/** Which way the ground faces at each corner, four numbers each: as one round surface, so that no fold
 * shows and what lies on the ground has the light of the ground. */
export function slopesAt(
  corners: ArrayLike<number>,
  step: number,
  groundAt: (x: number, y: number) => number,
): Int8Array {
  const out = new Int8Array((corners.length / 3) * 4);
  for (let i = 0, k = 0; i < corners.length; i += 3, k += 4) {
    const [x, y] = [corners[i]!, corners[i + 2]!];
    const east = (groundAt(x - step, y) - groundAt(x + step, y)) / (2 * step),
      south = (groundAt(x, y - step) - groundAt(x, y + step)) / (2 * step);
    const long = Math.hypot(east, 1, south);
    out[k] = Math.round((127 * east) / long);
    out[k + 1] = Math.round(127 / long);
    out[k + 2] = Math.round((127 * south) / long);
  }
  return out;
}

/** A ground of `side` points a side as a mesh, with a wall down from just under its edges, so far, metres:
 * the ground beside it is of other points, and nothing shows between. */
export function groundMesh(
  side: number,
  at: (col: number, row: number) => readonly [x: number, height: number, y: number],
  downM: number,
): { corners: Float32Array; index: Uint32Array } {
  const corners = new Float32Array(3 * (side * side + 8 * side));
  const index: number[] = [];
  const last = side - 1;
  for (let row = 0; row < side; row++)
    for (let col = 0; col < side; col++) {
      const a = row * side + col;
      corners.set(at(col, row), 3 * a);
      if (row < last && col < last) index.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
    }
  const edges = [
    (i: number) => i,
    (i: number) => last * side + i,
    (i: number) => i * side,
    (i: number) => i * side + last,
  ];
  let n = side * side;
  for (const edge of edges)
    for (let i = 0; i < side; i++, n += 2) {
      const [x, height, y] = corners.subarray(3 * edge(i));
      corners.set([x!, height! - downM / 150, y!, x!, height! - downM, y!], 3 * n);
      if (i < last) index.push(n, n + 1, n + 2, n + 2, n + 1, n + 3);
    }
  return { corners, index: Uint32Array.from(index) };
}

/** The bare ground of a tile, under all that lies on it. */
export function bareGround(terrain: Terrain, sideM: number, downM: number): Arrays {
  const { cellM } = terrain.grid!;
  const side = Math.round(sideM / cellM) + 1;
  const { corners, index } = groundMesh(
    side,
    (col, row) => {
      const [x, y] = [col * cellM - sideM / 2, row * cellM - sideM / 2];
      return [x, terrain.groundAt(x, y), y];
    },
    downM,
  );
  return {
    position: { array: corners, itemSize: 3 },
    normal: { array: slopesAt(corners, cellM, terrain.groundAt), itemSize: 4, normalized: true },
    index: { array: index, itemSize: 1 },
  };
}
