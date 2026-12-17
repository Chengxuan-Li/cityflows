import { PARKING_PRESETS } from './parking-presets';
import type { Random } from '../../geo/random';
import { centred, type Draft } from './footprints';
import {
  add,
  cross,
  dist,
  dot,
  left,
  len,
  lerp,
  meet,
  orientedBox,
  polylineLength,
  signedArea,
  sub,
  unit,
  type Point,
} from './geometry';
import { namer } from './network';
import { rectIn, Site } from './site';
import { project, StreetDrafts, type DraftStreet } from './street-drafts';
import type { Context, Morphology, Params, Plot, StreetRole, Zoning } from './types';

/**
 * TASK-559: a Japanese residential neighbourhood (a Tokyo ward or a suburb of the 1960s-90s).
 *
 * A grid of larger roads (an arterial along the south side and one through the middle running
 * north, collectors on the other sides, a two-lane street across) cuts the area into superblocks. Inside each, a fine mesh of
 * lanes without sidewalks (`lane`, a living street: Japanese 4 m roads): long lanes from side to
 * side about two plot depths apart, wobbling and slanting a little, and short cross lanes between
 * neighbouring ones at staggered places (T-junctions), with an occasional dead end. Every lane-block
 * is cut into perimeter plots of about 80-150 m2 (`parcels.ts`). On them:
 *
 * - detached houses of two or three storeys, half a metre or more from the side lines (Civil Code
 *   art. 234), a metre or so behind the front, many with a one-car pad beside or in front;
 * - small apartment blocks (apaato, mansions) on the wider plots;
 * - corner shops; mid-rise mansions and shops along the arterials and collectors;
 * - now and then a vacant plot (half of them coin parking lots, TASK-560's presets);
 * - a small shrine on a block of its own, and a pocket park or two.
 *
 * Roofs are gabled or hipped in dark tile or metal, some sloped one way or flat; walls are siding
 * and render in white, beige, grey and a few dark colours.
 */

const FRONTING: StreetRole[] = ['arterial', 'collector', 'street', 'lane', 'local', 'alley'];
const ROADSIDE: StreetRole[] = ['arterial', 'collector'];
/** The side gap of the Civil Code (art. 234): 50 cm from the boundary. */
const SIDE_M = 0.5;
/** A one-car pad: 2.5 × 5 m, and its kerb. */
const PAD_W_M = 2.7;
const PAD_D_M = 5.5;
const MIN_HOUSE_W_M = 4.5;

const fmt = (m: number) => `${Math.round(m * 10) / 10} m`;

export const japanese: Morphology = {
  id: 'japanese',
  name: 'Japanese neighbourhood',
  // Left-hand traffic, as in Japan; the importer's left-hand origin is the United Kingdom's.
  country: 'gb',
  sizeM: 500,
  reference: {
    blockM:
      'Arterial superblocks 200-500 with a fine interior of 4-6 m lanes; lane-blocks 25-40 × 60-120',
    streetsM:
      '4 m minimum; a plot sets back 2 m from the centre of an older narrow road; 2 m of road frontage at least',
    plotM: '80-150 m2, frontage 6-11, depth 11-14',
    setbackM: 'About 0.5 from the side line (Civil Code art. 234); 0.5-1.5 at the front',
    coverage:
      '50-60 % in low-rise zones (80 % on the main roads); FAR 100-200 %; height cap 10 or 12 m',
    storeys: '2-3; apartments 2-4; mid-rise mansions 5-9 on the main roads',
    roofs: 'Hip or gable in dark-grey kawara tile or metal; ceramic siding in white, beige, grey',
    parking: 'A one-car pad on the plot; coin lots on vacant plots; no overnight street parking',
    greenery: 'Few street trees; pot plants and small gardens; pocket parks and shrine groves',
  },
  params: [
    { key: 'laneSpacing', label: 'Lane spacing', min: 40, max: 140, step: 1, unit: ' m' },
    { key: 'crossSpacing', label: 'Cross lane spacing', min: 50, max: 240, step: 5, unit: ' m' },
    { key: 'alleyShare', label: 'Alleys between lanes', min: 0, max: 1, step: 0.05 },
    { key: 'irregularity', label: 'Irregularity', min: 0, max: 1, step: 0.05 },
    { key: 'deadEnds', label: 'Dead ends', min: 0, max: 0.5, step: 0.05 },
    { key: 'frontageMin', label: 'Plot frontage from', min: 5, max: 12, step: 0.5, unit: ' m' },
    { key: 'frontageMax', label: 'Plot frontage to', min: 6, max: 20, step: 0.5, unit: ' m' },
    { key: 'plotDepth', label: 'Plot depth', min: 8, max: 24, step: 0.5, unit: ' m' },
    { key: 'setback', label: 'Front setback', min: 0.5, max: 3, step: 0.1, unit: ' m' },
    { key: 'coverage', label: 'Coverage', min: 0.3, max: 0.8, step: 0.05 },
    { key: 'carPads', label: 'Car pads', min: 0, max: 1, step: 0.05 },
    { key: 'apartmentShare', label: 'Apartments (wide plots)', min: 0, max: 1, step: 0.05 },
    { key: 'cornerShops', label: 'Corner shops', min: 0, max: 1, step: 0.05 },
    { key: 'vacantShare', label: 'Vacant plots', min: 0, max: 0.2, step: 0.01 },
    { key: 'parkShare', label: 'Pocket parks', min: 0, max: 0.1, step: 0.005 },
    { key: 'shrine', label: 'Shrine', min: 0, max: 1, step: 1, toggle: true },
    { key: 'minLevels', label: 'Storeys from', min: 1, max: 4, step: 1 },
    { key: 'maxLevels', label: 'Storeys to', min: 1, max: 4, step: 1 },
    { key: 'treeSpacing', label: 'Street tree spacing', min: 6, max: 40, step: 1, unit: ' m' },
  ],
  defaults: {
    laneSpacing: 80,
    crossSpacing: 110,
    alleyShare: 0.9,
    irregularity: 0.6,
    deadEnds: 0.35,
    frontageMin: 6,
    frontageMax: 10.5,
    plotDepth: 16,
    setback: 0.8,
    coverage: 0.7,
    carPads: 0.35,
    apartmentShare: 0.3,
    cornerShops: 0.15,
    vacantShare: 0.03,
    parkShare: 0.02,
    shrine: 1,
    minLevels: 2,
    maxLevels: 3,
    treeSpacing: 32,
  },
  styles: {
    house: {
      tags: {
        building: { house: 6, detached: 2 },
        'roof:shape': { gabled: 5, hipped: 3, skillion: 2, flat: 1 },
        'roof:material': { roof_tiles: 4, metal: 4, '-': 1 },
        'roof:colour': { '#3f4348': 4, '#2d3a4a': 2, '#5a3a2e': 1, '#6b6f72': 2, '#4a5a48': 1 },
        'building:material': { plaster: 5, wood: 1, metal: 2 },
        'building:colour': {
          '#f2efe8': 4,
          '#e2d6c0': 3,
          '#b9b6ae': 2,
          '#d9c9a8': 2,
          '#8a7a68': 1,
          '#3d4450': 1,
        },
      },
      levels: [2, 3],
      built: [1965, 2020],
    },
    apartments: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 5, gabled: 2, hipped: 1 },
        'roof:material': { '-': 3, metal: 2 },
        'roof:colour': { '-': 3, '#3f4348': 1, '#6b6f72': 1 },
        'building:material': { concrete: 3, plaster: 3, metal: 2 },
        'building:colour': { '#eeeae2': 3, '#d8cdb8': 2, '#b0aaa0': 2, '#9a8470': 1 },
      },
      levels: [2, 5],
      built: [1975, 2020],
    },
    slab: {
      tags: {
        building: { apartments: 1 },
        'roof:shape': { flat: 1 },
        'roof:material': { '-': 1 },
        'roof:colour': { '-': 1 },
        'building:material': { concrete: 4, plaster: 2 },
        'building:colour': { '#d8cfc0': 3, '#c2b8a8': 2, '#e9e4da': 2, '#9b8f80': 1 },
      },
      levels: [3, 8],
      built: [1975, 2015],
    },
    shop: {
      tags: {
        building: { retail: 3, commercial: 1, yes: 2 },
        'roof:shape': { flat: 4, gabled: 1 },
        'roof:material': { '-': 3, metal: 1 },
        'roof:colour': { '-': 3, '#3f4348': 1 },
        'building:material': { plaster: 3, concrete: 2, metal: 1 },
        'building:colour': { '#ece8e0': 3, '#cfc4ae': 2, '#a8a29a': 1 },
      },
      levels: [2, 3],
      built: [1965, 2015],
    },
    shrine: {
      tags: {
        building: { shrine: 1 },
        'roof:shape': { gabled: 3, hipped: 2 },
        'roof:material': { copper: 2, roof_tiles: 1, wood: 1 },
        'roof:colour': { '#5d8a76': 2, '#3f4348': 1, '#6a5a48': 1 },
        'building:material': { wood: 1 },
        'building:colour': { '#8a6a4a': 2, '#b0452e': 1 },
      },
      levels: [1, 1],
      built: [1700, 1960],
    },
  },
  build: {
    streets(ctx) {
      return laneMesh(ctx);
    },
    zone(ctx, blocks) {
      const p = ctx.params;
      const random = ctx.random('zone');
      const lo = Math.min(p.frontageMin!, p.frontageMax!),
        hi = Math.max(p.frontageMin!, p.frontageMax!);
      const area = (id: number) => signedArea(blocks[id]!.lot!);
      const usable = blocks.filter((b) => b.lot && signedArea(b.lot) >= 450).map((b) => b.id);
      const pick = (pool: number[]) =>
        pool.length ? pool.splice(Math.floor(random.next() * pool.length), 1)[0]! : null;
      // A shrine on a quiet block of its own, off the main roads.
      const quiet = usable.filter(
        (id) =>
          area(id) >= 700 &&
          area(id) <= 3500 &&
          !blocks[id]!.edgeRoles.some((r) => ROADSIDE.includes(r)),
      );
      const shrine = p.shrine === 1 ? pick(quiet) : null;
      const parks = new Set<number>();
      const small = usable.filter((id) => id !== shrine && area(id) >= 500 && area(id) <= 4000);
      for (let k = Math.round(p.parkShare! * usable.length); k > 0; k--) {
        const id = pick(small);
        if (id !== null) parks.add(id);
      }
      return blocks.map((b): Zoning => {
        if (!b.lot) return { use: 'none', subdivision: { kind: 'none' } };
        if (signedArea(b.lot) < 450 || parks.has(b.id))
          return { use: 'park', subdivision: { kind: 'none' } };
        if (b.id === shrine) return { use: 'church', subdivision: { kind: 'whole' } };
        // A block too wide for two plot depths takes deeper plots: two houses deep, the back one
        // a flag lot (`flagLot`).
        const half = orientedBox(b.lot).width / 2;
        const deep = half > 1.6 * p.plotDepth!;
        const depth = deep ? Math.min(half - 1, 2 * p.plotDepth!) : p.plotDepth!;
        return {
          use: 'perimeter',
          subdivision: {
            kind: 'perimeter',
            depth,
            // A lot split into a front house and a flag lot is wider: the pole takes 2.5 m.
            frontage: deep ? [lo + 3, hi + 3] : [lo, hi],
            fronting: FRONTING,
          },
        };
      });
    },
    footprints(ctx, plot) {
      const random = ctx.random(`footprint:${plot.id}`);
      if (plot.use === 'church') {
        const hall = centred(plot, 11, 8, 5, 'shrine');
        if (hall) hall.rules.unshift('Neighbourhood shrine in its grove, the hall at the middle');
        return hall ? [hall] : [];
      }
      if (plot.use !== 'perimeter') return [];
      return plotBuildings(ctx.params, plot, random);
    },
    ...PARKING_PRESETS.japanese,
    greenery: ['park', 'street-trees'],
  },
};

/** A quadrilateral superblock: corners P0..P3 counter-clockwise, and the street of each side
 * (P0P1, P1P2, P2P3, P3P0). */
interface Quad {
  corners: [Point, Point, Point, Point];
  sides: [DraftStreet, DraftStreet, DraftStreet, DraftStreet];
}

/** The larger roads and every superblock's lanes. */
function laneMesh(ctx: Context) {
  const p = ctx.params;
  const random = ctx.random('streets');
  const name = namer(ctx.random('names'));
  const h = ctx.sizeM / 2;
  const drafts = new StreetDrafts();
  const sw = { x: -h, y: -h },
    se = { x: h, y: -h },
    ne = { x: h, y: h },
    nw = { x: -h, y: h };
  const south = drafts.add('arterial', [sw, se], name(' Dori'));
  const east = drafts.add('collector', [se, ne], name(' Dori'));
  const north = drafts.add('collector', [ne, nw], name(' Dori'));
  const west = drafts.add('collector', [nw, sw], name(' Dori'));
  let quads: Quad[] = [{ corners: [sw, se, ne, nw], sides: [south, east, north, west] }];
  // A street each way across, a little off square, meeting at X: superblocks of 200-400 m, each
  // with lanes its own way (old field strips, one patch this way and the next that).
  if (ctx.sizeM >= 300) {
    const xa = random.uniform(-0.2, 0.2) * h,
      xb = xa + random.uniform(-0.25, 0.25) * h;
    const ya = random.uniform(-0.2, 0.2) * h,
      yb = ya + random.uniform(-0.25, 0.25) * h;
    const s0 = { x: xa, y: -h },
      n0 = { x: xb, y: h },
      w0 = { x: -h, y: ya },
      e0 = { x: h, y: yb };
    const X = meet(s0, unit(sub(n0, s0)), w0, unit(sub(e0, w0)))!;
    // Each half its own street, so that a superblock's side is one straight line. The one
    // running north is a main road through the neighbourhood (Suginami's Nakasugi-dori).
    const nsS = drafts.add('arterial', [s0, X], name(' Dori'));
    const nsN = drafts.add('arterial', [X, n0], nsS.name);
    const ewW = drafts.add('street', [w0, X], name(' Street'));
    const ewE = drafts.add('street', [X, e0], ewW.name);
    drafts.join(south, s0);
    drafts.join(north, n0);
    drafts.join(west, w0);
    drafts.join(east, e0);
    quads = [
      { corners: [sw, s0, X, w0], sides: [south, nsS, ewW, west] },
      { corners: [s0, se, e0, X], sides: [south, east, ewE, nsS] },
      { corners: [X, e0, ne, n0], sides: [ewE, east, north, nsN] },
      { corners: [w0, X, n0, nw], sides: [ewW, nsN, north, west] },
    ];
  }
  for (const [k, quad] of quads.entries()) lanes(quad, p, ctx.random(`lanes:${k}`), drafts);
  return drafts.network();
}

/** A line across a superblock: a side, a lane or an alley, its points and their parameters. */
interface Line {
  draft: DraftStreet | null;
  s: number[];
  pts: Point[];
}

/** Where segment a→b crosses a polyline: the point and its arc length along the polyline. */
function crossing(a: Point, b: Point, line: Point[]): { p: Point; at: number } | null {
  let start = 0;
  for (let k = 1; k < line.length; k++) {
    const q0 = line[k - 1]!,
      q1 = line[k]!;
    const d = sub(b, a),
      e = sub(q1, q0);
    const c = cross(d, e);
    if (Math.abs(c) > 1e-9) {
      const t = cross(sub(q0, a), e) / c,
        u = cross(sub(q0, a), d) / c;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) return { p: add(a, d, t), at: start + u * len(e) };
    }
    start += len(e);
  }
  return null;
}

/**
 * One superblock's streets. Lanes (the block streets, Japanese 4 m roads) run from one side to the
 * opposite along its longer way (a squarish one's either way), `laneSpacing` apart, wobbling and
 * slanting a little; cross lanes
 * join neighbouring ones every `crossSpacing` or so at staggered places (T-junctions; one within
 * 15 m of another junction meets it there instead). Down the middle between two lanes runs an
 * alley (a service road, roji) where `alleyShare` says, crossed by the cross lanes; a cross lane
 * may stop short of the alley (a dead end). An alley runs through from lane to lane: one ending
 * short leaves a face whose lot line `lotLine` cannot draw where a lane meets the alley.
 */
function lanes(quad: Quad, p: Params, random: Random, drafts: StreetDrafts) {
  let [c0, c1, c2, c3] = quad.corners;
  let [b, r, t, l] = quad.sides;
  const along = (dist(c0, c1) + dist(c3, c2)) / 2,
    across = (dist(c0, c3) + dist(c1, c2)) / 2;
  // Lanes along the longer way; a squarish superblock's either way.
  const ratio = across / along;
  if (ratio > 1.25 || (ratio > 0.8 && random.next() < 0.5)) {
    [c0, c1, c2, c3] = [c1, c2, c3, c0];
    [b, r, t, l] = [r, t, l, b];
  }
  const L = Math.max(dist(c0, c1), dist(c3, c2));
  const W = (dist(c0, c3) + dist(c1, c2)) / 2;
  const irr = p.irregularity!;
  const bilinear = (s: number, u: number) => lerp(lerp(c0, c1, s), lerp(c3, c2, s), u);
  const m = Math.max(1, Math.round(W / p.laneSpacing!));
  const seg = Math.max(1, Math.round(L / 40));
  /** A line at `tL` on the left side and `tR` on the right, wobbling `wobble` metres between. */
  const lineAt = (tL: number, tR: number, wobble: number): Line => {
    const s: number[] = [0];
    for (let j = 1; j < seg; j++) s.push((j + random.uniform(-0.25, 0.25) * irr) / seg);
    s.push(1);
    const pts = s.map((sj, j) => {
      const wob = j === 0 || j === seg ? 0 : (random.uniform(-wobble, wobble) * irr) / W;
      return bilinear(sj, tL + (tR - tL) * sj + wob);
    });
    return { draft: null, s, pts };
  };
  const ts: [number, number][] = [[0, 0]];
  const jitter = 0.3 * irr;
  for (let k = 1; k < m; k++)
    ts.push([(k + random.uniform(-jitter, jitter)) / m, (k + random.uniform(-jitter, jitter)) / m]);
  ts.push([1, 1]);
  const laneLines: Line[] = ts.map(([tL, tR], k) => {
    if (k === 0) return { draft: b, s: [0, 1], pts: [c0, c1] };
    if (k === ts.length - 1) return { draft: t, s: [0, 1], pts: [c3, c2] };
    const line = lineAt(tL, tR, 6);
    line.draft = drafts.add('lane', line.pts, '');
    drafts.join(l, line.pts[0]!);
    drafts.join(r, line.pts.at(-1)!);
    return line;
  });
  const pointAt = (line: Line, s: number) => {
    let j = 0;
    while (j + 2 < line.s.length && line.s[j + 1]! <= s) j++;
    const f = (s - line.s[j]!) / (line.s[j + 1]! - line.s[j]!);
    return lerp(line.pts[j]!, line.pts[j + 1]!, Math.min(1, Math.max(0, f)));
  };
  const taken = laneLines.map(() => [] as number[]);
  const snap = (k: number, s: number) => {
    for (const q of taken[k]!) if (Math.abs(q - s) * L < 15) return q;
    return s;
  };
  // Cross lanes keep two plot depths and the side road's clearance from the superblock's ends.
  const margin = (2 * p.plotDepth! + 18) / L;
  for (let k = 0; k + 1 < laneLines.length; k++) {
    const lower = laneLines[k]!,
      upper = laneLines[k + 1]!;
    // The alley down the middle of this strip, if any, and where cross lanes meet it.
    const alley =
      random.next() < p.alleyShare!
        ? lineAt((ts[k]![0] + ts[k + 1]![0]) / 2, (ts[k]![1] + ts[k + 1]![1]) / 2, 2)
        : null;
    const meets: { p: Point; at: number }[] = [];
    for (
      let s = margin + random.uniform(0, 0.8) * (p.crossSpacing! / L);
      s < 1 - margin;
      s += (p.crossSpacing! / L) * random.uniform(0.75, 1.25)
    ) {
      const sa = snap(k, s);
      const sb = snap(
        k + 1,
        Math.min(1 - margin, Math.max(margin, sa + (random.uniform(-15, 15) * irr) / L)),
      );
      const a = pointAt(lower, sa),
        z = pointAt(upper, sb);
      if (dist(a, z) < 16) continue;
      const x = alley ? crossing(a, z, alley.pts) : null;
      if (alley && !x) continue;
      drafts.join(lower.draft!, a);
      taken[k]!.push(sa);
      if (x) meets.push(x);
      if (random.next() < p.deadEnds!) {
        // A dead end: the lane stops a plot short of the alley, or half way where there is none.
        // (Ending at the alley, a 4 m lane on a 3.5 m alley, leaves the face across the alley no
        // lot line: `clearLot` raises its clearance there and the step comes too near.)
        const stop = x ? Math.max(0.5, 1 - 8 / dist(a, x.p)) : 0.5;
        if (x) meets.pop();
        drafts.add('lane', [a, lerp(a, x ? x.p : z, stop)], '');
        continue;
      }
      drafts.add('lane', x ? [a, x.p, z] : [a, z], '');
      drafts.join(upper.draft!, z);
      taken[k + 1]!.push(sb);
    }
    if (!alley) continue;
    // The alley in lengths between the cross lanes.
    const total = polylineLength(alley.pts);
    const stops = [
      { p: alley.pts[0]!, at: 0 },
      ...meets.sort((x, y) => x.at - y.at),
      { p: alley.pts.at(-1)!, at: total },
    ];
    for (let j = 0; j + 1 < stops.length; j++) {
      const from = stops[j]!,
        to = stops[j + 1]!;
      if (to.at - from.at < 20) continue;
      const inner = alley.pts.filter((_, i) => {
        const at = project(alley.pts, alley.pts[i]!).a;
        return at > from.at + 1 && at < to.at - 1;
      });
      const piece = [from.p, ...inner, to.p];
      drafts.add('alley', piece, '');
      if (j === 0) drafts.join(l, from.p);
      if (j + 2 === stops.length) drafts.join(r, to.p);
    }
  }
}

/** The plot's frames, best first: `u` along one of its front sides (the longest first), `n` into
 * it, the front line at that side's deeper end (a corner plot's other front, or a bend's, is then a
 * side) and the plot's back; then, for an odd plot (a wedge, the cap of a dead end), along its
 * other sides and its front's chord. */
function framesOf(plot: Plot) {
  const front = plot.front ?? plot.ring;
  const sides = (line: Point[], closed: boolean) =>
    line
      .slice(closed ? 0 : 1)
      .map((q, i) =>
        closed
          ? { a: q, b: line[(i + 1) % line.length]!, l: dist(q, line[(i + 1) % line.length]!) }
          : { a: line[i]!, b: q, l: dist(line[i]!, q) },
      )
      .filter((e) => e.l > 3)
      .sort((x, y) => y.l - x.l);
  const chord = { a: front[0]!, b: front.at(-1)!, l: dist(front[0]!, front.at(-1)!) };
  const ccw = signedArea(plot.ring) > 0;
  const fronts = sides(front, false).slice(0, 3);
  const main = fronts[0] ? unit(sub(fronts[0].b, fronts[0].a)) : null;
  // The plot's other sides only where square to its front or along it: no house turned askew.
  const square = (e: { a: Point; b: Point }) => {
    if (!main) return true;
    const c = Math.abs(dot(unit(sub(e.b, e.a)), main));
    return c > 0.94 || c < 0.34;
  };
  const candidates = [
    ...fronts,
    ...(chord.l > 3 ? [chord] : []),
    ...sides(ccw ? plot.ring : [...plot.ring].reverse(), true)
      .filter(square)
      .slice(0, 4),
  ];
  return candidates.map(({ a, b }) => {
    const u = unit(sub(b, a));
    const n = left(u);
    return {
      u,
      n,
      frontN: Math.max(dot(a, n), dot(b, n)),
      backN: Math.max(...plot.ring.map((q) => dot(q, n))),
    };
  });
}

type Use = 'house' | 'apartments' | 'slab' | 'shop' | 'vacant';

/** What a plot carries: by its street, its corner and its width. */
function plotUse(p: Params, plot: Plot, random: Random): Use {
  const roadside = ROADSIDE.includes(plot.frontRole ?? 'lane');
  const street = plot.frontRole === 'street';
  const r = random.next();
  if (roadside) return plot.frontage >= 9 && r < 0.6 ? 'slab' : 'shop';
  if (r < p.vacantShare!) return 'vacant';
  const corner = plot.kind === 'corner';
  const shop = p.cornerShops! * (street ? 2 : 1);
  if (corner && random.next() < shop) return 'shop';
  const flats = p.apartmentShare! * (street ? 2 : 1);
  if (plot.frontage >= 10.5 && random.next() < flats) return 'apartments';
  return 'house';
}

/** Where the line at depth `t` (along `n`) crosses the ring: the least and greatest `u`. */
function sectionAt(ring: Point[], u: Point, n: Point, t: number): [number, number] | null {
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    const na = dot(a, n) - t,
      nb = dot(b, n) - t;
    if (na * nb > 0 || na === nb) continue;
    const x = dot(a, u) + ((dot(b, u) - dot(a, u)) * na) / (na - nb);
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return lo < hi ? [lo, hi] : null;
}

/** The building of one plot, if any: a rectangle square to the front, the band between its front
 * and back clear of the side lines by the Civil Code's half metre at both its ends. */
function plotBuildings(p: Params, plot: Plot, random: Random): Draft[] {
  const use = plotUse(p, plot, random);
  if (use === 'vacant') return [];
  const site = new Site<'b'>(plot.ring, () => 0);
  const draw = { pad: random.next(), padLeft: random.next() < 0.5, place: random.next() };
  const wantW = use === 'house' ? random.uniform(7.5, 11) : Infinity;
  const wantD = use === 'house' ? random.uniform(8.5, 12.5) : use === 'shop' ? 12 : 16;
  const frames = framesOf(plot);
  // A plot two houses deep: a house at the front and a flag lot behind it.
  if (use === 'house' && frames.length) {
    const pair = flagLot(p, plot, frames[0]!, site, draw.padLeft, wantW);
    if (pair) return pair;
  }
  for (const frame of frames) {
    const out = inFrame(p, plot, use, frame, site, draw, wantW, wantD);
    if (out) return [out];
  }
  return [];
}

/** The band from depth `t0` to `t1` that is the plot's own at both ends, less the side gaps. */
function bandOf(plot: Plot, u: Point, n: Point, t0: number, t1: number) {
  const a = sectionAt(plot.ring, u, n, t0 - SIDE_M),
    b = sectionAt(plot.ring, u, n, t1 + SIDE_M);
  if (!a || !b) return null;
  return [Math.max(a[0], b[0]) + SIDE_M, Math.min(a[1], b[1]) - SIDE_M] as const;
}

/**
 * A plot deep enough for two houses (a block too deep for its plots to reach the middle) is two
 * lots: a house at the front, narrowed to leave a 2.5 m pole along one side, and a flag lot
 * (hatazao-chi) behind it reached by the pole: the Building Standards Act asks 2 m of road frontage
 * of every building plot (art. 43).
 */
function flagLot(
  p: Params,
  plot: Plot,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
  poleLeft: boolean,
  wantW: number,
): Draft[] | null {
  const front = p.setback!;
  const depth = backN - frontN;
  const d1 = Math.min(10, (depth - front - SIDE_M - 1.5) / 2);
  if (d1 < 7) return null;
  const t0 = frontN + front,
    t1 = t0 + d1 + 1.5,
    d2 = Math.min(11, backN - SIDE_M - t1);
  const band1 = bandOf(plot, u, n, t0, t0 + d1),
    band2 = bandOf(plot, u, n, t1, t1 + d2);
  if (!band1 || !band2) return null;
  const pole = 2.5;
  const w1 = Math.min(wantW, band1[1] - band1[0] - pole);
  const w2 = Math.min(wantW + 1, band2[1] - band2[0]);
  if (w1 < MIN_HOUSE_W_M + 0.5 || w2 < MIN_HOUSE_W_M + 0.5 || d2 < 6) return null;
  const a1 = poleLeft ? band1[1] - w1 : band1[0];
  const a2 = poleLeft ? band2[1] - w2 : band2[0];
  const house = rectIn(u, n, a1, a1 + w1, t0, t0 + d1);
  const back = rectIn(u, n, a2, a2 + w2, t1, t1 + d2);
  if (!site.fits(house, SIDE_M - 0.01) || !site.fits(back, SIDE_M - 0.01)) return null;
  const gaps = `Side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`;
  return [
    {
      plot: plot.id,
      ring: house,
      role: 'house',
      attached: false,
      rules: [
        'Detached house at the front of a plot two houses deep',
        `${fmt(w1)} × ${fmt(d1)}, ${fmt(front)} behind the front`,
        `A ${fmt(pole)} pole beside it to the flag lot behind`,
        gaps,
      ],
    },
    {
      plot: plot.id,
      ring: back,
      role: 'house',
      attached: false,
      rules: [
        'Detached house on a flag lot (hatazao-chi), reached by the pole',
        `${fmt(w2)} × ${fmt(d2)}, 1.5 m of garden from the front house`,
        gaps,
      ],
    },
  ];
}

/** The plot's building in one frame, or null where none fits. */
function inFrame(
  p: Params,
  plot: Plot,
  use: Exclude<Use, 'vacant'>,
  { u, n, frontN, backN }: ReturnType<typeof framesOf>[number],
  site: Site<'b'>,
  draw: { pad: number; padLeft: boolean; place: number },
  wantW: number,
  wantD: number,
): Draft | null {
  const area = signedArea(plot.ring);
  const roadside = use === 'slab' || (use === 'shop' && ROADSIDE.includes(plot.frontRole!));
  const front = roadside ? 0.5 : use === 'apartments' ? 1.5 : p.setback!;
  const rear = SIDE_M;
  const coverage = roadside ? 0.8 : use === 'shop' ? 0.7 : p.coverage!;
  const span = (t0: number, t1: number) => {
    const a = sectionAt(plot.ring, u, n, t0 - SIDE_M),
      b = sectionAt(plot.ring, u, n, t1 + SIDE_M);
    if (!a || !b) return null;
    return [Math.max(a[0], b[0]) + SIDE_M, Math.min(a[1], b[1]) - SIDE_M] as const;
  };
  // A car pad beside the house where the plot is wide enough, else in front where it is deep.
  const wide = span(frontN + front, frontN + front + 7);
  let pad: 'side' | 'front' | null = null;
  if (use === 'house' && draw.pad < p.carPads!) {
    if (wide && wide[1] - wide[0] - PAD_W_M >= MIN_HOUSE_W_M + 1) pad = 'side';
    else if (backN - frontN - PAD_D_M - rear >= 7) pad = 'front';
  }
  const { padLeft, place } = draw;
  const setback = pad === 'front' ? PAD_D_M : front;
  const t0 = frontN + setback;
  for (let d = Math.min(wantD, backN - rear - t0); d >= MIN_HOUSE_W_M; d -= 0.5) {
    const band = span(t0, t0 + d);
    if (!band) continue;
    const room = band[1] - band[0] - (pad === 'side' ? PAD_W_M : 0);
    let w = Math.min(room, wantW, (coverage * area) / d);
    if (w < MIN_HOUSE_W_M) continue;
    // Shops and flats fill the width; a house stands anywhere across it, or to one side of its pad.
    if (use !== 'house') w = Math.min(room, (coverage * area) / d);
    const a0 =
      pad === 'side'
        ? padLeft
          ? band[1] - w
          : band[0]
        : band[0] + (use === 'house' ? place : 0.5) * (room - w);
    const ring = rectIn(u, n, a0, a0 + w, t0, t0 + d);
    if (!site.fits(ring, SIDE_M - 0.01)) continue;
    const rules = [
      use === 'house'
        ? 'Detached house'
        : use === 'apartments'
          ? 'Small apartment block (apaato or mansion) on a wide plot'
          : use === 'slab'
            ? 'Mid-rise mansion on the main road'
            : roadside
              ? 'Shop with rooms above, on the main road'
              : 'Corner shop with the family upstairs',
      `${fmt(w)} × ${fmt(d)}, ${fmt(setback)} behind the front`,
      `Side gaps at least ${fmt(SIDE_M)} (Civil Code art. 234)`,
      `Coverage at most ${Math.round(coverage * 100)} %`,
    ];
    if (pad === 'side') rules.push(`One-car pad ${fmt(PAD_W_M)} wide beside it`);
    if (pad === 'front') rules.push('One-car pad in front of it');
    return { plot: plot.id, ring, role: use, attached: false, rules };
  }
  return null;
}
