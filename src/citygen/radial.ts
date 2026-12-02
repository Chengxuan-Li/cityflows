import type { Random } from '../geo/random';
import { NAME_PARTS, NAME_WORDS } from './names';
import {
  BLOCK_M,
  JITTER_M,
  displacementField,
  lerp,
  riverCut,
  riverLine,
  type LineClass,
  type Link,
  type Point,
  type Skeleton,
  type StreetOptions,
} from './streets';

/**
 * TASK-461: the radial plan. Rings 150 m apart around a central roundabout; four main spokes, a
 * quarter turn apart give or take a few degrees, run from the roundabout across every ring and
 * past the bounds (arterials outside the first ring, collectors inside it). Between the main
 * spokes more spokes start on a ring wherever the next ring's arc between two spokes would exceed
 * 200 m, each splitting its quarter evenly, so blocks are about 150 m deep and 80 to 200 m wide. The
 * first spoke after each main one is a collector, running past the bounds too, the others local
 * streets ending at the outermost ring; odd rings inside the last are collectors, the rest local.
 * The whole plan is bent by the organic grid's displacement field, more gently, and its junctions
 * jittered.
 *
 * Circles without trigonometry: a point `a` quarter turns from east is the rational parametrisation
 * of the unit circle, ((1 - t²) / (1 + t²), 2t / (1 + t²)), turned by whole quarters (swaps and
 * signs). Its half-angle tangent t = tan(x), x = (a - floor(a)) π/4, comes from the [3/2] Padé
 * approximant x (15 - x²) / (15 - 6x²), within 2e-4 of tan on [0, π/4]: the spacing along the
 * circle is off by at most 0.01 degrees, and every point lies on the circle to the last bits,
 * whatever t is. Only `+ - * /` are used.
 */

/** π/4 and π/2, written out: the generator computes no angle. */
const QUARTER_PI = 0.7853981633974483;
const HALF_PI = 1.5707963267948966;
/** A spoke is added between two wherever the next ring's arc between them would exceed this. */
const MAX_ARC_M = 200;
/** Ring arcs are drawn in pieces of at most this. */
const ARC_PIECE_M = 25;
/** How far a main spoke turns from its quarter at most, in quarter turns (about 5 degrees). */
const MAIN_JITTER = 0.06;
/** The displacement field's bumps, gentler than the organic grid's so that rings stay rings. */
const FIELD_M = [20, 45] as const;
/** The river runs this far past the outermost ring at both ends. */
const RIVER_RUN_M = 400;
/** How far the river may lie off the middle between two rings. */
const RIVER_JITTER_M = 15;

/** The smallest radial plan with a river: below 6 blocks there are two rings and the river, 1.5
 * blocks out, leaves no plan within the limits for most seeds (32 of 40 at 4 and 5 blocks; none
 * of 40 fails from 6 to the largest). */
export const RADIAL_RIVER_MIN_BLOCKS = 6;

/** Rings of a radial plan `blocks` across. */
export const radialRings = (blocks: number) => Math.max(2, Math.floor(blocks / 2));

/** The unit vector `a` quarter turns counter-clockwise from east. */
export function circlePoint(a: number): Point {
  const q = Math.floor(a);
  const x = (a - q) * QUARTER_PI;
  const t = (x * (15 - x * x)) / (15 - 6 * x * x);
  const d = 1 + t * t;
  const c = (1 - t * t) / d,
    s = (2 * t) / d;
  switch (((q % 4) + 4) % 4) {
    case 0:
      return { x: c, y: s };
    case 1:
      return { x: -s, y: c };
    case 2:
      return { x: -c, y: -s };
    default:
      return { x: s, y: -c };
  }
}

/**
 * The spokes from ring k outward (k from 0, the roundabout, to rings - 1), as fractions of the
 * quarter from one main spoke to the next. Each set holds the one before: a spoke never ends.
 */
function spokeFractions(rings: number): number[][] {
  const sets: number[][] = [[0]];
  for (let k = 1; k < rings; k++) {
    const previous = sets[k - 1]!;
    const next: number[] = [];
    for (const [i, f] of previous.entries()) {
      const gap = (previous[i + 1] ?? 1) - f;
      const parts = Math.ceil((gap * HALF_PI * BLOCK_M * (k + 1)) / MAX_ARC_M);
      for (let s = 0; s < parts; s++) next.push(f + (gap * s) / parts);
    }
    sets.push(next);
  }
  return sets;
}

/** Street lines of a radial plan: its rings and its spokes, one name each. */
export function radialLines(blocks: number): number {
  const rings = radialRings(blocks);
  return rings + 4 * spokeFractions(rings)[rings - 1]!.length;
}

export function radialSkeleton(options: StreetOptions, random: Random): Skeleton {
  const rings = radialRings(options.blocks);
  const radius = rings * BLOCK_M;
  const sets = spokeFractions(rings);
  const mainRandom = random.derive('main');
  const turn = Array.from({ length: 4 }, () => mainRandom.uniform(-MAIN_JITTER, MAIN_JITTER));
  /** Quarter turns from east of the spoke at fraction f of quarter q. */
  const angle = (q: number, f: number) => q + turn[q]! + f * (1 + turn[(q + 1) % 4]! - turn[q]!);
  const displace = displacementField(
    random.derive('field'),
    radius,
    Math.max(3, Math.round((options.blocks * options.blocks) / 12)),
    FIELD_M,
  );
  const at = (r: number, a: number): Point => {
    const u = circlePoint(a);
    return displace({ x: u.x * r, y: u.y * r });
  };

  // Junctions: the roundabout, then ring by ring counter-clockwise from the first main spoke.
  const jitterRandom = random.derive('jitter');
  const junctions: Point[] = [displace({ x: 0, y: 0 })];
  const jitter: Point[] = [{ x: 0, y: 0 }];
  const index = new Map<string, number>();
  const ringNodes: { q: number; f: number }[][] = [[]];
  for (let k = 1; k <= rings; k++) {
    const list: { q: number; f: number }[] = [];
    for (let q = 0; q < 4; q++)
      for (const f of sets[Math.min(k, rings - 1)]!) {
        const j = {
          x: jitterRandom.uniform(-JITTER_M, JITTER_M),
          y: jitterRandom.uniform(-JITTER_M, JITTER_M),
        };
        const p = at(k * BLOCK_M, angle(q, f));
        index.set(`${k}:${q}:${f}`, junctions.length);
        junctions.push({ x: p.x + j.x, y: p.y + j.y });
        jitter.push(j);
        list.push({ q, f });
      }
    ringNodes.push(list);
  }
  const node = (k: number, q: number, f: number) => (k === 0 ? 0 : index.get(`${k}:${q}:${f}`)!);

  // Spoke lines: the main ones first, then each as it starts, quarter by quarter.
  const spokes = new Map<string, { id: number; line: LineClass }>();
  for (let q = 0; q < 4; q++) spokes.set(`${q}:0`, { id: q, line: 'arterial' });
  for (let k = 1; k < rings; k++)
    for (let q = 0; q < 4; q++)
      for (const [i, f] of sets[k]!.entries())
        if (!spokes.has(`${q}:${f}`))
          spokes.set(`${q}:${f}`, {
            id: spokes.size,
            line: k === 1 && i === 1 ? 'collector' : 'local',
          });
  const ringLine = (k: number): LineClass => (k % 2 === 1 && k < rings ? 'collector' : 'local');

  const links: Link[] = [];
  const link = (
    a: number,
    b: number,
    line: LineClass,
    key: string,
    points: Point[],
    curved = false,
  ) => links.push({ a, b, line, key, points, oneway: 0, dropped: false, bridge: false, curved });
  /** A spoke from ring k to ring k + 1, straight before the field bends it. */
  const spoke = (k: number, q: number, f: number) => {
    const { id, line } = spokes.get(`${q}:${f}`)!;
    const a = node(k, q, f),
      b = node(k + 1, q, f);
    const points = [0, 1 / 3, 2 / 3, 1].map((t) => {
      const p = at((k + t) * BLOCK_M, angle(q, f));
      const j = lerp(jitter[a]!, jitter[b]!, t);
      return { x: p.x + j.x, y: p.y + j.y };
    });
    link(a, b, k === 0 ? 'collector' : line, `s${id}`, points);
  };
  for (let q = 0; q < 4; q++) spoke(0, q, 0);
  for (let k = 1; k <= rings; k++) {
    const list = ringNodes[k]!;
    const r = k * BLOCK_M;
    for (const [i, from] of list.entries()) {
      const to = list[(i + 1) % list.length]!;
      const a0 = angle(from.q, from.f);
      const a1 = angle(to.q, to.f) + (i + 1 === list.length ? 4 : 0);
      const a = node(k, from.q, from.f),
        b = node(k, to.q, to.f);
      const pieces = Math.max(3, Math.ceil(((a1 - a0) * HALF_PI * r) / ARC_PIECE_M));
      const points = Array.from({ length: pieces + 1 }, (_, s) => {
        const p = at(r, a0 + ((a1 - a0) * s) / pieces);
        const j = lerp(jitter[a]!, jitter[b]!, s / pieces);
        return { x: p.x + j.x, y: p.y + j.y };
      });
      link(a, b, ringLine(k), `k${k}`, points, true);
    }
    if (k < rings) for (let q = 0; q < 4; q++) for (const f of sets[k]!) spoke(k, q, f);
  }

  let river: Point[] | null = null;
  if (options.river) {
    const riverRandom = random.derive('river');
    const w = circlePoint(angle(riverRandom.next() < 0.5 ? 1 : 3, 0));
    const v = { x: -w.y, y: w.x };
    const d = 1.5 * BLOCK_M + riverRandom.uniform(-RIVER_JITTER_M, RIVER_JITTER_M);
    const run = radius + RIVER_RUN_M;
    river = riverLine(
      { x: w.x * d - v.x * run, y: w.y * d - v.y * run },
      { x: w.x * d + v.x * run, y: w.y * d + v.y * run },
      displace,
    );
  }

  const words = [...NAME_WORDS];
  const nameRandom = random.derive('names');
  for (let k = words.length - 1; k > 0; k--) {
    const r = Math.floor(nameRandom.next() * (k + 1));
    [words[k], words[r]] = [words[r]!, words[k]!];
  }
  const skeleton: Skeleton = {
    junctions,
    links,
    // Arterials and collectors run past the bounds (TASK-462, owner 2026-12-01); local spokes end
    // at the outermost ring, the rim.
    stubs: [...spokes]
      .filter(([, spoke]) => spoke.line !== 'local')
      .map(([at, { id }]) => {
        const [q, f] = at.split(':').map(Number) as [number, number];
        return { at: node(rings, q, f), key: `s${id}` };
      }),
    roundabout: 0,
    name: (key, line) => {
      const n = Number(key.slice(1));
      const word = words[key[0] === 'k' ? n - 1 : rings + n]!;
      return word[0]!.toUpperCase() + word.slice(1) + NAME_PARTS[line];
    },
    river,
  };
  riverCut(skeleton);
  return skeleton;
}
