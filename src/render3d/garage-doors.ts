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
import type { RoofSource } from './context';
import { facadeHash } from './facade-style';
import type { RoofRegion } from './roof-finish';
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
  const walls = straightWalls(ring).filter(
    (w) =>
      w.bays >= 1 &&
      w.depth >= garageDepthM &&
      doorsOn(w).every(({ u }) => !blocked(at(w, u, 0.4))),
  );
  if (!walls.length) return [];
  // A row: the wall with the most bays. Then the one nearest the access (within half a metre is a
  // tie), then the deeper, then the first.
  const near = walls.map((w) => access(at(w, w.length / 2, 1)));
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
  const chosen = [order[0]!.w];
  // Back to back: a row two garages deep has doors on the far wall as well.
  const first = chosen[0]!;
  const back = row && first.depth >= 2 * garageDepthM + 2;
  const opposite = back
    ? walls.find(
        (w) => w.out.x * first.out.x + w.out.y * first.out.y < -0.98 && w.bays === first.bays,
      )
    : undefined;
  if (opposite) chosen.push(opposite);
  const palette = colours[kind];
  return chosen.flatMap((w, j) =>
    doorsOn(w).map(({ u, widthM }, k) => ({
      a: w.a,
      b: w.b,
      u,
      widthM,
      heightM,
      kind,
      // A row's lock-ups each in their owner's colour; a garage's doors alike.
      colour:
        palette[Math.floor(facadeHash(row ? seed + 7.3 * k + 31 * j : seed, 41) * palette.length)]!,
    })),
  );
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
        buildingSeed(s.outline.rings[0]!),
        access,
        blocked,
      );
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
class Grid<T> {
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
