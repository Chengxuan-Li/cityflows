/** What of a plain tile lies on the ground, laid on its slopes. No DOM: it runs in the tile's worker. */
import { BufferAttribute, BufferGeometry } from 'three';
import type { Vec2 } from '../../geo/vec2';
import { drape, type Terrain } from '../../render3d/terrain';
import { mergeVertices } from '../../render3d/buffers';
import { arraysOf, geometryOf, type Arrays } from './arrays';
import type { DeckMesh } from './decks';

/** Loose triangles cut at the folds of the ground and laid on it: their corners. */
export function draped(corners: Float32Array, terrain: Terrain): Float32Array {
  if (!corners.length) return corners;
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(corners, 3));
  return drape(geometry, terrain, 0).getAttribute('position').array as Float32Array;
}
/** The same as a mesh, with the decks of its bridges. */
export function laid(
  corners: Float32Array,
  terrain: Terrain,
  decks: readonly DeckMesh[] = [],
): Arrays {
  const low = draped(corners, terrain);
  const position = new Float32Array(
    decks.reduce((sum, deck) => sum + deck.position.length, low.length),
  );
  position.set(low);
  const normal = new Int8Array((position.length / 3) * 4);
  normal.set(slopesAt(low, terrain.grid!.cellM, terrain.groundAt));
  let n = low.length / 3;
  for (const deck of decks) {
    position.set(deck.position, 3 * n);
    for (let i = 0; i < deck.normal.length; i += 3, n++)
      for (let k = 0; k < 3; k++) normal[4 * n + k] = Math.round(127 * deck.normal[i + k]!);
  }
  return merged({
    position: { array: position, itemSize: 3 },
    normal: { array: normal, itemSize: 4, normalized: true },
  });
}
/** Loose triangles with each corner once. */
export const merged = (loose: Arrays) => arraysOf(mergeVertices(geometryOf(loose)));

/** A mesh of loose triangles on the ground with the light of its slopes, each corner once: cut by the
 * ground they are many. */
export function sloped(mesh: Arrays, { grid, groundAt }: Terrain): Arrays {
  const normal = slopesAt(mesh.position!.array, grid!.cellM, groundAt);
  return merged({ ...mesh, normal: { array: normal, itemSize: 4, normalized: true } });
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

/** The bare ground of a tile, under all that lies on it; with `shore` the water is cut out of it. */
export function bareGround(
  terrain: Terrain,
  sideM: number,
  downM: number,
  shore?: Terrain,
): Arrays {
  const { cellM } = terrain.grid!;
  const side = Math.round(sideM / cellM) + 1;
  let { corners, index } = groundMesh(
    side,
    (col, row) => {
      const [x, y] = [col * cellM - sideM / 2, row * cellM - sideM / 2];
      return [x, terrain.groundAt(x, y), y];
    },
    downM,
  );
  if (shore?.patchAreas) ({ corners, index } = withoutWater(corners, index, side, downM, shore));
  return {
    position: { array: corners, itemSize: 3 },
    normal: { array: slopesAt(corners, cellM, terrain.groundAt), itemSize: 4, normalized: true },
    index: { array: index, itemSize: 1 },
  };
}

/** Pieces of the wall along a cell that the water's edge crosses. */
const PIECES = 10;
/** `groundMesh`'s ground without the water: the triangles at the shore are cut, and the walls at the edges
 * of the tile are left out in it: from far they would show through as a line. */
function withoutWater(
  corners: Float32Array,
  index: Uint32Array,
  side: number,
  downM: number,
  shore: Terrain,
) {
  const areas = shore.patchAreas!;
  const kept: number[] = [];
  const cut: number[] = [],
    walls: number[] = [];
  const ground = 6 * (side - 1) ** 2;
  const at = (i: number) => ({ x: corners[3 * i]!, y: corners[3 * i + 2]! });
  for (let i = 0; i < ground; i += 3) {
    const three = [index[i]!, index[i + 1]!, index[i + 2]!];
    const [a, b, c] = three.map(at) as [Vec2, Vec2, Vec2];
    const near = areas.near(
      ...([Math.min(a.x, b.x, c.x), Math.min(a.y, b.y, c.y)] as const),
      ...([Math.max(a.x, b.x, c.x), Math.max(a.y, b.y, c.y)] as const),
    );
    if (near.length && areas.crossing([a, b, c]).size)
      for (const p of [a, b, c]) cut.push(p.x, 0, p.y);
    else {
      const middle = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
      if (!near.some((area) => areas.contains(area, middle))) kept.push(...three);
    }
  }
  // Each piece of a wall is two triangles, whose first two corners are its one end, top and foot.
  for (let i = ground; i < index.length; i += 6) {
    const [from, to] = [at(index[i]!), at(index[i + 2]!)];
    const place = (t: number) => ({
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
    });
    const wet = Array.from({ length: PIECES }, (_, n) => {
      const p = place((n + 0.5) / PIECES);
      return areas.near(p.x, p.y, p.x, p.y).some((area) => areas.contains(area, p));
    });
    if (!wet.includes(true)) {
      kept.push(...index.subarray(i, i + 6));
      continue;
    }
    const foot = Math.min(corners[3 * index[i]! + 1]!, corners[3 * index[i + 2]! + 1]!) - downM;
    for (let n = 0; n < PIECES; n++) {
      if (wet[n]) continue;
      const [p, q] = [place(n / PIECES), place((n + 1) / PIECES)].map(({ x, y }) => ({
        ...{ x, y, h: shore.surfaceAt(x, y) - downM / 150 },
      })) as [Vec2 & { h: number }, Vec2 & { h: number }];
      walls.push(p.x, p.h, p.y, p.x, foot, p.y, q.x, q.h, q.y);
      walls.push(q.x, q.h, q.y, p.x, foot, p.y, q.x, foot, q.y);
    }
  }
  const more = [draped(Float32Array.from(cut), shore), walls];
  const all = new Float32Array(corners.length + more[0]!.length + more[1]!.length);
  all.set(corners);
  all.set(more[0]!, corners.length);
  all.set(more[1]!, corners.length + more[0]!.length);
  for (let n = corners.length / 3; n < all.length / 3; n++) kept.push(n);
  return { corners: all, index: Uint32Array.from(kept) };
}
