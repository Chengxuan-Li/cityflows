import { cumulativeLengths, distance, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { cityGrades } from './grades';
import { landformCandidates } from './landforms';
import { style as mapStyle, type MapPalette } from './style';
import type { CityGeometry, LayerVisibility } from './types';

/**
 * TASK-167: map labels. Candidates are built once per city; `placeLabels` lays them out for one
 * zoom over the whole city, so the result does not depend on where the camera looks and labels
 * do not jitter while panning. Text sizes are screen pixels; positions are world metres.
 */
export type LabelStyle = 'major' | 'minor' | 'station' | 'stop' | 'place';
/** Font sizes in pixels. Street names grow with the map from 2 px/m, as (zoom / 2)^0.3, up to
 * `maxPx`: 11 to 16 px for minor streets, 12 to 17 px for major ones. */
export const labelFonts: Record<LabelStyle, { sizePx: number; maxPx: number }> = {
  station: { sizePx: 13, maxPx: 13 },
  major: { sizePx: 12, maxPx: 17 },
  stop: { sizePx: 11, maxPx: 11 },
  place: { sizePx: 12, maxPx: 12 },
  minor: { sizePx: 11, maxPx: 16 },
};
/** The canvas font of a style, as the glyph atlases draw it: the serif of the wiki-ui-alignment
 * look (owner, 2026-12-19), Cormorant Garamond italic 500, bundled with the site
 * (src/site/site.css), which index.html also loads for the app. It has that one face, so the
 * styles differ by size and ink, not weight. */
export const labelFont = (s: LabelStyle, sizePx = labelFonts[s].sizePx) =>
  `italic 500 ${sizePx}px "Cormorant Garamond", Georgia, serif`;
/** Space added between neighbouring glyphs, as a fraction of the font size: place names are
 * spaced out like a region's name on a printed map; streets, stations and stops are not. */
export const labelTracking: Record<LabelStyle, number> = {
  place: 0.12,
  station: 0,
  stop: 0,
  major: 0,
  minor: 0,
};
/** The palette ink of each style. */
export const labelInk: Record<LabelStyle, Exclude<keyof MapPalette['label'], 'halo'>> = {
  station: 'station',
  stop: 'station',
  major: 'street',
  minor: 'street',
  place: 'place',
};
/** Each label layer (a Show switch, `LayerVisibility`) holds one kind of feature. */
export const labelLayers = {
  street: 'roadNames',
  place: 'placeNames',
  landform: 'placeNames',
  stop: 'stopNames',
  station: 'stationNames',
} as const satisfies Record<LabelCandidate['kind'], keyof LayerVisibility>;
export type LabelLayers = Pick<LayerVisibility, (typeof labelLayers)[LabelCandidate['kind']]>;
/** The label layers' switches of `layers`. */
export const labelLayersOf = (layers: LabelLayers): LabelLayers => ({
  roadNames: layers.roadNames,
  placeNames: layers.placeNames,
  stopNames: layers.stopNames,
  stationNames: layers.stationNames,
});
/** The candidates of the layers `shown`, in their order. */
export const shownCandidates = (candidates: readonly LabelCandidate[], shown: LabelLayers) =>
  candidates.filter((c) => shown[labelLayers[c.kind]]);
/** The factor a style's text is drawn at, relative to `sizePx`, at `zoom`. */
export function labelScale(style: LabelStyle, zoom: number) {
  const { sizePx, maxPx } = labelFonts[style];
  return Math.min(maxPx / sizePx, Math.max(1, (zoom / 2) ** 0.3));
}

/** Glyph metrics of one text in one style, in pixels: each glyph's left edge and width. */
export interface TextMetrics {
  glyphs: string[];
  offsets: number[];
  widths: number[];
  width: number;
  height: number;
}
export type Measure = (text: string, style: LabelStyle) => TextMetrics;
/** A text's glyph metrics from a canvas's text measurement. */
export function measureText(
  context: CanvasRenderingContext2D,
  text: string,
  s: LabelStyle,
): TextMetrics {
  context.font = labelFont(s);
  const glyphs = Array.from(text);
  const offsets: number[] = [];
  let prefix = '';
  for (const glyph of glyphs) {
    offsets.push(prefix ? context.measureText(prefix).width : 0);
    prefix += glyph;
  }
  const width = context.measureText(text).width;
  const widths = offsets.map((o, i) => (offsets[i + 1] ?? width) - o);
  // Tracking moves each glyph right of the one before; a glyph keeps its own advance as its width.
  const track = labelTracking[s] * labelFonts[s].sizePx;
  return {
    glyphs,
    offsets: offsets.map((o, i) => o + i * track),
    widths,
    width: width + Math.max(0, glyphs.length - 1) * track,
    height: labelFonts[s].sizePx * 1.2,
  };
}

interface Common {
  text: string;
  style: LabelStyle;
  /** Placement order: lower first. Ties are broken by `key`, so the order is total. */
  rank: number;
  key: string;
}
export interface StreetCandidate extends Common {
  kind: 'street';
  line: Vec2[];
  lengths: Float64Array;
  /** The carriageway width of each segment of `line`. */
  widths: number[];
  /** Junction surfaces on `line`, by distance along it. */
  junctions: { atM: number; radiusM: number }[];
  anchorM: number;
  /** 0 for the first label of a street; 1, 2, 3 for the repeats added at closer zooms. */
  level: number;
}
export interface PointCandidate extends Common {
  kind: 'station' | 'stop' | 'place' | 'landform';
  pos: Vec2;
  minZoom: number;
  maxZoom: number;
  /** For a place drawn as a marker: the text sits under it, clear of the marker's radius. */
  markerM?: number;
  /** In 3D, the em of a landform's name in metres (render3d/labels.ts `labelMetres`). */
  emM?: number;
  /** In 3D, a region's place name (tiled/place-names.ts): its em on screen in pixels, whatever the
   * map scale, shown where the map scale at its depth is within `minZoom` to `maxZoom`. */
  emPx?: number;
  /** TASK-719: with `emPx`, nearer than this map scale the em shrinks towards `emMinPx`
   * (render3d/labels.ts `screenEm`): a name reads from far and covers little of the scene near. */
  emNearZoom?: number;
  emMinPx?: number;
}
export type LabelCandidate = StreetCandidate | PointCandidate;

export interface PlacedGlyph {
  char: string;
  x: number;
  y: number;
  rotation: number;
}
export interface PlacedLabel {
  candidate: LabelCandidate;
  /** Glyph centres in world metres; one horizontal run for point labels. */
  glyphs: PlacedGlyph[];
  alpha: number;
  /** The text's size relative to its style's `sizePx` (`labelScale`). */
  scale: number;
  /** World bounds of the label, for culling. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** The boxes it took in the layout's coordinates (`placeLabels`'s `reserved`). */
  boxes?: number[][];
}

export const labelRules = {
  /** A street is labelled at its middle and every 400 m from it; gaps fill from anchors at 200,
   * 100, 50 and 25 m (levels 1 to 4) where the labels of one street stay `repeat(zoom)` metres
   * apart: max(450 px, min(300 m, 600 px)), so 300 m or more up to 2 px/m and 600 px on screen
   * closer in. Twin carriageways get one label. */
  repeatM: 400,
  maxLevel: 4,
  repeat: (zoom: number) => Math.max(450 / zoom, Math.min(300, 600 / zoom)),
  /** A street label shows where the street is at least this many times the font size wide on
   * screen (about Arimo's cap height, 0.72 em); it fades in up to `fadeFit`. */
  minFit: 0.75,
  fadeFit: 1.05,
  /** Largest turn between neighbouring glyphs, and over a whole label (radians). */
  maxGlyphTurn: (24 * Math.PI) / 180,
  maxLabelTurn: (60 * Math.PI) / 180,
  /** Point labels of the same text and kind stay this far apart on screen (the platforms of
   * one stop). */
  sameTextPx: 260,
  /** Clear space around each glyph or label box, in pixels. */
  paddingPx: 2,
  /** Point labels fade in over this zoom factor above their minimum. */
  pointFade: 1.3,
  /** Pieces of one street join where their ends meet within this many metres and turn less. */
  joinM: 1.5,
  joinTurn: Math.PI / 4,
  /** A street label moves up to this far along its street to clear a junction surface. */
  nudgeM: 25,
};

const tiers = { station: 0, major: 1, stop: 2, place: 3, minor: 4 } as const;

function polygonBox(ring: readonly Vec2[]) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}
const mean = (points: readonly Vec2[]): Vec2 => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
});
const angleOf = (a: Vec2, b: Vec2) => Math.atan2(b.y - a.y, b.x - a.x);
const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

interface Piece {
  line: Vec2[];
  widthM: number;
  rank: number;
  idx: number;
  /** The junction radius at the start and end of `line`: 0 where no junction surface is. */
  junctions: [number, number];
}

/** Joins the pieces of one street end to end, straightest continuation first, in index order. */
function chains(pieces: Piece[]): Piece[][] {
  const used = new Set<Piece>();
  const result: Piece[][] = [];
  const extend = (chain: Piece[], forward: boolean) => {
    for (;;) {
      const edge = forward ? chain.at(-1)!.line : chain[0]!.line;
      const end = forward ? edge.at(-1)! : edge[0]!;
      const heading = forward ? angleOf(edge.at(-2)!, end) : angleOf(end, edge[1]!);
      let best: { piece: Piece; line: Vec2[]; turn: number } | undefined;
      for (const piece of pieces) {
        if (used.has(piece)) continue;
        for (const line of [piece.line, [...piece.line].reverse()]) {
          const start = forward ? line[0]! : line.at(-1)!;
          if (distance(start, end) > labelRules.joinM) continue;
          const next = forward ? angleOf(line[0]!, line[1]!) : angleOf(line.at(-2)!, line.at(-1)!);
          const t = turn(heading, next);
          if (t <= labelRules.joinTurn && (!best || t < best.turn)) best = { piece, line, turn: t };
        }
      }
      if (!best) return;
      used.add(best.piece);
      const flipped = best.line !== best.piece.line;
      const [a, b] = best.piece.junctions;
      const joined: Piece = {
        ...best.piece,
        line: best.line,
        junctions: flipped ? [b, a] : [a, b],
      };
      if (forward) chain.push(joined);
      else chain.unshift(joined);
    }
  };
  for (const piece of pieces) {
    if (used.has(piece)) continue;
    used.add(piece);
    const chain = [piece];
    extend(chain, true);
    extend(chain, false);
    result.push(chain);
  }
  return result;
}

function streetCandidates(city: CompiledCity, source: CityGeometry): StreetCandidate[] {
  const { roadGrades } = cityGrades(city);
  const junction = city.nodes.map((node) =>
    node.outline.length ? Math.max(...node.outline.map((p) => distance(p, node.pos))) : 0,
  );
  const width = (road: CompiledCity['roads'][number]) =>
    road.lanes.reduce((s, lane) => s + city.lanes[lane]!.widthM, 0);
  // A street's visual width is its corridor's: both directions of a two-way street, or both
  // carriageways of a divided one.
  const corridorWidth = new Map<string, number>();
  for (const road of city.roads)
    if (road.corridorId)
      corridorWidth.set(road.corridorId, (corridorWidth.get(road.corridorId) ?? 0) + width(road));
  const byName = new Map<string, Piece[]>();
  for (const road of city.roads) {
    const name = source.roads?.[road.id]?.name;
    // TASK-389: an editable roundabout's ring carries no name label; on its curve the text ran
    // across the ring's outer edge.
    if (!name || roadGrades[road.idx]! < 0 || road.roundaboutRing) continue;
    const pieces = byName.get(name) ?? [];
    byName.set(name, pieces);
    // The two directions of a corridor drawn on one reference make one piece.
    const twin = pieces.some(
      (p) =>
        distance(p.line[0]!, road.reference.at(-1)!) < 0.01 &&
        distance(p.line.at(-1)!, road.reference[0]!) < 0.01,
    );
    if (twin) continue;
    pieces.push({
      line: road.reference,
      widthM: road.corridorId ? corridorWidth.get(road.corridorId)! : width(road),
      rank: road.classRank,
      idx: road.idx,
      junctions: [junction[road.from]!, junction[road.to]!],
    });
  }
  const result: StreetCandidate[] = [];
  for (const name of [...byName.keys()].sort()) {
    const pieces = byName.get(name)!;
    pieces.sort((a, b) => a.idx - b.idx);
    for (const chain of chains(pieces)) {
      const line: Vec2[] = [];
      const widths: number[] = [];
      const radii: number[] = [];
      for (const piece of chain) {
        radii.push(...piece.junctions);
        for (let i = 0; i < piece.line.length; i++) {
          const p = piece.line[i]!;
          if (line.length && distance(line.at(-1)!, p) < 1e-6) continue;
          if (line.length)
            widths.push(i === 0 ? Math.min(piece.widthM, widths.at(-1)!) : piece.widthM);
          line.push(p);
        }
      }
      if (line.length < 2) continue;
      const lengths = cumulativeLengths(line);
      const length = lengths.at(-1)!;
      // Junction surfaces along the chain, as distances along it: labels move off them.
      let along = 0;
      const junctions: { atM: number; radiusM: number }[] = [];
      chain.forEach((piece, i) => {
        if (radii[2 * i]) junctions.push({ atM: along, radiusM: radii[2 * i]! });
        along += cumulativeLengths(piece.line).at(-1)!;
        if (radii[2 * i + 1]) junctions.push({ atM: along, radiusM: radii[2 * i + 1]! });
      });
      const rank = Math.max(...chain.map((p) => p.rank));
      const style: LabelStyle = rank >= 5 ? 'major' : 'minor';
      const idx = Math.min(...chain.map((p) => p.idx));
      // Anchors at the middle, then every `repeatM` / 2^level from it; each keeps the level it
      // first appears at, so a repeat shown at one zoom stays at every closer zoom.
      const step = labelRules.repeatM / 2 ** labelRules.maxLevel;
      const count = Math.floor(length / 2 / step);
      for (let k = -count; k <= count; k++) {
        let level = labelRules.maxLevel;
        while (level > 0 && k % 2 ** (labelRules.maxLevel - level + 1) === 0) level--;
        result.push({
          kind: 'street',
          text: name,
          style,
          rank:
            tiers[style] * 1e6 + level * 1e4 + (8 - rank) * 1e3 + Math.max(0, 999 - length / 10),
          key: `${name}/${String(idx).padStart(6, '0')}/${String(k + 10000).padStart(5, '0')}`,
          line,
          lengths,
          widths,
          junctions,
          anchorM: length / 2 + k * step,
          level,
        });
      }
    }
  }
  return result;
}

/** Where a tram stop is shown: the middle of its mapped or generated platform, else of its
 * halts; null without either. */
export function tramStopPos(
  city: CompiledCity,
  stop: NonNullable<NonNullable<CompiledCity['rail']>['tramStops']>[number],
): Vec2 | null {
  const mapped = stop.platform?.kind === 'mapped' ? stop.platform.platform : null;
  const platform = mapped ? city.rail!.platforms.find((p) => p.id === mapped) : undefined;
  return platform
    ? platform.shape.kind === 'point'
      ? platform.shape.pos
      : mean(platform.shape.kind === 'polygon' ? platform.shape.ring : platform.shape.line)
    : stop.platform?.kind === 'generated'
      ? mean(stop.platform.ring)
      : stop.halts.length
        ? mean(stop.halts.map((h) => h.pos))
        : null;
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Every label the city can show, in placement order. */
export function labelCandidates(city: CompiledCity, source: CityGeometry): LabelCandidate[] {
  // TASK-523: the 2D map's and the 3D view's are the same list, made once (a large place's took a
  // long task in the 3D build). Neither changes it.
  let bySource = candidateCache.get(city);
  if (!bySource) candidateCache.set(city, (bySource = new WeakMap()));
  let cached = bySource.get(source);
  if (!cached) bySource.set(source, (cached = makeLabelCandidates(city, source)));
  return cached;
}

const candidateCache = new WeakMap<CompiledCity, WeakMap<CityGeometry, LabelCandidate[]>>();

function makeLabelCandidates(city: CompiledCity, source: CityGeometry): LabelCandidate[] {
  const result: LabelCandidate[] = streetCandidates(city, source);
  for (const place of city.places) {
    const sourcePlace = source.places[place.id];
    if (!sourcePlace || place.kind === 'gateway' || place.kind === 'parking') continue;
    // The importer names an untagged place by its kind or, for aggregated buildings, by their use
    // ("Homes", "Workplaces"): the place colours already say that, so those carry no label. Car
    // parks are left to a parking view.
    if (
      sourcePlace.name.toLowerCase() === place.kind ||
      sourcePlace.provenance.inferred?.includes('blockAggregation')
    )
      continue;
    const station = place.kind === 'station';
    const style: LabelStyle = station ? 'station' : 'place';
    const box = sourcePlace.shape.kind === 'polygon' ? polygonBox(sourcePlace.shape.ring) : null;
    result.push({
      kind: station ? 'station' : 'place',
      text: capitalised(sourcePlace.name),
      style,
      rank:
        tiers[style] * 1e6 -
        Math.min(1e5, box ? (box.maxX - box.minX) * (box.maxY - box.minY) : 0) / 10,
      key: `${sourcePlace.name}/${place.id}`,
      pos: place.centroid,
      minZoom: station ? 0.1 : 0.6,
      // From 6 px/m a station's entrances carry its name (layers/stations.ts).
      maxZoom: station && sourcePlace.station?.entrances.length ? 6 : Infinity,
      ...(box ? {} : { markerM: mapStyle.pointRadiusM }),
    });
  }
  const rail = city.rail;
  for (const stop of rail?.tramStops ?? []) {
    if (stop.layer < 0) continue;
    const pos = tramStopPos(city, stop);
    if (!pos) continue;
    result.push({
      kind: 'stop',
      text: stop.name,
      style: 'stop',
      rank: tiers.stop * 1e6,
      key: `${stop.name}/${stop.id}`,
      pos,
      // From 12 px/m the stop's own name boards take over (layers/tram-stops.ts).
      minZoom: 1.2,
      maxZoom: 12,
    });
  }
  // Summits by name (landforms.ts) after the place names; rocks, saddles, cliffs and ridges after
  // the minor streets' names.
  result.push(
    ...landformCandidates(
      source.context?.features ?? [],
      tiers.place * 1e6,
      (tiers.minor + 1) * 1e6,
    ),
  );
  return result.sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Axis-aligned boxes in screen-scaled coordinates (world metres times zoom), hashed on a grid. */
/** Boxes taken on screen, [minX, minY, maxX, maxY] in pixels, in a grid of buckets. */
export class Occupancy {
  private cells = new Map<number, number[][]>();
  private static size = 48;
  private keys(box: number[]) {
    const s = Occupancy.size;
    const keys: number[] = [];
    for (let i = Math.floor(box[0]! / s); i <= Math.floor(box[2]! / s); i++)
      for (let j = Math.floor(box[1]! / s); j <= Math.floor(box[3]! / s); j++)
        keys.push(i * 1048576 + j);
    return keys;
  }
  free(box: number[]) {
    for (const key of this.keys(box))
      for (const other of this.cells.get(key) ?? [])
        if (
          box[0]! < other[2]! &&
          other[0]! < box[2]! &&
          box[1]! < other[3]! &&
          other[1]! < box[3]!
        )
          return false;
    return true;
  }
  add(box: number[]) {
    for (const key of this.keys(box)) {
      const list = this.cells.get(key);
      if (list) list.push(box);
      else this.cells.set(key, [box]);
    }
  }
}

function layoutStreet(
  c: StreetCandidate,
  m: TextMetrics,
  zoom: number,
  scale: number,
  nudge: number,
) {
  const length = c.lengths.at(-1)!;
  const textM = m.width / zoom;
  if (textM > length) return null;
  let s0 = Math.min(length - textM, Math.max(0, c.anchorM - textM / 2));
  // Off a junction surface: to the nearer side where the text clears every junction, if any.
  const clear = (a: number) =>
    a >= 0 &&
    a + textM <= length &&
    c.junctions.every((j) => a >= j.atM + j.radiusM || a + textM <= j.atM - j.radiusM);
  if (!clear(s0)) {
    const options = c.junctions
      .flatMap((j) => [j.atM + j.radiusM, j.atM - j.radiusM - textM])
      .filter(clear)
      .sort((a, b) => Math.abs(a - s0) - Math.abs(b - s0) || a - b);
    if (options.length && Math.abs(options[0]! - s0) <= nudge) s0 = options[0]!;
  }
  const s1 = s0 + textM;
  // The street's width under the text, averaged by length: short narrow links at junctions do
  // not hide the name of a wide street.
  let area = 0;
  for (let i = 0; i < c.widths.length; i++)
    area +=
      Math.max(0, Math.min(s1, c.lengths[i + 1]!) - Math.max(s0, c.lengths[i]!)) * c.widths[i]!;
  const fit = ((area / textM) * zoom) / (labelFonts[c.style].sizePx * scale);
  if (fit < labelRules.minFit) return null;
  const at = (s: number) => pointAtDistance(c.line, c.lengths, s);
  // Upright: read along the line or against it, whichever runs left to right on screen.
  const reverse = Math.cos(angleOf(at(s0), at(s1))) < 0;
  const half = m.height / 2 / zoom;
  const glyphs: PlacedGlyph[] = [];
  let previous = NaN,
    low = Infinity,
    high = -Infinity;
  for (let i = 0; i < m.glyphs.length; i++) {
    const offset = (m.offsets[i]! + m.widths[i]! / 2) / zoom;
    const s = reverse ? s1 - offset : s0 + offset;
    // The tangent over a chord at least the text height long smooths the line's corners.
    const reach = Math.max(m.widths[i]! / 2 / zoom, half);
    const a = at(s - reach),
      b = at(s + reach);
    const rotation = angleOf(a, b) + (reverse ? Math.PI : 0);
    const r = Math.atan2(Math.sin(rotation), Math.cos(rotation));
    if (!Number.isNaN(previous) && turn(previous, r) > labelRules.maxGlyphTurn) return null;
    previous = r;
    const unwrapped = glyphs.length
      ? glyphs.at(-1)!.rotation +
        Math.atan2(Math.sin(r - glyphs.at(-1)!.rotation), Math.cos(r - glyphs.at(-1)!.rotation))
      : r;
    low = Math.min(low, unwrapped);
    high = Math.max(high, unwrapped);
    if (high - low > labelRules.maxLabelTurn) return null;
    const p = at(s);
    glyphs.push({ char: m.glyphs[i]!, x: p.x, y: p.y, rotation: unwrapped });
  }
  const alpha = Math.min(1, (fit - labelRules.minFit) / (labelRules.fadeFit - labelRules.minFit));
  return { glyphs, alpha };
}

/** TASK-183: a view that is not a flat map (the 3D camera) gives each candidate in screen pixels,
 * with the map's scale at it in pixels per metre, or null where it is off screen. The layout then
 * runs at one pixel per unit, and the zoom rules (text size, fades, zoom ranges, repeats, nudges)
 * read the candidate's own scale. */
export type LabelFrame = (c: LabelCandidate) => {
  candidate: LabelCandidate;
  zoom: number;
  /** The text's size factor and opacity, where the frame sets them (the 3D labels, sized in
   * metres): no zoom range or fade applies then. */
  scale?: number;
  alpha?: number;
  /** How much of its height a point label takes on screen: below 1 for text lying on the ground
   * and seen at a slant. */
  squash?: number;
} | null;

/** Lays out `candidates` (in placement order) at `zoom`: collision-free and deterministic. */
export function placeLabels(
  candidates: readonly LabelCandidate[],
  zoom: number,
  measure: Measure,
  frame?: LabelFrame,
  /** Boxes already taken, by labels or icons placed before these. */
  occupied = new Occupancy(),
  /** TASK-523: labels already placed that stay as they are; the others are laid out round them
   * (a 3D focus swap keeps the labels near the camera where they were). Not returned. */
  reserved: readonly PlacedLabel[] = [],
): PlacedLabel[] {
  const seen = new Map<string, Vec2[]>();
  for (const r of reserved) {
    for (const box of r.boxes ?? []) occupied.add(box);
    const centre = r.glyphs[Math.floor(r.glyphs.length / 2)]!;
    const key = `${r.candidate.kind}/${r.candidate.text}`;
    seen.set(key, [...(seen.get(key) ?? []), { x: centre.x, y: centre.y }]);
  }
  const pad = labelRules.paddingPx;
  const placed: PlacedLabel[] = [];
  // `g` scales the layout's coordinates to screen pixels; `z` is the zoom the rules read. On the
  // flat map both are `zoom`.
  const same = (c: LabelCandidate, p: Vec2, g: number, z: number) =>
    (seen.get(`${c.kind}/${c.text}`) ?? []).some(
      (q) =>
        Math.hypot(q.x - p.x, q.y - p.y) * g <
        (c.kind === 'street' ? labelRules.repeat(z) * z : labelRules.sameTextPx),
    );
  for (const original of candidates) {
    const framed = frame ? frame(original) : { candidate: original, zoom };
    if (!framed) continue;
    const c = framed.candidate,
      z = framed.zoom,
      g = frame ? 1 : zoom;
    if (
      c.kind === 'street'
        ? same(c, pointAtDistance(c.line, c.lengths, c.anchorM), g, z)
        : framed.scale === undefined && (z < c.minZoom || z >= c.maxZoom)
    )
      continue;
    const scale = framed.scale ?? labelScale(c.style, z);
    const base = measure(c.text, c.style);
    const m =
      scale === 1
        ? base
        : {
            ...base,
            offsets: base.offsets.map((o) => o * scale),
            widths: base.widths.map((w) => w * scale),
            width: base.width * scale,
            height: base.height * scale,
          };
    let glyphs: PlacedGlyph[];
    let alpha: number;
    let boxes: number[][];
    if (c.kind === 'street') {
      const layout = layoutStreet(c, m, g, scale, labelRules.nudgeM * (z / g));
      if (!layout) continue;
      ({ glyphs, alpha } = layout);
      alpha *= framed.alpha ?? 1;
      boxes = glyphs.map((p, i) => {
        const a = m.widths[i]! / 2 + pad,
          b = m.height / 2 + pad;
        const cos = Math.abs(Math.cos(p.rotation)),
          sin = Math.abs(Math.sin(p.rotation));
        const hw = cos * a + sin * b,
          hh = sin * a + cos * b;
        return [p.x * g - hw, p.y * g - hh, p.x * g + hw, p.y * g + hh];
      });
    } else {
      const left = c.pos.x - m.width / 2 / g;
      // Markers are at least 8 px in radius (layers/places.ts).
      const y =
        c.pos.y +
        (c.markerM === undefined ? 0 : (Math.max(c.markerM * z, 8) + 2 + m.height / 2) / g);
      glyphs = m.glyphs.map((char, i) => ({
        char,
        x: left + (m.offsets[i]! + m.widths[i]! / 2) / g,
        y,
        rotation: 0,
      }));
      alpha = framed.alpha ?? Math.min(1, (z / c.minZoom - 1) / (labelRules.pointFade - 1));
      const x = c.pos.x * g,
        sy = y * g,
        half = (m.height * (framed.squash ?? 1)) / 2;
      boxes = [[x - m.width / 2 - pad, sy - half - pad, x + m.width / 2 + pad, sy + half + pad]];
    }
    const centre = glyphs[Math.floor(glyphs.length / 2)]!;
    if (same(c, centre, g, z) || !boxes.every((box) => occupied.free(box))) continue;
    for (const box of boxes) occupied.add(box);
    const key = `${c.kind}/${c.text}`;
    seen.set(key, [...(seen.get(key) ?? []), { x: centre.x, y: centre.y }]);
    const bounds = boxes.reduce(
      (b, box) => ({
        minX: Math.min(b.minX, box[0]! / g),
        minY: Math.min(b.minY, box[1]! / g),
        maxX: Math.max(b.maxX, box[2]! / g),
        maxY: Math.max(b.maxY, box[3]! / g),
      }),
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    );
    placed.push({ candidate: c, glyphs, alpha, scale, bounds, boxes });
  }
  return placed;
}
