import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  type MeshLambertMaterialParameters,
  Quaternion,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import {
  boulderSize,
  cliffBackM,
  cliffHeightM,
  cliffSamples,
  cliffWidthM,
  isCliff,
  isLandformPoint,
  type LandformLine,
  type LandformPoint,
} from '../render/landforms';
import { mix32 } from '../render/lighting';
import type { MapPalette } from '../render/style';
import type { ContextFeature } from '../schema';
import { computeVertexNormals } from './buffers';
import { groundTier, setGroundTier } from './ground-depth';
import { drape, type Terrain } from './terrain';

// Landforms in 3D (render/landforms.ts holds what 2D shares): a cliff's rock face and the scree at
// its foot, and boulders for rocks, stones and mapped outcrops. The terrain grid (10 m) smooths a
// cliff into a ramp; the face stands where the ramp is, from the highest ground just behind the
// line down past the ground in front, and a lid over the ramp behind it hides the ramp. Where the
// ground shows less drop (flat ground, a quarry newer than the terrain, a city without terrain)
// the face adds a rock step of up to `stepM`. Everything is seeded by position, so a rebuild (or a
// tile) gives the same rock. A function of the features, the terrain and the palette, so a tile of
// the large-region view can call it on the features in its box.

/** The rock step a cliff adds over ground that does not drop. */
export const stepM = 3;
/** The scree's tone (a share of the rock's colour) and its height over the ground. */
const toeTone = 0.77;
const toeLiftM = -0.008;
/** An outcrop wider than this is a cluster of boulders. */
const clusterM = 8;
/** How far under the ground a boulder sits, as a share of its height. */
export const sunkShare = 0.25;

/** A number in [0, 1) from a position (to 0.1 m) and a salt. */
const rand = (x: number, y: number, salt: number) =>
  mix32(
    (Math.imul(Math.round(x * 10), 73856093) ^
      Math.imul(Math.round(y * 10), 19349663) ^
      Math.imul(salt, 83492791)) >>>
      0,
  ) /
  2 ** 32;

interface Point3 {
  x: number;
  y: number;
  h: number;
}

/** `f` with its low side where the terrain is low: a way mapped the wrong way round (the ground
 * clearly higher on its right) is turned. */
export function orientedCliff(f: LandformLine, terrain: Terrain): LandformLine {
  if (!terrain.grid) return f;
  const samples = cliffSamples(f.line);
  let drop = 0;
  for (const { p, n } of samples)
    drop +=
      terrain.groundAt(p.x - n.x * 4, p.y - n.y * 4) -
      terrain.groundAt(p.x + n.x * 8, p.y + n.y * 8);
  return drop / samples.length < -flipDropM ? { ...f, line: [...f.line].reverse() } : f;
}
/** The mean drop across a cliff, in metres, below which it is taken as mapped the wrong way. */
const flipDropM = 2;

/** How far the toe may reach from row `i` without folding over its neighbours', where the line
 * bends toward its low side: nine tenths of the bend's radius. */
function toeReach(samples: readonly { p: Vec2; n: Vec2 }[], i: number, closed: boolean) {
  let reach = Infinity;
  for (const j of [i - 1, i + 1]) {
    const k = closed ? (j + samples.length) % samples.length : j;
    const a = samples[i]!,
      b = samples[k];
    if (!b || k === i) continue;
    const dx = b.p.x - a.p.x,
      dy = b.p.y - a.p.y;
    // The normals close in toward the low side: offsets there meet at the bend's centre.
    if ((b.n.x - a.n.x) * dx + (b.n.y - a.n.y) * dy >= 0) continue;
    const turn = Math.acos(Math.min(1, a.n.x * b.n.x + a.n.y * b.n.y));
    if (turn > 1e-3) reach = Math.min(reach, (0.9 * Math.hypot(dx, dy)) / turn);
  }
  return reach;
}

/** Whether a point is in a building's or a water body's patch of `terrain` (cut from the ground). */
function inPatch(terrain: Terrain, x: number, y: number) {
  const areas = terrain.patchAreas;
  return Boolean(areas?.near(x, y, x, y).some((id) => areas.contains(id, { x, y })));
}

/** One cliff's rows across it, each sample's profile (the lid's back and middle, the top, the lip,
 * the foot) and its toe (the foot to the band's edge, short of where a bend toward the low side
 * would fold it), paired with the next row's. */
function cliffRows(mapped: LandformLine, terrain: Terrain) {
  const ground = (x: number, y: number) => terrain.groundAt(x, y);
  const f = orientedCliff(mapped, terrain);
  const heightM = cliffHeightM(f, terrain.grid ? ground : undefined);
  const widthM = cliffWidthM(heightM);
  const samples = cliffSamples(f.line);
  const first = f.line[0]!,
    last = f.line.at(-1)!;
  const closed = f.line.length > 3 && first.x === last.x && first.y === last.y;
  const total = samples.at(-1)!.s;
  const rows = samples.map(({ p, n, s }, i) => {
    const at = (d: number) => ({ x: p.x + n.x * d, y: p.y + n.y * d });
    const g = ground(p.x, p.y);
    // The highest ground just behind the line: the top the grid smoothed away.
    const gH = Math.max(g, ...[2, 4].map((d) => ground(p.x - n.x * d, p.y - n.y * d)));
    const top = Math.max(gH, g + Math.min(heightM, stepM)) + (rand(p.x, p.y, 1) - 0.5) * 0.5;
    // Over the last 3 m at each end of an open line the rows sink to the ground.
    const k = closed ? 1 : Math.min(1, s / 3, (total - s) / 3);
    const point = (d: number, h: number): Point3 => {
      const q = at(d);
      const below = ground(q.x, q.y) - 0.1;
      return { ...q, h: below + (h - below) * k };
    };
    // The lid slopes back to the ground over up to `cliffBackM`, gentler where the top stands
    // little above the ground behind.
    const backD = -Math.min(3 + 2 * Math.max(0, top - gH), cliffBackM);
    const back = at(backD);
    const backH = ground(back.x, back.y) - 0.1;
    const mid = at(backD / 2);
    const midH = Math.max((backH + top + 0.1) / 2, ground(mid.x, mid.y) + 0.1);
    const lipD = 0.4 + (rand(p.x, p.y, 2) - 0.5) * 0.6;
    const footJitter = (rand(p.x, p.y, 3) - 0.5) * 0.6;
    const footAt = (gF: number) => 0.8 + 0.08 * Math.max(0, top - gF) + footJitter;
    const near = at(footAt(g));
    const footD = footAt(ground(near.x, near.y));
    const foot = at(footD);
    const footH = ground(foot.x, foot.y) - 0.3;
    return {
      streak: i % 3 === 0,
      face: [
        point(backD, backH),
        point(backD / 2, midH),
        point(0, top + 0.1),
        point(lipD, top),
        point(footD, footH),
      ],
      toe: [
        at(footD),
        at(
          Math.max(
            footD + 0.2,
            Math.min(Math.max(widthM, footD + 1), toeReach(samples, i, closed)),
          ),
        ),
      ],
    };
  });
  const pairs = rows.slice(1).map((row, i) => [rows[i]!, row] as const);
  if (closed) pairs.push([rows.at(-1)!, rows[0]!]);
  return pairs;
}

/** Quads between two rows of points, as triangles facing up and out (toward the low side), each
 * with its tone from `tone(band, quad half)`; a quad whose middle is in a building or water
 * (`cut`) is left out. */
function strip(
  a: readonly Point3[],
  b: readonly Point3[],
  tone: (band: number, half: number, at: Point3) => number,
  positions: number[],
  tones: number[],
  cut: (x: number, y: number) => boolean,
) {
  for (let k = 0; k + 1 < a.length; k++) {
    const p = a[k]!,
      q = b[k]!,
      r = b[k + 1]!,
      s = a[k + 1]!;
    if (cut((p.x + q.x + r.x + s.x) / 4, (p.y + q.y + r.y + s.y) / 4)) continue;
    for (const [half, triangle] of [
      [p, r, q],
      [p, s, r],
    ].entries()) {
      const t = tone(k, half, triangle[0]!);
      for (const v of triangle) {
        positions.push(v.x, v.h, v.y);
        tones.push(t);
      }
    }
  }
}

/** The rock's material. `CF_ROCK` tells a drawn style it is bare rock, `CF_SCREE` its scree
 * (style-looks.ts). */
export function rockMaterial(parameters: MeshLambertMaterialParameters, scree = false) {
  const material = new MeshLambertMaterial(parameters);
  material.defines = scree ? { CF_ROCK: '', CF_SCREE: '' } : { CF_ROCK: '' };
  return material;
}

/** Three rock shapes: an icosphere, each vertex moved up to a quarter in or out along its radius,
 * flattened, then fitted to a unit box standing on y = 0. Flat shaded. */
export function rockShapes(): BufferGeometry[] {
  return [0, 1, 2].map((variant) => {
    const geometry = new IcosahedronGeometry(1, 1);
    const position = geometry.getAttribute('position');
    const v = new Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i);
      v.multiplyScalar(1 + (rand(v.x * 100, v.y * 100 + v.z * 7, 11 + variant) - 0.5) * 0.5);
      position.setXYZ(i, v.x, v.y * 0.7, v.z);
    }
    geometry.deleteAttribute('normal');
    geometry.deleteAttribute('uv');
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    geometry
      .translate(-(min.x + max.x) / 2, -min.y, -(min.z + max.z) / 2)
      .scale(1 / (max.x - min.x), 1 / (max.y - min.y), 1 / (max.z - min.z));
    computeVertexNormals(geometry);
    return geometry;
  });
}

export interface Boulder {
  x: number;
  y: number;
  /** The ground it is sunk into: the lowest under it. */
  base: number;
  widthM: number;
  heightM: number;
  yaw: number;
  /** Its depth across, as a share of its width. */
  depth: number;
  tone: number;
  variant: number;
}

/** A rock's or stone's boulders: one, or for a mapped outcrop wider than `clusterM` 3 to 5 packed
 * inside it, the largest in the middle. */
export function boulders(p: LandformPoint, groundAt: (x: number, y: number) => number): Boulder[] {
  const { widthM, heightM } = boulderSize(p);
  const r = (salt: number) => rand(p.pos.x, p.pos.y, salt);
  const parts: { at: Vec2; widthM: number; heightM: number }[] = [{ at: p.pos, widthM, heightM }];
  if (widthM > clusterM) {
    parts[0] = { at: p.pos, widthM: 0.6 * widthM, heightM };
    const n = 2 + Math.floor(r(20) * 3);
    for (let i = 0; i < n; i++) {
      const w = widthM * (0.3 + 0.15 * r(21 + i));
      const angle = ((i + r(31 + i) * 0.6) / n) * 2 * Math.PI;
      const reach = widthM / 2 - w / 2;
      parts.push({
        at: { x: p.pos.x + Math.cos(angle) * reach, y: p.pos.y + Math.sin(angle) * reach },
        widthM: w,
        heightM: heightM * (0.5 + 0.3 * r(41 + i)),
      });
    }
  }
  return parts.map(({ at, widthM, heightM }, i) => {
    let lowest = groundAt(at.x, at.y);
    for (let j = 0; j < 4; j++) {
      const a = (j * Math.PI) / 2;
      lowest = Math.min(
        lowest,
        groundAt(at.x + (Math.cos(a) * widthM) / 2, at.y + (Math.sin(a) * widthM) / 2),
      );
    }
    return {
      x: at.x,
      y: at.y,
      base: lowest - sunkShare * heightM,
      widthM,
      heightM,
      yaw: r(50 + i) * 2 * Math.PI,
      depth: 0.75 + 0.25 * r(60 + i),
      tone: 0.62 + 0.16 * r(70 + i),
      variant: Math.floor(r(80 + i) * 3),
    };
  });
}

export interface LandformMeshes {
  group: Group;
  /** Every cliff's lid and face in one flat-shaded mesh, coloured per vertex. */
  faces?: Mesh<BufferGeometry, MeshLambertMaterial>;
  /** The scree at the faces' feet, on the ground. */
  scree?: Mesh;
  /** The boulders, one instanced mesh a rock shape, coloured per instance. */
  boulders: InstancedMesh[];
  counts: { cliffs: number; faceVertices: number; boulders: number };
  /** Recolours the rock in another palette's (the map's appearance). */
  setPalette(palette: MapPalette): void;
}

/** The landforms of `features` on `terrain` (a terrain without a grid is flat ground at 0), in
 * `palette`'s rock colour; undefined where there are none. */
export function buildLandforms(
  features: readonly ContextFeature[],
  terrain: Terrain,
  palette: MapPalette,
): LandformMeshes | undefined {
  const cliffs = features.filter(isCliff);
  const points = features
    .filter(isLandformPoint)
    .filter((f) => f.sub === 'rock' || f.sub === 'stone');
  if (!cliffs.length && !points.length) return;
  const group = new Group();
  group.name = 'landforms';
  // Tones are shares of the rock's sRGB colour, as the eye sees them; the colours are linear.
  const rock = new Color(palette.context.ground.rock!);
  const srgb = rock.getRGB(new Color(), SRGBColorSpace);
  const shade = (t: number, into = new Color()) =>
    into.setRGB(srgb.r * t, srgb.g * t, srgb.b * t, SRGBColorSpace);
  let faces: LandformMeshes['faces'], scree: Mesh | undefined;
  if (cliffs.length) {
    const positions: number[] = [],
      tones: number[] = [];
    const toePositions: number[] = [],
      toeTones: number[] = [];
    const cut = (x: number, y: number) => inPatch(terrain, x, y);
    for (const f of cliffs) {
      for (const [a, b] of cliffRows(f, terrain)) {
        // Lid and top darker than the ground's bare rock, the face darker still and streaked on
        // every third row, each facet its own shade.
        strip(
          a.face,
          b.face,
          (band, half, at) =>
            band < 2
              ? 0.86
              : band === 2
                ? 0.78
                : (0.56 + 0.14 * rand(at.x, at.y, 5 + half)) * (a.streak ? 0.85 : 1),
          positions,
          tones,
          cut,
        );
        // The scree one tone: where a bend folds it over itself, nothing to flicker.
        const flat = (row: typeof a) => row.toe.map((q) => ({ ...q, h: 0 }));
        strip(flat(a), flat(b), () => toeTone, toePositions, toeTones, cut);
      }
    }
    const geometry = (values: number[], toneValues: number[]) => {
      const g = new BufferGeometry().setAttribute(
        'position',
        new Float32BufferAttribute(values, 3),
      );
      const colours = new Float32Array(toneValues.length * 3);
      const c = new Color();
      toneValues.forEach((t, i) => colours.set(shade(t, c).toArray(), i * 3));
      g.setAttribute('color', new Float32BufferAttribute(colours, 3));
      computeVertexNormals(g);
      return g;
    };
    faces = new Mesh(geometry(positions, tones), rockMaterial({ vertexColors: true }));
    faces.name = 'cliff faces';
    faces.castShadow = faces.receiveShadow = true;
    group.add(faces);
    // The scree lies on the ground just under the roads and paths, a layer of the context
    // ground (ground-depth.ts), cut where the ground is cut (buildings, water).
    let toe = geometry(toePositions, toeTones);
    toe = terrain.grid ? drape(toe, terrain, toeLiftM) : toe.translate(0, toeLiftM, 0);
    const material = rockMaterial({ vertexColors: true }, true);
    setGroundTier(material, groundTier.context);
    scree = new Mesh(toe, material);
    scree.name = 'scree';
    scree.receiveShadow = true;
    group.add(scree);
  }
  const placed = points.flatMap((p) => boulders(p, (x, y) => terrain.groundAt(x, y)));
  const shapes = rockShapes();
  const meshes = shapes.map((shape, variant) => {
    const list = placed.filter((b) => b.variant === variant);
    const mesh = new InstancedMesh(
      shape,
      rockMaterial({ color: 0xffffff }),
      Math.max(1, list.length),
    );
    mesh.name = 'boulders';
    mesh.count = list.length;
    const m = new Matrix4(),
      q = new Quaternion(),
      up = new Vector3(0, 1, 0),
      colour = new Color();
    list.forEach((b, i) => {
      q.setFromAxisAngle(up, b.yaw);
      m.compose(
        new Vector3(b.x, b.base, b.y),
        q,
        new Vector3(b.widthM, b.heightM, b.widthM * b.depth),
      );
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, shade(b.tone, colour));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    mesh.userData.tones = list.map((b) => b.tone);
    if (list.length) group.add(mesh);
    else shape.dispose();
    return mesh;
  });
  const boulderMeshes = meshes.filter((mesh) => mesh.count > 0);
  for (const mesh of meshes) if (!mesh.count) (mesh.material as MeshLambertMaterial).dispose();
  return {
    group,
    faces,
    scree,
    boulders: boulderMeshes,
    counts: {
      cliffs: cliffs.length,
      faceVertices: faces?.geometry.getAttribute('position').count ?? 0,
      boulders: placed.length,
    },
    setPalette(next) {
      const to = new Color(next.context.ground.rock!);
      for (const mesh of [faces, scree]) {
        if (!mesh) continue;
        const colour = mesh.geometry.getAttribute('color');
        for (let i = 0; i < colour.count; i++)
          colour.setXYZ(
            i,
            (colour.getX(i) * to.r) / rock.r,
            (colour.getY(i) * to.g) / rock.g,
            (colour.getZ(i) * to.b) / rock.b,
          );
        colour.needsUpdate = true;
      }
      rock.copy(to);
      rock.getRGB(srgb, SRGBColorSpace);
      const c = new Color();
      for (const mesh of boulderMeshes) {
        (mesh.userData.tones as number[]).forEach((t, i) => mesh.setColorAt(i, shade(t, c)));
        mesh.instanceColor!.needsUpdate = true;
      }
    },
  };
}
