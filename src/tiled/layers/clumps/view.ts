import {
  Color,
  DataTexture,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  NearestFilter,
  Quaternion,
  RedFormat,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
  Vector4,
} from 'three';
import { LiveTiles, shared } from '../levels';
import type { LayerTile, LayerView, LayerViewContext, LayerViewModule } from '../types';
import { latticeUnit } from '../../../geo/seed';
import { treeKits, type Season } from '../../../render/lighting';
import type { Tree } from '../../../render/vegetation';
import { treeKit, treeTones } from '../../../render3d/vegetation';
import { SEASONS, seasonUniforms, standGlsl } from '../../season';
import { treeLook } from '../vegetation/look';
import { drawnTreeSquares } from '../vegetation/view';
import { CLUMPS_LAYER, unpackClumps } from './pack';

/**
 * Large regions: the far tier's tree clumps drawn (layer `vegetation-far`, pack.ts; derived into
 * a release's packs by bench/tiles-far-derive.ts). Each clump is a flattened sphere, the near
 * trees' far shape (render3d/vegetation.ts `buildVegetation`'s blobs) at the clump's size, in one
 * plain material for every tile, a tile's clumps one instanced mesh: some 1,000 to 3,000 a wooded
 * far tile, 24 triangles each within `NEAR_SHAPE_M` of the camera and 10 beyond.
 *
 * A clump's colour is the mean tone of the near trees of its mix (its conifer share), as the near
 * view draws them in the look's style and season (bare broadleaves in winter), a shade lighter or
 * darker by a hash of its place. TASK-580: its instance colour holds its conifer share, shade and a
 * hash; the shader mixes the season's tones (the four seasons' by their weights, season.ts) by them,
 * its broadleaves between their yellower and redder halves by the hash. It stands on the view's ground (the terrain's heights and its
 * trees' ground over them), and gives way where the near trees are drawn (`drawnTreeSquares`): its
 * shader folds a clump whose middle lies in such a square to a point.
 *
 * On by default in the tiled view; `&clumps=off` leaves the layer unread.
 */

/** Within this distance of the camera a tile's clumps take the finer shape. */
const NEAR_SHAPE_M = 6000;
/** A clump's colour over its trees' mean tone (linear, by channel): seen from the far tier's
 * nearest, the near trees' blobs are a pixel or two, a speckle with the shaded forest floor between
 * them, which reads as a dark olive; a clump of a few pixels is lit as one. Matched to the mean
 * colour of the Taunus woods on either side of the swap (0.25 px a metre, the Model style). */
const SHADE = new Color(0.42, 0.56, 0.22);
/** Snow on a clump, shaded as a clump is lit as one (linear). */
const SNOW_TONE = new Color(0.8 * 0.55, 0.82 * 0.55, 0.86 * 0.55);
/** The near-tree mask's side in near squares, round the first square it is given. */
const MASK_SIDE = 512;

export const clumpsOn = (search: string) => new URLSearchParams(search).get('clumps') !== 'off';

/** The look's mean tone of each leaf type's trees in `season` (the look's own without), linear: the
 * near view's (`treeTones`) over the kits its weights pick (`treeKit`), sampled on a few hundred
 * places; and the broadleaves' mean over their yellower and their redder halves (TASK-580: the
 * far clumps vary between them, as an autumn wood does). */
export function leafTones(style: 'model' | 'standard', season?: Season) {
  const look = { ...treeLook(style), ...(season && { season }) };
  const toneOf = treeTones(look);
  const out = {
    broad: new Color(0, 0, 0),
    needle: new Color(0, 0, 0),
    broadLo: new Color(0, 0, 0),
    broadHi: new Color(0, 0, 0),
  };
  const SAMPLES = 400;
  for (const leaf of ['broadleaved', 'needleleaved'] as const) {
    const sum = leaf === 'broadleaved' ? out.broad : out.needle;
    if (!treeKits.some((k) => k.needle === (leaf === 'needleleaved') && look.weights[k.kit] > 0))
      continue;
    const tones: Color[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const tree: Tree = {
        pos: { x: (i % 20) * 7.3 + 0.37 * i, y: Math.floor(i / 20) * 6.1 },
        heightM: 15,
        crownM: 6,
        leafType: leaf,
        source: 'wood',
      };
      tones.push(toneOf(tree, treeKit(tree, look.weights), i));
    }
    for (const t of tones) sum.add(t);
    sum.multiplyScalar(1 / SAMPLES);
    if (leaf === 'needleleaved') continue;
    tones.sort((a, b) => a.r - a.g - (b.r - b.g));
    const half = SAMPLES / 2;
    tones.forEach((t, i) => (i < half ? out.broadLo : out.broadHi).add(t));
    out.broadLo.multiplyScalar(1 / half);
    out.broadHi.multiplyScalar(1 / half);
  }
  return out;
}

interface ClumpTile {
  root: Group;
  mesh: InstancedMesh;
  centre: Vector3;
  /** Its corner, world x and z. */
  origin: { x: number; z: number };
}

/** The near blocks the page hides the clumps in, besides those whose near trees are drawn
 * (`hideClumpBlocks`). */
let hiddenBlocks: ((minX: number, minZ: number, sizeM: number) => boolean) | null = null;

/**
 * Hides the far tier's clumps in the near blocks (z15) for which `test` (a block's corner, world x
 * and z, and its side) is true, besides those whose near trees are drawn, which they always give
 * way in; null for none. Asked again each frame for the blocks of the clump tiles held, so a test
 * that reads the view's state as it stands needs no call when that changes.
 */
export function hideClumpBlocks(test: typeof hiddenBlocks) {
  hiddenBlocks = test;
}

function clumpsView(ctx: LayerViewContext): LayerView {
  const shapes = {
    near: shared(new SphereGeometry(1, 6, 3)),
    far: shared(new SphereGeometry(1, 5, 2)),
  };
  // The mask of near squares whose trees are drawn: a texel a square round the first one seen.
  const texture = new DataTexture(
    new Uint8Array(MASK_SIDE * MASK_SIDE),
    MASK_SIDE,
    MASK_SIDE,
    RedFormat,
    UnsignedByteType,
  );
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  const uniforms = {
    clumpMask: { value: texture },
    clumpMaskBox: { value: new Vector4(0, 0, 0, 0) },
    /** The season's tones of a broadleaf and a conifer clump, shaded (TASK-580). */
    clumpBroadLo: { value: new Color() },
    clumpBroadHi: { value: new Color() },
    clumpNeedle: { value: new Color() },
    /** Summer's broadleaf tone, which a stand still green keeps in autumn, and autumn's weight. */
    clumpGreen: { value: new Color() },
    clumpAutumn: { value: 0 },
  };
  let grid: { x: number; z: number; size: number } | null = null;
  let maskKey = '';
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      'uniform sampler2D clumpMask; uniform vec4 clumpMaskBox;\n' +
      'uniform vec3 clumpBroadLo, clumpBroadHi, clumpNeedle, clumpGreen; uniform float clumpAutumn;\n' +
      standGlsl +
      shader.vertexShader
        .replace(
          '#include <color_vertex>',
          // Its broadleaves between their yellower and redder tones by its stand and its own hash;
          // in autumn a stand still green keeps summer's (season.ts `cfStand`, as the near trees
          // and the coarse woods).
          `#include <color_vertex>
          {
            vec2 cfSt = cfStand((modelMatrix * instanceMatrix[3]).xz);
            vec3 cfBroad = mix(clumpBroadLo, clumpBroadHi, mix(instanceColor.z, cfSt.y, 0.7));
            cfBroad = mix(cfBroad, clumpGreen, clumpAutumn * (1.0 - cfSt.x));
            vColor.xyz = mix(cfBroad, clumpNeedle, instanceColor.x) * instanceColor.y;
          }`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
        {
          vec2 cfMiddle = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
          vec2 cfUv = (cfMiddle - clumpMaskBox.xy) / (clumpMaskBox.zw - clumpMaskBox.xy);
          if (all(greaterThanEqual(cfUv, vec2(0.0))) && all(lessThan(cfUv, vec2(1.0))) &&
            texture2D(clumpMask, cfUv).r > 0.5)
            transformed = vec3(0.0);
        }`,
        );
  };
  material.customProgramCacheKey = () => 'cf-clumps-seasons';
  // As the near trees take it (vegetation/view.ts): Standard's, else the Model style's; in each
  // season, shaded.
  const toneStyle = (s: string) => (s === 'standard' ? 'standard' : 'model');
  const tonesIn = (s: string) =>
    SEASONS.map((season) => {
      const t = leafTones(toneStyle(s), season);
      return {
        lo: t.broadLo.multiply(SHADE),
        hi: t.broadHi.multiply(SHADE),
        needle: t.needle.multiply(SHADE),
      };
    });
  let tones = tonesIn(ctx.look.style);
  let tonesOf = ctx.look.style;
  const live = new LiveTiles<ClumpTile>();
  const colour = new Color();
  const m = new Matrix4(),
    q = new Quaternion(),
    up = new Vector3(0, 1, 0),
    p = new Vector3(),
    s = new Vector3();

  /** The season's two tones, by its weights now. */
  const blendTones = () => {
    const w = seasonUniforms.cfSeasonW.value.toArray();
    const { clumpBroadLo: lo, clumpBroadHi: hi, clumpNeedle: needle } = uniforms;
    for (const u of [lo, hi, needle]) u.value.setRGB(0, 0, 0);
    tones.forEach((t, s) => {
      lo.value.add(colour.copy(t.lo).multiplyScalar(w[s]!));
      hi.value.add(colour.copy(t.hi).multiplyScalar(w[s]!));
      needle.value.add(colour.copy(t.needle).multiplyScalar(w[s]!));
    });
    const summer = tones[SEASONS.indexOf('summer')]!;
    uniforms.clumpGreen.value.copy(summer.lo).add(summer.hi).multiplyScalar(0.5);
    uniforms.clumpAutumn.value = w[SEASONS.indexOf('autumn')]!;
    // TASK-581: snow on the canopy, seen from far a little under half of a wood.
    const snow = 0.45 * seasonUniforms.cfSnow.value;
    if (snow > 0) for (const u of [lo, hi, needle]) u.value.lerp(SNOW_TONE, snow);
  };
  blendTones();

  /** The mask, when the blocks hidden changed: those of the tiles held whose near trees are drawn
   * or the page hides (`hideClumpBlocks`). */
  const updateMask = () => {
    if (!grid) return;
    const drawn = new Set<string>();
    drawnTreeSquares((min) =>
      drawn.add(
        `${Math.round((min.x - grid!.x) / grid!.size)},${Math.round((min.y - grid!.z) / grid!.size)}`,
      ),
    );
    const hidden: number[] = [];
    for (const t of live.all())
      for (let dj = 0; dj < 2; dj++)
        for (let di = 0; di < 2; di++) {
          const minX = t.origin.x + di * grid.size,
            minZ = t.origin.z + dj * grid.size;
          const i = Math.round((minX - grid.x) / grid.size),
            j = Math.round((minZ - grid.z) / grid.size);
          if (i < 0 || j < 0 || i >= MASK_SIDE || j >= MASK_SIDE) continue;
          if (drawn.has(`${i},${j}`) || hiddenBlocks?.(minX, minZ, grid.size))
            hidden.push(j * MASK_SIDE + i);
        }
    hidden.sort((a, b) => a - b);
    const key = hidden.join(',');
    if (key === maskKey) return;
    maskKey = key;
    const data = texture.image.data as Uint8Array;
    data.fill(0);
    for (const k of hidden) data[k] = 255;
    texture.needsUpdate = true;
  };

  return {
    objects(tile: LayerTile) {
      const set = tile.instances.clumps;
      if (!set) return [];
      const sizeM = tile.tileM!;
      // The mask's lattice: the near squares (half a far tile), round the first tile.
      if (!grid) {
        grid = { x: 0, z: 0, size: sizeM / 2 };
        grid.x = tile.origin.x - (MASK_SIDE / 2) * grid.size;
        grid.z = tile.origin.z - (MASK_SIDE / 2) * grid.size;
        uniforms.clumpMaskBox.value.set(
          grid.x,
          grid.z,
          grid.x + MASK_SIDE * grid.size,
          grid.z + MASK_SIDE * grid.size,
        );
      }
      const clumps = unpackClumps(set, tile.origin, sizeM);
      const mesh = new InstancedMesh(shapes.near, material, clumps.length);
      mesh.name = 'tree-clumps';
      const colours = new Float32Array(clumps.length * 3);
      clumps.forEach((c, i) => {
        const ground = ctx.ground.at(c.x, c.z) + c.ground;
        p.set(c.x, ground + c.top - c.depth / 2, c.z);
        q.setFromAxisAngle(up, -c.turn);
        s.set(c.a, c.depth / 2, c.b);
        mesh.setMatrixAt(i, m.compose(p, q, s));
        // Its conifer share, a shade lighter or darker by its place, and where its broadleaves
        // stand between their yellower and redder tones. TASK-706: by the basis's lattice hash of
        // where it stands (geo/seed.ts), no sine.
        colours[i * 3] = c.needle;
        colours[i * 3 + 1] = 0.9 + 0.2 * latticeUnit(c.x, c.z, 1);
        colours[i * 3 + 2] = latticeUnit(c.x, c.z, 2);
      });
      mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
      mesh.computeBoundingSphere();
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      const root = new Group().add(mesh);
      root.userData.styleRole = 'tree';
      const centre = new Vector3(tile.origin.x + sizeM / 2, 0, tile.origin.z + sizeM / 2);
      live.add({ root, mesh, centre, origin: { ...tile.origin } });
      return [root];
    },
    frame() {
      if (ctx.look.style !== tonesOf) {
        tonesOf = ctx.look.style;
        tones = tonesIn(tonesOf);
      }
      blendTones();
      updateMask();
      const eye = ctx.camera.position;
      for (const t of live.shown()) {
        t.centre.y = eye.y;
        const shape = t.centre.distanceTo(eye) < NEAR_SHAPE_M ? shapes.near : shapes.far;
        if (t.mesh.geometry !== shape) t.mesh.geometry = shape;
      }
    },
    dispose() {
      material.dispose();
      texture.dispose();
      shapes.near.dispose();
      shapes.far.dispose();
    },
  };
}

/** Large regions: the far tier's tree clumps' view, unless the page asks them off. */
export const views: LayerViewModule[] = clumpsOn(globalThis.location?.search ?? '')
  ? [{ name: CLUMPS_LAYER, grid: 'far', create: clumpsView }]
  : [];
