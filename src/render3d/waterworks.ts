import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
  ShaderMaterial,
  ShapeUtils,
  Vector2,
} from 'three';
import { segmentsIntersect } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { ContextFeature } from '../schema';
import type { MapPalette } from '../render/style';
import { Floats } from './buffers';
import { drape, type Terrain } from './terrain';
import { structureWidth } from '../render/waterworks';
import { barriersOf, closedWeir } from './water-barriers';

/**
 * Weirs, dams and lock gates (query version 17), drawn with the water (`buildWater` adds the group
 * to its body, so it shows, hides and is reflected with it). `levelAt` is the drawn water's level at
 * a point (undefined on land): on terrain the water model's, which on either side of a barrier is
 * that side's (water.ts `modelWater`); on flat ground the body's one level. A barrier's upper and
 * lower levels are read `SIDE_M` either side of its line; its downstream side is the lower one, or
 * where both are one level (flat ground), the way the waterway across it runs.
 *
 * Each barrier is first lengthened at its outer ends until it leaves the water (if within
 * `EXTEND_MAX_M`), plus `INTO_BANK_M`, so it is buried in the bank, not short of it.
 * - A weir: a crest box along the line, `widthM` thick (else 2 m across water over 20 m wide, else
 *   0.8 m), its downstream face `CREST_FRONT_M` upstream of the line (the fall's sheet hangs in
 *   front), from `BED_M` below the lower level to `CREST_ABOVE_M` over the upper. Each gap between
 *   the pieces of one weir is a pier, 4 m longer than the crest along the flow, from the bed to a
 *   metre over the bank. On flat ground (one level both sides), foam `FOAM_M` wide below the crest.
 * - A lock gate: a dark slab 0.8 m thick on the line, from the bed to 0.2 m over the bank, a lighter
 *   walkway on top.
 * - A dam line on terrain (the ground model holds its embankment): a crest strip `widthM` (else
 *   4 m) wide draped on the ground, a gravel path's colour for earth, coping stone for concrete with
 *   a parapet a metre high on each edge. On flat ground, earth is a ridge of trapezoid section (the
 *   crest, `heightM` else 3 m and at most 10 m high, sides of 1 in 2 in grass), concrete a wall
 *   `widthM` else 2 m thick and `heightM` else 3 m high. A beaver dam (wood) is a ridge 1.5 m wide at
 *   its foot on the bed, `heightM` (else 0.3 m, at most `WOOD_ABOVE_MAX_M`) over the water.
 * - A weir mapped as a closed way: its outline as a low crest at the water's level, no fall.
 * - A dam area on flat ground: its outline raised `heightM` (else 2 m, at most 8 m); on terrain the
 *   ground holds it and its land use colours it.
 */
export const worksSize = {
  SIDE_M: 1,
  INTO_BANK_M: 0.5,
  CREST_FRONT_M: 0.05,
  CREST_ABOVE_M: 0.04,
  /** The piers, the weir's and dam's bodies and the lock gates reach this far below the lower
   * water, down to the river bed (the water model keeps no bed depth): seen through the water,
   * they stand on the bed rather than float. */
  BED_M: 3,
  /** A beaver dam's foot and a weir outline's below the water: low things. */
  SHALLOW_BED_M: 0.6,
  FOAM_M: 4,
  GATE_M: 0.8,
  WALKWAY_M: 0.15,
  PIER_LONGER_M: 4,
  /** A weir's calm and aerated water: full for `TINT_FULL_M` from the structure, back to the
   * river's colour at `TINT_M`; their strengths. */
  TINT_FULL_M: 5,
  TINT_M: 18,
  CALM_ALPHA: 0.8,
  AERATED_ALPHA: 0.55,
  /** The structures' submerged parts show through the water, fading out by this depth. */
  SEE_M: 3,
  /** Weir pieces closer than this leave no pier between them. */
  PIER_GAP_M: 0.5,
  /** A beaver dam stands at most this over the water (its `heightM` else 0.3 m). */
  WOOD_ABOVE_MAX_M: 0.6,
  /** A weir mapped as a closed way: its outline, a crest this wide, `CREST_ABOVE_M` over the water. */
  WEIR_OUTLINE_M: 0.8,
};
const S = worksSize;
/** Lengthening a barrier: steps, and how far at most (an end further from the bank is as mapped:
 * a lock's water and the river's are one body, so a gate's end may lie in open water). */
const EXTEND_STEP_M = 0.5;
const EXTEND_MAX_M = 4;
/** The foam's colour (water.ts `FOAM`), over the water by `FOAM_ABOVE_M`. */
const FOAM = 0xeaf4f6;
/** The tints' targets: a weir's calm pool (deep green-blue) and its aerated water (white-green). */
const CALM = 0x0c3a38;
const AERATED = 0xf2fff6;
/** What the submerged parts fade toward with depth. */
export const DEEP = 0x0b2a40;
/** The tints lie this far over the water, clear of its ripples (water.ts `FOAM_ABOVE_M`). */
const TINT_ABOVE_M = 0.1;
const FOAM_ABOVE_M = 0.03;

type Line = Extract<ContextFeature, { kind: 'line' }>;

export interface WaterworksStats {
  weirs: number;
  piers: number;
  gates: number;
  dams: number;
}

/** A mesh builder: flat-shaded triangles with vertex colours (alpha too, for the foam). */
function mesh(alpha = false) {
  const positions = new Floats(),
    colours = new Floats();
  const add = (corners: readonly (readonly [number, number, number])[], tone: Color, a = 1) => {
    for (const p of corners) {
      positions.push(p[0], p[1], p[2]);
      if (alpha) colours.push(tone.r, tone.g, tone.b, a);
      else colours.push(tone.r, tone.g, tone.b);
    }
  };
  return {
    positions,
    colours,
    add,
    /** A quad a-b-c-d, wound so it faces `facing` (or both ways). */
    quad(
      q: readonly (readonly [number, number, number])[],
      tone: Color,
      alphas?: readonly number[],
    ) {
      const [a, b, c, d] = q as [
        readonly [number, number, number],
        readonly [number, number, number],
        readonly [number, number, number],
        readonly [number, number, number],
      ];
      if (alphas) {
        add([a], tone, alphas[0]);
        add([b], tone, alphas[1]);
        add([c], tone, alphas[2]);
        add([a], tone, alphas[0]);
        add([c], tone, alphas[2]);
        add([d], tone, alphas[3]);
      } else add([a, b, c, a, c, d], tone);
    },
    build(name: string, material: MeshLambertMaterial) {
      if (!positions.length) return undefined;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(positions.array(), 3));
      geometry.setAttribute('color', new Float32BufferAttribute(colours.array(), alpha ? 4 : 3));
      geometry.computeVertexNormals();
      const m = new Mesh(geometry, material);
      m.name = name;
      m.castShadow = !alpha;
      m.receiveShadow = true;
      return m;
    },
  };
}
type Builder = ReturnType<typeof mesh>;

/** Each vertex's mitred normal (left of travel, x east and y south), scaled so an offset along it
 * keeps a constant distance from both segments. */
function mitres(line: readonly Vec2[]) {
  const normals = line.slice(1).map((b, i) => {
    const a = line[i]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.y - a.y) / l, y: -(b.x - a.x) / l };
  });
  return line.map((_, i) => {
    const n0 = normals[Math.max(0, i - 1)]!,
      n1 = normals[Math.min(normals.length - 1, i)]!;
    const mx = n0.x + n1.x,
      my = n0.y + n1.y;
    const l = Math.hypot(mx, my);
    if (l < 1e-6) return n1;
    const scale = 1 / Math.max(0.5, l / 2);
    return { x: (mx / l) * scale, y: (my / l) * scale };
  });
}

/**
 * A solid along a polyline between the offsets `from` and `to` (along the left normal), from
 * `bottom` to `top` at each vertex: its top, its two long sides and its end caps (no underside).
 */
function solid(
  b: Builder,
  line: readonly Vec2[],
  from: number,
  to: number,
  bottom: (i: number) => number,
  top: (i: number) => number,
  tones: { top: Color; side: Color },
) {
  const n = mitres(line);
  const at = (i: number, o: number, y: number) =>
    [line[i]!.x + n[i]!.x * o, y, line[i]!.y + n[i]!.y * o] as const;
  for (let i = 0; i + 1 < line.length; i++) {
    b.quad(
      [
        at(i, from, top(i)),
        at(i + 1, from, top(i + 1)),
        at(i + 1, to, top(i + 1)),
        at(i, to, top(i)),
      ],
      tones.top,
    );
    for (const o of [from, to])
      b.quad(
        [
          at(i, o, bottom(i)),
          at(i + 1, o, bottom(i + 1)),
          at(i + 1, o, top(i + 1)),
          at(i, o, top(i)),
        ],
        tones.side,
      );
  }
  for (const i of [0, line.length - 1])
    b.quad(
      [at(i, from, bottom(i)), at(i, to, bottom(i)), at(i, to, top(i)), at(i, from, top(i))],
      tones.side,
    );
}

/** Points along a line at most `stepM` apart, its own vertices kept. */
function densify(line: readonly Vec2[], stepM: number) {
  const out: Vec2[] = [line[0]!];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      q = line[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(q.x - a.x, q.y - a.y) / stepM));
    for (let k = 1; k <= n; k++)
      out.push({ x: a.x + ((q.x - a.x) * k) / n, y: a.y + ((q.y - a.y) * k) / n });
  }
  return out;
}

const lengthOf = (line: readonly Vec2[]) =>
  line.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - line[i]!.x, p.y - line[i]!.y), 0);

export function buildWaterworks(
  features: readonly ContextFeature[],
  levelAt: (p: Vec2) => number | undefined,
  palette: MapPalette,
  terrain?: Terrain,
) {
  const barriers = barriersOf(features);
  const weirAreas = features.filter(closedWeir);
  const damAreas = terrain?.grid
    ? []
    : features.filter(
        (f): f is Extract<ContextFeature, { kind: 'area' }> =>
          f.kind === 'area' && f.class === 'landuse' && f.sub === 'dam',
      );
  if (!barriers.length && !damAreas.length && !weirAreas.length) return undefined;
  const onTerrain = !!terrain?.grid;
  const groundAt = (p: Vec2) => (onTerrain ? terrain!.surfaceAt(p.x, p.y) : 0);
  const waterways = features.filter((f): f is Line => f.kind === 'line' && f.class === 'waterway');
  const c = (hex: number) => new Color(hex);
  const coping = c(palette.context.waterCoping),
    copingSide = coping.clone().multiplyScalar(0.85),
    gate = c(palette.context.waterWall).multiplyScalar(0.45),
    gateSide = gate.clone().multiplyScalar(0.85),
    gravel = c(palette.context.landuseSub.path ?? palette.context.landuse),
    grass = c(palette.context.waterBank),
    wood = c(palette.context.waterEarth).multiplyScalar(0.75),
    foamTone = c(FOAM),
    // The water by a weir: calm, dark and deep above it, aerated and pale below; and the
    // structures' submerged bodies, a dark blue shadow through the water.
    calm = c(palette.context.water).lerp(c(CALM), 0.85),
    aerated = c(palette.context.water).lerp(c(AERATED), 0.9);
  const concrete = mesh(),
    gates = mesh(),
    foam = mesh(true),
    tint = mesh(true);
  const crests: ReturnType<typeof strip>[] = [];
  const stats: WaterworksStats = { weirs: 0, piers: 0, gates: 0, dams: 0 };

  /** A barrier's whole line, lengthened at its outer ends into the banks. */
  const extend = (line: Vec2[]) => {
    const out = [...line];
    for (const end of [0, 1]) {
      const p = end ? out.at(-1)! : out[0]!,
        q = end ? out.at(-2)! : out[1]!;
      const l = Math.hypot(p.x - q.x, p.y - q.y);
      if (!l) continue;
      const u = { x: (p.x - q.x) / l, y: (p.y - q.y) / l };
      let d = 0;
      while (d <= EXTEND_MAX_M && levelAt({ x: p.x + u.x * d, y: p.y + u.y * d }) !== undefined)
        d += EXTEND_STEP_M;
      if (d === 0 || d > EXTEND_MAX_M) continue;
      const e = { x: p.x + u.x * (d + S.INTO_BANK_M), y: p.y + u.y * (d + S.INTO_BANK_M) };
      if (end) out[out.length - 1] = e;
      else out[0] = e;
    }
    return out;
  };
  /** The levels either side of a line and which side is downstream: +1 for its left normal. */
  const sides = (line: readonly Vec2[]) => {
    const n = mitres(line);
    const left: number[] = [],
      right: number[] = [];
    for (const [i, p] of densify(line, 2).entries()) {
      const k = Math.min(line.length - 1, i ? findSegment(line, p) + 1 : 0);
      const m = n[k]!;
      const l = levelAt({ x: p.x + m.x * S.SIDE_M, y: p.y + m.y * S.SIDE_M }),
        r = levelAt({ x: p.x - m.x * S.SIDE_M, y: p.y - m.y * S.SIDE_M });
      if (l !== undefined) left.push(l);
      if (r !== undefined) right.push(r);
    }
    const all = [...left, ...right];
    if (!all.length) return undefined;
    const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
    const upper = Math.max(...all),
      lower = Math.min(...all);
    let down = mean(left) < mean(right) - 0.01 ? 1 : mean(right) < mean(left) - 0.01 ? -1 : 0;
    if (!down) down = flowSide(line, waterways) ?? 1;
    return { upper, lower, down, step: upper - lower > 0.01 };
  };

  for (const ring of weirAreas) {
    const levels = densify(ring.line, 2).flatMap((p) => {
      const l = levelAt(p);
      return l === undefined ? [] : [l];
    });
    if (!levels.length) continue;
    stats.weirs++;
    const level = Math.min(...levels);
    ridge(
      concrete,
      ring.line,
      S.WEIR_OUTLINE_M,
      S.WEIR_OUTLINE_M,
      level - S.SHALLOW_BED_M,
      level + S.CREST_ABOVE_M,
      { top: coping, side: copingSide },
    );
  }
  for (const barrier of barriers) {
    const [first] = barrier.features;
    const whole = extend(barrier.pieces.flat());
    // A dam cuts the waterway ribbons it crosses (water.ts `waterOutline`): it may have no water
    // beside it, and then stands on the ground.
    const side =
      sides(whole) ??
      (barrier.kind === 'dam'
        ? { upper: groundAt(whole[0]!), lower: groundAt(whole[0]!), down: 1, step: false }
        : undefined);
    if (!side) continue;
    const { upper, lower, down } = side;
    const bed = lower - S.BED_M;
    const bank = Math.max(groundAt(whole[0]!), groundAt(whole.at(-1)!));
    if (barrier.kind === 'weir') {
      stats.weirs++;
      const thick = structureWidth(first!) ?? (lengthOf(whole) > 20 ? 2 : 0.8);
      const crest = (side.step ? upper : Math.max(upper, lower)) + S.CREST_ABOVE_M;
      // Upstream of the line: the offsets on the side away from `down`.
      const near = -down * S.CREST_FRONT_M,
        far = -down * (S.CREST_FRONT_M + thick);
      // Each piece, its outer ends lengthened as the whole.
      const pieces = barrier.pieces.map((piece, i) => {
        const out = [...piece];
        if (i === 0) out[0] = whole[0]!;
        if (i === barrier.pieces.length - 1) out[out.length - 1] = whole.at(-1)!;
        return out;
      });
      for (const piece of pieces)
        solid(
          concrete,
          piece,
          Math.min(near, far),
          Math.max(near, far),
          () => bed,
          () => crest,
          {
            top: coping,
            side: copingSide,
          },
        );
      for (let i = 1; i < pieces.length; i++) {
        const gap = [pieces[i - 1]!.at(-1)!, pieces[i]![0]!];
        // Pieces that meet (or nearly) leave no pier between them.
        if (Math.hypot(gap[1]!.x - gap[0]!.x, gap[1]!.y - gap[0]!.y) < S.PIER_GAP_M) continue;
        stats.piers++;
        const mid = -down * (S.CREST_FRONT_M + thick / 2);
        const half = thick / 2 + S.PIER_LONGER_M / 2;
        solid(
          concrete,
          gap,
          mid - half,
          mid + half,
          () => bed,
          () => bank + 1,
          {
            top: coping,
            side: copingSide,
          },
        );
      }
      if (!onTerrain || !side.step) weirFoam(foam, whole, down, upper, levelAt, foamTone);
      // Above the weir its calm pool, below it the aerated water, each back to the river's
      // colour over `TINT_M`.
      const face = S.CREST_FRONT_M + thick;
      waterBand(tint, whole, -down, face, S.TINT_M, calm, S.CALM_ALPHA, levelAt);
      waterBand(tint, whole, down, S.CREST_FRONT_M, S.TINT_M, aerated, S.AERATED_ALPHA, levelAt);
    } else if (barrier.kind === 'lock_gate') {
      stats.gates++;
      const top = (onTerrain ? bank : 0) + 0.2;
      solid(
        gates,
        whole,
        -S.GATE_M / 2,
        S.GATE_M / 2,
        () => bed,
        () => top - S.WALKWAY_M,
        {
          top: gate,
          side: gateSide,
        },
      );
      solid(
        gates,
        whole,
        -S.GATE_M / 2 - 0.1,
        S.GATE_M / 2 + 0.1,
        () => top - S.WALKWAY_M,
        () => top,
        {
          top: coping,
          side: copingSide,
        },
      );
    } else {
      stats.dams++;
      const kind = first!.sub;
      if (kind === 'wood') {
        // Low: a beaver dam steps no water (water-barriers.ts `woodDam`).
        const top = Math.max(upper, lower) + Math.min(S.WOOD_ABOVE_MAX_M, first!.heightM ?? 0.3);
        ridge(concrete, whole, 0.3, 1.5, lower - S.SHALLOW_BED_M, top, { top: wood, side: wood });
        continue;
      }
      const crestW = structureWidth(first!) ?? (kind === 'concrete' ? 2 : 4);
      if (onTerrain) {
        crests.push(strip(whole, crestW, kind === 'concrete' ? coping : gravel));
        if (kind === 'concrete')
          for (const o of [-crestW / 2, crestW / 2 - 0.3]) {
            const points = densify(whole, 2);
            solid(
              concrete,
              points,
              o,
              o + 0.3,
              (i) => groundAt(points[i]!) - 0.5,
              (i) => groundAt(points[i]!) + 1.03,
              { top: coping, side: copingSide },
            );
          }
        continue;
      }
      const height = Math.min(first!.heightM ?? 3, 10);
      const foot = Math.min(0, bed);
      if (kind === 'concrete')
        solid(
          concrete,
          whole,
          -crestW / 2,
          crestW / 2,
          () => foot,
          () => height,
          {
            top: coping,
            side: copingSide,
          },
        );
      else
        ridge(concrete, whole, crestW, crestW + 4 * (height - foot), foot, height, {
          top: gravel,
          side: grass,
        });
    }
  }

  for (const area of damAreas) {
    stats.dams++;
    const height = Math.min(area.heightM ?? 2, 8);
    const rings = area.rings.map((r) => r.slice(0, -1));
    const levels = rings[0]!.map(levelAt).filter((l): l is number => l !== undefined);
    const foot = Math.min(0, ...levels) - S.BED_M;
    const shapes = rings.map((r) => r.map((p) => new Vector2(p.x, p.y)));
    for (const t of ShapeUtils.triangulateShape(shapes[0]!, shapes.slice(1))) {
      const all = rings.flat();
      const [a, b, d] = t.map((i) => all[i]!) as [Vec2, Vec2, Vec2];
      const up = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x) < 0;
      const tri = (up ? [a, b, d] : [a, d, b]).map((p) => [p.x, height, p.y] as const);
      concrete.add(tri, gravel);
    }
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!,
          q = ring[(i + 1) % ring.length]!;
        concrete.quad(
          [
            [p.x, foot, p.y],
            [q.x, foot, q.y],
            [q.x, height, q.y],
            [p.x, height, p.y],
          ],
          grass,
        );
      }
  }

  const group = new Group();
  group.name = 'waterworks';
  const works = concrete.build(
    'works concrete',
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  if (works) group.add(works);
  if (crests.length && onTerrain) {
    const draped = drape(mergeStrips(crests), terrain!, 0.03);
    const m = new Mesh(draped, new MeshLambertMaterial({ vertexColors: true }));
    m.name = 'works crests';
    m.receiveShadow = true;
    group.add(m);
  }
  const doors = gates.build(
    'works gates',
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  if (doors) group.add(doors);
  // Their parts under the water, seen through it (`submerged`).
  const under = submerged(
    [works, doors],
    barriers.map((b) => b.pieces.flat()),
    levelAt,
    c(DEEP),
  );
  if (under) group.add(under);
  // The foam as the falls' (water.ts): opaque, thinned by alpha hashing.
  const white = foam.build(
    'works foam',
    new MeshLambertMaterial({ vertexColors: true, alphaHash: true }),
  );
  if (white) group.add(white);
  // Blended over the water (drawn before it is opaque), clear of its ripples, no depth written.
  const tints = tint.build(
    'works tint',
    new MeshLambertMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  if (tints) {
    tints.castShadow = false;
    tints.receiveShadow = false;
    tints.renderOrder = 2;
    group.add(tints);
  }
  return group.children.length ? { group, stats } : undefined;
}

/** The segment of `line` nearest to `p`. */
function findSegment(line: readonly Vec2[], p: Vec2) {
  let best = 0,
    distance = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!,
      b = line[i + 1]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    if (d < distance) [distance, best] = [d, i];
  }
  return best;
}

/** Which side of `line` (+1 its left normal, -1 its right) a waterway crossing it runs to, from
 * the first crossing found. */
function flowSide(line: readonly Vec2[], waterways: readonly Line[]) {
  for (const w of waterways)
    for (let j = 0; j + 1 < w.line.length; j++) {
      const a = w.line[j]!,
        b = w.line[j + 1]!;
      for (let i = 0; i + 1 < line.length; i++) {
        const p = line[i]!,
          q = line[i + 1]!;
        if (!segmentsIntersect(a, b, p, q)) continue;
        const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const n = { x: (q.y - p.y) / l, y: -(q.x - p.x) / l };
        return (b.x - a.x) * n.x + (b.y - a.y) * n.y >= 0 ? 1 : -1;
      }
    }
  return undefined;
}

/** A ridge of trapezoid section along a line: `crest` wide on top, `base` wide at `bottom`. */
function ridge(
  b: Builder,
  line: readonly Vec2[],
  crest: number,
  base: number,
  bottom: number,
  top: number,
  tones: { top: Color; side: Color },
) {
  const n = mitres(line);
  const at = (i: number, o: number, y: number) =>
    [line[i]!.x + n[i]!.x * o, y, line[i]!.y + n[i]!.y * o] as const;
  for (let i = 0; i + 1 < line.length; i++) {
    b.quad(
      [
        at(i, -crest / 2, top),
        at(i + 1, -crest / 2, top),
        at(i + 1, crest / 2, top),
        at(i, crest / 2, top),
      ],
      tones.top,
    );
    for (const s of [-1, 1])
      b.quad(
        [
          at(i, (s * base) / 2, bottom),
          at(i + 1, (s * base) / 2, bottom),
          at(i + 1, (s * crest) / 2, top),
          at(i, (s * crest) / 2, top),
        ],
        tones.side,
      );
  }
  for (const i of [0, line.length - 1]) {
    const cap = [
      at(i, -base / 2, bottom),
      at(i, base / 2, bottom),
      at(i, crest / 2, top),
      at(i, -crest / 2, top),
    ];
    b.quad(cap, tones.side);
  }
}

/** White water below a weir on one level: a strip `FOAM_M` wide on its downstream side, opaque at
 * the crest and gone at its far edge, over the water only. */
function weirFoam(
  b: Builder,
  line: readonly Vec2[],
  down: number,
  level: number,
  levelAt: (p: Vec2) => number | undefined,
  tone: Color,
) {
  const points = densify(line, 1);
  const n = mitres(points);
  const rows = [0, 0.35, 1];
  const at = (i: number, r: number) => {
    const o = down * rows[r]! * S.FOAM_M;
    return { x: points[i]!.x + n[i]!.x * o, y: points[i]!.y + n[i]!.y * o };
  };
  const alpha = (r: number) => 0.9 * (1 - rows[r]!) ** 1.5;
  for (let i = 0; i + 1 < points.length; i++)
    for (let r = 0; r + 1 < rows.length; r++) {
      const q = [at(i, r), at(i + 1, r), at(i + 1, r + 1), at(i, r + 1)];
      const centre = { x: (q[0]!.x + q[2]!.x) / 2, y: (q[0]!.y + q[2]!.y) / 2 };
      if (levelAt(centre) === undefined) continue;
      // Wound to face up (x east, z south: clockwise in plan).
      const cw =
        (q[1]!.x - q[0]!.x) * (q[2]!.y - q[0]!.y) - (q[1]!.y - q[0]!.y) * (q[2]!.x - q[0]!.x) < 0;
      const order = cw ? [0, 1, 2, 3] : [0, 3, 2, 1];
      const y = level + FOAM_ABOVE_M;
      b.quad(
        order.map((k) => [q[k]!.x, y, q[k]!.y] as const),
        tone,
        order.map((k) => alpha(k < 2 ? r : r + 1)),
      );
    }
}

/**
 * A band of tint on the water along `line` toward `side` (+1 its left), from `from` out to `from +
 * reach`: `alpha` strong for its first `TINT_FULL_M` (the whole of a reach no longer), then easing
 * to none. Each corner lies `TINT_ABOVE_M` over the water there; a quad with a corner on land is
 * left out.
 */
function waterBand(
  b: Builder,
  line: readonly Vec2[],
  side: number,
  from: number,
  reach: number,
  tone: Color,
  alpha: number,
  levelAt: (p: Vec2) => number | undefined,
) {
  if (line.length < 2) return;
  const points = densify(line, 1);
  const n = mitres(points);
  const full = Math.min(S.TINT_FULL_M, reach / 3);
  const rows = [0, full, full + (reach - full) * 0.35, full + (reach - full) * 0.7, reach];
  const strength = (d: number) =>
    (d <= full ? 1 : (1 - (d - full) / (reach - full)) ** 1.3) * alpha;
  const at = (i: number, r: number) => {
    const o = side * (from + rows[r]!);
    const p = { x: points[i]!.x + n[i]!.x * o, y: points[i]!.y + n[i]!.y * o };
    return { p, level: levelAt(p) };
  };
  for (let i = 0; i + 1 < points.length; i++)
    for (let r = 0; r + 1 < rows.length; r++) {
      const q = [at(i, r), at(i + 1, r), at(i + 1, r + 1), at(i, r + 1)];
      if (q.some((v) => v.level === undefined)) continue;
      const [a, c, d] = [q[0]!.p, q[1]!.p, q[2]!.p];
      const cw = (c.x - a.x) * (d.y - a.y) - (c.y - a.y) * (d.x - a.x) < 0;
      const order = cw ? [0, 1, 2, 3] : [0, 3, 2, 1];
      b.quad(
        order.map((k) => [q[k]!.p.x, q[k]!.level! + TINT_ABOVE_M, q[k]!.p.y] as const),
        tone,
        order.map((k) => strength(rows[k < 2 ? r : r + 1]!)),
      );
    }
}

/** The see-through water's shader: each fragment of a structure under the water (below `level`,
 * the water its face meets) is drawn at the depth of the water's surface along the view ray, so it
 * shows wherever that surface does and nowhere a bank hides it, blending toward `deep` and fading
 * out by `SEE_M` below the surface. Over the camera's own water (a reflection's mirrored camera
 * below it) nothing is drawn. */
export const seeVertex = `
attribute float level;
varying vec3 vWorld, vColour;
varying float vLevel;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vColour = color;
  // The level in the world, as the position (the water's group may stand moved or scaled).
  vLevel = (modelMatrix * vec4(position.x, level, position.z, 1.0)).y;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;
export const seeFragment = `
uniform mat4 projectionMatrix;
uniform vec3 deep;
uniform float seeM, strength;
varying vec3 vWorld, vColour;
varying float vLevel;
void main() {
  float below = vLevel - vWorld.y;
  vec3 ray = vWorld - cameraPosition;
  if (below <= 0.0 || abs(ray.y) < 1e-4) discard;
  float t = (vLevel - cameraPosition.y) / ray.y;
  if (t <= 0.0 || t >= 1.0) discard;
  // The surface point, a little toward the camera: it wins over the water drawn there.
  vec3 surface = cameraPosition + ray * t - normalize(ray) * 0.3;
  vec4 clip = projectionMatrix * viewMatrix * vec4(surface, 1.0);
  gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
  float k = clamp(below / seeM, 0.0, 1.0);
  gl_FragColor = vec4(mix(vColour * 0.85, deep, 0.35 + 0.6 * k), strength * (1.0 - k) * (1.0 - k));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The structures' parts under the water, to show through it: their triangles below the water each
 * face meets, with that level. */
function submerged(
  meshes: readonly (Mesh | undefined)[],
  lines: readonly (readonly Vec2[])[],
  levelAt: (p: Vec2) => number | undefined,
  deep: Color,
) {
  const positions = new Floats(),
    colours = new Floats(),
    levels = new Floats();
  for (const m of meshes) {
    if (!m) continue;
    const p = m.geometry.getAttribute('position'),
      col = m.geometry.getAttribute('color');
    for (let i = 0; i + 2 < p.count; i += 3) {
      const corners = [i, i + 1, i + 2].map((k) => ({
        x: p.getX(k),
        y: p.getY(k),
        z: p.getZ(k),
        r: col.getX(k),
        g: col.getY(k),
        b: col.getZ(k),
      }));
      // Split at the nearest barrier line, so a pier's side reads each pool's level on its side.
      for (const v of across(corners as Tri, lines)) add(v);
    }
  }
  function add(v: Tri) {
    const [a, b, c] = v;
    const ux = b.x - a.x,
      uy = b.y - a.y,
      uz = b.z - a.z,
      vx = c.x - a.x,
      vy = c.y - a.y,
      vz = c.z - a.z;
    const nx = uy * vz - uz * vy,
      nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, nz);
    const mid = { x: (a.x + b.x + c.x) / 3, y: (a.z + b.z + c.z) / 3 };
    // A wall: the lower of the water a metre either side (its inside is the structure's, on
    // the higher water's side of a barrier); a floor or a top: the water there.
    const wall = l > 1e-6 * Math.hypot(nx, uz * vx - ux * vz, nz);
    const out = wall ? { x: mid.x + nx / l, y: mid.y + nz / l } : mid,
      back = wall ? { x: mid.x - nx / l, y: mid.y - nz / l } : mid;
    const lo = levelAt(out),
      hi = levelAt(back);
    const levels2 = [lo, hi].filter((v): v is number => v !== undefined);
    const level = levels2.length ? Math.min(...levels2) : undefined;
    if (level === undefined || Math.min(a.y, b.y, c.y) >= level) return;
    // Wound to face the water it meets, so its inside is culled (seen through the structure,
    // an inside face would take the other pool's surface): a wall toward its lower water where
    // the two differ by more than a river's own slope, else away from the barrier's line; a
    // floor down, a top up.
    let facing: boolean;
    if (wall) {
      if (lo !== undefined && hi !== undefined && Math.abs(lo - hi) > DROP_SEEN_M) facing = lo < hi;
      else facing = distanceTo(lines, out) >= distanceTo(lines, back);
    } else {
      const ny = uz * vx - ux * vz;
      const bottom = Math.max(a.y, b.y, c.y) < level - 0.5;
      facing = bottom ? ny < 0 : ny > 0;
    }
    const order = facing ? [0, 1, 2] : [0, 2, 1];
    for (const k of order) {
      const q = v[k]!;
      positions.push(q.x, q.y, q.z);
      colours.push(q.r, q.g, q.b);
      levels.push(level);
    }
  }
  if (!positions.length) return undefined;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions.array(), 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colours.array(), 3));
  geometry.setAttribute('level', new Float32BufferAttribute(levels.array(), 1));
  const material = new ShaderMaterial({
    vertexShader: seeVertex,
    fragmentShader: seeFragment,
    uniforms: {
      deep: { value: deep },
      seeM: { value: S.SEE_M },
      strength: { value: 0.85 },
    },
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'works submerged';
  mesh.renderOrder = 3;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/** A corner of a submerged triangle: its position and colour. */
type Corner = { x: number; y: number; z: number; r: number; g: number; b: number };
type Tri = [Corner, Corner, Corner];

/** A level difference either side of a wall that is a barrier's step, not a river's slope. */
const DROP_SEEN_M = 0.2;

/** `t` cut by the vertical plane of the barrier segment nearest it (within 10 m), in pieces
 * wound as it is. */
function across(t: Tri, lines: readonly (readonly Vec2[])[]): Tri[] {
  const mid = { x: (t[0].x + t[1].x + t[2].x) / 3, y: (t[0].z + t[1].z + t[2].z) / 3 };
  let seg: [Vec2, Vec2] | undefined,
    best = 10;
  for (const line of lines)
    for (let i = 0; i + 1 < line.length; i++) {
      const d = distanceTo([[line[i]!, line[i + 1]!]], mid);
      if (d < best) [best, seg] = [d, [line[i]!, line[i + 1]!]];
    }
  if (!seg) return [t];
  const [a, b] = seg;
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const d = t.map((q) => ((b.x - a.x) * (q.z - a.y) - (b.y - a.y) * (q.x - a.x)) / l);
  const eps = 0.05;
  if (d.every((v) => v > -eps) || d.every((v) => v < eps)) return [t];
  // The corner alone on its side first, the order kept.
  const k = [0, 1, 2].find(
    (i) =>
      Math.sign(d[i]!) !== Math.sign(d[(i + 1) % 3]!) &&
      Math.sign(d[i]!) !== Math.sign(d[(i + 2) % 3]!),
  )!;
  const [L, P, Q] = [t[k]!, t[(k + 1) % 3]!, t[(k + 2) % 3]!];
  const [dl, dp, dq] = [d[k]!, d[(k + 1) % 3]!, d[(k + 2) % 3]!];
  const lerp = (u: Corner, w: Corner, s: number): Corner => ({
    x: u.x + (w.x - u.x) * s,
    y: u.y + (w.y - u.y) * s,
    z: u.z + (w.z - u.z) * s,
    r: u.r + (w.r - u.r) * s,
    g: u.g + (w.g - u.g) * s,
    b: u.b + (w.b - u.b) * s,
  });
  const X = lerp(L, P, dl / (dl - dp)),
    Y = lerp(L, Q, dl / (dl - dq));
  return [
    [L, X, Y],
    [X, P, Q],
    [X, Q, Y],
  ];
}

/** How far `p` lies from the nearest of `lines`. */
function distanceTo(lines: readonly (readonly Vec2[])[], p: Vec2) {
  let best = Infinity;
  for (const line of lines)
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i]!,
        b = line[i + 1]!;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
  return best;
}

/** A flat strip `width` wide along a line in one colour, for draping. */
function strip(line: readonly Vec2[], width: number, tone: Color) {
  const n = mitres(line);
  const positions: number[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const at = (k: number, s: number) => [
      line[k]!.x + n[k]!.x * s * (width / 2),
      0,
      line[k]!.y + n[k]!.y * s * (width / 2),
    ];
    positions.push(
      ...at(i, -1),
      ...at(i + 1, -1),
      ...at(i + 1, 1),
      ...at(i, -1),
      ...at(i + 1, 1),
      ...at(i, 1),
    );
  }
  return { positions, tone };
}

function mergeStrips(strips: { positions: number[]; tone: Color }[]) {
  const positions = strips.flatMap((s) => s.positions);
  const colours = strips.flatMap((s) =>
    Array.from({ length: s.positions.length / 3 }, () => [s.tone.r, s.tone.g, s.tone.b]).flat(),
  );
  return new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colours, 3));
}
