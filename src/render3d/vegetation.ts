import {
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  NearestFilter,
  NearestMipmapLinearFilter,
  Group,
  Float32BufferAttribute,
  InstancedMesh,
  MeshLambertMaterial,
  Object3D,
  RepeatWrapping,
  RGBAFormat,
  SphereGeometry,
  SRGBColorSpace,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vec2 } from '../geo/vec2';
import { mix32, treeKits, type FoliageColour, type Season, type TreeKit } from '../render/lighting';
import { style } from '../render/style';
import { surfaceGrain, type Surface, type Tree } from '../render/vegetation';
import { finish } from './steps';

/** TASK-105's groundAt is wired here at merge; every tree base uses this one adapter. */
export const groundHeight: (point: Vec2) => number = () => 0;

export function surfaceTexture(surface: Surface) {
  const texture = new DataTexture(surfaceGrain(surface), 64, 64, RGBAFormat);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  // TASK-523: texel by texel, as before, but from mipmaps where a pixel spans several texels:
  // there the grain was a speckle that crawled as the camera moved.
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** TASK-341: how the trees look. `weights` is the species mix over the kits. */
export interface TreeLook {
  weights: Record<TreeKit, number>;
  season: Season;
  colour: FoliageColour;
  variation: number;
  castShadow: boolean;
  /** TASK-513: bare broadleaves in winter, autumn colours and spring blossom, each tree's tone by a
   * hash of its position. Off keeps TASK-341's trees. */
  seasonal: boolean;
}
/** The look before TASK-341: the map's round broadleaf and cone conifer in the map palette. */
export const mapLook: TreeLook = {
  weights: { round: 1, spreading: 0, columnar: 0, palm: 0, cone: 1, cypress: 0, umbrella: 0 },
  season: 'spring',
  colour: 'map',
  variation: 0.3,
  castShadow: false,
  seasonal: false,
};

/** A kit's trunk and crown, one unit tall from the ground (the instance scales it to the tree's
 * height) and one unit in crown radius. Round and cone are the map's two shapes. */
function kitGeometry(kit: TreeKit) {
  const trunk = (top: number, radius = 0.08, base = 0.11) =>
    new CylinderGeometry(radius, base, top, kit === 'palm' ? 5 : 4).translate(0, top / 2, 0);
  const sphere = (width: number, height: number, segments = 6, rings = 4) =>
    new SphereGeometry(1, segments, rings).scale(width, height, width).translate(0, 1 - height, 0);
  const cone = (radius: number, height: number) =>
    new ConeGeometry(radius, 2, 7).scale(1, height / 2, 1).translate(0, 1 - height / 2, 0);
  const parts: Record<TreeKit, () => [BufferGeometry, BufferGeometry]> = {
    // Exactly the map's shapes before TASK-341.
    round: () => [trunk(0.5), new SphereGeometry(1, 6, 4).scale(1, 0.35, 1).translate(0, 0.65, 0)],
    cone: () => [trunk(0.5), new ConeGeometry(1, 2, 7).scale(1, 0.35, 1).translate(0, 0.65, 0)],
    spreading: () => [trunk(0.55, 0.085, 0.12), sphere(1.2, 0.27, 7)],
    columnar: () => [trunk(0.3, 0.07, 0.095), sphere(0.5, 0.45, 6, 5)],
    palm: () => [trunk(0.88, 0.055, 0.08), cone(1, 0.18)],
    cypress: () => [trunk(0.2, 0.06, 0.08), cone(0.38, 0.9)],
    umbrella: () => [trunk(0.7, 0.07, 0.095), sphere(1.15, 0.18, 7)],
  };
  const [stem, crown] = parts[kit]();
  for (const [part, fill] of [
    [stem, kit === 'palm' ? style.vegetation.palmTrunk : style.vegetation.trunk],
    [crown, 0xffffff],
  ] as const) {
    const color = new Color(fill),
      colors = new Float32BufferAttribute(
        new Float32Array(part.getAttribute('position').count * 3),
        3,
      );
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
    part.setAttribute('color', colors);
  }
  const geometry = mergeGeometries([stem, crown], false)!;
  stem.dispose();
  crown.dispose();
  return geometry;
}

/** TASK-513: a deciduous kit's crown envelope (as in `kitGeometry`): where its trunk ends, the
 * crown's middle and half height, and its radius. */
const envelopes: Partial<
  Record<TreeKit, { trunk: number; middle: number; half: number; width: number }>
> = {
  round: { trunk: 0.5, middle: 0.65, half: 0.35, width: 1 },
  spreading: { trunk: 0.55, middle: 0.73, half: 0.27, width: 1.2 },
  columnar: { trunk: 0.3, middle: 0.55, half: 0.45, width: 0.5 },
};

/** TASK-513: a bare broadleaf in winter: the trunk, a leader and five limbs forking into ten twigs
 * out to the leafed crown's envelope, so the tree keeps its outline as a silhouette. Rods are
 * three-sided and open (112 triangles, the leafed round kit's 52). The instance colour is the
 * bark; the trunk a shade darker. */
export function bareGeometry(kit: TreeKit) {
  const { trunk, middle, half, width } = envelopes[kit]!;
  const up = new Vector3(0, 1, 0);
  const rod = (from: Vector3, to: Vector3, base: number, tip: number, shade = 1) => {
    const along = to.clone().sub(from);
    const geometry = new CylinderGeometry(tip, base, along.length(), 3, 1, true)
      .translate(0, along.length() / 2, 0)
      .applyQuaternion(new Quaternion().setFromUnitVectors(up, along.normalize()))
      .translate(from.x, from.y, from.z);
    const colors = new Float32Array(geometry.getAttribute('position').count * 3).fill(shade);
    return geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  };
  const stem = new CylinderGeometry(0.08, 0.11, trunk, 4).translate(0, trunk / 2, 0);
  stem.setAttribute(
    'color',
    new Float32BufferAttribute(
      new Float32Array(stem.getAttribute('position').count * 3).fill(0.85),
      3,
    ),
  );
  const fork = new Vector3(0, trunk * 0.92, 0);
  const parts = [stem, rod(fork, new Vector3(0, middle + half * 0.85, 0), 0.06, 0.015, 0.92)];
  for (let k = 0; k < 5; k++) {
    const a = (k * 2 * Math.PI) / 5 + 0.3;
    const end = new Vector3(
      Math.cos(a) * width * 0.6,
      middle + half * 0.35,
      Math.sin(a) * width * 0.6,
    );
    parts.push(rod(fork, end, 0.05, 0.02));
    const joint = fork.clone().lerp(end, 0.6);
    for (const [turn, rise] of [
      [0.45, 0.8],
      [-0.45, 0.2],
    ] as const)
      parts.push(
        rod(
          joint,
          new Vector3(
            Math.cos(a + turn) * width * 0.95,
            middle + half * rise,
            Math.sin(a + turn) * width * 0.95,
          ),
          0.025,
          0.006,
        ),
      );
  }
  const geometry = mergeGeometries(parts, false)!;
  for (const part of parts) part.dispose();
  return geometry;
}

/** A per-tree hash in [0, 1) from its position, apart from the kit's (`salt`). */
const treeHash = (tree: Tree, salt: number) =>
  mix32(
    (Math.imul(Math.round(tree.pos.x * 10), 0x9e3779b1) ^ Math.round(tree.pos.y * 10) ^ salt) >>> 0,
  ) / 4294967296;

/** The kit a tree takes: a weighted pick among the kits of its leaf type, from a hash of its
 * position, so a tree keeps its kit as long as the mix stays. */
export function treeKit(tree: Tree, weights: Record<TreeKit, number>): TreeKit {
  const needle = tree.leafType === 'needleleaved';
  const kits = treeKits.filter((k) => k.needle === needle && weights[k.kit] > 0);
  if (!kits.length) return needle ? 'cone' : 'round';
  const total = kits.reduce((sum, k) => sum + weights[k.kit], 0);
  const seed = mix32(
    (Math.imul(Math.round(tree.pos.x * 10), 0x9e3779b1) ^ Math.round(tree.pos.y * 10)) >>> 0,
  );
  let u = (seed / 4294967296) * total;
  for (const k of kits) if ((u -= weights[k.kit]) < 0) return k.kit;
  return kits[kits.length - 1]!.kit;
}

export const deciduous = (kit: TreeKit) =>
  !treeKits.find((k) => k.kit === kit)!.needle && kit !== 'palm';
/** TASK-513: whether the look draws `kit` bare (winter, seasonal, deciduous). Conifers and palms,
 * evergreen, keep their crowns. OSM's leaf_type picks the kit's leaf type; the importer keeps no
 * leaf_cycle, so the kit decides: every broadleaf kit is deciduous, as the temperate cities' street
 * and park broadleaves are. */
const bareIn = (kit: TreeKit, look: TreeLook) =>
  look.seasonal && look.season === 'winter' && deciduous(kit);

/** A kit's leaf tones (bark when bare) as sRGB hex: the Map colours, or the Natural ones by season
 * (Vivid and Muted derive from them). */
function baseTones(kit: TreeKit, look: TreeLook): readonly number[] {
  if (look.colour !== 'map') return style.foliage[kit][look.season];
  const v = style.vegetation;
  if (look.seasonal && deciduous(kit)) {
    if (look.season === 'winter') return v.bark;
    if (look.season === 'autumn') return v.autumn;
  }
  return look.season === 'winter' && deciduous(kit) ? v.twigs : v.canopy;
}

/** Tones in the look's colour style, spread by its variation (0.3 keeps the tones as they are, 0
 * gives their mean). */
function styled(base: readonly number[], look: TreeLook) {
  const colours = base.map((hex) => {
    const color = new Color(hex);
    if (look.colour === 'vivid' || look.colour === 'muted') {
      const hsl = { h: 0, s: 0, l: 0 };
      color.getHSL(hsl);
      if (look.colour === 'vivid') color.setHSL(hsl.h, Math.min(1, hsl.s * 1.35), hsl.l * 1.06);
      else color.setHSL(hsl.h, hsl.s * 0.5, Math.min(1, hsl.l * 1.08 + 0.04));
    }
    return color;
  });
  const k = look.variation / 0.3;
  if (k === 1) return colours;
  const mean = colours
    .reduce((sum, c) => sum.add(c), new Color(0, 0, 0))
    .multiplyScalar(1 / colours.length);
  return colours.map(
    (c) =>
      new Color(
        Math.max(0, mean.r + (c.r - mean.r) * k),
        Math.max(0, mean.g + (c.g - mean.g) * k),
        Math.max(0, mean.b + (c.b - mean.b) * k),
      ),
  );
}

/** TASK-513: the share of round and spreading broadleaves in blossom in spring: the cherries,
 * apples and other early-flowering fruit and ornamental trees of streets and parks, which flower
 * with or before their leaves. Columnar kits (poplars, hornbeams) flower inconspicuously. */
export const blossomShare = 0.12;
/** Trees that may blossom: the planted ones (mapped, rows, parks, streets). Woods and scrub are
 * beech, oak, hornbeam and ash, whose flowers do not colour the crown. */
const planted = (tree: Tree) => !['wood', 'scrub', 'shrub', 'hedge'].includes(tree.source);

/** Each tree's crown tone: by its index in the kit's palette (TASK-341), or with the seasonal look
 * by a hash of its position, so neighbours differ and a tree keeps its tone across rebuilds. */
export function treeTones(look: TreeLook) {
  const palettes = new Map(treeKits.map(({ kit }) => [kit, styled(baseTones(kit, look), look)]));
  const blossom = styled(style.vegetation.blossom, look);
  return (tree: Tree, kit: TreeKit, i: number) => {
    const palette = palettes.get(kit)!;
    if (!look.seasonal) return palette[i % palette.length]!;
    const pick = treeHash(tree, 0x85ebca6b);
    if (
      look.season === 'spring' &&
      (kit === 'round' || kit === 'spreading') &&
      planted(tree) &&
      treeHash(tree, 0xc2b2ae35) < blossomShare
    )
      return blossom[Math.floor(pick * blossom.length)]!;
    return palette[Math.floor(pick * palette.length)]!;
  };
}

/** Trees are drawn as kit models while the camera is nearer its target than this, else as blobs. */
export const treeDetailM = 1200;

export function buildVegetation(...args: Parameters<typeof buildVegetationSteps>) {
  return finish(buildVegetationSteps(...args));
}

/** TASK-580: what the tiled view's seasons need of the trees (src/tiled/season.ts). */
export interface VegetationOptions {
  /** Each tree's instance colour, instead of the look's tone (the tiled view packs the four
   * seasons' tones in it). */
  tone?: (tree: Tree, kit: TreeKit, i: number) => Color;
  /** Every broadleaf leafed whatever the season, and each deciduous kit's bare trees beside its
   * mesh as `bare-<kit>`, hidden, sharing its instances (its matrices and colours). */
  bareTwins?: boolean;
}

/** `buildVegetation` some thousands of trees a step (steps.ts; TASK-523, a whole focus's trees
 * made while the view draws). */
export function* buildVegetationSteps(
  trees: readonly Tree[],
  groundAt: (p: Vec2) => number = groundHeight,
  look: TreeLook = mapLook,
  options: VegetationOptions = {},
) {
  const TREES_A_STEP = 2048;
  const group = new Group(),
    natural = new Group(),
    street = new Group();
  group.add(natural, street);
  const transform = new Object3D();
  const toneOf = options.tone ?? treeTones(look);
  const details: Group[] = [],
    blobs: Group[] = [],
    meshes: InstancedMesh[] = [];
  // Each kit's trees, counted as they are picked (the two groups take every tree once).
  const counts = Object.fromEntries(treeKits.map(({ kit }) => [kit, 0])) as Record<TreeKit, number>;
  for (const [parent, generated] of [
    [natural, false],
    [street, true],
  ] as const) {
    const near = new Group(),
      far = new Group();
    parent.add(near, far);
    details.push(near);
    blobs.push(far);
    const selected = trees.filter((tree) => (tree.source === 'street') === generated);
    const kits = selected.map((tree) => treeKit(tree, look.weights));
    for (const kit of kits) counts[kit]++;
    yield 'kits';
    const blob = new InstancedMesh(
      new SphereGeometry(1, 6, 3),
      new MeshLambertMaterial(),
      selected.length,
    );
    far.add(blob);
    meshes.push(blob);
    for (let i = 0; i < selected.length; i++) {
      const tree = selected[i]!;
      const ground = groundAt(tree.pos);
      transform.position.set(tree.pos.x, ground + tree.heightM * 0.68, tree.pos.y);
      transform.scale.set(tree.crownM / 2, tree.heightM * 0.32, tree.crownM / 2);
      transform.updateMatrix();
      blob.setMatrixAt(i, transform.matrix);
      blob.setColorAt(i, toneOf(tree, kits[i]!, i));
      if (i % TREES_A_STEP === TREES_A_STEP - 1) yield 'blobs';
    }
    for (const { kit } of treeKits) {
      const crowns = selected.filter((_, i) => kits[i] === kit);
      // The map's two meshes are always built, as before TASK-341; the other kits only when used.
      if (!crowns.length && kit !== 'round' && kit !== 'cone') continue;
      const mesh = new InstancedMesh(
        bareIn(kit, look) && !options.bareTwins ? bareGeometry(kit) : kitGeometry(kit),
        new MeshLambertMaterial({ vertexColors: true }),
        crowns.length,
      );
      for (let i = 0; i < crowns.length; i++) {
        const tree = crowns[i]!;
        transform.position.set(tree.pos.x, groundAt(tree.pos), tree.pos.y);
        transform.scale.set(tree.crownM / 2, tree.heightM, tree.crownM / 2);
        transform.rotation.y = tree.heightM;
        transform.updateMatrix();
        mesh.setMatrixAt(i, transform.matrix);
        mesh.setColorAt(i, toneOf(tree, kit, i));
        if (i % TREES_A_STEP === TREES_A_STEP - 1) yield 'kits';
      }
      mesh.computeBoundingSphere();
      mesh.name = `tree-${kit}`;
      near.add(mesh);
      meshes.push(mesh);
      if (options.bareTwins && look.seasonal && deciduous(kit)) {
        const bare = new InstancedMesh(
          bareGeometry(kit),
          new MeshLambertMaterial({ vertexColors: true }),
          crowns.length,
        );
        bare.instanceMatrix = mesh.instanceMatrix;
        bare.instanceColor = mesh.instanceColor;
        bare.boundingSphere = mesh.boundingSphere;
        bare.name = `bare-${kit}`;
        bare.visible = false;
        near.add(bare);
        meshes.push(bare);
      }
    }
    blob.computeBoundingSphere();
  }
  for (const mesh of meshes) mesh.castShadow = look.castShadow;
  // Only visibility changes during camera motion; instance buffers stay immutable.
  const update = (distance: number) => {
    for (const near of details) near.visible = distance < treeDetailM;
    for (const far of blobs) far.visible = distance >= treeDetailM;
  };
  update(0);
  return {
    group,
    natural,
    street,
    update,
    counts,
    setCastShadow: (cast: boolean) => {
      for (const mesh of meshes) mesh.castShadow = cast;
    },
  };
}
