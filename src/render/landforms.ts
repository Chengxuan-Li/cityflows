import { cumulativeLengths, parallelOffset, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import type { PointCandidate } from './labels';

// Landforms (query version 17), shared by the 2D layer (layers/landforms.ts), the 3D build
// (render3d/landforms.ts), the trees' clearance (vegetation.ts) and the labels: a cliff's low side,
// height and band, a boulder's size, and the summits' names.

export type LandformLine = Extract<ContextFeature, { kind: 'line' }> & { class: 'landform' };
export type LandformPoint = Extract<ContextFeature, { kind: 'point' }> & { class: 'landform' };
export const isLandformPoint = (f: ContextFeature): f is LandformPoint =>
  f.kind === 'point' && f.class === 'landform';
export const isCliff = (f: ContextFeature): f is LandformLine =>
  f.kind === 'line' && f.class === 'landform' && f.sub === 'cliff';

/** A cliff is sampled this often along its line, for its hachures and its 3D face. */
export const cliffStepM = 2.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Each segment's low-side normal: OSM draws a cliff with its low side on the right of the way's
 * direction, which in the local frame (x east, y south) is (-dy, dx), so a cliff running east
 * falls to the south. A zero-length segment takes its neighbour's. */
export function cliffSide(line: readonly Vec2[]): Vec2[] {
  const normals: Vec2[] = [];
  for (let i = 1; i < line.length; i++) {
    const dx = line[i]!.x - line[i - 1]!.x,
      dy = line[i]!.y - line[i - 1]!.y;
    const length = Math.hypot(dx, dy);
    normals.push(length ? { x: -dy / length, y: dx / length } : (normals.at(-1) ?? { x: 0, y: 1 }));
  }
  return normals;
}

export interface CliffSample {
  p: Vec2;
  /** The low-side normal: the segment's, or at a vertex the mean of its two segments'. */
  n: Vec2;
  /** Metres along the line. */
  s: number;
}
/** Points along a cliff, its vertices and every `stepM` between them. A closed line (a rock tower,
 * a pit) leaves out its last point, the first again, and its first vertex takes the mean normal
 * of the last and first segments. */
export function cliffSamples(line: readonly Vec2[], stepM = cliffStepM): CliffSample[] {
  const normals = cliffSide(line);
  const closed = line.length > 3 && line[0]!.x === line.at(-1)!.x && line[0]!.y === line.at(-1)!.y;
  const mean = (a: Vec2, b: Vec2) => {
    const x = a.x + b.x,
      y = a.y + b.y;
    const length = Math.hypot(x, y);
    return length > 1e-6 ? { x: x / length, y: y / length } : b;
  };
  const samples: CliffSample[] = [];
  let s = 0;
  for (let i = 0; i < normals.length; i++) {
    const a = line[i]!,
      b = line[i + 1]!,
      n = normals[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const before = i ? normals[i - 1]! : closed ? normals.at(-1)! : n;
    samples.push({ p: a, n: mean(before, n), s });
    const steps = Math.ceil(length / stepM);
    for (let j = 1; j < steps; j++) {
      const t = j / steps;
      samples.push({
        p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        n,
        s: s + length * t,
      });
    }
    s += length;
  }
  if (!closed) samples.push({ p: line.at(-1)!, n: normals.at(-1)!, s });
  return samples;
}

/** A cliff's height: its tagged `height`; else with terrain the ground's mean drop across it, from
 * 4 m behind its line to 8 m in front, within 2 to 30 m; else 5 m. */
export function cliffHeightM(f: LandformLine, groundAt?: (x: number, y: number) => number) {
  if (f.heightM !== undefined) return f.heightM;
  if (!groundAt) return 5;
  const samples = cliffSamples(f.line);
  let drop = 0;
  for (const { p, n } of samples)
    drop += groundAt(p.x - n.x * 4, p.y - n.y * 4) - groundAt(p.x + n.x * 8, p.y + n.y * 8);
  return clamp(drop / samples.length, 2, 30);
}

/** The width of a cliff's band of rock on its low side: half its height, within 2 to 8 m. */
export const cliffWidthM = (heightM: number) => clamp(0.5 * heightM, 2, 8);

/** A cliff's band, closed: from `backM` behind its line to `widthM` in front of it, on its low
 * side. A closed cliff's band is a ring round it (outside a tower drawn anticlockwise on the map,
 * inside a pit), from its seam. */
export function cliffBand(
  f: LandformLine,
  widthM = cliffWidthM(cliffHeightM(f)),
  backM = 0,
): Vec2[] {
  const ring = [...parallelOffset(f.line, -backM), ...parallelOffset(f.line, widthM).reverse()];
  return [...ring, ring[0]!];
}

/** How far the rock reaches behind a cliff's top: the 3D lid (render3d/landforms.ts), and the
 * trees kept off it (vegetation.ts). */
export const cliffBackM = 3.5;

/** A boulder's tagged height is kept within this, in metres (a tag of 150 is a typo or a crag). */
const boulderHeightM = { min: 0.3, max: 15 } as const;
const clampHeight = (h: number) => Math.min(boulderHeightM.max, Math.max(boulderHeightM.min, h));

/** A rock's or stone's boulder: a mapped outcrop its width (`crownM`) and `height`, else half its
 * width up to 8 m; a node its `height` (rock 3 m, stone 1.2 m) and a third more across. Heights
 * are kept within 0.3 to 15 m. */
export function boulderSize(p: LandformPoint): { widthM: number; heightM: number } {
  if (p.crownM !== undefined)
    return {
      widthM: p.crownM,
      heightM: clampHeight(p.heightM ?? Math.min(8, 0.5 * p.crownM)),
    };
  const heightM = clampHeight(p.heightM ?? (p.sub === 'stone' ? 1.2 : 3));
  return { widthM: (heightM * 4) / 3, heightM };
}

/** Lines of one name nearer than this carry one label. */
const sameNameM = 200;

/** The labels of named landforms: a summit's (peak, volcano) in the placement order of
 * `summitBase` (the place names' tier), "Großer Feldberg 880 m", its name and its elevation in
 * whole metres (the name alone without one), higher summits first, after every place name; the
 * rest in the order of `otherBase` (after the minor streets' names): a rock's or a saddle's at its
 * marker; a cliff's,
 * ridge's or arete's at the middle of its line, from closer in, once for lines of one name within
 * `sameNameM` of each other (a crag mapped as several ways). `key` is the feature's index. */
export function landformCandidates(
  features: readonly ContextFeature[],
  summitBase: number,
  otherBase: number,
): PointCandidate[] {
  const result: PointCandidate[] = [];
  const lines: PointCandidate[] = [];
  for (const [i, f] of features.entries()) {
    if (f.class !== 'landform' || !f.name) continue;
    const common = { kind: 'landform' as const, style: 'place' as const, key: `landform/${i}` };
    if (isLandformPoint(f)) {
      const summit = f.sub === 'peak' || f.sub === 'volcano';
      const rock = f.sub === 'rock' || f.sub === 'stone';
      result.push({
        // In 3D a summit's name is read from kilometres away, a saddle's or a rock's from closer.
        ...(!summit && { emM: 8 }),
        ...common,
        text: f.eleM === undefined ? f.name : `${f.name} ${Math.round(f.eleM)} m`,
        rank: (summit ? summitBase : otherBase) + 5e5 - (f.eleM ?? 0),
        pos: f.pos,
        minZoom: summit ? 0.15 : 0.6,
        maxZoom: Infinity,
        markerM: rock ? Math.max(1, boulderSize(f).widthM / 2) : 1,
      });
    } else if (f.kind === 'line') {
      const lengths = cumulativeLengths(f.line);
      const pos = pointAtDistance(f.line, lengths, lengths.at(-1)! / 2);
      const name = f.name;
      if (
        lines.some(
          (c) => c.text === name && Math.hypot(c.pos.x - pos.x, c.pos.y - pos.y) < sameNameM,
        )
      )
        continue;
      const candidate: PointCandidate = {
        ...common,
        text: name,
        rank: otherBase + 5e5,
        pos,
        // A cliff is a few metres to a few hundred: its name at a rock's size, a ridge's larger.
        ...(f.sub === 'cliff' && { emM: 8 }),
        minZoom: 0.6,
        maxZoom: Infinity,
      };
      lines.push(candidate);
      result.push(candidate);
    }
  }
  return result;
}
