import {
  BoxGeometry,
  DataTexture,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshLambertMaterial,
  RGBAFormat,
  Vector3,
} from 'three';
import { pointInPolygon, segmentDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { buildingSeed } from '../render/lighting';
import type { City, ContextFeature } from '../schema';
import type { RoofSource } from './context';
import { facadeHash } from './facade-style';
import { copiedFrom } from './mapped-source';
import { roofRegion, type RoofRegion } from './roof-finish';
import { Batch } from './rooftops';

// TASK-552: garage doors in the Model city. A garage's door is where a car drives in: on a straight
// wall with a car's length (4 m) of garage behind it, one bay of 2.6 m or more along it, and room
// under the eaves for a door 2 m tall with its lintel. Of those walls, the one facing the access:
// nearest a road (its middle, a metre out), and never against another building. A row of garages
// (`building=garages`) takes its doors along the wall with the most bays, one door per bay, and on
// the far wall too where it is two garages deep (back to back). A single garage's door is 2.5 m
// wide; a double bay takes one sectional door 5 m wide, or an up-and-over door per bay. Sectional
// doors (horizontal panels) on most garages in North America, about half elsewhere, fewer on rows
// of lock-ups, which keep up-and-over doors (vertical ribs) in their owners' colours. A garage too
// small or too low for any of this gets none. Instanced boxes near the camera, like the balconies.

export const garageKinds = new Set(['garage', 'garages']);

export type GarageDoorKind = 'sectional' | 'upAndOver';
/** One door: on the straight wall from `a` to `b` (the city's x/y, the wall facing right of a to
 * b), centred `u` metres from `a`, `widthM` wide and `heightM` tall from the wall's foot. */
export interface GarageDoor {
  a: Vec2;
  b: Vec2;
  u: number;
  widthM: number;
  heightM: number;
  kind: GarageDoorKind;
  colour: number;
}

/** TASK-555: how far from the centre of the Model city's extras doors are built: as far as the
 * guessed roofs (TASK-552 stopped at the balconies' 400 m). Some 250 doors in Munich, three
 * instanced draws; see docs/tasks/TASK-555.md for the cost. */
export const garageDoorRadiusM = 1500;

/** A bay along a door wall, and the depth a car needs behind it. */
export const garageBayM = 2.6;
export const garageDepthM = 4;
const singleM = 2.5,
  doubleM = 5,
  lintelM = 0.4;

const sectionalShare: Record<RoofRegion, number> = {
  tile: 0.5,
  slate: 0.4,
  shingle: 0.9,
  neutral: 0.5,
};
/** Painted steel: sectional doors mostly white, some anthracite (a light one: a dark anthracite reads as an
 * opening on a shaded wall), grey or a timber look; up-and-over doors white, cream, brown, green, oxide red,
 * blue-grey or bare galvanised. */
const colours: Record<GarageDoorKind, readonly number[]> = {
  sectional: [0xe9e7e2, 0xe9e7e2, 0xdedcd6, 0x565b60, 0x8d9093, 0x7a5a3e],
  upAndOver: [0xe4e1d8, 0xd8cfb4, 0x6b4a35, 0x3e5a48, 0x7a3b30, 0x6a7a86, 0xa9adaf],
};

interface Wall {
  a: Vec2;
  b: Vec2;
  length: number;
  out: Vec2;
  depth: number;
  bays: number;
}

/** The outer ring's straight walls, facing out: segments meeting at under 3 degrees are one wall
 * (a mapped node mid-wall does not split it); `depth`, how far the footprint reaches in from it. */
function straightWalls(source: readonly Vec2[]): Wall[] {
  const open = closedRing(source).slice(0, -1);
  const ring = signedArea(closedRing(open)) > 0 ? open : [...open].reverse();
  const n = ring.length;
  const direction = (i: number) => {
    const a = ring[i]!,
      b = ring[(i + 1) % n]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    return l > 1e-6 ? { x: (b.x - a.x) / l, y: (b.y - a.y) / l } : undefined;
  };
  const bend = Math.cos((3 * Math.PI) / 180);
  const corner = (i: number) => {
    const d = direction(i);
    if (!d) return false;
    for (let k = 1; k < n; k++) {
      const p = direction((i - k + n) % n);
      if (p) return p.x * d.x + p.y * d.y < bend;
    }
    return false;
  };
  const corners = Array.from({ length: n }, (_, i) => i).filter(corner);
  if (corners.length < 3) return [];
  return corners.map((start, c) => {
    const a = ring[start]!,
      b = ring[corners[(c + 1) % corners.length]!]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const out = { x: along.y, y: -along.x };
    const depth = Math.max(...ring.map((p) => -((p.x - a.x) * out.x + (p.y - a.y) * out.y)));
    return { a, b, length, out, depth, bays: Math.floor((length - 0.2) / garageBayM) };
  });
}

/**
 * TASK-552: a garage's doors (see the head of this file), on the outline `ring` of a building of
 * kind `sub` whose walls stand `wallM` tall, by its `seed`. `access(p)`: how far `p` is from the
 * nearest road (Infinity where none is near); `blocked(p)`: whether `p` lies in another building.
 * Pure: the tests and the specimen map can call it.
 */
export function garageDoorPlan(
  ring: readonly Vec2[],
  sub: string | undefined,
  wallM: number,
  region: RoofRegion,
  seed: number,
  access: (p: Vec2) => number = () => Infinity,
  blocked: (p: Vec2) => boolean = () => false,
): GarageDoor[] {
  if (!garageKinds.has(sub ?? '')) return [];
  const heightM = Math.min(2.25, wallM - lintelM);
  if (heightM < 2) return [];
  const row = sub === 'garages';
  const kind: GarageDoorKind =
    facadeHash(seed, 40) < sectionalShare[region] * (row ? 0.4 : 1) ? 'sectional' : 'upAndOver';
  // The doors on a wall: a double bay of a single garage under one sectional door, else one per
  // bay, each centred in its bay.
  const doorsOn = (w: Wall) => {
    const double = !row && w.bays === 2 && kind === 'sectional';
    const count = double ? 1 : w.bays;
    const bay = w.length / count;
    const widthM = double ? Math.min(doubleM, w.length - 0.6) : Math.min(singleM, bay - 0.45);
    return Array.from({ length: count }, (_, k) => (k + 0.5) * bay).map((u) => ({ u, widthM }));
  };
  const at = (w: Wall, u: number, outM: number) => ({
    x: w.a.x + ((w.b.x - w.a.x) * u) / w.length + w.out.x * outM,
    y: w.a.y + ((w.b.y - w.a.y) * u) / w.length + w.out.y * outM,
  });
  // A door wants a car's length of garage straight behind it (TASK-555: an L's wing, not the
  // whole outline) and room to open.
  const closed = closedRing(ring);
  const all = straightWalls(ring);
  const walls = all.filter(
    (w) =>
      w.bays >= 1 &&
      w.depth >= garageDepthM &&
      doorsOn(w).every(
        ({ u }) => !blocked(at(w, u, 0.4)) && reachIn(closed, at(w, u, 0), w.out) >= garageDepthM,
      ),
  );
  if (!walls.length) return [];
  const near = walls.map((w) => access(at(w, w.length / 2, 1)));
  // TASK-555: an L-shaped or irregular row (more than four walls) has doors along every wall that
  // faces the access (its middle, a metre out, at least 1.5 m nearer the access than 3 m in),
  // the longest first: a door whose garage (its width, 4 m deep) would cross one already placed is
  // left out, so a thin row takes no doors on its far side and its ends none into its end bays.
  const facing =
    row && all.length > 4
      ? walls
          .map((w, i) => ({ w, near: near[i]! }))
          .filter(
            ({ w, near }) => Number.isFinite(near) && near < access(at(w, w.length / 2, -3)) - 1.5,
          )
          .sort((p, q) => q.w.bays - p.w.bays || p.near - q.near)
          .map(({ w }) => w)
      : [];
  // Otherwise, a row: the wall with the most bays. Then the one nearest the access (within half a
  // metre is a tie), then the deeper, then the first.
  const order = walls
    .map((w, i) => ({ w, i, near: near[i]! }))
    .sort(
      (p, q) =>
        (row ? q.w.bays - p.w.bays : 0) ||
        (Math.abs(p.near - q.near) > 0.5 && Number.isFinite(Math.min(p.near, q.near))
          ? p.near - q.near
          : 0) ||
        q.w.depth - p.w.depth ||
        p.i - q.i,
    );
  const chosen = facing.length ? facing : [order[0]!.w];
  // Back to back: a row two garages deep has doors on the far wall as well.
  const first = chosen[0]!;
  const back = !facing.length && row && first.depth >= 2 * garageDepthM + 2;
  const opposite = back
    ? walls.find(
        (w) => w.out.x * first.out.x + w.out.y * first.out.y < -0.98 && w.bays === first.bays,
      )
    : undefined;
  if (opposite) chosen.push(opposite);
  const palette = colours[kind];
  const garages: Vec2[][] = [];
  const free = (w: Wall, u: number, widthM: number) => {
    if (!facing.length) return true;
    const h = widthM / 2 - 0.05;
    const box = [
      at(w, u - h, -0.05),
      at(w, u + h, -0.05),
      at(w, u + h, -garageDepthM),
      at(w, u - h, -garageDepthM),
    ];
    if (garages.some((other) => overlap(box, other))) return false;
    garages.push(box);
    return true;
  };
  return chosen.flatMap((w, j) =>
    doorsOn(w)
      .filter(({ u, widthM }) => free(w, u, widthM))
      .map(({ u, widthM }, k) => ({
        a: w.a,
        b: w.b,
        u,
        widthM,
        heightM,
        kind,
        // A row's lock-ups each in their owner's colour; a garage's doors alike.
        colour:
          palette[
            Math.floor(facadeHash(row ? seed + 7.3 * k + 31 * j : seed, 41) * palette.length)
          ]!,
      })),
  );
}

/** Whether two convex quadrilaterals overlap (separating axes). */
function overlap(a: readonly Vec2[], b: readonly Vec2[]) {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!,
        q = poly[(i + 1) % poly.length]!;
      const n = { x: q.y - p.y, y: p.x - q.x };
      const span = (r: readonly Vec2[]) => r.map((v) => v.x * n.x + v.y * n.y);
      const [sa, sb] = [span(a), span(b)];
      if (Math.max(...sa) <= Math.min(...sb) || Math.max(...sb) <= Math.min(...sa)) return false;
    }
  return true;
}

type Area = Extract<ContextFeature, { kind: 'area' }>;

/** TASK-555: the land a garage court is not on: works, rail, shops and offices, building sites,
 * parks, gardens and allotments, water. */
const notGarageLand = new Set(['industrial', 'railway', 'commercial', 'retail', 'construction']);

/** The smallest box round `ring` with a side along one of its edges: its short and long sides. */
function boxOf(ring: readonly Vec2[]) {
  let best = { area: Infinity, short: 0, long: 0, u: { x: 1, y: 0 } };
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 0.5) continue;
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const us = ring.map((p) => p.x * u.x + p.y * u.y),
      vs = ring.map((p) => p.y * u.x - p.x * u.y);
    const w = Math.max(...us) - Math.min(...us),
      h = Math.max(...vs) - Math.min(...vs);
    if (w * h < best.area)
      best = {
        area: w * h,
        short: Math.min(w, h),
        long: Math.max(w, h),
        u: w >= h ? u : { x: -u.y, y: u.x },
      };
  }
  return best;
}

/**
 * TASK-555: garages the map does not call garages (`building=yes`, or no use), by their footprint
 * and where they stand; rules, no lists (the owner's). Two shapes, both one storey at most
 * (levels absent or 1, height absent or 4 m or less), flat-roofed or with no roof mapped, without
 * parts or a courtyard, a near rectangle (90% of their box):
 *
 * - a row (`garages`): 4.8 to 6.8 m deep (a car and the door), at least four 2.6 m bays long and
 *   at least twice as long as deep; a bungalow or a shed is squarer, a terrace or flats deeper;
 * - lock-ups mapped one per bay (`garage`): three or more like bays side by side, each 2.3 to
 *   3.8 m wide and 4.8 to 6.8 m deep, square to one another and sharing their walls.
 *
 * And for both: standing free (touching no building but a garage or the bays of their run: a
 * shed or a wing against a house is not one), with a forecourt (6 m clear of buildings along one
 * door side), within 60 m of a road or a car park (the city's roads include its service ways),
 * not on works, rail, shop, office or building-site land, in a park, garden or allotment, or on
 * water, and not beside a railway or tramway (15 m from its middle). A garden shed (smaller), a
 * house (deeper, taller, or against its neighbours) and a works shed on industrial land stay as
 * they are. What this misses: single and double garages mapped `building=yes` (as big as a shed or
 * an annex), rows of two or three, rows against a house, rows mapped with a pitched roof, and
 * garages on `landuse=garages` (the importer does not keep that land use). None in North America
 * (the shingle region): lock-up rows are rare there, and its detached frame houses (a
 * triple-decker, 7 by 15 m, 4 to 6 m from the next) have their footprint; in East Boston this
 * took 149 houses for garages.
 */
export function unlabelledGarages(
  features: readonly ContextFeature[],
  roads: readonly (readonly Vec2[])[],
  region: RoofRegion,
): Map<Area, 'garage' | 'garages'> {
  if (region === 'shingle') return new Map();
  const areas = features.filter((f): f is Area => f.kind === 'area');
  const buildings = areas.filter((f) => f.class === 'building');
  const plain = (f: Area) =>
    (f.sub ?? 'yes') === 'yes' &&
    !f.parts &&
    f.rings.length === 1 &&
    f.minHeightM === undefined &&
    (f.levels ?? 0) <= 1 &&
    (f.heightM ?? 0) <= 4 &&
    ['flat', 'skillion', undefined].includes(f.roof?.shape);
  type Shape = { f: Area; ring: Vec2[]; box: ReturnType<typeof boxOf>; mid: Vec2 };
  const shapes: Shape[] = [];
  for (const f of buildings) {
    if (!plain(f)) continue;
    const ring = closedRing(f.rings[0]!);
    const box = boxOf(ring);
    if (Math.abs(signedArea(ring)) < 0.9 * box.area) continue;
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    const mid = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
    shapes.push({ f, ring, box, mid });
  }
  const deep = (d: number) => d >= 4.8 && d <= 6.8;
  const rows = shapes.filter(
    (s) => deep(s.box.short) && s.box.long >= Math.max(4 * garageBayM, 2 * s.box.short),
  );
  const bays = shapes.filter((s) => s.box.short >= 2.3 && s.box.short <= 3.8 && deep(s.box.long));
  // Every building by its box, to find what touches what.
  const grid = new Grid<{ f: Area; ring: Vec2[] }>();
  for (const f of buildings) {
    const ring = closedRing(f.rings[0]!);
    const xs = ring.map((p) => p.x),
      ys = ring.map((p) => p.y);
    grid.add(
      { x: Math.min(...xs), y: Math.min(...ys) },
      { x: Math.max(...xs), y: Math.max(...ys) },
      { f, ring },
    );
  }
  const touching = (ring: Vec2[], other: Vec2[]) => {
    const near = (p: Vec2, r: Vec2[]) =>
      r.some((_, i) => i > 0 && segmentDistance(p, r[i - 1]!, r[i]!) < 0.5);
    return ring.some((p) => near(p, other)) || other.some((p) => near(p, ring));
  };
  const neighbours = (s: Shape) =>
    grid
      .near(s.mid, Math.max(s.box.long, 8))
      .filter((n) => n.f !== s.f && touching(s.ring, n.ring))
      .map((n) => n.f);
  // Runs of lock-ups: like bays (square to one another, as deep within 0.8 m) sharing walls.
  const bayOf = new Map(bays.map((s) => [s.f, s]));
  const run = new Map<Area, Area[]>();
  for (const s of bays) {
    if (run.has(s.f)) continue;
    const members = [s.f];
    run.set(s.f, members);
    for (let k = 0; k < members.length; k++) {
      const p = bayOf.get(members[k]!)!;
      for (const n of neighbours(p)) {
        const q = bayOf.get(n);
        if (!q || run.has(n)) continue;
        const square = Math.abs(p.box.u.x * q.box.u.x + p.box.u.y * q.box.u.y);
        if (square < 0.985 && square > 0.17) continue;
        if (Math.abs(p.box.long - q.box.long) > 0.8) continue;
        run.set(n, members);
        members.push(n);
      }
    }
  }
  // Land use and the access, by the footprint's middle.
  const lands = areas.filter(
    (f) =>
      f.class === 'water' ||
      f.class === 'green' ||
      (f.class === 'landuse' && notGarageLand.has(f.sub ?? '')),
  );
  const lots = areas.filter((f) => f.class === 'parking').map((f) => closedRing(f.rings[0]!));
  // Track beside it: a long low shed along a railway is the railway's.
  const track = new Grid<[Vec2, Vec2]>();
  for (const f of features)
    if (f.kind === 'line' && (f.class === 'rail' || f.class === 'tram'))
      for (let i = 1; i < f.line.length; i++)
        track.add(f.line[i - 1]!, f.line[i]!, [f.line[i - 1]!, f.line[i]!]);
  const lines = new Grid<[Vec2, Vec2]>();
  for (const line of [...roads, ...lots])
    for (let i = 1; i < line.length; i++)
      lines.add(line[i - 1]!, line[i]!, [line[i - 1]!, line[i]!]);
  const placed = (s: Shape) =>
    !lands.some((f) => f.rings[0]!.length > 2 && pointInPolygon(s.mid, f.rings[0]!)) &&
    !track.near(s.mid, 15).some(([a, b]) => segmentDistance(s.mid, a, b) < 15) &&
    (lines.near(s.mid, 60).some(([a, b]) => segmentDistance(s.mid, a, b) <= 60) ||
      lots.some((ring) => pointInPolygon(s.mid, ring)));
  // A forecourt: room to drive in, 6 m clear of other buildings in front of one long side (a
  // row) or one short side (a lock-up) along its whole length; houses stand closer side by side.
  const forecourt = (s: Shape, side: 'long' | 'short') => {
    const u = side === 'long' ? s.box.u : { x: -s.box.u.y, y: s.box.u.x };
    const v = { x: -u.y, y: u.x };
    const us = s.ring.map((p) => p.x * u.x + p.y * u.y),
      vs = s.ring.map((p) => p.x * v.x + p.y * v.y);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const inBuilding = (p: Vec2) =>
      grid.near(p, 0).some((n) => n.f !== s.f && pointInPolygon(p, n.ring));
    return [
      [v0, -1],
      [v1, 1],
    ].some(([edge, sign]) => {
      for (
        let a = u0 + 1;
        a <= u1 - 1 + 1e-9;
        a += Math.max(1, (u1 - u0 - 2) / Math.ceil((u1 - u0 - 2) / 2.6))
      )
        for (const out of [1.5, 3.5, 6]) {
          const b = edge! + sign! * out;
          if (inBuilding({ x: u.x * a + v.x * b, y: u.y * a + v.y * b })) return false;
        }
      return true;
    });
  };
  const found = new Map<Area, 'garage' | 'garages'>();
  const free = (s: Shape, allowed: (f: Area) => boolean) =>
    neighbours(s).every((f) => garageKinds.has(f.sub ?? '') || allowed(f));
  for (const s of rows)
    if (free(s, (f) => rows.some((r) => r.f === f)) && placed(s) && forecourt(s, 'long'))
      found.set(s.f, 'garages');
  for (const s of bays) {
    const members = run.get(s.f)!;
    if (
      members.length >= 3 &&
      free(s, (f) => members.includes(f)) &&
      placed(s) &&
      forecourt(s, 'short')
    )
      found.set(s.f, 'garage');
  }
  return found;
}

const recognised = new WeakMap<object, object>();
/** TASK-555: `source` with its unlabelled garages (`unlabelledGarages`) taken as garages: a row
 * `building=garages`, a lock-up `building=garage`. The 3D view draws them so in every style (a
 * storey tall, no windows, render/building-height.ts) and the Model city gives them doors. The
 * same object when there are none; the same result for the same source. */
export function withUnlabelledGarages<
  T extends {
    context?: City['context'];
    roads?: City['roads'];
    country?: City['country'];
    geo?: City['geo'];
  },
>(source: T): T {
  const known = recognised.get(source);
  if (known) return known as T;
  const features = source.context?.features ?? [];
  const found = unlabelledGarages(
    features,
    Object.values(source.roads ?? {}).map((road) => road.centerline),
    roofRegion(source.country, source.geo?.origin),
  );
  const result = found.size
    ? {
        ...source,
        context: {
          ...source.context,
          features: features.map((f) =>
            f.kind === 'area' && found.has(f) ? { ...f, sub: found.get(f)! } : f,
          ),
        },
      }
    : source;
  recognised.set(source, result);
  if (result !== source) copiedFrom(result, source);
  return result;
}

/** The leaf's face, as a multiplier on its colour: sectional panels (four, each with a groove
 * along its top edge, its lip catching the light) or up-and-over ribs (vertical, in a frame, a
 * handle at hand height). Symmetric, so either face reads the same. */
function leafTexture(kind: GarageDoorKind) {
  const w = 64,
    h = 128;
  const pixels = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v: number;
      if (kind === 'sectional') {
        const s = (y / h) * 4;
        const f = s - Math.floor(s);
        v = f > 0.955 ? 0.52 : f > 0.93 ? 1.0 : 0.9 + 0.06 * f;
      } else {
        const rib = ((x / w) * 14) % 1;
        const edge = Math.min(x, w - 1 - x, y, h - 1 - y);
        v = edge < 2 ? 0.74 : rib < 0.14 ? 0.72 : rib < 0.3 ? 1.0 : 0.9;
        if (Math.abs(x - w / 2 + 0.5) < 6 && Math.abs(y - 60) < 2) v = 0.35;
      }
      pixels.set([v * 255, v * 255, v * 255, 255], (y * w + x) * 4);
    }
  const texture = new DataTexture(pixels, w, h, RGBAFormat);
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** The surround: the dark reveal round the leaf, which stands 2.5 cm proud of it. */
const revealColour = 0x34373a;

/** TASK-552: the garage doors among `sources` within `radiusM` of `focus` (the Model city's
 * extras), facing the nearest of `roads` (centrelines): instanced boxes, casting and taking
 * shadows; three draws. */
export function garageDoors(
  sources: readonly RoofSource[],
  roads: readonly (readonly Vec2[])[],
  focus: Vec2,
  radiusM: number,
  region: RoofRegion,
) {
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const plain = new MeshLambertMaterial({ color: 0xffffff });
  const maps = { sectional: leafTexture('sectional'), upAndOver: leafTexture('upAndOver') };
  const leafMaterials = {
    sectional: new MeshLambertMaterial({ color: 0xffffff, map: maps.sectional }),
    upAndOver: new MeshLambertMaterial({ color: 0xffffff, map: maps.upAndOver }),
  };
  const reveals = new Batch(box, plain);
  const leaves = {
    sectional: new Batch(box, leafMaterials.sectional),
    upAndOver: new Batch(box, leafMaterials.upAndOver),
  };
  const near = (p: Vec2) => Math.hypot(p.x - focus.x, p.y - focus.y) <= radiusM;
  const garages = sources.filter(
    (s) =>
      s.piece === s.outline &&
      s.wallM !== undefined &&
      garageKinds.has(s.outline.sub ?? '') &&
      near(s.outline.rings[0]![0]!),
  );
  let count = 0;
  if (garages.length) {
    const roadGrid = new Grid<[Vec2, Vec2]>();
    for (const line of roads)
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!,
          b = line[i]!;
        if (near(a) || near(b) || segmentDistance(focus, a, b) <= radiusM)
          roadGrid.add(a, b, [a, b]);
      }
    const outlines = new Grid<readonly Vec2[]>();
    for (const s of sources) {
      if (s.piece !== s.outline || !near(s.outline.rings[0]![0]!)) continue;
      const ring = closedRing(s.outline.rings[0]!);
      const xs = ring.map((p) => p.x),
        ys = ring.map((p) => p.y);
      outlines.add(
        { x: Math.min(...xs), y: Math.min(...ys) },
        { x: Math.max(...xs), y: Math.max(...ys) },
        ring,
      );
    }
    // Roads within 60 m count as the access; beyond, the walls tie.
    const access = (p: Vec2) => {
      let best = Infinity;
      for (const [a, b] of roadGrid.near(p, 60)) best = Math.min(best, segmentDistance(p, a, b));
      return best <= 60 ? best : Infinity;
    };
    const blocked = (p: Vec2) => outlines.near(p, 0).some((ring) => pointInPolygon(p, ring));
    for (const s of garages) {
      const plan = garageDoorPlan(
        s.outline.rings[0]!,
        s.outline.sub,
        s.wallM! - (s.piece.minHeightM ?? 0),
        region,
        buildingSeed(s.outline),
        access,
        blocked,
      );
      for (const batch of [reveals, leaves.sectional, leaves.upAndOver])
        batch.owner = s.outline.ref;
      for (const door of plan) {
        lay(reveals, leaves[door.kind], door, s.base);
        count++;
      }
    }
  }
  const group = new Group();
  group.name = 'garage-doors';
  const meshes = [reveals.mesh(), leaves.sectional.mesh(), leaves.upAndOver.mesh()];
  if (count) group.add(...meshes);
  return {
    group,
    count,
    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) mesh.dispose();
      box.dispose();
      plain.dispose();
      for (const m of Object.values(leafMaterials)) m.dispose();
      for (const t of Object.values(maps)) t.dispose();
    },
  };
}

/** One door's boxes: the dark reveal 6 cm round it on the wall, the leaf proud of that. */
function lay(reveals: Batch, leaves: Batch, door: GarageDoor, base: number) {
  const dx = door.b.x - door.a.x,
    dy = door.b.y - door.a.y;
  const l = Math.hypot(dx, dy);
  const along = { x: dx / l, y: dy / l },
    out = { x: along.y, y: -along.x };
  const angle = -Math.atan2(dy, dx);
  const at = (o: number) =>
    new Vector3(
      door.a.x + along.x * door.u + out.x * o,
      base,
      door.a.y + along.y * door.u + out.y * o,
    );
  reveals.add(
    at(0.015),
    angle,
    new Vector3(door.widthM + 0.12, door.heightM + 0.06, 0.03),
    revealColour,
  );
  leaves.add(at(0.03), angle, new Vector3(door.widthM, door.heightM, 0.03), door.colour);
}

/** A coarse grid of items by their bounding boxes, for the near ones of a point. */
export class Grid<T> {
  private readonly cells = new Map<string, T[]>();
  private static readonly size = 32;
  add(min: Vec2, max: Vec2, item: T) {
    const s = Grid.size;
    for (
      let i = Math.floor(Math.min(min.x, max.x) / s);
      i <= Math.floor(Math.max(min.x, max.x) / s);
      i++
    )
      for (
        let j = Math.floor(Math.min(min.y, max.y) / s);
        j <= Math.floor(Math.max(min.y, max.y) / s);
        j++
      ) {
        const key = `${i},${j}`;
        const list = this.cells.get(key);
        if (list) list.push(item);
        else this.cells.set(key, [item]);
      }
  }
  near(p: Vec2, reach: number): T[] {
    const s = Grid.size;
    const found = new Set<T>();
    for (let i = Math.floor((p.x - reach) / s); i <= Math.floor((p.x + reach) / s); i++)
      for (let j = Math.floor((p.y - reach) / s); j <= Math.floor((p.y + reach) / s); j++)
        for (const item of this.cells.get(`${i},${j}`) ?? []) found.add(item);
    return [...found];
  }
}

/** How far the footprint `ring` (closed) reaches in from `p` on the wall facing `out`: to the
 * first wall straight behind it. */
function reachIn(ring: readonly Vec2[], p: Vec2, out: Vec2) {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!,
      b = ring[i]!;
    const ex = b.x - a.x,
      ey = b.y - a.y;
    // p - out t = a + e s
    const det = -out.x * -ey + out.y * -ex;
    if (Math.abs(det) < 1e-9) continue;
    const rx = a.x - p.x,
      ry = a.y - p.y;
    const t = (rx * -ey - ry * -ex) / det;
    const s = (-out.x * ry + out.y * rx) / det;
    if (t > 0.05 && s >= 0 && s <= 1) best = Math.min(best, t);
  }
  return best;
}

function closedRing(ring: readonly Vec2[]) {
  const first = ring[0]!,
    last = ring.at(-1)!;
  return first.x === last.x && first.y === last.y ? [...ring] : [...ring, first];
}

function signedArea(ring: readonly Vec2[]) {
  let area = 0;
  for (let i = 1; i < ring.length; i++)
    area += ring[i - 1]!.x * ring[i]!.y - ring[i]!.x * ring[i - 1]!.y;
  return area / 2;
}
