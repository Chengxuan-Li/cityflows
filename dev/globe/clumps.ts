// Prototype (not for main): what stands for the near detail's trees away from the camera. The model
// crown (some 860 triangles) is drawn within a distance of the camera only; beyond it a
// tree is a low crown of the same outline, and beyond that a wood is clumps, one for the trees
// round each point of a jittered lattice (`treeBands`, levels.ts). The clumps are learnt from
// Frankfurt's far tier, src/tiled/layers/clumps/build.ts on origin/claude/a2-round2.
//
// A tree does not move when its level changes: everything is read from the instances the model
// crowns are drawn with (src/render3d/vegetation.ts and crowns.ts). A low crown takes its tree's
// matrix and colour to the bit, and the crowns' own material, whose shader takes a tree's green and
// lumps from where its instance stands.
import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Vector3,
  type Object3D,
} from 'three';
import { latticeUnit } from '../../src/geo/seed';
import type { Vec2 } from '../../src/geo/vec2';
import { TREE_MARGIN_M, treeBands } from './levels';
import { WORLD, tileFrame, type TileFrame } from './overture';

/** The lattice's step, metres. */
export const CLUMP_M = 28;
/** Plants lower than this (vines, heath, low scrub) are low crowns in the clumps' band too: they stand
 * in rows on bare ground, which nothing else would colour. Past the model crowns' band they cast no
 * shadow: it would be a pixel or two, and a hillside of vines is some 50,000 plants. */
const LEAST_HEIGHT_M = 2.5;
/** A lattice point's trees become a clump this share nearer or farther than the band's edge, by a hash
 * of the point, so that the edge is a loose belt and no line. */
export const CLUMP_BELT = 0.15;
/** A tree is within this of its lattice point, metres, also where the nearest is its neighbour
 * unit's. */
export const CLUMP_REACH_M = 2.5 * CLUMP_M;
/** A stand has this many trees at least, and its crowns cover this share of the clump that would
 * take their place. Trees that stand apart (a park's, a garden's) stay single low crowns. */
const STAND_TREES = 3,
  STAND_COVER = 0.4;

/** The lattice's rows are laid in belts of the world, each this many units high (64 zoom-14 tiles).
 * A belt has one step, a whole number of units: 28 m at its middle, within 2 % elsewhere at 50
 * degrees. A tile's own scale would give another lattice in the next row of tiles. */
const BELT = 2 ** 18;
const steps = new Map<number, number>();
function stepOf(belt: number) {
  let step = steps.get(belt);
  if (step === undefined) {
    const z = Math.log2(WORLD / BELT);
    step = Math.max(1, Math.round(CLUMP_M / tileFrame({ z, x: 0, y: belt }).mPerUnit));
    steps.set(belt, step);
  }
  return step;
}

export interface LatticePoint {
  key: string;
  ux: number;
  uy: number;
  /** 0 to 1, a hash of its place. */
  chance: number;
}

/** The ground of a unit of near detail (a tile, or a quarter of it), units. */
export interface Extent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
/** That of a tile, or of one of its four quarters (`quarterAt`, quarters.ts). */
export function extentOf({ tile }: TileFrame, block = 0, blocks = 1): Extent {
  const span = WORLD / 2 ** tile.z / (blocks === 1 ? 1 : 2);
  const minX = tile.x * (WORLD / 2 ** tile.z) + (block & 1) * span,
    minY = tile.y * (WORLD / 2 ** tile.z) + (block >> 1) * span;
  return { minX, minY, maxX: minX + span, maxY: minY + span };
}
const holds = ({ minX, minY, maxX, maxY }: Extent, x: number, y: number) =>
  x >= minX && x < maxX && y >= minY && y < maxY;

/** The point of the clumps' lattice nearest to a point of the world, of those on `own` ground. So each
 * point gathers trees for one unit alone, and there are as many clumps along the edge of two units as
 * inside them. */
export function latticePoint(ux: number, uy: number, own?: Extent): LatticePoint {
  const belt = Math.floor(uy / BELT);
  const step = stepOf(belt),
    top = belt * BELT,
    rows = Math.ceil(BELT / step);
  const column = Math.floor(ux / step),
    row = Math.floor((uy - top) / step);
  let best: { x: number; y: number; c: number; line: number } | undefined,
    nearest = Infinity;
  for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++)
    for (let c = column - 1; c <= column + 1; c++) {
      // Jittered within its cell, by a hash of the cell's place in the world.
      const line = belt * BELT + r;
      const x = (c + 0.15 + 0.7 * latticeUnit(c, line, 1)) * step,
        y = top + (r + 0.15 + 0.7 * latticeUnit(c, line, 2)) * step;
      // One of the neighbour's only where there is none of its own.
      const apart = (x - ux) ** 2 + (y - uy) ** 2 + (own && !holds(own, x, y) ? WORLD : 0);
      if (apart < nearest) {
        nearest = apart;
        best = { x, y, c, line };
      }
    }
  const { x, y, c, line } = best!;
  return { key: `${c}/${line}`, ux: x, uy: y, chance: latticeUnit(c, line, 3) };
}

/** A shape turned round the y axis: rings of `sides` points from the bottom up, each turned half a
 * side from the one below, closed by a point at `top` and at `bottom` where they are given. */
interface Ring {
  y: number;
  radius: (angle: number) => number;
  shade: readonly [number, number, number];
}
type Tip = Pick<Ring, 'y' | 'shade'>;
function turned(
  sides: number,
  rings: readonly Ring[],
  top?: Tip,
  bottom?: Tip,
  axis: Vec2 = { x: 0, y: 0 },
) {
  const position: number[] = [],
    colour: number[] = [],
    index: number[] = [];
  rings.forEach(({ y, radius, shade }, r) => {
    for (let i = 0; i < sides; i++) {
      const angle = ((i + r / 2) / sides) * 2 * Math.PI;
      const out = radius(angle);
      position.push(axis.x + Math.cos(angle) * out, y, axis.y + Math.sin(angle) * out);
      colour.push(...shade);
    }
  });
  const at = (r: number, i: number) => r * sides + (i % sides);
  for (let r = 0; r + 1 < rings.length; r++)
    for (let i = 0; i < sides; i++)
      index.push(
        at(r, i),
        at(r + 1, i),
        at(r, i + 1),
        at(r, i + 1),
        at(r + 1, i),
        at(r + 1, i + 1),
      );
  const close = ({ y, shade }: Tip, r: number, up: boolean) => {
    const tip = position.length / 3;
    position.push(axis.x, y, axis.y);
    colour.push(...shade);
    for (let i = 0; i < sides; i++)
      index.push(...(up ? [at(r, i), tip, at(r, i + 1)] : [at(r, i), at(r, i + 1), tip]));
  };
  if (top) close(top, rings.length - 1, true);
  if (bottom) close(bottom, 0, false);
  return { position, colour, index };
}

function geometryOf(...parts: ReturnType<typeof turned>[]) {
  const position: number[] = [],
    colour: number[] = [],
    index: number[] = [];
  for (const part of parts) {
    const first = position.length / 3;
    position.push(...part.position);
    colour.push(...part.colour);
    index.push(...part.index.map((i) => i + first));
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colour, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Within this of the axis a crown's vertices are its trunk's (crown radii; a trunk is at most 0.12
 * wide, a crown at least 0.38). */
const TRUNK = 0.15;
/** The most a low crown may have. */
const LOW_TRIANGLES = 40;
const CROWN_SIDES = 5;
/** Where a low crown has its rings, as shares of the crown's height. The lowest goes down to where
 * the crown is widest if that is lower still, as a conifer's and a palm's is. */
const CROWN_RINGS = [0.2, 0.5, 0.8];
/** A shape of five sides is this much narrower than the round one its corners lie on, on average
 * over the directions it is seen from. */
const ROUND = (2 * Math.PI) / (2 * CROWN_SIDES * Math.sin(Math.PI / CROWN_SIDES));

const lowCrowns = new WeakMap<BufferGeometry, BufferGeometry>();

/** A crown of 36 triangles in place of a kit's, trunk included, in the same unit (one tree height
 * tall, one crown radius wide): as tall, as wide at each height, and shaded as the kit's vertices
 * are there. A kit that is as light itself (the palm) stays. */
export function lowCrown(model: BufferGeometry): BufferGeometry {
  const made = lowCrowns.get(model);
  if (made) return made;
  const position = model.getAttribute('position'),
    colour = model.getAttribute('color');
  const corners = model.index?.count ?? position.count;
  if (corners / 3 <= LOW_TRIANGLES) return model;
  const out = (i: number) => Math.hypot(position.getX(i), position.getZ(i));
  const crown: number[] = [],
    trunk: number[] = [];
  let top = -Infinity,
    bottom = Infinity;
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    top = Math.max(top, y);
    if (out(i) > TRUNK) {
      crown.push(i);
      bottom = Math.min(bottom, y);
    } else trunk.push(i);
  }
  const tall = top - bottom;
  const shadeOf = (vertices: readonly number[]): [number, number, number] => {
    const sum: [number, number, number] = [0, 0, 0];
    for (const i of vertices) {
      sum[0] += colour.getX(i) / vertices.length;
      sum[1] += colour.getY(i) / vertices.length;
      sum[2] += colour.getZ(i) / vertices.length;
    }
    return sum;
  };
  /** The crown's vertices within `reach` of a height; the nearest one where there is none. */
  const near = (y: number, reach: number) => {
    const found = crown.filter((i) => Math.abs(position.getY(i) - y) <= reach);
    if (found.length) return found;
    const apart = (i: number) => Math.abs(position.getY(i) - y);
    return [crown.reduce((a, b) => (apart(b) < apart(a) ? b : a))];
  };
  /** Where the crown's faces cross a height: points round its outline there, and inside it. */
  const across = (y: number) => {
    const points: Vec2[] = [];
    const corner = (k: number) => model.index?.getX(k) ?? k;
    for (let k = 0; k < corners; k++) {
      const a = corner(k),
        b = corner(k % 3 === 2 ? k - 2 : k + 1);
      const [ya, yb] = [position.getY(a), position.getY(b)];
      if (Math.min(ya, yb) > y || Math.max(ya, yb) < y) continue;
      const t = ya === yb ? 0 : (y - ya) / (yb - ya);
      const point = {
        x: position.getX(a) + t * (position.getX(b) - position.getX(a)),
        y: position.getZ(a) + t * (position.getZ(b) - position.getZ(a)),
      };
      if (Math.hypot(point.x, point.y) > TRUNK) points.push(point);
    }
    return points;
  };
  const widest = position.getY(crown.reduce((a, b) => (out(b) > out(a) ? b : a)));
  const rings = CROWN_RINGS.map((share, r): Ring => {
    const y = r ? bottom + share * tall : Math.min(bottom + share * tall, widest);
    // A ring stands for the crown a tenth of its height either way (a conifer's boughs lie in
    // tiers), the lowest for its widest there.
    const outlines = [-0.1, -0.05, 0, 0.05, 0.1]
      .map((d) => across(y + d * tall))
      .filter((outline) => outline.length);
    return {
      y,
      radius: (angle) => {
        // How far the outline reaches that way.
        const reach = outlines.map((outline) =>
          Math.max(...outline.map((p) => p.x * Math.cos(angle) + p.y * Math.sin(angle))),
        );
        return ROUND * (r ? reach.reduce((a, b) => a + b, 0) / reach.length : Math.max(...reach));
      },
      shade: shadeOf(near(y, 0.1 * tall)),
    };
  });
  const bark = shadeOf(trunk.filter((i) => position.getY(i) <= bottom));
  const stem = (y: number, radius: number): Ring => ({ y, radius: () => radius, shade: bark });
  const low = geometryOf(
    turned(3, [stem(0, 0.11), stem(rings[0]!.y, 0.08)]),
    turned(
      CROWN_SIDES,
      rings,
      { y: top, shade: shadeOf(near(top, 0.1 * tall)) },
      { y: bottom, shade: shadeOf(near(bottom, 0.1 * tall)) },
    ),
  );
  lowCrowns.set(model, low);
  return low;
}

const grey = (shade: number): [number, number, number] => [shade, shade, shade];
const wide = (radius: number) => () => radius;
let hump: BufferGeometry | undefined;
/** A clump is three humps of 12 triangles, each an instance of its own that stands on the ground under
 * it, so that a clump follows a hillside. (One shape that leans with the slope is lit wrongly: the
 * leaves' shader lights a crown as an egg over its foot, and takes all that is lower for its shaded
 * underside.) A hump is about one unit in radius and one tall. Its foot goes deep under the ground, for
 * the lower side of a slope.
 *
 * A hump is as wide as a few crowns, so its lit and its shaded side show from where those of single
 * crowns run into one green. Its flanks are light and its normals look up for that, by as much as gives
 * a wood 3 km away the mean colour and nearly the contrast of its single trees. */
function humpShape() {
  if (hump) return hump;
  hump = geometryOf(
    turned(
      4,
      [
        { y: -1, radius: wide(1.15), shade: grey(0.8) },
        { y: 0.65, radius: wide(0.86), shade: grey(1.1) },
      ],
      { y: 1, shade: grey(1) },
    ),
  );
  const normal = hump.getAttribute('normal');
  const n = new Vector3();
  for (let i = 0; i < normal.count; i++) {
    n.fromBufferAttribute(normal, i);
    n.y += HUMP_UP;
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  return hump;
}
/** How much of straight up is added to a hump's normals, of their own length. */
const HUMP_UP = 2;
/** The humps of a clump: how tall each is, and how far from its middle and how wide, of its radius. */
const HUMPS = [1, 0.93, 0.86],
  HUMP_OUT = 0.46,
  HUMP_WIDE = 0.68;

/** Where the frame the trees stand in lies: the tile's, and what the detail's own is off it
 * (`offset`, detail.ts). */
export interface TreePlace {
  frame: TileFrame;
  offset: Vec2;
  /** The ground of the unit the trees are of; without it they gather to any point of the lattice. */
  own?: Extent;
}

export interface TreeStandIns {
  /** What to draw in place of the trees given. */
  group: Group;
  /** Trees drawn as model crowns and as low crowns, and the clumps. */
  counts: Record<keyof typeof treeBands, number>;
  /** The trees that the clumps stand for: with the two kinds of crowns, all there are. */
  gathered: number;
  /** What was chosen, for the next call on the same trees. */
  choice: TreeChoice;
  /** Frees what was made for `group`: its meshes and low crowns. The model crowns' geometry and all
   * materials belong to the trees given, and the humps' one shape stays for every tile. A later
   * call may share the low crowns: they are uploaded again when they are next drawn. */
  dispose(): void;
}

/** Which trees were drawn as what, so that one near the edge of a band stays as it is. */
export interface TreeChoice {
  /** 1 for a tree drawn as its model crown, in the order of the trees given. */
  near: Uint8Array;
  /** The lattice points (`LatticePoint.key`) past the clumps' edge. */
  clumps: ReadonlySet<string>;
}

/** The trees gathered to a point of the lattice, weighted by the area of their crowns. */
interface Stand {
  trees: { source: number; i: number }[];
  weight: number;
  x: number;
  y: number;
  z: number;
  xx: number;
  zz: number;
  xz: number;
  xy: number;
  zy: number;
  height: number;
  tallest: number;
  crown: number;
  needle: number;
  colour: [number, number, number];
}

/** The steepest ground a clump is laid on. */
const MOST_SLOPE = 1;
/** Trees spread less than this to one side, as in a row, do not say how the ground lies there
 * (metres; it is added to their variance). */
const LEAST_SPREAD_M = 1;

/** The slope of the plane nearest to points, by the variances of their places and those with their
 * heights. */
function slopeOf(vxx: number, vzz: number, vxz: number, vxy: number, vzy: number) {
  const xx = vxx + LEAST_SPREAD_M ** 2,
    zz = vzz + LEAST_SPREAD_M ** 2;
  const by = xx * zz - vxz * vxz;
  const alongX = (vxy * zz - vzy * vxz) / by,
    alongZ = (vzy * xx - vxy * vxz) / by;
  const k = Math.min(1, MOST_SLOPE / Math.max(1e-9, Math.hypot(alongX, alongZ)));
  return { alongX: alongX * k, alongZ: alongZ * k };
}

const isNeedle = (mesh: InstancedMesh) => /-(cone|cypress)$/.test(mesh.name);

/** Instances to draw, as a mesh fills them. */
class Instances {
  readonly matrices: number[] = [];
  readonly colours: number[] = [];
  get count() {
    return this.matrices.length / 16;
  }
  /** The mesh, drawn as `like` is. */
  mesh(name: string, geometry: BufferGeometry, like: InstancedMesh) {
    const mesh = new InstancedMesh(geometry, like.material, 0);
    mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(this.matrices), 16);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(this.colours), 3);
    mesh.count = this.count;
    mesh.name = name;
    mesh.castShadow = like.castShadow;
    mesh.receiveShadow = like.receiveShadow;
    if (like.customDepthMaterial) mesh.customDepthMaterial = like.customDepthMaterial;
    mesh.computeBoundingSphere();
    return mesh;
  }
}

/** Where the camera is: units, and metres over the ground. */
export interface Eye {
  ux: number;
  uy: number;
  heightM: number;
}

/** The trees under `vegetation` by their distance from the camera (`eye`), which is to say by their size
 * on the screen: near it as they are, then low crowns, then clumps. `vegetation` is the group of
 * `buildVegetation` once `crownTwins` chose what shows, and stays as it is; the crowns are found by their
 * names there, and what else is in the group is left out. With the choice of the call `before` on the
 * same trees, what is within `TREE_MARGIN_M` of the edge of its band stays as it was.
 *
 * A clump has its trees' mean colour, but each of its humps one tree's green under the style pass:
 * `leafy` takes half of the green's range from a hash of where the instance stands. Their mean green
 * would take a shader of their own. */
export function standInTrees(
  vegetation: Object3D,
  { frame, offset, own }: TreePlace,
  eye: Eye,
  before?: TreeChoice,
): TreeStandIns {
  const sources: InstancedMesh[] = [];
  vegetation.traverseVisible((object) => {
    const mesh = object as InstancedMesh;
    if (mesh.isInstancedMesh && mesh.count > 0 && /^(tree|crowns)-/.test(mesh.name))
      sources.push(mesh);
  });
  // Every low crown now, needed or not: a later call may come once the model crowns' arrays have gone
  // to the GPU (unpack.ts).
  const lowShapes = sources.map((mesh) => lowCrown(mesh.geometry));
  const near = sources.map(() => new Instances()),
    low = sources.map(() => new Instances()),
    plants = sources.map(() => new Instances());
  const copy = (to: Instances[], source: number, i: number) => {
    const { instanceMatrix, instanceColor } = sources[source]!;
    for (let k = 0; k < 16; k++) to[source]!.matrices.push(instanceMatrix.array[i * 16 + k]!);
    for (let k = 0; k < 3; k++) to[source]!.colours.push(instanceColor?.array[i * 3 + k] ?? 1);
  };
  const metresFrom = (ux: number, uy: number) =>
    Math.hypot((ux - eye.ux) * frame.mPerUnit, (uy - eye.uy) * frame.mPerUnit, eye.heightM);
  const total = sources.reduce((sum, mesh) => sum + mesh.count, 0);
  const was = before?.near.length === total ? before : undefined;
  const choice = { near: new Uint8Array(total), clumps: new Set<string>() };
  /** The edge of a band for what was on its near side (true) or its far one before. */
  const edge = (metres: number, inside: boolean | undefined) =>
    inside === undefined ? metres : metres + (inside ? TREE_MARGIN_M : -TREE_MARGIN_M);
  const stands = new Map<string, Stand>();
  /** Nearer than this no tree can be of a clump. */
  const leastClump = treeBands.clump.from * (1 - CLUMP_BELT) - TREE_MARGIN_M - CLUMP_REACH_M;

  let tree = -1;
  sources.forEach((mesh, source) => {
    const m = mesh.instanceMatrix.array,
      needle = isNeedle(mesh);
    for (let i = 0; i < mesh.count; i++) {
      tree++;
      const o = i * 16;
      const x = m[o + 12]!,
        z = m[o + 14]!;
      const ux = frame.cx + (x + offset.x) / frame.mPerUnit,
        uy = frame.cy + (z + offset.y) / frame.mPerUnit;
      const metres = metresFrom(ux, uy);
      if (metres < edge(treeBands['model-crown'].to, was && was.near[tree] === 1)) {
        choice.near[tree] = 1;
        copy(near, source, i);
        continue;
      }
      if (m[o + 5]! < LEAST_HEIGHT_M) {
        copy(plants, source, i);
        continue;
      }
      // By the lattice's point, not the tree: a stand is a clump as a whole or not at all, so a
      // clump keeps its shape as the camera moves.
      const point = metres > leastClump && latticePoint(ux, uy, own);
      if (
        !point ||
        metresFrom(point.ux, point.uy) <
          edge(
            treeBands.clump.from * (1 + CLUMP_BELT * (2 * point.chance - 1)),
            was && !was.clumps.has(point.key),
          )
      ) {
        copy(low, source, i);
        continue;
      }
      choice.clumps.add(point.key);
      const height = m[o + 5]!;
      let stand = stands.get(point.key);
      if (!stand) {
        stand = {
          trees: [],
          weight: 0,
          x: 0,
          y: 0,
          z: 0,
          xx: 0,
          zz: 0,
          xz: 0,
          xy: 0,
          zy: 0,
          height: 0,
          tallest: 0,
          crown: 0,
          needle: 0,
          colour: [0, 0, 0],
        };
        stands.set(point.key, stand);
      }
      const crown = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!),
        w = Math.PI * crown * crown;
      stand.trees.push({ source, i });
      stand.weight += w;
      stand.x += w * x;
      const y = m[o + 13]!;
      stand.y += w * y;
      stand.z += w * z;
      stand.xx += w * x * x;
      stand.zz += w * z * z;
      stand.xz += w * x * z;
      stand.xy += w * x * y;
      stand.zy += w * z * y;
      stand.height += w * height;
      stand.tallest = Math.max(stand.tallest, height);
      stand.crown += crown;
      if (needle) stand.needle += w;
      for (let k = 0; k < 3; k++)
        stand.colour[k]! += w * (mesh.instanceColor?.array[i * 3 + k] ?? 1);
    }
  });

  // A clump is drawn as the trees that make up most of it: broadleaves, or conifers.
  const clumps = { broad: new Instances(), needle: new Instances() };
  let clumpCount = 0,
    gathered = 0;
  for (const stand of stands.values()) {
    const w = stand.weight;
    const x = stand.x / w,
      y = stand.y / w,
      z = stand.z / w,
      crown = stand.crown / stand.trees.length;
    // The ellipse of their spread: a spread even over a length has a variance of its square over
    // twelve, so half the length is the root of three times the variance.
    const vxx = stand.xx / w - x * x,
      vzz = stand.zz / w - z * z,
      vxz = stand.xz / w - x * z;
    const mean = (vxx + vzz) / 2,
      off = Math.hypot((vxx - vzz) / 2, vxz);
    const a = Math.sqrt(3 * Math.max(0, mean + off)) + crown,
      b = Math.sqrt(3 * Math.max(0, mean - off)) + crown;
    if (stand.trees.length < STAND_TREES || w < STAND_COVER * Math.PI * a * b) {
      for (const { source, i } of stand.trees) copy(low, source, i);
      continue;
    }
    const turn = 0.5 * Math.atan2(2 * vxz, vxx - vzz),
      c = Math.cos(turn),
      s = Math.sin(turn);
    const height = stand.height / w;
    const tall = height + 0.25 * (stand.tallest - height);
    const into = stand.needle > w / 2 ? clumps.needle : clumps.broad;
    clumpCount++;
    gathered += stand.trees.length;
    const colour = stand.colour.map((sum) => sum / w);
    // Each hump stands on the plane through the trees' feet.
    const { alongX, alongZ } = slopeOf(vxx, vzz, vxz, stand.xy / w - x * y, stand.zy / w - z * y);
    HUMPS.forEach((share, k) => {
      const angle = ((k + 0.2) / HUMPS.length) * 2 * Math.PI;
      const outA = Math.cos(angle) * HUMP_OUT * a,
        outB = Math.sin(angle) * HUMP_OUT * b;
      const dx = outA * c - outB * s,
        dz = outA * s + outB * c;
      const wideA = HUMP_WIDE * a,
        wideB = HUMP_WIDE * b;
      into.matrices.push(c * wideA, 0, s * wideA, 0, 0, tall * share, 0, 0);
      into.matrices.push(-s * wideB, 0, c * wideB, 0);
      into.matrices.push(x + dx, y + alongX * dx + alongZ * dz, z + dz, 1);
      into.colours.push(...colour);
    });
  }

  const group = new Group();
  const counts = { 'model-crown': 0, 'low-crown': 0, clump: clumpCount };
  sources.forEach((mesh, source) => {
    const [full, plain, lowest] = [near[source]!, low[source]!, plants[source]!];
    if (full.count) group.add(full.mesh(mesh.name, mesh.geometry, mesh));
    if (plain.count)
      group.add(plain.mesh(mesh.name.replace(/^(tree|crowns)/, 'low'), lowShapes[source]!, mesh));
    counts['model-crown'] += full.count;
    if (lowest.count) {
      const name = mesh.name.replace(/^(tree|crowns)/, 'plants');
      const drawn = lowest.mesh(name, lowShapes[source]!, mesh);
      drawn.castShadow = false;
      group.add(drawn);
    }
    counts['low-crown'] += plain.count + lowest.count;
  });
  for (const [kind, made] of Object.entries(clumps)) {
    if (!made.count) continue;
    // The painted leaves of a crown twin where there is one: a palm, and a bare tree, has none.
    const alike = sources.filter((mesh) => isNeedle(mesh) === (kind === 'needle'));
    const like = alike.find((mesh) => mesh.name.startsWith('crowns-')) ?? alike[0]!;
    group.add(made.mesh(`clumps-${kind}`, humpShape(), like));
  }
  return {
    group,
    counts,
    gathered,
    choice,
    dispose() {
      const theirs = new Set(sources.map((mesh) => mesh.geometry));
      for (const mesh of group.children as InstancedMesh[]) {
        mesh.dispose();
        if (mesh.geometry !== hump && !theirs.has(mesh.geometry)) mesh.geometry.dispose();
      }
    },
  };
}
