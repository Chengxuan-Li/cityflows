import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshDepthMaterial,
  MeshLambertMaterial,
  RGBADepthPacking,
  Vector3,
  type Group,
  type Material,
  type Object3D,
} from 'three';
import { branchedGeometry, branchedKits } from './branched-trees';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { style } from '../render/style';
import type { TreeKit } from '../render/lighting';

// The model city's trees (docs/decisions/2026-12-09-model-city-style.md): soft, lumpy crowns of
// a few noise-displaced lobes, darker underneath and lighter on top. Each is a twin of a kit
// mesh in `vegetation.ts` that shares its instance matrices and colours, so it stands exactly
// where the kit tree stands, takes the season's colour, and shows with the kit trees' level of
// detail. The style shows the twins and hides the kits; every other style the other way round.

/** Lobes of a crown in the kit's unit envelope: centre (x, y, z) and radius, y up from the
 * ground in tree heights, x and z in crown radii; `flat` is a lobe's height over its width in
 * those units, as the kit's own crown (vegetation.ts) has it. */
const lobes: Partial<Record<TreeKit, { flat: number; at: [number, number, number, number][] }>> = {
  // round: the map's crown spans 0.3 to 1.0 of the height, one crown radius wide.
  round: {
    flat: 0.42,
    at: [
      [0.0, 0.64, 0.0, 0.78],
      [0.5, 0.6, 0.2, 0.55],
      [-0.45, 0.58, -0.3, 0.56],
      [-0.1, 0.78, 0.38, 0.5],
      [0.15, 0.55, -0.5, 0.5],
    ],
  },
  spreading: {
    flat: 0.33,
    at: [
      [0.0, 0.76, 0.0, 0.8],
      [0.7, 0.72, 0.1, 0.6],
      [-0.65, 0.74, -0.25, 0.62],
      [0.05, 0.8, 0.65, 0.55],
    ],
  },
  columnar: {
    flat: 0.5,
    at: [
      [0.0, 0.6, 0.0, 0.48],
      [0.05, 0.82, 0.05, 0.4],
      [-0.03, 0.38, -0.04, 0.42],
    ],
  },
  umbrella: {
    flat: 0.24,
    at: [
      [0.0, 0.84, 0.0, 0.75],
      [0.65, 0.82, 0.2, 0.55],
      [-0.6, 0.83, -0.2, 0.57],
    ],
  },
};

/** A smooth pseudo-random field over space, for the lobes' lumps. */
function lumps(p: Vector3, seed: number) {
  const s = (x: number) => Math.sin(x * 1.7 + seed) * 0.5 + 0.5;
  return (
    s(p.x * 3.1 + p.y * 1.3) * s(p.y * 2.7 - p.z * 1.9 + 2.1) * 0.6 +
    s(p.z * 4.3 + p.x * 2.2 + 4.7) * 0.4
  );
}

function lobe(cx: number, cy: number, cz: number, r: number, flat: number, seed: number) {
  // Lumps are displaced in the lobe's own frame before the envelope stretches it, so a crown
  // stretched tall by the instance stays round in its parts.
  let g: BufferGeometry = new IcosahedronGeometry(1, 2);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.getAttribute('position'),
    p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    p.multiplyScalar(0.9 + 0.17 * lumps(p, seed));
    // A touch wider than the kit's crown: the model city's trees read as full, round clumps.
    pos.setXYZ(i, (cx + p.x * r) * 1.55, cy + p.y * r * flat, (cz + p.z * r) * 1.55);
  }
  g.computeVertexNormals();
  return g;
}

const cache = new Map<TreeKit, BufferGeometry>();

/** A kit's puffy crown and its trunk, in the kit's unit (one tree height tall, one crown radius
 * wide), with vertex colour: the trunk's own, and the crown shaded from underneath to the top. */
export function crownGeometry(kit: TreeKit) {
  const cached = cache.get(kit);
  if (cached) return cached;
  const { flat, at } = lobes[kit]!;
  const parts = at.map(([x, y, z, r], i) => lobe(x, y, z, r, flat, i * 2.3 + kit.length));
  const trunk = new CylinderGeometry(0.06, 0.1, 0.62, 5).translate(0, 0.31, 0);
  trunk.deleteAttribute('uv');
  const trunkColour = new Color(style.vegetation.trunk);
  const paint = (g: BufferGeometry, colour: (y: number, inward: number) => Color) => {
    const pos = g.getAttribute('position'),
      normal = g.getAttribute('normal');
    const colors = new Float32Array(pos.count * 3);
    const c = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      c.set(pos.getX(i), 0, pos.getZ(i));
      const radial = c.length() > 1e-4 ? c.normalize() : c.set(0, 0, 0);
      const inward = -(radial.x * normal.getX(i) + radial.z * normal.getZ(i));
      colour(pos.getY(i), inward).toArray(colors, i * 3);
    }
    g.setAttribute('color', new Float32BufferAttribute(colors, 3));
  };
  const crownColour = new Color();
  for (const g of parts)
    paint(g, (y, inward) => {
      // Darker underneath and inside the clump, light on the crown.
      const top = Math.min(1, Math.max(0, (y - 0.35) / 0.6));
      const k = (0.55 + 0.55 * top) * (1 - 0.22 * Math.max(0, inward));
      return crownColour.setScalar(k);
    });
  paint(trunk, () => trunkColour);
  const geometry = mergeGeometries([trunk, ...parts], false)!;
  for (const g of [trunk, ...parts]) g.dispose();
  geometry.computeBoundingSphere();
  cache.set(kit, geometry);
  return geometry;
}

/** The kits that get a puffy twin: the broadleaves. Conifers' twins are their tiers of boughs
 * (`crownTwins`); palms keep their shape. */
export const puffyKits = new Set<TreeKit>(Object.keys(lobes) as TreeKit[]);

export interface CrownTwins {
  /** Shows the model city's trees (true) or the kit trees (false). */
  show(puffy: boolean): void;
  /** Draws the trees within `radiusM` of `centre` (x east, y the world's z) branched; 0: none. */
  focus(centre: { x: number; y: number }, radiusM: number): void;
  /** The trees drawn branched now (for tests and the canvas dataset). */
  readonly branched: number;
  /** TASK-580, with `seasonal` twins: whether the broadleaves' leafed crowns show, and their bare
   * trees (both while the season fades); kept for `show`. */
  setLeaves(leafed: boolean, bare: boolean): void;
  dispose(): void;
}

/** Makes a material skip the instances within `near` (x, y: centre; z: radius, 0 for none) of
 * the centre, by their instance position, so the branched trees stand there alone. */
function skipNear<M extends Material>(material: M, near: { value: Vector3 }) {
  const previous = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    shader.uniforms.cfNear = near;
    shader.vertexShader =
      'uniform vec3 cfNear;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
#ifdef USE_INSTANCING
  if (cfNear.z > 0.0 && distance(instanceMatrix[3].xz, cfNear.xy) < cfNear.z)
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
#endif`,
      );
  };
  material.customProgramCacheKey = () => 'cf-skip-near';
  return material;
}

/** GLSL for the leaf clumps (style-looks.ts, the model city's `tree`): a hash and the nearest of
 * the jittered cells round `p`, as (its centre, its hash) and the gap to the second nearest. */
const leafGlsl = `
float cfLeafHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
vec4 cfLeafCell(vec3 p, out float gap) {
  vec3 i = floor(p);
  float d1 = 9.0, d2 = 9.0;
  vec4 best = vec4(0.0);
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 c = i + vec3(float(x), float(y), float(z));
    float h = cfLeafHash(c);
    vec3 at = c + 0.15 + 0.7 * vec3(h, cfLeafHash(c + 7.1), cfLeafHash(c + 3.7));
    float d = length(at - p);
    if (d < d1) { d2 = d1; d1 = d; best = vec4(at, h); } else if (d < d2) d2 = d;
  }
  gap = d2 - d1;
  return best;
}`;

/** Gives a tree material each tree's own seed and size for the model city's leaf colour and clumps
 * (style-looks.ts `tree`): `vCfTree` is the tree's base in the world and a hash of it, `vCfSize`
 * its crown radius and height. `needle` marks a conifer's leaves; `lumpy` moves a puffy crown's
 * surface in and out by the seed, so no two trees of a kit share a silhouette. A depth material
 * takes `lumpy` too, so the shadows keep the shapes. */
export function leafy<M extends Material>(
  material: M,
  needle: boolean,
  lumpy: boolean,
  depth = false,
) {
  const previous = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    shader.vertexShader =
      `varying vec4 vCfTree;\nvarying vec2 vCfSize;\n${leafGlsl}\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 cfO = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float cfSeed = cfLeafHash(vec3(mod(floor(cfO.xz * 2.0), 4096.0), 0.5));
  vCfTree = vec4(cfO, cfSeed);
  vCfSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
  ${
    lumpy
      ? `// The crown, not the trunk: out along the crown from its middle, by a smooth field.
  if (position.y > 0.62 || dot(position.xz, position.xz) > 0.03) {
    vec3 cfD = normalize(vec3(position.x, (position.y - 0.66) * 2.4, position.z) + 1e-5);
    vec3 cfP = position * vec3(1.6, 3.2, 1.6) + cfSeed * 37.0;
    vec3 cfI = floor(cfP), cfF = fract(cfP);
    cfF = cfF * cfF * (3.0 - 2.0 * cfF);
    float cfN = mix(mix(mix(cfLeafHash(cfI), cfLeafHash(cfI + vec3(1, 0, 0)), cfF.x),
                        mix(cfLeafHash(cfI + vec3(0, 1, 0)), cfLeafHash(cfI + vec3(1, 1, 0)), cfF.x), cfF.y),
                    mix(mix(cfLeafHash(cfI + vec3(0, 0, 1)), cfLeafHash(cfI + vec3(1, 0, 1)), cfF.x),
                        mix(cfLeafHash(cfI + vec3(0, 1, 1)), cfLeafHash(cfI + vec3(1, 1, 1)), cfF.x), cfF.y), cfF.z);
    transformed += cfD * (cfN - 0.45) * 0.2 * vec3(1.0, 0.45, 1.0);
  }`
      : ''
  }
#endif`,
      );
    if (!depth)
      shader.fragmentShader =
        `#define CF_LEAFY\n#define CF_LEAF_NEEDLE ${needle ? '1' : '0'}\nvarying vec4 vCfTree;\nvarying vec2 vCfSize;\n${leafGlsl}\n` +
        shader.fragmentShader;
  };
  material.customProgramCacheKey = () => `${key}-cf-leafy-${+needle}${+lumpy}${+depth}`;
  return material;
}

/** Adds a puffy twin beside each broadleaf kit mesh under `vegetation` (named `tree-<kit>` by
 * `buildVegetation`), and a branched tree for the kits near the camera. In winter the
 * broadleaves are bare: no puffy twins, and the branched trees are bare too.
 *
 * TASK-580, `seasonal` (the tiled view's seasons; `buildVegetation`'s `bareTwins`): the
 * broadleaves are leafed (`bare` false) and each deciduous kit's bare trees (`bare-<kit>`) stand
 * beside it, with a bare branched tree beside the leafed one near the camera; `setLeaves` says which
 * show. */
export function crownTwins(vegetation: Group, bare: boolean, seasonal = false): CrownTwins {
  const near = { value: new Vector3(0, 0, 0) };
  type Kit = {
    source: InstancedMesh;
    twin?: InstancedMesh;
    detail?: InstancedMesh;
    /** With `seasonal`: the kit's bare trees, and their branched trees near the camera. */
    bare?: InstancedMesh;
    bareDetail?: InstancedMesh;
    /** The source's own depth material before, put back on dispose. */
    depth: Material | undefined;
    material: Material;
  };
  const kits: Kit[] = [];
  vegetation.traverse((o: Object3D) => {
    const kit = o.name.startsWith('tree-') ? (o.name.slice(5) as TreeKit) : undefined;
    if (!kit || !(o as InstancedMesh).isInstancedMesh) return;
    const source = o as InstancedMesh;
    const entry: Kit = {
      source,
      depth: source.customDepthMaterial,
      material: source.material as Material,
    };
    const needle = kit === 'cone' || kit === 'cypress';
    const depth = (lumpy = false) =>
      leafy(
        skipNear(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }), near),
        needle,
        lumpy,
        true,
      );
    const puffy = !bare && puffyKits.has(kit);
    const bareTwin = seasonal
      ? (source.parent?.children.find((c) => c.name === `bare-${kit}`) as InstancedMesh | undefined)
      : undefined;
    if (bareTwin) {
      entry.bare = bareTwin;
      if (branchedKits.has(kit)) {
        // As the city's bare kits: the model city skips the near ones, branched there.
        skipNear(bareTwin.material as Material, near);
        bareTwin.customDepthMaterial = depth();
      }
    }
    if (puffy || needle) {
      // A conifer's twin is its branched tree, a tier of boughs light enough to draw at any
      // distance the kits draw.
      const twin = new InstancedMesh(
        puffy ? crownGeometry(kit) : branchedGeometry(kit, false),
        leafy(skipNear(new MeshLambertMaterial({ vertexColors: true }), near), needle, puffy),
        source.count,
      );
      twin.instanceMatrix = source.instanceMatrix;
      twin.instanceColor = source.instanceColor;
      twin.count = source.count;
      twin.castShadow = source.castShadow;
      twin.receiveShadow = source.receiveShadow;
      twin.boundingSphere = source.boundingSphere;
      twin.customDepthMaterial = depth(puffy);
      twin.name = `crowns-${kit}`;
      twin.visible = false;
      entry.twin = twin;
    } else if (branchedKits.has(kit)) {
      // The kit itself is what the model city draws away from the camera: it skips the near ones.
      skipNear(entry.material, near);
      entry.material.needsUpdate = true;
      source.customDepthMaterial = depth();
    }
    if (branchedKits.has(kit) && source.count > 0) {
      const leaved = !bare || needle;
      const material = new MeshLambertMaterial({ vertexColors: true });
      const detail = new InstancedMesh(
        branchedGeometry(kit, !leaved),
        leaved ? leafy(material, needle, false) : material,
        source.count,
      );
      detail.count = 0;
      detail.castShadow = source.castShadow;
      detail.receiveShadow = source.receiveShadow;
      if (source.instanceColor)
        detail.instanceColor = new InstancedBufferAttribute(
          new Float32Array(source.instanceColor.array.length),
          3,
        );
      detail.frustumCulled = false;
      detail.name = `branched-${kit}`;
      detail.visible = false;
      entry.detail = detail;
      if (bareTwin) {
        const bareDetail = new InstancedMesh(
          branchedGeometry(kit, true),
          new MeshLambertMaterial({ vertexColors: true }),
          source.count,
        );
        bareDetail.instanceMatrix = detail.instanceMatrix;
        bareDetail.instanceColor = detail.instanceColor;
        bareDetail.count = 0;
        bareDetail.castShadow = source.castShadow;
        bareDetail.receiveShadow = source.receiveShadow;
        bareDetail.frustumCulled = false;
        bareDetail.name = `branched-bare-${kit}`;
        bareDetail.visible = false;
        entry.bareDetail = bareDetail;
      }
    }
    kits.push(entry);
  });
  for (const { source, twin, detail, bareDetail } of kits) {
    if (twin) source.parent!.add(twin);
    if (detail) source.parent!.add(detail);
    if (bareDetail) source.parent!.add(bareDetail);
  }
  let shown = false;
  let leafed = true,
    bareShown = false;
  let branched = 0;
  const focused = { x: NaN, y: NaN, r: 0 };
  const refill = (centre: { x: number; y: number }, r: number) => {
    branched = 0;
    for (const { source, detail, bareDetail } of kits) {
      if (!detail) continue;
      const from = source.instanceMatrix.array,
        to = detail.instanceMatrix.array as Float32Array;
      const colourFrom = source.instanceColor?.array,
        colourTo = detail.instanceColor?.array as Float32Array | undefined;
      let n = 0;
      if (r > 0)
        for (let i = 0; i < source.count; i++) {
          const dx = from[i * 16 + 12]! - centre.x,
            dz = from[i * 16 + 14]! - centre.y;
          if (dx * dx + dz * dz >= r * r) continue;
          for (let k = 0; k < 16; k++) to[n * 16 + k] = from[i * 16 + k]!;
          if (colourFrom && colourTo)
            for (let k = 0; k < 3; k++) colourTo[n * 3 + k] = colourFrom[i * 3 + k]!;
          n++;
        }
      detail.count = n;
      if (bareDetail) bareDetail.count = n;
      detail.instanceMatrix.needsUpdate = true;
      if (detail.instanceColor) detail.instanceColor.needsUpdate = true;
      branched += n;
    }
    near.value.set(centre.x, centre.y, r);
  };
  return {
    show(puffy) {
      shown = puffy;
      for (const { source, twin, detail, bare: bareTwin, bareDetail } of kits) {
        // With seasonal twins, a deciduous kit's leafed crowns only while it has leaves.
        const leaves = !bareTwin || leafed;
        source.visible = (!puffy || !twin) && leaves;
        if (twin) {
          twin.visible = puffy && leaves;
          twin.castShadow = source.castShadow;
        }
        if (detail) {
          detail.visible = puffy && leaves;
          detail.castShadow = source.castShadow;
        }
        if (bareTwin) {
          bareTwin.visible = bareShown;
          bareTwin.castShadow = source.castShadow;
        }
        if (bareDetail) {
          bareDetail.visible = puffy && bareShown;
          bareDetail.castShadow = source.castShadow;
        }
      }
      if (!puffy && near.value.z > 0) {
        refill(focused, 0);
        focused.r = 0;
      }
    },
    focus(centre, radiusM) {
      const r = shown ? radiusM : 0;
      const moved = Math.hypot(centre.x - focused.x, centre.y - focused.y);
      if (r === focused.r && (r === 0 || moved < 25)) return;
      focused.x = centre.x;
      focused.y = centre.y;
      focused.r = r;
      refill(centre, r);
    },
    get branched() {
      return branched;
    },
    setLeaves(on, off) {
      leafed = on;
      bareShown = off;
    },
    dispose() {
      for (const { source, twin, detail, depth, bare: bareTwin, bareDetail } of kits) {
        bareDetail?.removeFromParent();
        if (bareDetail) {
          (bareDetail.material as Material).dispose();
          bareDetail.dispose();
        }
        if (bareTwin?.customDepthMaterial) bareTwin.customDepthMaterial.dispose();
        source.visible = true;
        twin?.removeFromParent();
        if (twin) {
          (twin.material as Material).dispose();
          twin.customDepthMaterial?.dispose();
        }
        detail?.removeFromParent();
        if (detail) {
          (detail.material as Material).dispose();
          detail.dispose();
        }
        if (source.customDepthMaterial !== depth) {
          source.customDepthMaterial?.dispose();
          source.customDepthMaterial = depth;
        }
      }
      near.value.set(0, 0, 0);
      kits.length = 0;
    },
  };
}
