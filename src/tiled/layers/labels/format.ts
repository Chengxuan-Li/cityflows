import { cumulativeLengths } from '../../../geo/polyline';
import type { Vec2 } from '../../../geo/vec2';
import type {
  LabelCandidate,
  LabelStyle,
  PointCandidate,
  StreetCandidate,
} from '../../../render/labels';
import type { Prism } from '../../../render3d/labels';
import type { TiledArray } from '../../format';
import type { LayerTile, LayerTileContent } from '../types';

/**
 * Tiled region, phase D: the labels' tiles. The app's candidates (render/labels.ts
 * `labelCandidates`, the same list the 2D map and the 3D view place) are cut offline into tiles;
 * the page places and draws them with the app's 3D labels (render3d/labels.ts `Labels3D`).
 *
 * - `labels` (near grid): each street line meeting the tile, with its candidates (the name at
 *   its middle and its repeats), its surface height at each corner (decks and ramps) and an id
 *   that is the same in every tile it meets; and the occluders: the tile's buildings
 *   (`buildingPrisms`, by each one's middle) and road decks (`deckPrisms`).
 * - `place-labels` (ground grid): the places', stations' and stops' names, each with the area a
 *   hidden one moves within (`pointAreas`).
 *
 * Text and candidates are the tile's JSON `extra`; coordinates world metres to the centimetre.
 * The prisms are instance sets: `<b|d>prisms` (`span`: first ring and rings; `height`: bottom
 * and top), `<b|d>rings` (`span`: first point and points), `<b|d>points` (`xy`: metres from the
 * tile's corner, Float32: decimetres moved a label on a bridge in the old town test).
 */

export interface LineEntry {
  /** The line's index in the place's list: the same in every tile it meets. */
  id: number;
  text: string;
  style: LabelStyle;
  /** x, y pairs, world metres. */
  points: number[];
  /** The surface height at each point. */
  h: number[];
  widths: number[];
  junctions: { atM: number; radiusM: number }[];
  /** Its candidates: anchor along it, level, rank and key. */
  candidates: { a: number; l: number; r: number; k: string }[];
}

export interface PointEntry {
  kind: PointCandidate['kind'];
  text: string;
  style: LabelStyle;
  rank: number;
  key: string;
  pos: [number, number];
  minZoom: number;
  /** null for none (Infinity). */
  maxZoom: number | null;
  areaM?: { width: number; height: number };
  markerM?: number;
  /** Its area, closed, as x, y pairs. */
  area?: number[];
}

export interface StreetExtra {
  lines: LineEntry[];
}
export interface PlaceExtra {
  points: PointEntry[];
}

const cm = (v: number) => Math.round(v * 100) / 100;
const flat = (points: readonly Vec2[]) => points.flatMap((p) => [cm(p.x), cm(p.y)]);
const unflat = (values: readonly number[]) => {
  const out: Vec2[] = [];
  for (let i = 0; i < values.length; i += 2) out.push({ x: values[i]!, y: values[i + 1]! });
  return out;
};

/** A street line's entry from its candidates (all on `line`) and its corners' heights. */
export function lineEntry(
  id: number,
  line: readonly Vec2[],
  candidates: readonly StreetCandidate[],
  heightOf: (p: Vec2) => number,
): LineEntry {
  const first = candidates[0]!;
  for (const c of candidates)
    if (c.text !== first.text || c.style !== first.style || c.widths !== first.widths)
      throw new Error(`labels: the candidates of line ${id} differ`);
  return {
    id,
    text: first.text,
    style: first.style,
    points: flat(line),
    h: line.map((p) => cm(heightOf(p))),
    widths: first.widths.map(cm),
    junctions: first.junctions.map((j) => ({ atM: cm(j.atM), radiusM: cm(j.radiusM) })),
    candidates: candidates.map((c) => ({ a: cm(c.anchorM), l: c.level, r: c.rank, k: c.key })),
  };
}

/** A line entry's candidates again, on one line of points, and its corners' heights. */
export function lineCandidates(entry: LineEntry) {
  const line = unflat(entry.points);
  const lengths = cumulativeLengths(line);
  const heights = new Map<Vec2, number>();
  line.forEach((p, i) => heights.set(p, entry.h[i]!));
  const candidates: StreetCandidate[] = entry.candidates.map((c) => ({
    kind: 'street',
    text: entry.text,
    style: entry.style,
    rank: c.r,
    key: c.k,
    line,
    lengths,
    widths: entry.widths,
    junctions: entry.junctions,
    anchorM: c.a,
    level: c.l,
  }));
  return { line, candidates, heights };
}

export function pointEntry(c: PointCandidate, area: readonly Vec2[] | undefined): PointEntry {
  return {
    kind: c.kind,
    text: c.text,
    style: c.style,
    rank: c.rank,
    key: c.key,
    pos: [cm(c.pos.x), cm(c.pos.y)],
    minZoom: c.minZoom,
    maxZoom: Number.isFinite(c.maxZoom) ? c.maxZoom : null,
    ...(c.areaM && { areaM: { width: cm(c.areaM.width), height: cm(c.areaM.height) } }),
    ...(c.markerM !== undefined && { markerM: c.markerM }),
    ...(area && { area: flat(area) }),
  };
}

export function pointCandidate(e: PointEntry): { candidate: PointCandidate; area?: Vec2[] } {
  const candidate: PointCandidate = {
    kind: e.kind,
    text: e.text,
    style: e.style,
    rank: e.rank,
    key: e.key,
    pos: { x: e.pos[0], y: e.pos[1] },
    minZoom: e.minZoom,
    maxZoom: e.maxZoom ?? Infinity,
    ...(e.areaM && { areaM: e.areaM }),
    ...(e.markerM !== undefined && { markerM: e.markerM }),
  };
  return { candidate, ...(e.area && { area: unflat(e.area) }) };
}

/** Placement order (render/labels.ts): by rank, ties by key. */
export const byRank = (a: LabelCandidate, b: LabelCandidate) =>
  a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** Prisms as a tile's instance sets `<prefix>prisms`, `<prefix>rings`, `<prefix>points`. */
export function prismInstances(
  prefix: string,
  prisms: readonly Prism[],
  origin: { x: number; z: number },
): NonNullable<LayerTileContent['instances']> {
  if (!prisms.length) return {};
  let rings = 0,
    points = 0;
  for (const p of prisms) {
    rings += p.rings.length;
    for (const r of p.rings) points += r.length;
  }
  const pSpan = new Uint32Array(prisms.length * 2),
    pHeight = new Float32Array(prisms.length * 2),
    rSpan = new Uint32Array(rings * 2),
    xy = new Float32Array(points * 2);
  let r = 0,
    q = 0;
  prisms.forEach((p, i) => {
    pSpan[i * 2] = r;
    pSpan[i * 2 + 1] = p.rings.length;
    pHeight[i * 2] = p.bottom;
    pHeight[i * 2 + 1] = p.top;
    for (const ring of p.rings) {
      rSpan[r * 2] = q;
      rSpan[r * 2 + 1] = ring.length;
      r++;
      for (const pt of ring) {
        xy[q * 2] = pt.x - origin.x;
        xy[q * 2 + 1] = pt.y - origin.z;
        q++;
      }
    }
  });
  const set = (array: TiledArray, itemSize: number) => ({ array, itemSize });
  return {
    [`${prefix}prisms`]: { span: set(pSpan, 2), height: set(pHeight, 2) },
    [`${prefix}rings`]: { span: set(rSpan, 2) },
    [`${prefix}points`]: { xy: set(xy, 2) },
  };
}

/** A tile's prisms again, from its instance sets. */
export function tilePrisms(tile: Pick<LayerTile, 'instances' | 'origin'>, prefix: string): Prism[] {
  const prisms = tile.instances[`${prefix}prisms`],
    rings = tile.instances[`${prefix}rings`],
    points = tile.instances[`${prefix}points`];
  if (!prisms?.span || !prisms.height || !rings?.span || !points?.xy) return [];
  const pSpan = prisms.span.array,
    pHeight = prisms.height.array,
    rSpan = rings.span.array,
    xy = points.xy.array;
  const { x: ox, z: oz } = tile.origin;
  const out: Prism[] = [];
  for (let i = 0; i < pSpan.length / 2; i++) {
    const list: Vec2[][] = [];
    for (let r = pSpan[i * 2]!, end = r + pSpan[i * 2 + 1]!; r < end; r++) {
      const ring: Vec2[] = [];
      for (let q = rSpan[r * 2]!, stop = q + rSpan[r * 2 + 1]!; q < stop; q++)
        ring.push({ x: ox + xy[q * 2]!, y: oz + xy[q * 2 + 1]! });
      list.push(ring);
    }
    out.push({ rings: list, bottom: pHeight[i * 2]!, top: pHeight[i * 2 + 1]! });
  }
  return out;
}
