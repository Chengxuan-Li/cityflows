/** The bridges over the water and the valleys of a tile of the plain town on ground with heights: straight
 * decks from bank to bank, as the full piece has them (render3d/heights.ts `bridgeSpans`). What the
 * elevation has of a bridge is not in the ground (water-level.ts). No DOM. */
import { distance, nearestOnPolyline } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';

/** A street, a path or a rail by the nodes it goes through. */
export interface Way {
  nodes: readonly number[];
  bridge: boolean;
  layer?: number;
  /** Of a street with its pavements, or of a track: half its width, metres. */
  halfM?: number;
  /** A track: it lies on a street's deck where it runs beside one. */
  track?: boolean;
}
/** A deck's line with its heights. */
export interface Deck<W> {
  way: W;
  line: (Vec2 & { h: number })[];
}

/** A cut deck this far over or under the ground between the banks is a high bridge's, metres. */
const HIGH_M = 4;
/** And so deep a valley under its line is crossed without water, metres, as in the full piece
 * (render3d/heights.ts `gorgeDepthM`). */
const VALLEY_M = 2;
/** A path's bridge no further from a street's or a track's on its layer than this is one deck with it, and
 * a track's with a street's, metres, and is looked at so often. */
const ABREAST_M = 4;
const ABREAST_STEP_M = 8;
/** A track of another layer is looked at closer, and lies on the street's deck only along it, within 15 degrees. */
const BESIDE_STEP_M = 2;
const ALONG_SIN = Math.sin((15 * Math.PI) / 180);
/** A path's bridge that lies under a street's from end to end hangs so far below it, metres: a deck's
 * thickness and the room for someone on a bicycle. */
const HUNG_M = 3.3;

/** What the decks are made on. */
export interface Site {
  /** Where a node lies. */
  at: (node: number) => Vec2 | undefined;
  /** The ground's height; over the water that of its banks. */
  ground: (p: Vec2) => number;
  isWater: (p: Vec2) => boolean;
}

/** The decks in a tile, whose edges lie `half` from its middle. The bridges that cross neither water nor a
 * valley lie on the ground, as all else does, and are left out. What the tile's edge cuts ends on it at the
 * ground's height there, which the tile beside it has too; but a high bridge goes on level, each tile
 * knowing its own bank. */
export function decksOf<W extends Way>(
  ways: readonly W[],
  { at, ground, isWater }: Site,
  half: number,
): Deck<W>[] {
  const outside = ({ x, y }: Vec2) => Math.max(Math.abs(x), Math.abs(y)) > half;
  /** The bridges' parts in the tile, by the places they go through; a cut is a place of its own. */
  const parts: { way: W; keys: string[] }[] = [];
  const places = new Map<string, Vec2>();
  const cuts = new Set<string>();
  const landed = new Set<string>();
  for (const way of ways) {
    if (!way.bridge) {
      for (const node of way.nodes) landed.add(`${node}`);
      continue;
    }
    let keys: string[] = [];
    const end = () => {
      if (keys.length > 1) parts.push({ way, keys });
      keys = [];
    };
    const put = (key: string, p: Vec2) => {
      places.set(key, p);
      keys.push(key);
    };
    way.nodes.forEach((node, i) => {
      const p = at(node);
      if (!p) return end();
      const last = i ? at(way.nodes[i - 1]!) : undefined;
      if (last)
        for (const t of edgeCuts(last, p, half)) {
          const q = { x: last.x + (p.x - last.x) * t, y: last.y + (p.y - last.y) * t };
          const key = `${way.nodes[i - 1]}:${node}:${t}`;
          cuts.add(key);
          put(key, q);
          // Out over the edge, or in again.
          if (keys.length > 1) end();
        }
      if (!outside(p)) put(`${node}`, p);
    });
    end();
  }

  const beside = new Map<string, { key: string; m: number }[]>();
  const join = (a: string, b: string) => {
    const [p, q] = [places.get(a)!, places.get(b)!];
    const m = Math.max(0.1, Math.hypot(p.x - q.x, p.y - q.y));
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const)
      beside.set(from, [...(beside.get(from) ?? []), { key: to, m }]);
  };
  for (const { keys } of parts) for (let i = 1; i < keys.length; i++) join(keys[i - 1]!, keys[i]!);

  const heights = new Map<string, number>();
  const over = new Set<string>();
  const seen = new Set<string>();
  for (const first of beside.keys()) {
    if (seen.has(first)) continue;
    // All that hangs together.
    const whole = [first];
    seen.add(first);
    for (const key of whole)
      for (const { key: next } of beside.get(key)!)
        if (!seen.has(next)) {
          seen.add(next);
          whole.push(next);
        }
    const crosses = whole.some((key) =>
      beside.get(key)!.some(({ key: next, m }) => {
        const [p, q] = [places.get(key)!, places.get(next)!];
        const n = Math.ceil(m / 4);
        return Array.from({ length: n }, (_, i) => (i + 0.5) / n).some((t) =>
          isWater({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }),
        );
      }),
    );
    const ends = whole.filter((key) => landed.has(key) || beside.get(key)!.length === 1);
    const held = new Set<string>();
    for (const key of ends)
      if (!cuts.has(key)) {
        heights.set(key, ground(places.get(key)!));
        held.add(key);
      }
    const mean = [...held].reduce((sum, key) => sum + heights.get(key)!, 0) / held.size;
    for (const key of whole)
      if (cuts.has(key)) {
        const h = ground(places.get(key)!);
        heights.set(key, Math.abs(h - mean) > HIGH_M ? mean : h);
        held.add(key);
      }
    // Straight between those that are held, and where decks meet, the mean by their lengths.
    const free = whole.filter((key) => !held.has(key));
    for (const key of free)
      heights.set(
        key,
        held.size
          ? [...held].reduce((sum, k) => sum + heights.get(k)!, 0) / held.size
          : ground(places.get(key)!),
      );
    for (let pass = 0, most = 1; pass < 2000 && most > 0.001; pass++) {
      most = 0;
      // Forth and back, so that a long line of them settles soon.
      for (let i = 0; i < free.length; i++) {
        const key = free[pass % 2 ? free.length - 1 - i : i]!;
        let sum = 0,
          weight = 0;
        for (const { key: next, m } of beside.get(key)!) {
          sum += heights.get(next)! / m;
          weight += 1 / m;
        }
        most = Math.max(most, Math.abs(sum / weight - heights.get(key)!));
        heights.set(key, sum / weight);
      }
    }
    const falls = () =>
      whole.some((key) =>
        beside.get(key)!.some(({ key: next, m }) => {
          const [p, q] = [places.get(key)!, places.get(next)!];
          const [a, b] = [heights.get(key)!, heights.get(next)!];
          const n = Math.ceil(m / 4);
          return Array.from({ length: n }, (_, i) => (i + 0.5) / n).some(
            (t) =>
              a + (b - a) * t - ground({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }) >=
              VALLEY_M,
          );
        }),
      );
    if (crosses || falls()) for (const key of whole) over.add(key);
  }
  const decks = parts
    .filter(({ keys }) => over.has(keys[0]!))
    .map(({ way, keys }) => ({
      way,
      line: keys.map((key) => ({ ...places.get(key)!, h: heights.get(key)! })),
    }));
  const wideOf = ({ way, line }: Deck<W>, layer = way.layer ?? 1): Wide[] => {
    if (way.halfM === undefined) return [];
    const along = [0];
    for (let i = 1; i < line.length; i++)
      along.push(along[i - 1]! + distance(line[i - 1]!, line[i]!));
    return [{ layer, halfM: way.halfM, line, along }];
  };
  const streets = decks.flatMap((deck) => (deck.way.track ? [] : wideOf(deck)));
  const wide = [...streets];
  const tracks = new Map(
    decks.flatMap((deck): [Deck<W>, Deck<W>][] => {
      if (!deck.way.track) return [];
      const layer = layerBeside(deck, streets);
      const on = abreast(deck, streets, layer);
      wide.push(...wideOf(on, layer));
      return [[deck, on]];
    }),
  );
  return decks.map((deck) =>
    deck.way.halfM === undefined
      ? (hung(deck, streets) ?? abreast(deck, wide))
      : (tracks.get(deck) ?? deck),
  );
}

/** A deck's line, and how far along it its places are. */
interface Wide {
  layer: number;
  halfM: number;
  line: Deck<unknown>['line'];
  along: number[];
}
/** How far beyond a deck's edge a place lies, and the deck's height and heading there. */
function nearOn({ halfM, line, along }: Wide, p: Vec2) {
  const near = nearestOnPolyline(line, p);
  const i = Math.max(
    1,
    along.findIndex((s) => s >= near.along),
  );
  const [a, b] = [line[i - 1]!, line[i]!];
  const t = (near.along - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
  return {
    awayM: near.away - halfM,
    h: a.h + (b.h - a.h) * Math.min(1, t),
    heading: Math.atan2(b.y - a.y, b.x - a.x),
  };
}

/** The layer of a track's deck: its own where a street on it lies beside it from end to end, else the nearest
 * such street's. It is nowhere over or under that street, and runs along it. A layer says only which of two is
 * the higher where one covers the other. */
function layerBeside<W extends Way>({ way, line }: Deck<W>, streets: readonly Wide[]) {
  const own = way.layer ?? 1;
  let best = own,
    nearestM = Infinity;
  for (const layer of new Set([own, ...streets.map((street) => street.layer)])) {
    const on = streets.filter((street) => street.layer === layer);
    let sumM = 0;
    const beside = line.slice(1).every((q, i) => {
      const p = line[i]!;
      const n = Math.max(1, Math.ceil(distance(p, q) / BESIDE_STEP_M));
      const heading = Math.atan2(q.y - p.y, q.x - p.x);
      return Array.from({ length: n + 1 }, (_, k) => k / n).every((t) => {
        const x = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, h: p.h + (q.h - p.h) * t };
        const near = on
          .map((street) => nearOn(street, x))
          .reduce((a, b) => (b.awayM < a.awayM ? b : a), { awayM: Infinity, h: 0, heading: 0 });
        sumM += near.awayM / n;
        return (
          near.awayM > 0 &&
          near.awayM <= ABREAST_M &&
          Math.abs(Math.sin(heading - near.heading)) <= ALONG_SIN &&
          Math.abs(near.h - x.h) < HIGH_M
        );
      });
    });
    if (beside && layer === own) return own;
    if (beside && sumM < nearestM) [best, nearestM] = [layer, sumM];
  }
  return best;
}

/** A path's deck under a street's that ends where it does. */
function hung<W extends Way>(deck: Deck<W>, streets: readonly Wide[]): Deck<W> | undefined {
  for (const over of streets) {
    if (over.layer <= (deck.way.layer ?? 1)) continue;
    const at = deck.line.map((p) => ({ p, ...nearOn(over, p) }));
    if (at.every(({ p, awayM, h }) => awayM < 0 && Math.abs(h - p.h) < HIGH_M))
      return { ...deck, line: at.map(({ p, h }) => ({ ...p, h: Math.min(p.h, h - HUNG_M) })) };
  }
  return undefined;
}

/** A path's deck with the height of the street's or the track's nearest to it, which ends on another bank
 * than it, and a track's with that of the street's. */
function abreast<W extends Way>(
  deck: Deck<W>,
  wide: readonly Wide[],
  layer = deck.way.layer ?? 1,
): Deck<W> {
  let any = false;
  const at = (p: Deck<W>['line'][number]) => {
    let h: number | undefined,
      edge = ABREAST_M;
    for (const other of wide) {
      if (other.layer !== layer) continue;
      const near = nearOn(other, p);
      if (near.awayM > edge) continue;
      [edge, h] = [near.awayM, near.h];
    }
    if (h === undefined) return p;
    any = true;
    return { ...p, h };
  };
  const line = deck.line.flatMap((p, i) => {
    const q = deck.line[i + 1];
    const n = q ? Math.ceil(distance(p, q) / ABREAST_STEP_M) : 1;
    return Array.from({ length: n }, (_, k) => {
      const t = k / n;
      return q && k
        ? { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, h: p.h + (q.h - p.h) * t }
        : p;
    }).map(at);
  });
  return any ? { ...deck, line } : deck;
}

/** Where a line from one place to another crosses the tile's edge, in order: none, one or two. */
function edgeCuts(a: Vec2, b: Vec2, half: number): number[] {
  const cuts: number[] = [];
  for (const [u, v, s, t] of [
    [a.x, b.x, a.y, b.y],
    [a.y, b.y, a.x, b.x],
  ] as const)
    for (const edge of [-half, half]) {
      if (u < edge === v < edge) continue;
      const k = (edge - u) / (v - u);
      if (Math.abs(s + (t - s) * k) <= half) cuts.push(k);
    }
  return [...new Set(cuts)].sort((m, n) => m - n);
}

/** How thick a deck is, metres. */
const DECK_M = 0.8;
/** Loose triangles with their directions. */
export interface DeckMesh {
  position: number[];
  normal: number[];
}
/** A deck's top and its two sides. */
export function deckMesh(line: readonly (Vec2 & { h: number })[], width: number): DeckMesh {
  const position: number[] = [],
    normal: number[] = [];
  const put = (up: readonly number[], ...corners: readonly number[][]) => {
    for (const k of [0, 1, 2, 0, 2, 3]) {
      position.push(...corners[k]!);
      normal.push(...up);
    }
  };
  const r = width / 2;
  // At a bend the sides meet on the line that halves it.
  const across = line.map((p, i) => {
    const [a, b] = [line[Math.max(0, i - 1)]!, line[Math.min(line.length - 1, i + 1)]!];
    const turn = (m: Vec2, n: Vec2) => {
      const long = Math.hypot(n.x - m.x, n.y - m.y) || 1;
      return { x: -(n.y - m.y) / long, y: (n.x - m.x) / long };
    };
    const [one, other] = [
      i ? turn(a, p) : turn(p, b),
      i + 1 < line.length ? turn(p, b) : turn(a, p),
    ];
    const sum = { x: one.x + other.x, y: one.y + other.y };
    const k = 2 / Math.max(0.5, sum.x ** 2 + sum.y ** 2);
    return { x: sum.x * k * r, y: sum.y * k * r };
  });
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const [m, n] = [across[i - 1]!, across[i]!];
    const edge = (side: number, down: number) => [
      [a.x + side * m.x, a.h - down, a.y + side * m.y],
      [b.x + side * n.x, b.h - down, b.y + side * n.y],
    ];
    const [[a1, b1], [a2, b2]] = [edge(1, 0), edge(-1, 0)] as [number[][], number[][]];
    put([0, 1, 0], a1!, b1!, b2!, a2!);
    for (const side of [1, -1]) {
      const [[top1, top2], [low1, low2]] = [edge(side, 0), edge(side, DECK_M)] as [
        number[][],
        number[][],
      ];
      put([(side * m.x) / r, 0, (side * m.y) / r], top1!, top2!, low2!, low1!);
    }
  }
  return { position, normal };
}
