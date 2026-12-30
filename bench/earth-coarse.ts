/** What a town is from afar, worked out ahead from its buildings (earth-coarse-pack.ts): houses grown together
 * into blocks, coarser with each level, and how much of the ground is built on, as areas of a tint.
 * Pure: numbers in, numbers out. Units are those of a tile, 4096 to its side. */
import {
  EndType,
  FillRule,
  JoinType,
  inflatePaths,
  rectClip,
  union,
  type Paths64,
  type Rect64,
} from 'clipper2-ts';
import {
  EXTENT,
  areaOf,
  boxOf,
  inside,
  polygonsOf,
  type Polygon,
  type Unit,
} from '../src/earth/tiles/shapes';

/** Of the blocks of a zoom: gaps narrower than `closeM` are filled, what is smaller than `leastM2` is
 * left out, and an outline may stray `errorM` from the true one: a third of a pixel where the level begins to be
 * seen. */
export const LEVELS = {
  13: { closeM: 6, leastM2: 40, errorM: 2 },
  12: { closeM: 12, leastM2: 120, errorM: 4 },
  11: { closeM: 24, leastM2: 400, errorM: 8 },
} as const;
export type Level = keyof typeof LEVELS;

const pathsOf = (polygons: readonly Polygon[]): Paths64 =>
  polygons.flat().map((ring) => ring.map(([x, y]) => ({ x, y })));
const ringsOf = (paths: Paths64) => paths.map((path) => path.map(({ x, y }): Unit => [x, y]));

/** Outlines grown together where less than `gap` lies between them. A gap's two sides must both be
 * given: at a tile's edge, what lies so far beyond it too. */
export function closed(polygons: readonly Polygon[], gap: number): Polygon[] {
  const grown = inflatePaths(pathsOf(polygons), gap / 2, JoinType.Miter, EndType.Polygon, 2);
  const back = inflatePaths(grown, -gap / 2, JoinType.Miter, EndType.Polygon, 2);
  return polygonsOf(ringsOf(back));
}

/** What lies in a tile, and `more` units round it. */
export function within(polygons: readonly Polygon[], more: number): Polygon[] {
  const rect = { left: -more, top: -more, right: EXTENT + more, bottom: EXTENT + more };
  return polygons.flatMap((polygon) => {
    const { minX, minY, maxX, maxY } = boxOf(polygon);
    if (minX >= rect.left && minY >= rect.top && maxX <= rect.right && maxY <= rect.bottom)
      return [polygon];
    if (maxX <= rect.left || maxY <= rect.top || minX >= rect.right || minY >= rect.bottom)
      return [];
    // The holes run the other way round than their outline, and so they stay when all are joined.
    const cut = rectClip(rect as Rect64, pathsOf([polygon]));
    return polygonsOf(ringsOf(union(cut, FillRule.NonZero)));
  });
}

const onEdge = ([x, y]: Unit) => x <= 0 || y <= 0 || x >= EXTENT || y >= EXTENT;

/** A ring with fewer points, none of which was farther than `error` from it. Its points on the tile's
 * edge stay, so that the neighbour's outline goes on from them. */
export function simpler(ring: readonly Unit[], error: number): Unit[] {
  const fixed = ring.flatMap((point, i) => (onEdge(point) ? [i] : []));
  if (fixed.length < 2) {
    // From the point that is farthest from the first, and that one.
    const from = fixed[0] ?? 0;
    const [x, y] = ring[from]!;
    let far = from;
    ring.forEach((p, i) => {
      if (Math.hypot(p[0] - x, p[1] - y) > Math.hypot(ring[far]![0] - x, ring[far]![1] - y))
        far = i;
    });
    fixed.splice(0, fixed.length, Math.min(from, far), Math.max(from, far));
  }
  const out: Unit[] = [];
  const keep = (from: number, to: number) => {
    const at = (i: number) => ring[i % ring.length]!;
    const [a, b] = [at(from), at(to)];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const long = dx * dx + dy * dy;
    let [worst, off] = [-1, error];
    for (let i = from + 1; i < to; i++) {
      const [px, py] = [at(i)[0] - a[0], at(i)[1] - a[1]];
      const t = long ? Math.max(0, Math.min(1, (px * dx + py * dy) / long)) : 0;
      const far = Math.hypot(px - t * dx, py - t * dy);
      if (far > off) [worst, off] = [i, far];
    }
    if (worst < 0) return void out.push(a);
    keep(from, worst);
    keep(worst, to);
  };
  fixed.forEach((from, i) => keep(from, fixed[i + 1] ?? fixed[0]! + ring.length));
  return out;
}

/** The pieces of `n` by `n` finer tiles as one coarse tile: joined where they touch, in its units, and as
 * plain as the level asks for. A piece reaches a little over its tile's edge. */
export function joined(
  pieces: readonly { dx: number; dy: number; polygons: readonly Polygon[] }[],
  n: number,
  { leastM2, errorM }: { leastM2: number; errorM: number },
  metres: number,
): Polygon[] {
  const [alone, touching]: [Polygon[], Polygon[]] = [[], []];
  for (const { dx, dy, polygons } of pieces)
    for (const polygon of polygons) {
      const placed = polygon.map((ring) =>
        ring.map(([x, y]): Unit => [x + dx * EXTENT, y + dy * EXTENT]),
      );
      (polygon[0]!.some(onEdge) ? touching : alone).push(placed);
    }
  const one = polygonsOf(ringsOf(union(pathsOf(touching), FillRule.NonZero)));
  const small = [...alone, ...one].map((polygon) =>
    polygon.map((ring) => ring.map(([x, y]): Unit => [Math.round(x / n), Math.round(y / n)])),
  );
  const least = leastM2 / metres ** 2;
  return within(small, 0).flatMap((polygon) => {
    const rings = polygon.map((ring) => simpler(ring, errorM / metres));
    const [outer, ...holes] = rings as [Unit[], ...Unit[][]];
    const big = (ring: Unit[]) => ring.length > 2 && areaOf([ring]) >= least;
    return big(outer) ? [[outer, ...holes.filter(big)]] : [];
  });
}

/** Of a building: where it is, how much ground it covers and how high it is, if that is mapped. */
export interface Fact {
  x: number;
  y: number;
  area: number;
  heightM?: number;
}
export interface Figures {
  /** The mean height of those whose height is mapped, metres, and their share of the ground, percent. */
  heightM: number;
  mapped: number;
}

/** The figures of each block, from the buildings that lie in it. */
export function figuresOf(blocks: readonly Polygon[], facts: readonly Fact[]): Figures[] {
  const CELLS = 64;
  const cell = (n: number) => Math.max(0, Math.min(CELLS - 1, Math.floor((n * CELLS) / EXTENT)));
  const at: number[][] = Array.from({ length: CELLS ** 2 }, () => []);
  blocks.forEach((polygon, i) => {
    const { minX, minY, maxX, maxY } = boxOf(polygon);
    for (let y = cell(minY); y <= cell(maxY); y++)
      for (let x = cell(minX); x <= cell(maxX); x++) at[y * CELLS + x]!.push(i);
  });
  const sums = blocks.map(() => ({ all: 0, mapped: 0, high: 0 }));
  for (const { x, y, area, heightM } of facts) {
    const block = at[cell(y) * CELLS + cell(x)]!.find((i) => inside([x, y], blocks[i]![0]!));
    if (block === undefined) continue;
    const sum = sums[block]!;
    sum.all += area;
    if (heightM === undefined) continue;
    sum.mapped += area;
    sum.high += area * heightM;
  }
  return sums.map(({ all, mapped, high }) => ({
    heightM: mapped ? Math.max(1, Math.min(255, Math.round(high / mapped))) : 0,
    // In tenths: finer steps would give every block a look of its own in the file.
    mapped: mapped ? Math.max(10, 10 * Math.round((10 * mapped) / all)) : 0,
  }));
}

// ---------------------------------------------------------------------------------------------
// The tint.

/** Cells to a tile's side. */
export const CELLS = 128;
/** From how much of its ground being built on a cell is town, and from how much it is nothing else:
 * a street of houses in gardens has a fifth. */
const TOWN = [0.03, 0.16] as const;

export const townOf = (built: number) =>
  Math.max(0, Math.min(1, (built - TOWN[0]) / (TOWN[1] - TOWN[0])));

/** Which of `side` by `side` points, evenly spread over a tile, are built on. */
export function builtAt(polygons: readonly Polygon[], side: number): Uint8Array {
  const step = EXTENT / side;
  const hit = new Uint8Array(side * side);
  for (const polygon of polygons) {
    const { minY, maxY } = boxOf(polygon);
    const first = Math.max(0, Math.ceil(minY / step - 0.5));
    for (let row = first; row < side && (row + 0.5) * step <= maxY; row++) {
      const y = (row + 0.5) * step;
      const cuts: number[] = [];
      for (const ring of polygon)
        ring.forEach(([bx, by], i) => {
          const [ax, ay] = ring.at(i - 1)!;
          if (ay > y !== by > y) cuts.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        });
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        const last = Math.min(side - 1, Math.floor(cuts[i + 1]! / step - 0.5));
        for (let x = Math.max(0, Math.ceil(cuts[i]! / step - 0.5)); x <= last; x++)
          hit[row * side + x] = 1;
      }
    }
  }
  return hit;
}

/** Values on a grid, row by row. */
export interface Grid {
  side: number;
  values: Float32Array;
}

/** Each four cells as one, as they would melt together in the eye. */
export function halved({ side, values }: Grid): Grid {
  const half = side / 2;
  const at = (x: number, y: number) => values[y * side + x]!;
  return {
    side: half,
    values: Float32Array.from({ length: half * half }, (_, i) => {
      const [x, y] = [2 * (i % half), 2 * Math.floor(i / half)];
      return (at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1)) / 4;
    }),
  };
}

/** Each cell with a little of its neighbours: the edge of a town is no line of squares. */
export function softened({ side, values }: Grid): Grid {
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= side || y >= side ? 0 : values[y * side + x]!;
  const out = Float32Array.from(values, (_, i) => {
    const [x, y] = [i % side, Math.floor(i / side)];
    let sum = 0;
    for (const dy of [-1, 0, 1])
      for (const dx of [-1, 0, 1]) sum += at(x + dx, y + dy) * (dx ? 1 : 2) * (dy ? 1 : 2);
    return sum / 16;
  });
  return { side, values: out };
}

/** The areas of a tile where a grid is over `limit`, in the tile's units: `left` and `top` are its
 * first cell. They go on a little beyond the tile, so that its edge is not seen. */
export function over({ side, values }: Grid, left: number, top: number, limit: number): Polygon[] {
  const ROUND = 3;
  const wide = CELLS + 2 * ROUND;
  const unit = EXTENT / CELLS;
  // The outermost cells count as empty, which closes every line.
  const at = (x: number, y: number) => {
    const [gx, gy] = [x - ROUND + left, y - ROUND + top];
    const out = x < 1 || y < 1 || x >= wide - 1 || y >= wide - 1;
    return out || gx < 0 || gy < 0 || gx >= side || gy >= side ? 0 : values[gy * side + gx]!;
  };
  /** Where a line of the grid is crossed: `across` from a cell to the one east of it, else south. */
  const points = new Map<number, Unit>();
  const next = new Map<number, number>();
  const crossing = (x: number, y: number, across: 0 | 1) => {
    const key = (y * wide + x) * 2 + across;
    if (!points.has(key)) {
      const [a, b] = [at(x, y), across ? at(x + 1, y) : at(x, y + 1)];
      const t = (limit - a) / (b - a);
      const place = (n: number, on: number) => Math.round((n - ROUND + 0.5 + on) * unit);
      points.set(key, [place(x, across ? t : 0), place(y, across ? 0 : t)]);
    }
    return key;
  };
  for (let y = 0; y + 1 < wide; y++)
    for (let x = 0; x + 1 < wide; x++) {
      const corners = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
      const is = corners.map((value) => value > limit);
      if (is.every((one) => one === is[0])) continue;
      // The four sides, clockwise; the way goes in where the ground turns to town, and out again.
      const sides = [
        () => crossing(x, y, 1),
        () => crossing(x + 1, y, 0),
        () => crossing(x, y + 1, 1),
        () => crossing(x, y, 0),
      ];
      const ins = [0, 1, 2, 3].filter((i) => !is[i] && is[(i + 1) % 4]);
      const outs = [0, 1, 2, 3].filter((i) => is[i] && !is[(i + 1) % 4]);
      const mean = corners.reduce((sum, value) => sum + value, 0) / 4;
      for (const from of outs) {
        // Of two towns that meet in a corner: one, if the middle is town.
        const after = (i: number) => (i - from + 4) % 4;
        const sorted = [...ins].sort((a, b) => after(a) - after(b));
        const to = mean > limit ? sorted[0]! : sorted.at(-1)!;
        next.set(sides[from]!(), sides[to]!());
      }
    }
  const rings: Unit[][] = [];
  while (next.size) {
    const ring: Unit[] = [];
    for (let key = next.keys().next().value; key !== undefined && next.has(key);) {
      ring.push(points.get(key)!);
      const then = next.get(key)!;
      next.delete(key);
      key = then;
    }
    rings.push(ring);
  }
  return polygonsOf(rings);
}
