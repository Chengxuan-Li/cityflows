import Flatbush from 'flatbush';
import { booleanOpD, ClipType, EndType, FillRule, inflatePathsD, JoinType } from 'clipper2-ts';
import { earcut } from 'pixi.js';
import {
  AlwaysStencilFunc,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NotEqualStencilFunc,
  ReplaceStencilOp,
  type Material,
} from 'three';
import { distance, pointAtDistance, segmentDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity, CRoad } from '../network';
import { railHeightAt, type RailHeights } from '../network/rail';
import { gradeAt, heightAt, railEnvelope, railPortalGroups, type cityHeights } from './heights';
import { GROUND_STENCIL } from './water';
import { finish } from './steps';

/**
 * Tunnels seen from above: the open approach of a road tunnel (the ramp cut, a trench between
 * retaining walls), the portal where it becomes covered, and the dark mouth of every road and rail
 * tunnel. Rail cuttings are rail.ts's (TASK-509); this adds their mouths.
 *
 * A road below grade is open where its surface lies between `openM` and `portalM` below the
 * ground and covered deeper, where a box section's `clearanceM` and its roof fit under the ground.
 * A tunnel too short for its ramps to reach that depth is covered for `minCoverM` about its
 * deepest point, so a portal still stands at each end. The open stretches of all roads are united
 * (gaps narrower than twice `closeM` between carriageways closed) into the trench; retaining walls
 * stand on its outline from the floor up to a coping `parapetM` above the ground, rising to the
 * headwall over `wingM` beside a portal (the wing walls). The trench's footprint marks the stencil
 * the ground skips (water.ts), with a second bit that place tints and parking lots skip too.
 *
 * Behind each portal a mouth: walls, roof and floor `mouthM` into the bore, darkening with
 * depth and closed by a black end, so the opening reads as a hole; through a short tunnel they run
 * portal to portal, open at both ends. The mouths hide with "See below ground", which shows the
 * bore itself.
 */
export const tunnel = {
  openM: 0.3,
  portalM: 4.6,
  clearanceM: 4.5,
  minCoverM: 8,
  stepM: 1,
  closeM: 1.5,
  wallM: 0.35,
  copingM: 0.14,
  copingOverM: 0.07,
  parapetM: 1,
  headM: 1.5,
  headDepthM: 0.6,
  wingM: 6,
  /** The headwall reaches this far beyond the trench's walls on either side. */
  wingOverM: 1.2,
  mouthM: 24,
  colors: {
    wall: 0xc8c5bb,
    coping: 0xe2dfd6,
    head: 0xbcb8ad,
    floor: 0x8f908c,
    mouth: 0x4a4a46,
  },
};

/** The second stencil bit: the trench alone, which place tints and parking lots skip. */
const TRENCH_STENCIL = 2;

type Heights = ReturnType<typeof cityHeights>;
interface Section {
  l: Vec2;
  r: Vec2;
  z: number;
  top: number;
  /** Metres from the nearest open end of the mouth. */
  depth: number;
}
interface Portal {
  c: Vec2;
  /** Unit vector into the bore. */
  u: Vec2;
  half: number;
  z: number;
  top: number;
  ground: number;
}

class Builder {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  private readonly color = new Color();
  triangle(a: number[], b: number[], c: number[], hex: number | Color) {
    if (typeof hex === 'number') this.color.setHex(hex);
    else this.color.copy(hex);
    for (const v of [a, b, c]) {
      this.positions.push(v[0]!, v[1]!, v[2]!);
      this.colors.push(this.color.r, this.color.g, this.color.b);
    }
  }
  quad(a: number[], b: number[], c: number[], d: number[], hex: number | Color) {
    this.triangle(a, b, c, hex);
    this.triangle(a, c, d, hex);
  }
  /** A quad with a color at each end, `a`-`d` and `b`-`c`. */
  shaded(a: number[], b: number[], c: number[], d: number[], ad: Color, bc: Color) {
    for (const [v, color] of [
      [a, ad],
      [b, bc],
      [c, bc],
      [a, ad],
      [c, bc],
      [d, ad],
    ] as const) {
      this.positions.push(v[0]!, v[1]!, v[2]!);
      this.colors.push(color.r, color.g, color.b);
    }
  }
  /** An oriented box: center, along-axis unit `u`, half sizes along `u` and across, bottom, top. */
  box(c: Vec2, u: Vec2, along: number, across: number, z0: number, z1: number, hex: number) {
    const v = { x: -u.y, y: u.x };
    const corner = (i: number, j: number) => ({
      x: c.x + u.x * along * i + v.x * across * j,
      y: c.y + u.y * along * i + v.y * across * j,
    });
    const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (let k = 0; k < 4; k++) {
      const a = ring[k]!,
        b = ring[(k + 1) % 4]!;
      this.quad([a.x, z0, a.y], [b.x, z0, b.y], [b.x, z1, b.y], [a.x, z1, a.y], hex);
    }
    const [a, b, d, e] = ring.map((p) => [p.x, z1, p.y]);
    this.quad(a!, b!, d!, e!, hex);
  }
  geometry() {
    const geometry = new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(this.positions, 3))
      .setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.computeVertexNormals();
    return geometry;
  }
}

const mix = (a: Vec2, b: Vec2, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const unit = (a: Vec2, b: Vec2) => {
  const d = distance(a, b) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
};
const signedArea = (r: Vec2[]) =>
  r.reduce((sum, p, i) => sum + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0);

/** Triangles covering `rings`, holes included (clipper's outers and holes wind oppositely). */
function fill(rings: Vec2[][]) {
  if (!rings.length) return [];
  const sign = Math.sign(
    signedArea(rings.reduce((a, b) => (Math.abs(signedArea(b)) > Math.abs(signedArea(a)) ? b : a))),
  );
  const outers = rings.filter((r) => Math.sign(signedArea(r)) === sign);
  const holes = rings.filter((r) => Math.sign(signedArea(r)) !== sign);
  return outers.flatMap((outer) => {
    const inner = holes.filter((h) => inside(h[0]!, outer));
    const points = [...outer, ...inner.flat()];
    let end = outer.length;
    const indices = earcut(
      points.flatMap((p) => [p.x, p.y]),
      inner.map((h) => {
        const at = end;
        end += h.length;
        return at;
      }),
      2,
    );
    return Array.from({ length: indices.length / 3 }, (_, i) =>
      [0, 1, 2].map((k) => points[indices[i * 3 + k]!]!),
    );
  });
}
function inside(p: Vec2, ring: Vec2[]) {
  let contains = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y))
      contains = !contains;
  }
  return contains;
}
/** `fill`, cut on a grid so a floor that follows a ramp has no triangle across its slope. */
function cells(rings: Vec2[][], cellM = 2) {
  const keys = new Set<string>();
  const parity: Vec2[][][] = [[], []];
  // Every cell of each ring's box: the clip keeps the pieces inside.
  for (const ring of rings) {
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    const [i0, i1] = [Math.floor(Math.min(...xs) / cellM), Math.floor(Math.max(...xs) / cellM)];
    const [j0, j1] = [Math.floor(Math.min(...ys) / cellM), Math.floor(Math.max(...ys) / cellM)];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) keys.add(`${i},${j}`);
  }
  for (const key of keys) {
    const [i, j] = key.split(',').map(Number) as [number, number];
    const [x0, y0, x1, y1] = [i * cellM, j * cellM, (i + 1) * cellM, (j + 1) * cellM];
    parity[(i + j) & 1]!.push([
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ]);
  }
  // Cells of one parity never share an edge, so each clipped piece lies within one cell.
  return parity.flatMap((part) =>
    part.length ? fill(booleanOpD(ClipType.Intersection, rings, part, FillRule.NonZero, 3)) : [],
  );
}

/** The stencil mask of the trench's footprint: drawn first, it marks the ground's stencil bit
 * and the trench's own. */
function trenchFootprint(triangles: Vec2[][]) {
  const positions = triangles.flatMap((t) => t.flatMap((p) => [p.x, 0, p.y]));
  const mesh = new Mesh(
    new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3)),
    new MeshBasicMaterial({
      colorWrite: false,
      side: DoubleSide,
      depthWrite: false,
      depthTest: false,
      stencilWrite: true,
      stencilRef: GROUND_STENCIL | TRENCH_STENCIL,
      stencilFunc: AlwaysStencilFunc,
      stencilZPass: ReplaceStencilOp,
      stencilFail: ReplaceStencilOp,
      stencilZFail: ReplaceStencilOp,
    }),
  );
  mesh.name = 'tunnel trench footprint';
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

/** rail.ts's cutting footprint (TASK-509) marks the trench's bit too, drawn first like the trench's. */
export function markTrench(footprint: Mesh) {
  (footprint.material as Material).stencilRef = GROUND_STENCIL | TRENCH_STENCIL;
  footprint.renderOrder = -1;
}

/** A ground-level material (place tints, parking lots) skips the open trench. */
export function skipTrench(material: Material) {
  material.stencilWrite = true;
  material.stencilWriteMask = 0;
  material.stencilRef = TRENCH_STENCIL;
  material.stencilFuncMask = TRENCH_STENCIL;
  material.stencilFunc = NotEqualStencilFunc;
  material.needsUpdate = true;
}

/** A road's surface edges at station `s`, each widened outward by its side's sidewalk. */
function roadEdges(road: CRoad, extra: readonly [number, number]) {
  const count = road.surface.length / 2;
  const stations = Array.from({ length: count }, (_, i) => road.stations[i]! - road.stations[0]!);
  return {
    stations,
    at(s: number) {
      let i = 1;
      while (i < count - 1 && stations[i]! < s) i++;
      const span = stations[i]! - stations[i - 1]! || 1;
      const t = Math.max(0, Math.min(1, (s - stations[i - 1]!) / span));
      const l = mix(road.surface[i - 1]!, road.surface[i]!, t),
        r = mix(road.surface[2 * count - i]!, road.surface[2 * count - i - 1]!, t);
      const out = unit(r, l);
      return {
        l: { x: l.x + out.x * extra[0], y: l.y + out.y * extra[0] },
        r: { x: r.x - out.x * extra[1], y: r.y - out.y * extra[1] },
      };
    },
  };
}

/** The mouth's walls, roof, floor and dark end, darkening from `mouth` to black inward. */
function buildMouth(target: Builder, sections: Section[], capEnd: boolean) {
  const shade = (depth: number) =>
    new Color(tunnel.colors.mouth).multiplyScalar(
      Math.max(0.04, (1 - Math.min(1, depth / 14)) ** 2),
    );
  for (let i = 1; i < sections.length; i++) {
    const a = sections[i - 1]!,
      b = sections[i]!;
    const ca = shade(a.depth),
      cb = shade(b.depth);
    const v = (p: Vec2, z: number) => [p.x, z, p.y];
    target.shaded(v(a.l, a.z - 0.1), v(b.l, b.z - 0.1), v(b.l, b.top), v(a.l, a.top), ca, cb);
    target.shaded(v(a.r, a.z - 0.1), v(b.r, b.z - 0.1), v(b.r, b.top), v(a.r, a.top), ca, cb);
    target.shaded(v(a.l, a.top), v(b.l, b.top), v(b.r, b.top), v(a.r, a.top), ca, cb);
    // The floor just over the road surface and its paint, so the bore's floor is dark too.
    const fa = a.z + 0.05,
      fb = b.z + 0.05;
    target.shaded(v(a.l, fa), v(b.l, fb), v(b.r, fb), v(a.r, fa), ca, cb);
  }
  const end = sections.at(-1);
  if (capEnd && end) {
    const black = shade(Infinity);
    target.quad(
      [end.l.x, end.z - 0.1, end.l.y],
      [end.r.x, end.z - 0.1, end.r.y],
      [end.r.x, end.top, end.r.y],
      [end.l.x, end.top, end.l.y],
      black,
    );
  }
}

/** The headwall over the mouth, its jambs, and its wings beyond the trench's walls. */
function buildPortal(target: Builder, p: Portal) {
  const { c, u, half, z, top, ground } = p;
  const v = { x: -u.y, y: u.x };
  const d = tunnel.headDepthM / 2;
  const back = { x: c.x + u.x * d, y: c.y + u.y * d };
  const crown = ground + tunnel.headM;
  const reach = half + tunnel.wallM + tunnel.wingOverM;
  target.box(back, u, d, reach, top, crown, tunnel.colors.head);
  // The coping along the headwall's top.
  target.box(
    back,
    u,
    d + tunnel.copingOverM,
    reach + tunnel.copingOverM,
    crown,
    crown + tunnel.copingM,
    tunnel.colors.coping,
  );
  for (const side of [-1, 1]) {
    const at = half + tunnel.wallM / 2 + 0.1;
    target.box(
      { x: back.x + v.x * side * at, y: back.y + v.y * side * at },
      u,
      d,
      tunnel.wallM / 2 + 0.1,
      z - 0.3,
      top,
      tunnel.colors.head,
    );
  }
}

/** Road tunnels: the open trenches, their walls and floor, portals and mouths. */
function roadTunnels(city: CompiledCity, heights: Heights, dark: Builder) {
  const extras = new Map<number, [number, number]>();
  for (const l of city.walk?.links ?? [])
    if (l.kind === 'sidewalk' && l.road !== undefined && l.side) {
      const e = extras.get(l.road) ?? [0, 0];
      const k = l.side === 'left' ? 0 : 1;
      e[k] = Math.max(e[k], l.widthM + 0.2);
      extras.set(l.road, e);
    }
  const strips: Vec2[][] = [];
  const caps: [Vec2, Vec2][] = [];
  const samples: { p: Vec2; z: number }[] = [];
  const portals: Portal[] = [];
  let mouths = 0;
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  for (const road of city.roads) {
    const h = heights.roads[road.idx]!;
    if (Math.min(h.fromM, h.toM, h.deckM) > -tunnel.openM || h.lengthM <= 0) continue;
    const n = Math.max(2, Math.ceil(h.lengthM / tunnel.stepM));
    const at = (i: number) => (i * h.lengthM) / n;
    const grade = Array.from({ length: n + 1 }, (_, i) => gradeAt(h, at(i)));
    const state = grade.map((g) => (g > -tunnel.openM ? 0 : g > -tunnel.portalM ? 1 : 2));
    const covered = state.filter((k) => k === 2).length;
    if (covered * (h.lengthM / n) < tunnel.minCoverM) {
      // Too short for its ramps to reach a box section's depth over a few meters: covered about
      // its deepest point (the middle of its deepest stretch).
      const low = Math.min(...grade);
      const deep = grade.flatMap((g, i) => (g === low ? [at(i)] : []));
      const middle = (deep[0]! + deep.at(-1)!) / 2;
      if (-low >= 0.6 * tunnel.portalM)
        for (let i = 0; i <= n; i++)
          if (
            state[i] &&
            grade[i]! <= -0.6 * tunnel.portalM &&
            Math.abs(at(i) - middle) <= tunnel.minCoverM / 2
          )
            state[i] = 2;
    }
    if (!state.includes(1)) continue;
    const runs: { state: number; from: number; to: number }[] = [];
    for (let i = 0; i <= n;) {
      let j = i;
      while (j < n && state[j + 1] === state[i]) j++;
      runs.push({ state: state[i]!, from: i, to: j });
      i = j + 1;
    }
    const edges = roadEdges(road, extras.get(road.idx) ?? [0, 0]);
    const section = (s: number, depth: number): Section => {
      const { l, r } = edges.at(s);
      const z = heightAt(h, s);
      return { l, r, z, top: Math.min(z + tunnel.clearanceM, ground(mix(l, r, 0.5)) - 0.2), depth };
    };
    const portal = (s: number, dir: number): Portal => {
      const here = section(s, 0),
        next = edges.at(s + dir * 0.5);
      const c = mix(here.l, here.r, 0.5);
      return {
        c,
        u: unit(c, mix(next.l, next.r, 0.5)),
        half: distance(here.l, here.r) / 2,
        z: here.z,
        top: here.top,
        ground: ground(c),
      };
    };
    /** A mouth from the portal at `s` into the covered run `run`, `dir` along the road. */
    const mouth = (s: number, dir: number, run: (typeof runs)[number], through: boolean) => {
      const end = dir > 0 ? at(run.to) : at(run.from);
      const length = through ? Math.abs(end - s) : Math.min(tunnel.mouthM, Math.abs(end - s));
      const steps = Math.max(1, Math.ceil(length / tunnel.stepM));
      const sections = Array.from({ length: steps + 1 }, (_, k) => {
        const d = (k * length) / steps;
        return section(s + dir * d, through ? Math.min(d, length - d) : d);
      });
      buildMouth(dark, sections, !through);
      mouths++;
    };
    runs.forEach((run, k) => {
      if (run.state !== 1) return;
      const before = runs[k - 1],
        after = runs[k + 1];
      const sa = before ? at(before.to) : at(run.from),
        sb = after ? at(after.from) : at(run.to);
      const stations = [sa];
      for (const s of edges.stations) if (s > sa && s < sb) stations.push(s);
      stations.push(sb);
      const fine: number[] = [];
      stations.forEach((s, i) => {
        if (i) {
          const from = stations[i - 1]!,
            parts = Math.ceil((s - from) / tunnel.stepM);
          for (let j = 1; j < parts; j++) fine.push(from + ((s - from) * j) / parts);
        }
        fine.push(s);
      });
      const sides = fine.map((s) => edges.at(s));
      strips.push([...sides.map((e) => e.l), ...sides.map((e) => e.r).reverse()]);
      caps.push([sides[0]!.l, sides[0]!.r], [sides.at(-1)!.l, sides.at(-1)!.r]);
      fine.forEach((s, i) =>
        samples.push({ p: mix(sides[i]!.l, sides[i]!.r, 0.5), z: heightAt(h, s) }),
      );
      if (after?.state === 2) {
        portals.push(portal(sb, 1));
        // A short covered run between two portals is one open mouth, built from its first.
        const through =
          runs[k + 2]?.state === 1 && at(after.to) - at(after.from) <= 2 * tunnel.mouthM;
        mouth(sb, 1, after, through);
      }
      if (before?.state === 2) {
        portals.push(portal(sa, -1));
        const through =
          runs[k - 2]?.state === 1 && at(before.to) - at(before.from) <= 2 * tunnel.mouthM;
        if (!through) mouth(sa, -1, before, false);
      }
    });
  }
  return { strips, caps, samples, portals, mouths };
}

/** Rail tunnels' mouths behind rail.ts's portals, and a headwall with wings over each portal's
 * frame, as the roads' portals have: one across the tracks side by side into one bore
 * (`railPortalGroups`), clear of the trains and the overhead line (`railEnvelope`) where the
 * ground over it allows. A portal with no room for a mouth under the ground (a tunnel mapped from
 * a bridge or from track at grade) gets neither. */
function railPortals(
  city: CompiledCity,
  rail: RailHeights,
  heights: Heights,
  solid: Builder,
  dark: Builder,
) {
  const graph = city.rail!;
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  const top = (z: number, g: number) => Math.min(z + railEnvelope.topM, g - railEnvelope.coverM);
  let mouths = 0;
  for (const { c, u, half, members, through } of railPortalGroups(graph, rail, tunnel.mouthM)) {
    const atEnd = members.every((m) => m.portal.atEnd);
    const length = Math.min(
      ...members.map((m) => (through ? m.track.lengthM : Math.min(tunnel.mouthM, m.track.lengthM))),
    );
    /** The mouth's section `d` into the bore: across every member's envelope, on the lowest rail
     * and under the highest one's clearance. */
    const section = (d: number): Section => {
      const at = members.map((m) => {
        const s = m.s0 + m.dir * d;
        const p = pointAtDistance(m.track.line, m.track.cumulative, s);
        return { m, p, z: ground(p) + railHeightAt(rail, m.track, s) };
      });
      const mid = {
        x: at.reduce((sum, q) => sum + q.p.x, 0) / at.length,
        y: at.reduce((sum, q) => sum + q.p.y, 0) / at.length,
      };
      const v = { x: -u.y, y: u.x };
      let left = Infinity,
        right = -Infinity;
      for (const { m, p } of at) {
        const across = (p.x - mid.x) * v.x + (p.y - mid.y) * v.y;
        left = Math.min(left, across - m.half);
        right = Math.max(right, across + m.half);
      }
      const z = Math.min(...at.map((q) => q.z));
      return {
        l: { x: mid.x + v.x * left, y: mid.y + v.y * left },
        r: { x: mid.x + v.x * right, y: mid.y + v.y * right },
        z,
        top: top(Math.max(...at.map((q) => q.z)), ground(mid)),
        depth: through ? Math.min(d, length - d) : d,
      };
    };
    const face = section(0);
    if (face.top - face.z < 2) continue;
    // Just proud of rail.ts's jambs and lintel, which stand 0.5 m either side of the face.
    buildPortal(solid, {
      c: { x: c.x - u.x * 0.52, y: c.y - u.y * 0.52 },
      u,
      half,
      z: face.z,
      top: face.top,
      ground: ground(c),
    });
    if (through && atEnd) continue;
    const steps = Math.max(1, Math.ceil(length / tunnel.stepM));
    buildMouth(
      dark,
      Array.from({ length: steps + 1 }, (_, k) => section((k * length) / steps)),
      !through,
    );
    mouths++;
  }
  return mouths;
}

export function buildTunnels(...args: Parameters<typeof buildTunnelsSteps>) {
  return finish(buildTunnelsSteps(...args));
}

/** `buildTunnels` a piece at a time (steps.ts, TASK-523). */
export function* buildTunnelsSteps(
  city: CompiledCity,
  heights: Heights,
  rail: RailHeights | undefined,
) {
  let done = 0;
  const start = performance.now();
  const solid = new Builder(),
    dark = new Builder();
  const roads = roadTunnels(city, heights, dark);
  yield;
  const railMouthCount = rail && city.rail ? railPortals(city, rail, heights, solid, dark) : 0;
  yield;
  const ground = (p: Vec2) => heights.terrain.groundAt(p.x, p.y);
  let rings: Vec2[][] = [];
  if (roads.strips.length) {
    const union = booleanOpD(ClipType.Union, roads.strips, [], FillRule.NonZero, 3);
    const close = tunnel.closeM;
    const closed = inflatePathsD(
      inflatePathsD(union, close, JoinType.Round, EndType.Polygon, 2, 3),
      -close,
      JoinType.Round,
      EndType.Polygon,
      2,
      3,
    );
    rings = closed.map((ring) => {
      const out: Vec2[] = [];
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!,
          b = ring[(i + 1) % ring.length]!,
          n = Math.max(1, Math.ceil(distance(a, b) / 2));
        for (let k = 0; k < n; k++) out.push(mix(a, b, k / n));
      }
      return out;
    });
  }
  yield;
  const spatial = new Flatbush(Math.max(1, roads.samples.length));
  for (const { p } of roads.samples) spatial.add(p.x, p.y, p.x, p.y);
  if (!roads.samples.length) spatial.add(0, 0, 0, 0);
  spatial.finish();
  const floorAt = (p: Vec2) => roads.samples[spatial.neighbors(p.x, p.y, 1)[0]!]!.z;
  // The walls' tops: a parapet over the ramp, lower where the trench is shallow, rising to the
  // headwall beside a portal.
  const crest = (p: Vec2) => {
    let top = Math.min(tunnel.parapetM, 0.35 + (ground(p) - floorAt(p)) * 0.5);
    for (const q of roads.portals) {
      const away = Math.max(0, distance(p, q.c) - q.half - tunnel.wallM - 0.5);
      if (away < tunnel.wingM)
        top = Math.max(
          top,
          tunnel.headM - (tunnel.headM - tunnel.parapetM) * (away / tunnel.wingM),
        );
    }
    return ground(p) + top;
  };
  const isCap = (a: Vec2, b: Vec2) => {
    const m = mix(a, b, 0.5);
    return roads.caps.some(([l, r]) => segmentDistance(m, l, r) < 0.3);
  };
  let wallM = 0;
  const sign = rings.length
    ? Math.sign(
        signedArea(
          rings.reduce((a, b) => (Math.abs(signedArea(b)) > Math.abs(signedArea(a)) ? b : a)),
        ),
      )
    : 1;
  const { wall, coping, floor } = tunnel.colors;
  for (const ring of rings) {
    if (++done % 16 === 0) yield;
    const n = ring.length;
    const normals = ring.map((a, i) => {
      const b = ring[(i + 1) % n]!,
        d = distance(a, b) || 1;
      return { x: (sign * (b.y - a.y)) / d, y: (-sign * (b.x - a.x)) / d };
    });
    const cap = ring.map((a, i) => isCap(a, ring[(i + 1) % n]!));
    // Each vertex's outward normal, the mean of its edges'.
    const outward = ring.map((_, i) => {
      const a = normals[(i + n - 1) % n]!,
        b = normals[i]!;
      const x = a.x + b.x,
        y = a.y + b.y,
        d = Math.hypot(x, y) || 1;
      return { x: x / d, y: y / d };
    });
    const tops = ring.map(crest);
    const floors = ring.map((p) => floorAt(p) - 0.3);
    const off = (i: number, by: number) => ({
      x: ring[i]!.x + outward[i]!.x * by,
      y: ring[i]!.y + outward[i]!.y * by,
    });
    const v = (p: Vec2, z: number) => [p.x, z, p.y];
    for (let i = 0; i < n; i++) {
      if (cap[i]) continue;
      const j = (i + 1) % n;
      const a = ring[i]!,
        b = ring[j]!;
      const ta = tops[i]!,
        tb = tops[j]!,
        k = tunnel.copingM;
      const ao = off(i, tunnel.wallM),
        bo = off(j, tunnel.wallM);
      solid.quad(v(a, floors[i]!), v(b, floors[j]!), v(b, tb - k), v(a, ta - k), wall);
      solid.quad(
        v(ao, ground(ao) - 0.2),
        v(bo, ground(bo) - 0.2),
        v(bo, tb - k),
        v(ao, ta - k),
        wall,
      );
      const ai = off(i, -tunnel.copingOverM),
        bi = off(j, -tunnel.copingOverM),
        ae = off(i, tunnel.wallM + tunnel.copingOverM),
        be = off(j, tunnel.wallM + tunnel.copingOverM);
      solid.quad(v(ai, ta), v(bi, tb), v(be, tb), v(ae, ta), coping);
      solid.quad(v(ai, ta - k), v(bi, tb - k), v(bi, tb), v(ai, ta), coping);
      solid.quad(v(ae, ta - k), v(be, tb - k), v(be, tb), v(ae, ta), coping);
      solid.quad(v(ai, ta - k), v(bi, tb - k), v(be, tb - k), v(ae, ta - k), coping);
      wallM += distance(a, b);
      // A wall's end beside a cap: closed from the floor to its coping.
      for (const [end, p, t, f, o] of [
        [cap[(i + n - 1) % n], a, ta, floors[i]!, ao],
        [cap[j], b, tb, floors[j]!, bo],
      ] as const)
        if (end) solid.quad(v(p, f), v(o, f), v(o, t), v(p, t), wall);
    }
  }
  for (const triangle of cells(rings)) {
    if (++done % 16 === 0) yield;
    const [a, b, c] = triangle.map((p) => [p.x, floorAt(p) - 0.06, p.y]);
    solid.triangle(a!, b!, c!, floor);
  }
  for (const portal of roads.portals) buildPortal(solid, portal);
  const group = new Group();
  group.name = 'tunnels';
  const structures = new Mesh(
    solid.geometry(),
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  structures.name = 'tunnel-structures';
  structures.castShadow = structures.receiveShadow = true;
  // Lit like the rest, so it darkens at night; by day its own colors keep it dark.
  const mouths = new Mesh(
    dark.geometry(),
    new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
  );
  mouths.name = 'tunnel-mouths';
  group.add(structures, mouths);
  const triangles = fill(rings);
  const footprint = triangles.length ? trenchFootprint(triangles) : undefined;
  if (footprint) group.add(footprint);
  const index = new Flatbush(Math.max(1, triangles.length));
  for (const t of triangles)
    index.add(
      Math.min(...t.map((p) => p.x)),
      Math.min(...t.map((p) => p.y)),
      Math.max(...t.map((p) => p.x)),
      Math.max(...t.map((p) => p.y)),
    );
  if (!triangles.length) index.add(0, 0, 0, 0);
  index.finish();
  return {
    group,
    mouths,
    /** The trench's outline, which ground-level geometry is cut by. */
    rings,
    opensGround: !!footprint,
    /** Whether `p` lies over the open trench, where nothing stands on the ground (trees). */
    open: (p: Vec2) =>
      index
        .search(p.x, p.y, p.x, p.y)
        .some((i) => i < triangles.length && inside(p, triangles[i]!)),
    setBelowGround(enabled: boolean) {
      mouths.visible = !enabled;
    },
    counts: {
      roadPortals: roads.portals.length,
      roadMouths: roads.mouths,
      railMouths: railMouthCount,
      trenches: rings.length,
      wallM: Math.round(wallM),
      buildMs: Math.round(performance.now() - start),
    },
  };
}

/** What of a triangle lies outside the trench `rings`, as triangles wound as it is: ground-level
 * paving (walks at grade) is cut by the open trench. */
export function outsideTrench(rings: Vec2[][]) {
  if (!rings.length) return (t: Vec2[]) => [t];
  const index = new Flatbush(rings.length);
  for (const ring of rings)
    index.add(
      Math.min(...ring.map((p) => p.x)),
      Math.min(...ring.map((p) => p.y)),
      Math.max(...ring.map((p) => p.x)),
      Math.max(...ring.map((p) => p.y)),
    );
  index.finish();
  return (t: Vec2[]) => {
    const xs = t.map((p) => p.x),
      ys = t.map((p) => p.y);
    const near = index.search(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    if (!near.length) return [t];
    // Only the rings whose box meets the triangle's: clipping each walk triangle by every trench
    // doubled Heathrow's 3D build (TASK-532).
    const clip = near.map((i) => rings[i]!);
    const rest = booleanOpD(ClipType.Difference, [t], clip, FillRule.NonZero, 3);
    const sign = Math.sign(signedArea(t));
    return fill(rest).map((piece) =>
      Math.sign(signedArea(piece)) === sign ? piece : piece.reverse(),
    );
  };
}
