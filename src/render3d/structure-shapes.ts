import {
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  Quaternion,
  RingGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// The structures' unit shapes (structures.ts places them), vertex-coloured, Model colours. Each
// stands on y = 0 with its top at y = 1 and its base 1 across (x and z), to be scaled by the
// structure's height and diameter; a crane's is 1 high and keeps its proportions (scaled by its
// height alone). `latticeLegs` gives a lattice's legs, from which its braces are drawn as lines.

export type ShapeName =
  | 'chimney'
  | 'chimneyMarked'
  | 'mast'
  | 'mastAntennas'
  | 'floodlight'
  | 'latticeMast'
  | 'latticeTower'
  | 'tvTower'
  | 'lookout'
  | 'divingTower'
  | 'stoneTower'
  | 'waterTower'
  | 'silo'
  | 'tank'
  | 'coolingTower'
  | 'craneTower'
  | 'cranePortal'
  | 'craneGantry'
  | 'craneFloor';

export const colours = {
  concrete: 0x9c9891,
  soot: 0x3a3632,
  red: 0xc23b2e,
  white: 0xeeeeea,
  steel: 0x9aa0a4,
  lattice: 0x8a8f94,
  panel: 0xdcdcd6,
  lamp: 0x5a5e62,
  pale: 0xbdb9b0,
  glass: 0x5f6b72,
  wood: 0x8a6a4a,
  darkWood: 0x6b4f37,
  pool: 0xd0ccc4,
  stone: 0xa8a094,
  cap: 0x7d756c,
  waterTower: 0xbdb7aa,
  aluminium: 0xc9cbcc,
  tank: 0xe6e6e1,
  tankRing: 0x9a9a96,
  cooling: 0xc8c4ba,
  yellow: 0xe0b030,
  ballast: 0x8d8b86,
  cab: 0x3d4448,
  guy: 0x6d7175,
};

/** `g` without its index and uv, each vertex `colour` (linear, as three's vertex colours). */
function painted(g: BufferGeometry, colour: number): BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  flat.deleteAttribute('uv');
  const c = new Color(colour);
  const n = flat.getAttribute('position').count;
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) rgb.set([c.r, c.g, c.b], i * 3);
  flat.setAttribute('color', new Float32BufferAttribute(rgb, 3));
  return flat;
}

/** A frustum from `y0` (radius `r0`) to `y1` (radius `r1`), without its ends if `open`. */
const frustum = (
  r0: number,
  r1: number,
  y0: number,
  y1: number,
  sides: number,
  colour: number,
  open = false,
) =>
  painted(
    new CylinderGeometry(r1, r0, y1 - y0, sides, 1, open).translate(0, (y0 + y1) / 2, 0),
    colour,
  );
/** A flat ring at `y` from radius `r0` to `r1`, facing up (or down, if `down`). */
const annulus = (r0: number, r1: number, y: number, sides: number, colour: number, down = false) =>
  painted(
    new RingGeometry(r0, r1, sides).rotateX(down ? Math.PI / 2 : -Math.PI / 2).translate(0, y, 0),
    colour,
  );
/** An open top's inside: a wall of radius `r` facing in, from `y1` down to `y0`, and a floor. */
const flue = (r: number, y0: number, y1: number, sides: number, colour: number) => [
  painted(new LatheGeometry([new Vector2(r, y1), new Vector2(r, y0)], sides), colour),
  annulus(0, r, y0, sides, colour),
];
const box = (w: number, h: number, d: number, x: number, y: number, z: number, colour: number) =>
  painted(new BoxGeometry(w, h, d).translate(x, y + h / 2, z), colour);
/** A square rod `size` thick from `a` to `b`. */
function rod(a: Vector3, b: Vector3, size: number, colour: number) {
  const axis = b.clone().sub(a);
  const g = new BoxGeometry(size, axis.length(), size).applyQuaternion(
    new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.clone().normalize()),
  );
  return painted(g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), colour);
}
/** A dome from radius `r` at `y0` to its crown at `y1`. */
function dome(r: number, y0: number, y1: number, sides: number, colour: number) {
  const points = Array.from({ length: 7 }, (_, i) => {
    const a = (i / 6) * (Math.PI / 2);
    return new Vector2(Math.max(1e-4, r * Math.cos(a)), y0 + (y1 - y0) * Math.sin(a));
  });
  return painted(new LatheGeometry(points, sides), colour);
}
const merged = (parts: BufferGeometry[]) => {
  const g = mergeGeometries(parts)!;
  g.computeBoundingSphere();
  return g;
};

/** The chimney's radius at `y`: its top 0.62 of its base. */
const chimneyR = (y: number) => 0.5 - 0.19 * y;
function chimney(marked: boolean) {
  const parts: BufferGeometry[] = [];
  const band = (y0: number, y1: number, colour: number) =>
    parts.push(frustum(chimneyR(y0), chimneyR(y1), y0, y1, 16, colour, true));
  const top = 0.96;
  if (marked) {
    // The aviation marking: red and white bands over its top third.
    band(0, 0.66, colours.concrete);
    for (let k = 0; k < 6; k++)
      band(
        0.66 + (k * (top - 0.66)) / 6,
        0.66 + ((k + 1) * (top - 0.66)) / 6,
        k % 2 ? colours.white : colours.red,
      );
  } else band(0, top, colours.concrete);
  band(top, 1, colours.soot);
  // The collar, 4 % wider, with its ledges.
  const collar = [chimneyR(0.95) * 1.04, chimneyR(0.975) * 1.04];
  parts.push(
    frustum(collar[0]!, collar[1]!, 0.95, 0.975, 16, colours.concrete, true),
    annulus(chimneyR(0.975), collar[1]!, 0.975, 16, colours.concrete),
    annulus(chimneyR(0.95), collar[0]!, 0.95, 16, colours.concrete, true),
  );
  // The open top: a rim a tenth of the top's diameter thick, and the dark flue inside.
  const r = chimneyR(1),
    inner = r - 0.2 * r;
  parts.push(annulus(inner, r, 1, 16, 0x5e5a55), ...flue(inner, 0.9, 1, 16, 0x050505));
  return merged(parts);
}

function mast(head: 'none' | 'antennas' | 'lamp') {
  const parts = [
    frustum(0.5, 0.5, 0, 0.85, 8, colours.steel),
    frustum(0.5, 0.25, 0.85, 1, 8, colours.steel),
  ];
  if (head === 'antennas')
    for (let k = 0; k < 3; k++) {
      const a = (k * 2 * Math.PI) / 3;
      parts.push(
        painted(new BoxGeometry(0.25, 0.05, 0.6).translate(0.7, 0.82, 0).rotateY(a), colours.panel),
      );
    }
  if (head === 'lamp') parts.push(box(3, 0.03, 0.8, 0, 0.97, 0, colours.lamp));
  return merged(parts);
}

/** A lattice's legs: the corners of its section at the foot and at the top (y = 1). */
export interface Legs {
  foot: Vector2[];
  top: Vector2[];
  /** The height its legs (and braces) reach. */
  heightY: number;
}
const square = (half: number) =>
  [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([x, z]) => new Vector2(x! * half, z! * half));
/** The triangle of side 1. */
const triangle = Array.from({ length: 3 }, (_, k) => {
  const a = (k * 2 * Math.PI) / 3;
  return new Vector2(Math.cos(a) / Math.sqrt(3), Math.sin(a) / Math.sqrt(3));
});
export const latticeLegs: Partial<Record<ShapeName, Legs>> = {
  latticeMast: { foot: triangle, top: triangle, heightY: 1 },
  latticeTower: { foot: square(0.5), top: square(0.12), heightY: 0.92 },
  lookout: { foot: square(0.5), top: square(0.32), heightY: 0.88 },
};
function legs(name: ShapeName, size: number, colour: number) {
  const { foot, top, heightY } = latticeLegs[name]!;
  return foot.map((f, k) =>
    rod(new Vector3(f.x, 0, f.y), new Vector3(top[k]!.x, heightY, top[k]!.y), size, colour),
  );
}

function latticeTower() {
  return merged([
    ...legs('latticeTower', 0.03, colours.lattice),
    box(0.3, 0.01, 0.3, 0, 0.88, 0, colours.lattice),
    // The antenna over the top.
    frustum(0.03, 0.015, 0.92, 1, 6, colours.lattice),
  ]);
}
function lookout() {
  const parts = legs('lookout', 0.03, colours.wood);
  parts.push(box(0.76, 0.012, 0.76, 0, 0.88, 0, colours.wood));
  // The railing, posts to the roof and the roof.
  for (const [x, z, w, d] of [
    [0, -0.37, 0.76, 0.015],
    [0, 0.37, 0.76, 0.015],
    [-0.37, 0, 0.015, 0.76],
    [0.37, 0, 0.015, 0.76],
  ] as const)
    parts.push(box(w, 0.04, d, x, 0.892, z, colours.wood));
  for (const p of square(0.36)) parts.push(box(0.02, 0.07, 0.02, p.x, 0.892, p.y, colours.wood));
  parts.push(
    painted(
      new ConeGeometry(0.58, 0.04, 4).rotateY(Math.PI / 4).translate(0, 0.98, 0),
      colours.darkWood,
    ),
  );
  return merged(parts);
}

function tvTower() {
  const parts = [
    frustum(0.5, 0.3, 0, 0.8, 16, colours.pale),
    frustum(0.9, 0.9, 0.62, 0.66, 24, colours.pale),
    frustum(0.88, 0.88, 0.66, 0.69, 24, colours.glass),
    frustum(0.9, 0.7, 0.69, 0.72, 24, colours.pale),
  ];
  for (let k = 0; k < 4; k++)
    parts.push(
      frustum(
        0.075,
        0.075,
        0.8 + k * 0.05,
        0.85 + k * 0.05,
        8,
        k % 2 ? colours.white : colours.red,
      ),
    );
  return merged(parts);
}

function divingTower() {
  return merged([
    box(0.35, 1, 0.35, 0, 0, 0, colours.pool),
    box(0.9, 0.03, 0.35, 0.3, 0.47, 0, colours.pool),
    box(1.1, 0.03, 0.35, 0.4, 0.97, 0, colours.pool),
  ]);
}

function stoneTower() {
  return merged([
    box(1, 0.86, 1, 0, 0, 0, colours.stone),
    painted(
      new ConeGeometry(0.75, 0.14, 4).rotateY(Math.PI / 4).translate(0, 0.93, 0),
      colours.cap,
    ),
  ]);
}

function waterTower() {
  return merged([
    frustum(0.175, 0.175, 0, 0.62, 16, colours.waterTower),
    frustum(0.175, 0.5, 0.62, 0.7, 24, colours.waterTower),
    frustum(0.5, 0.5, 0.7, 0.93, 24, colours.waterTower),
    dome(0.5, 0.93, 1, 24, colours.waterTower),
  ]);
}

function silo() {
  const parts = [];
  // Its rings a sixth of its height apart.
  for (let k = 0; k < 6; k++) {
    const y0 = (k * 0.94) / 6,
      y1 = ((k + 1) * 0.94) / 6;
    parts.push(frustum(0.5, 0.5, y0, y1 - 0.006, 20, colours.aluminium));
    parts.push(frustum(0.505, 0.505, y1 - 0.006, y1, 20, 0xa9abac));
  }
  parts.push(frustum(0.5, 0.05, 0.94, 1, 20, 0xb5b7b8));
  return merged(parts);
}

function tank() {
  return merged([
    frustum(0.5, 0.5, 0, 0.86, 32, colours.tank),
    frustum(0.505, 0.505, 0.86, 0.89, 32, colours.tankRing),
    dome(0.5, 0.89, 1, 32, 0xd8d8d2),
  ]);
}

/** A hyperboloid shell: radius 0.5 at the foot, 0.31 at the throat (0.78 up) and about 0.33 at
 * the open top, darker toward the rim; its inner wall, darker, faces in. */
function coolingTower() {
  const throat = 0.78,
    a = 0.31,
    b2 = (0.25 - a * a) / throat ** 2;
  const rings = 12;
  const profile = (inset: number) =>
    Array.from(
      { length: rings + 1 },
      (_, i) => new Vector2(Math.sqrt(a * a + b2 * (i / rings - throat) ** 2) - inset, i / rings),
    );
  const outer = painted(new LatheGeometry(profile(0), 32), colours.cooling);
  const p = outer.getAttribute('position'),
    c = outer.getAttribute('color');
  for (let i = 0; i < p.count; i++) {
    const f = 1 - 0.14 * p.getY(i) ** 2;
    c.setXYZ(i, c.getX(i) * f, c.getY(i) * f, c.getZ(i) * f);
  }
  // The ring beam that stiffens the top: 3 % of the base's diameter wide (3 m on a 100 m tower),
  // standing out a little past the shell, a step lighter; the inner wall below it, the profile run
  // downward to face in, darker.
  const top = profile(0)[rings]!.x,
    wall = 0.03,
    out = top + 0.25 * wall,
    beamY = 1 - 0.02,
    beam = 0xd8d4ca;
  const inner = painted(new LatheGeometry(profile(wall).reverse(), 32), 0x55524d);
  return merged([
    outer,
    inner,
    annulus(top - wall, out, 1, 32, beam),
    frustum(out, out, beamY, 1, 32, beam, true),
    annulus(top, out, beamY, 32, beam, true),
  ]);
}

function craneTower() {
  return merged([
    box(0.12, 0.02, 0.12, 0, 0, 0, colours.ballast),
    box(0.05, 0.9, 0.05, 0, 0.02, 0, colours.yellow),
    box(0.07, 0.03, 0.07, 0, 0.9, 0, colours.yellow),
    box(0.035, 0.035, 0.035, 0.05, 0.895, 0.04, colours.cab),
    box(0.9, 0.022, 0.025, 0.45, 0.93, 0, colours.yellow),
    box(0.3, 0.022, 0.03, -0.15, 0.93, 0, colours.yellow),
    box(0.07, 0.05, 0.05, -0.26, 0.885, 0, colours.ballast),
    rod(new Vector3(0, 0.93, 0), new Vector3(0, 1, 0), 0.025, colours.yellow),
    rod(new Vector3(0, 1, 0), new Vector3(0.45, 0.952, 0), 0.006, colours.cab),
    rod(new Vector3(0, 1, 0), new Vector3(-0.28, 0.952, 0), 0.006, colours.cab),
  ]);
}

function cranePortal() {
  const parts = square(0.2).map((p) =>
    rod(new Vector3(p.x, 0, p.y), new Vector3(p.x * 0.85, 0.4, p.y * 0.85), 0.03, colours.yellow),
  );
  parts.push(
    box(0.42, 0.03, 0.42, 0, 0.39, 0, colours.yellow),
    box(0.22, 0.12, 0.16, -0.02, 0.42, 0, colours.yellow),
    box(0.06, 0.05, 0.12, 0.1, 0.43, 0, colours.cab),
    box(0.1, 0.08, 0.14, -0.13, 0.42, 0, colours.ballast),
    rod(new Vector3(0.08, 0.5, 0), new Vector3(0.75, 0.97, 0), 0.03, colours.yellow),
    rod(new Vector3(-0.02, 0.62, 0), new Vector3(0.75, 0.97, 0), 0.006, colours.cab),
    rod(new Vector3(-0.02, 0.54, 0), new Vector3(-0.02, 0.62, 0), 0.03, colours.yellow),
  );
  return merged(parts);
}

function craneGantry() {
  const parts: BufferGeometry[] = [];
  for (const x of [-0.6, 0.6])
    for (const z of [-0.25, 0.25])
      parts.push(rod(new Vector3(x, 0, z), new Vector3(x, 0.92, 0), 0.04, colours.yellow));
  parts.push(
    box(1.5, 0.07, 0.07, 0, 0.92, 0, colours.yellow),
    box(0.14, 0.08, 0.14, 0.15, 0.85, 0, colours.cab),
  );
  return merged(parts);
}

function craneFloor() {
  return merged([
    box(0.2, 0.03, 0.2, 0, 0, 0, colours.ballast),
    frustum(0.04, 0.035, 0, 0.85, 8, colours.yellow),
    rod(new Vector3(0, 0.83, 0), new Vector3(0.5, 0.95, 0), 0.04, colours.yellow),
  ]);
}

const makers: Record<ShapeName, () => BufferGeometry> = {
  chimney: () => chimney(false),
  chimneyMarked: () => chimney(true),
  mast: () => mast('none'),
  mastAntennas: () => mast('antennas'),
  floodlight: () => mast('lamp'),
  latticeMast: () =>
    merged([
      ...legs('latticeMast', 0.05, colours.lattice),
      frustum(0.06, 0.03, 1, 1.03, 6, colours.lattice),
    ]),
  latticeTower,
  tvTower,
  lookout,
  divingTower,
  stoneTower,
  waterTower,
  silo,
  tank,
  coolingTower,
  craneTower,
  cranePortal,
  craneGantry,
  craneFloor,
};

/** The unit shape `name`, built anew. */
export const shapeGeometry = (name: ShapeName) => makers[name]();

/** A low dome or cap from radius `r` at `y0` to its crown at `y1`, in three rows. */
const cap = (r: number, y0: number, y1: number, sides: number, colour: number) =>
  painted(
    new LatheGeometry(
      [new Vector2(r, y0), new Vector2(r * 0.75, y0 + (y1 - y0) * 0.65), new Vector2(1e-4, y1)],
      sides,
    ),
    colour,
  );

/** The round shapes far away (the tiled region's level of detail, beyond a kilometre or so): the
 * same outline and colours in a tenth of the triangles or less, without the rings, collars, flues
 * and inner walls a few pixels cannot show. */
const farMakers: Partial<Record<ShapeName, () => BufferGeometry>> = {
  chimney: () => farChimney(false),
  chimneyMarked: () => farChimney(true),
  coolingTower() {
    const throat = 0.78,
      a = 0.31,
      b2 = (0.25 - a * a) / throat ** 2;
    const profile = [0, 0.4, throat, 1].map(
      (y) => new Vector2(Math.sqrt(a * a + b2 * (y - throat) ** 2), y),
    );
    const outer = painted(new LatheGeometry(profile, 10), colours.cooling);
    const p = outer.getAttribute('position'),
      c = outer.getAttribute('color');
    for (let i = 0; i < p.count; i++) {
      const f = 1 - 0.14 * p.getY(i) ** 2;
      c.setXYZ(i, c.getX(i) * f, c.getY(i) * f, c.getZ(i) * f);
    }
    return merged([outer, annulus(0, profile[3]!.x, 1, 10, 0x55524d)]);
  },
  silo: () =>
    merged([
      frustum(0.5, 0.5, 0, 0.94, 8, colours.aluminium, true),
      frustum(0.5, 0.05, 0.94, 1, 8, 0xb5b7b8, true),
    ]),
  tank: () =>
    merged([frustum(0.5, 0.5, 0, 0.89, 10, colours.tank, true), cap(0.5, 0.89, 1, 10, 0xd8d8d2)]),
  tvTower: () =>
    merged([
      frustum(0.5, 0.3, 0, 0.8, 6, colours.pale, true),
      frustum(0.9, 0.9, 0.62, 0.72, 10, colours.pale),
      ...[0, 1, 2, 3].map((k) =>
        frustum(
          0.075,
          0.075,
          0.8 + k * 0.05,
          0.85 + k * 0.05,
          4,
          k % 2 ? colours.white : colours.red,
          true,
        ),
      ),
    ]),
  waterTower: () =>
    merged([
      frustum(0.175, 0.175, 0, 0.62, 6, colours.waterTower, true),
      frustum(0.175, 0.5, 0.62, 0.7, 10, colours.waterTower, true),
      frustum(0.5, 0.5, 0.7, 0.93, 10, colours.waterTower, true),
      cap(0.5, 0.93, 1, 10, colours.waterTower),
    ]),
};

function farChimney(marked: boolean) {
  const parts: BufferGeometry[] = [];
  const band = (y0: number, y1: number, colour: number) =>
    parts.push(frustum(chimneyR(y0), chimneyR(y1), y0, y1, 6, colour, true));
  const top = 0.96;
  if (marked) {
    band(0, 0.66, colours.concrete);
    for (let k = 0; k < 6; k++)
      band(
        0.66 + (k * (top - 0.66)) / 6,
        0.66 + ((k + 1) * (top - 0.66)) / 6,
        k % 2 ? colours.white : colours.red,
      );
  } else band(0, top, colours.concrete);
  band(top, 1, colours.soot);
  parts.push(annulus(0, chimneyR(1), 1, 6, 0x2a2724));
  return merged(parts);
}

/** The unit shape `name` far away: its far model, or for a shape already plain (a box, a mast,
 * a crane, a lattice of four rods) the shape itself. */
export const farShapeGeometry = (name: ShapeName) => (farMakers[name] ?? makers[name])();
