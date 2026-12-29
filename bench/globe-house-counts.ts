// Prototype (not for main): what of a tile's near detail lies in its houses (bench/globe-in-houses.mjs says
// it of baked tiles). The streets, the ground and the rails are made without a building (dev/globe/detail.ts),
// so a path runs on through a house that is mapped across it, and on a slope the ground may come out of a
// low roof. The plan is x and y in metres, z is up.
export interface P {
  x: number;
  y: number;
}
/** Triangles: nine numbers each, x, height and y of its corners as three.js has them. */
export type Triangles = Float32Array;

/** A building's outline: its outer ring and its courtyards, open or closed. */
export interface Outline {
  ref: string;
  rings: P[][];
}

const cross = (a: P, b: P, x: number, y: number) =>
  (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);

/** Twice the area of a ring that lies in a triangle, whose corners go round to the left. */
function twiceWithin(ring: readonly P[], [a, b, c]: readonly [P, P, P]) {
  let points: readonly P[] = ring;
  for (const [p, q] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    const kept: P[] = [];
    for (let i = 0; i < points.length; i++) {
      const from = points[i]!,
        to = points[(i + 1) % points.length]!;
      const u = cross(p, q, from.x, from.y),
        v = cross(p, q, to.x, to.y);
      if (u >= 0) kept.push(from);
      if (u >= 0 !== v >= 0) {
        const t = u / (u - v);
        kept.push({ x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) });
      }
    }
    if (kept.length < 3) return 0;
    points = kept;
  }
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!;
    sum += p.x * q.y - q.x * p.y;
  });
  return Math.abs(sum);
}

export function isInside(rings: readonly (readonly P[])[], x: number, y: number) {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!,
        b = ring[j]!;
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
  return inside;
}

const boxOf = (points: readonly P[]) => {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const { x, y } of points) {
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  }
  return box;
};

/** Finds the triangles over a place, or near a box, of those that are not upright. */
export class Surface {
  private readonly cells = new Map<number, number[]>();
  private readonly cellM = 8;

  constructor(readonly triangles: Triangles) {
    for (let i = 0; i < triangles.length; i += 9) {
      const [a, b, c] = this.corners(i);
      if (Math.abs(cross(a, b, c.x, c.y)) < 1e-6) continue;
      this.over(boxOf([a, b, c]), (key) => {
        const list = this.cells.get(key);
        if (list) list.push(i);
        else this.cells.set(key, [i]);
      });
    }
  }

  private over({ x0, y0, x1, y1 }: ReturnType<typeof boxOf>, visit: (key: number) => void) {
    const cell = (n: number) => Math.floor(n / this.cellM);
    for (let x = cell(x0); x <= cell(x1); x++)
      for (let y = cell(y0); y <= cell(y1); y++) visit(x * 100_003 + y);
  }

  corners(i: number): [P, P, P] {
    const t = this.triangles;
    const at = (k: number) => ({ x: t[i + k]!, y: t[i + k + 2]! });
    return [at(0), at(3), at(6)];
  }

  near(box: ReturnType<typeof boxOf>) {
    const found = new Set<number>();
    this.over(box, (key) => this.cells.get(key)?.forEach((i) => found.add(i)));
    return found;
  }

  /** The highest of it over a place. */
  topAt(x: number, y: number): number | undefined {
    let top: number | undefined;
    for (const i of this.cells.get(
      Math.floor(x / this.cellM) * 100_003 + Math.floor(y / this.cellM),
    ) ?? []) {
      const [a, b, c] = this.corners(i);
      const all = cross(a, b, c.x, c.y);
      const u = cross(b, c, x, y) / all,
        v = cross(c, a, x, y) / all,
        w = 1 - u - v;
      if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
      const t = this.triangles;
      const h = u * t[i + 1]! + v * t[i + 4]! + w * t[i + 7]!;
      if (top === undefined || h > top) top = h;
    }
    return top;
  }

  /** How much of it lies in an outline, square metres in plan. */
  areaIn({ rings }: Outline) {
    let twice = 0;
    for (const i of this.near(boxOf(rings[0]!))) {
      const [a, b, c] = this.corners(i);
      const left: [P, P, P] = cross(a, b, c.x, c.y) > 0 ? [a, b, c] : [a, c, b];
      rings.forEach((ring, r) => (twice += (r ? -1 : 1) * twiceWithin(ring, left)));
    }
    return twice / 2;
  }
}

/** An area in a house that is worth a count, square metres. */
export const LEAST_M2 = 0.1;

/** In how many houses a surface lies, and how much of it. */
export function inHouses(surface: Surface, houses: readonly Outline[]) {
  const found = houses
    .map((house) => ({ ref: house.ref, m2: surface.areaIn(house) }))
    .filter(({ m2 }) => m2 >= LEAST_M2)
    .sort((a, b) => b.m2 - a.m2);
  return { houses: found.length, m2: found.reduce((sum, { m2 }) => sum + m2, 0), most: found };
}

/** What of an outline has nothing of a surface, whose triangles do not overlap, square metres: a house over an
 * opening in the ground. */
export function bareIn(surface: Surface, house: Outline) {
  let twice = 0;
  house.rings.forEach((ring, r) => {
    let sum = 0;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      sum += p.x * q.y - q.x * p.y;
    });
    twice += (r ? -1 : 1) * Math.abs(sum);
  });
  return twice / 2 - surface.areaIn(house);
}

/** Places in an outline, a metre apart, and just inside of its walls, where the eaves are lowest. */
export function* placesIn({ rings }: Outline, stepM = 1): Generator<P> {
  const { x0, y0, x1, y1 } = boxOf(rings[0]!);
  for (let x = x0 + stepM / 2; x < x1; x += stepM)
    for (let y = y0 + stepM / 2; y < y1; y += stepM) if (isInside(rings, x, y)) yield { x, y };
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % ring.length]!;
      const long = Math.hypot(b.x - a.x, b.y - a.y);
      const count = Math.ceil(long / stepM);
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count;
        const [mx, my] = [a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)];
        const [nx, ny] = [(0.05 * (a.y - b.y)) / long, (0.05 * (b.x - a.x)) / long];
        for (const side of [1, -1])
          if (isInside(rings, mx + side * nx, my + side * ny))
            yield { x: mx + side * nx, y: my + side * ny };
      }
    }
}

/** A surface that comes out of a roof by less is not counted, metres. */
export const LEAST_OUT_M = 0.02;

/** The houses out of whose roof a surface comes, by how much at most, and where: only there can what lies in
 * a house be seen from outside. */
export function throughRoofs(surface: Surface, roofs: Surface, houses: readonly Outline[]) {
  return houses
    .flatMap((house) => {
      let most = LEAST_OUT_M,
        at: P | undefined,
        out = 0,
        all = 0;
      for (const p of placesIn(house)) {
        const roof = roofs.topAt(p.x, p.y);
        if (roof === undefined) continue;
        all++;
        const by = (surface.topAt(p.x, p.y) ?? -Infinity) - roof;
        if (by <= LEAST_OUT_M) continue;
        out++;
        if (by > most) [most, at] = [by, p];
      }
      return at ? [{ ref: house.ref, byM: most, at, share: out / all }] : [];
    })
    .sort((a, b) => b.byM - a.byM);
}

/** How much of a line lies in houses, metres. */
export function lengthIn(line: readonly P[], houses: Iterable<Outline>) {
  let sum = 0;
  for (const { rings } of houses)
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!,
        b = line[i]!;
      const cuts = [0, 1];
      for (const ring of rings)
        ring.forEach((p, k) => {
          const q = ring[(k + 1) % ring.length]!;
          const u = cross(p, q, a.x, a.y),
            v = cross(p, q, b.x, b.y);
          if (u > 0 === v > 0) return;
          const t = u / (u - v);
          if (cross(a, b, p.x, p.y) > 0 !== cross(a, b, q.x, q.y) > 0) cuts.push(t);
        });
      cuts.sort((m, n) => m - n);
      for (let k = 1; k < cuts.length; k++) {
        const t = (cuts[k - 1]! + cuts[k]!) / 2;
        if (isInside(rings, a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)))
          sum += (cuts[k]! - cuts[k - 1]!) * Math.hypot(b.x - a.x, b.y - a.y);
      }
    }
  return sum;
}
