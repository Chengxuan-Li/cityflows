import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  NearestFilter,
  RedFormat,
  Sphere,
  UnsignedByteType,
  Vector3,
  Vector4,
  type Material,
  type Object3D,
  type Scene,
} from 'three';
import { FAR_WATER_STENCIL, groundFootprint, skipWater } from '../../../render3d/water';
import {
  patch,
  setWaterWind,
  lightBreeze,
  waterMaterial,
  waterUniforms,
} from '../../../render3d/water-shader';
import { toBufferGeometry, type PlainMesh } from '../../geometry3d';
import type { LayerTile, LayerView, LayerViewContext, LayerViewModule, StyleRole } from '../types';
import {
  FAR_WATER,
  NEAR_WATER,
  SHORE_CELL_M,
  type FarWaterExtra,
  type LevelBox,
  type NearWaterExtra,
} from './tile';
import { createReflection, reflectedRoles, type WaterReflector } from './reflection';

/**
 * Tiled region, phase D: the water's views (build.ts makes their tiles), drawn as the app's 3D
 * view draws its water (scene.ts `attachWater`, `addFarWater`, `addPierFeet`, `applyWater`,
 * `updateWater`; water.ts, water-shader.ts):
 *
 * - each tile's banks (the body's Lambert vertex colours, double-sided), its footprint (the stencil
 *   mark the ground skips, render order 1: `groundFootprint`), its reflective surface
 *   (`waterMaterial` in the palette's water colour, double-sided; `setWaterWind` for the clear
 *   day's light breeze, the waves by the page's clock, held still for a viewer who prefers
 *   reduced motion), the wet line on its quays and the bridge piers' feet;
 * - the far water (2 km, every square in reach) gives way where a near tile's water is shown: a
 *   mask of a texel a near tile (as `focus-tiles.ts` is for the far layer, but of this layer's own
 *   tiles shown, so neither a hole nor double water shows while a tile loads), in place of the
 *   app's focus box (`setFarWaterFocus`); its footprint marks the stencil's far bit;
 * - the drawn styles' water reads metres to the bank (`waterShore`): each near tile's own grid,
 *   by its own uniforms; the far water has none (48 m, open water), as the app's beyond its focus;
 * - the parts' roles as `Scene3D.styleParts` gives them: banks `surroundings` (far banks too),
 *   surface `water`, wet line `other`, piers' feet `deck`, footprints `other`;
 * - the reflection (reflection.ts): the app's planar reflection, drawn when a surface first draws
 *   in a frame.
 */

const PIER_COLOUR = 0x95a29c;

interface Shared {
  palette: LayerViewContext['look']['palette'];
  banks: MeshLambertMaterial;
  wet: MeshLambertMaterial;
  feet: MeshLambertMaterial;
  feetBox: BoxGeometry;
  footprint: Material;
  far: { banks: MeshLambertMaterial; surface: MeshLambertMaterial; footprint: Material };
  /** The near tiles' water shown, a texel a tile (`NEAR_GRID` a side from `nearOrigin`). */
  mask: { texture: DataTexture; box: { value: Vector4 }; origin: { x: number; z: number } | null };
  near: Map<string, { i: number; j: number; roots: Object3D[]; levels: LevelBox[] }>;
  far2: Map<string, { roots: Object3D[]; levels: LevelBox[] }>;
  reflection: WaterReflector;
  reduced: boolean;
  users: number;
  /** The scene's roots looked at, and the ground materials made to skip the water. */
  seen: WeakSet<Object3D>;
  skipping: WeakSet<Material>;
}

/** The mask's cells a side (500 m each: 64 km). */
const NEAR_GRID = 128;
const NEAR_M = 500;

const shared = new WeakMap<Scene, Shared>();

function sharedOf(ctx: LayerViewContext): Shared {
  let s = shared.get(ctx.scene);
  if (s) {
    s.users++;
    return s;
  }
  const palette = ctx.look.palette;
  const wall = new Color(palette.context.waterWall);
  const footprint = groundFootprint(new BufferGeometry()).material;
  const farFootprint = groundFootprint(new BufferGeometry()).material;
  // Its own bit only, so the near water's mark stays (water.ts `buildFarWater`).
  farFootprint.stencilRef = farFootprint.stencilWriteMask = FAR_WATER_STENCIL;
  const texture = new DataTexture(
    new Uint8Array(NEAR_GRID * NEAR_GRID),
    NEAR_GRID,
    NEAR_GRID,
    RedFormat,
    UnsignedByteType,
  );
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  const mask = { texture, box: { value: new Vector4(0, 0, 0, 0) }, origin: null };
  const farSurface = waterMaterial(palette.context.water);
  farSurface.side = DoubleSide;
  const far = {
    banks: new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
    surface: farSurface,
    footprint: farFootprint,
  };
  for (const material of Object.values(far)) cutNear(material, mask);
  s = {
    palette,
    banks: new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }),
    wet: new MeshLambertMaterial({ color: wall.multiplyScalar(0.35), side: DoubleSide }),
    feet: new MeshLambertMaterial({ color: PIER_COLOUR }),
    feetBox: new BoxGeometry(1.2, 1, 1.2),
    footprint,
    far,
    mask,
    near: new Map(),
    far2: new Map(),
    reflection: createReflection(ctx),
    reduced:
      typeof window !== 'undefined' &&
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    users: 1,
    seen: new WeakSet(),
    skipping: new WeakSet(),
  };
  // The far water's shore: none (open water), as the app's beyond its focus's grid.
  waterUniforms.waterShore.value = null;
  waterUniforms.waterShoreRect.value.set(0, 0, 0, 0);
  shared.set(ctx.scene, s);
  // For the page's tests (`window.cityflowsWater`).
  if (import.meta.env.MODE === 'test')
    (window as unknown as { cityflowsWater: unknown }).cityflowsWater = {
      scene: ctx.scene,
      near: s.near,
      far: s.far2,
      reflections: () => s.reflection.draws(),
    };
  return s;
}

/** The far water is cut away where a near tile's water is shown (`mask`), as water.ts `cutFocus`
 * cuts it to the focus's box. */
function cutNear(material: Material, mask: Shared['mask']) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.uniforms.waterNearTiles = { value: mask.texture };
    shader.uniforms.waterNearBox = mask.box;
    shader.vertexShader =
      'varying vec2 vNearWater;\n' +
      patch(
        shader.vertexShader,
        '#include <project_vertex>',
        '#include <project_vertex>\nvNearWater = (modelMatrix * vec4(transformed, 1.0)).xz;',
      );
    shader.fragmentShader =
      'uniform sampler2D waterNearTiles; uniform vec4 waterNearBox; varying vec2 vNearWater;\n' +
      patch(
        shader.fragmentShader,
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        {
          vec2 nearUv = (vNearWater - waterNearBox.xy) / (waterNearBox.zw - waterNearBox.xy);
          if (all(greaterThanEqual(nearUv, vec2(0.0))) && all(lessThan(nearUv, vec2(1.0))) &&
              texture2D(waterNearTiles, nearUv).r > 0.5)
            discard;
        }`,
      );
  };
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => `${key}-tiled-far`;
}

/** A decoded mesh as a geometry placed at the tile's corner, its bounds the tile's, its arrays let
 * go once uploaded (as the 3D view's tiles'). */
function geometryOf(plain: PlainMesh, tile: LayerTile, keep: string[] = []) {
  const geometry = toBufferGeometry(plain);
  // Its bounds the tile's (no pass over the positions), from the tile's corner.
  if (tile.box) {
    const { min, max } = tile.box;
    geometry.boundingBox = new Box3(
      new Vector3(min[0] - tile.origin.x, min[1], min[2] - tile.origin.z),
      new Vector3(max[0] - tile.origin.x, max[1], max[2] - tile.origin.z),
    );
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
  }
  for (const [name, attribute] of Object.entries(geometry.attributes))
    if (!keep.includes(name)) release(attribute as BufferAttribute);
  if (geometry.index) release(geometry.index);
  return geometry;
}

function release(attribute: BufferAttribute) {
  attribute.onUpload(function (this: { array: unknown }) {
    this.array = null;
  });
}

function place<T extends Object3D>(object: T, tile: LayerTile, role: StyleRole): T {
  object.position.set(tile.origin.x, 0, tile.origin.z);
  object.userData.styleRole = role;
  object.userData.water = true;
  object.matrixAutoUpdate = false;
  object.updateMatrix();
  object.raycast = () => {};
  return object;
}

/** The reflective surface: its normals up, its waves for the clear day's breeze. */
function surfaceGeometry(plain: PlainMesh, tile: LayerTile) {
  const geometry = geometryOf(plain, tile, ['fetch', 'wave']);
  const count = geometry.getAttribute('position').count;
  const normals = new Int8Array(count * 3);
  for (let v = 0; v < count; v++) normals[v * 3 + 1] = 127;
  geometry.setAttribute('normal', new BufferAttribute(normals, 3, true));
  geometry.setAttribute('wave', new BufferAttribute(new Float32Array(count * 2), 2));
  const fetch = geometry.getAttribute('fetch');
  geometry.userData.fetch = fetch.array;
  geometry.deleteAttribute('fetch');
  setWaterWind(geometry, lightBreeze);
  delete geometry.userData.fetch;
  release(geometry.getAttribute('wave') as BufferAttribute);
  return geometry;
}

function nearObjects(s: Shared, tile: LayerTile): Object3D[] {
  const extra = tile.extra as NearWaterExtra;
  const roots: Object3D[] = [];
  const m = tile.meshes;
  if (m.banks) {
    const banks = place(new Mesh(geometryOf(m.banks, tile), s.banks), tile, 'surroundings');
    banks.name = 'water';
    banks.receiveShadow = true;
    roots.push(banks);
  }
  if (m.footprint) {
    const footprint = place(new Mesh(geometryOf(m.footprint, tile), s.footprint), tile, 'other');
    footprint.renderOrder = 1;
    footprint.name = 'water footprint';
    roots.push(footprint);
  }
  if (m.surface) {
    const material = waterMaterial(s.palette.context.water);
    material.side = DoubleSide;
    if (extra.shore) {
      const bytes = tile.instances.shore!.metres!.array as Uint8Array;
      const texture = new DataTexture(bytes, extra.shore, extra.shore, RedFormat, UnsignedByteType);
      texture.magFilter = texture.minFilter = LinearFilter;
      texture.unpackAlignment = 1;
      texture.needsUpdate = true;
      const size = extra.shore * SHORE_CELL_M;
      const shore = { value: texture },
        rect = { value: new Vector4(tile.origin.x, tile.origin.z, 1 / size, 1 / size) };
      const base = material.onBeforeCompile;
      material.onBeforeCompile = (shader, renderer) => {
        base.call(material, shader, renderer);
        shader.uniforms.waterShore = shore;
        shader.uniforms.waterShoreRect = rect;
      };
      material.addEventListener('dispose', () => texture.dispose());
    }
    // The tile's own material goes with it (the view disposes the geometries only).
    const dispose = () => material.dispose();
    const surface = place(new Mesh(surfaceGeometry(m.surface, tile), material), tile, 'water');
    surface.name = 'water surface';
    surface.receiveShadow = true;
    surface.addEventListener('removed', dispose);
    s.reflection.watch(surface);
    roots.push(surface);
  }
  if (m.wet) {
    const wet = place(new Mesh(geometryOf(m.wet, tile), s.wet), tile, 'other');
    wet.name = 'water contact line';
    roots.push(wet);
  }
  const spots = tile.instances.feet?.spot?.array;
  if (spots?.length) {
    const count = spots.length / 4;
    const feet = new InstancedMesh(s.feetBox, s.feet, count);
    const matrix = new Matrix4();
    for (let k = 0; k < count; k++) {
      const x = spots[k * 4]!,
        z = spots[k * 4 + 1]!,
        bottom = spots[k * 4 + 2]!,
        top = spots[k * 4 + 3]!;
      matrix.makeScale(1, top - bottom, 1).setPosition(x, (bottom + top) / 2, z);
      feet.setMatrixAt(k, matrix);
    }
    feet.computeBoundingSphere();
    feet.userData.styleRole = 'deck' satisfies StyleRole;
    feet.userData.water = true;
    feet.name = 'pier feet';
    feet.castShadow = feet.receiveShadow = true;
    feet.raycast = () => {};
    roots.push(feet);
  }
  return roots;
}

function farObjects(s: Shared, tile: LayerTile): Object3D[] {
  const roots: Object3D[] = [];
  const m = tile.meshes;
  if (m.banks) {
    const banks = place(new Mesh(geometryOf(m.banks, tile), s.far.banks), tile, 'surroundings');
    banks.name = 'far water';
    banks.receiveShadow = true;
    roots.push(banks);
  }
  if (m.surface) {
    // The footprint: the surface's triangles at the ground's level (water.ts `buildFarWater`).
    const p = m.surface.attributes.position!.array;
    const flat = new Float32Array(p.length);
    for (let k = 0; k < p.length; k += 3) {
      flat[k] = p[k]!;
      flat[k + 1] = -0.04;
      flat[k + 2] = p[k + 2]!;
    }
    const footprint = place(
      new Mesh(
        geometryOf(
          {
            attributes: { position: { array: flat, itemSize: 3, normalized: false } },
            index: m.surface.index.slice(),
          },
          tile,
        ),
        s.far.footprint,
      ),
      tile,
      'other',
    );
    footprint.renderOrder = 1;
    footprint.name = 'far water footprint';
    roots.push(footprint);
    const surface = place(new Mesh(surfaceGeometry(m.surface, tile), s.far.surface), tile, 'water');
    surface.name = 'far water surface';
    surface.receiveShadow = true;
    s.reflection.watch(surface);
    roots.push(surface);
  }
  return roots;
}

/**
 * scene.ts `applyWater`: while the water shows, the ground under it (the base plain, the flat
 * context ground) skips its footprints, so the lowered banks and surface show through: each new
 * root of the scene drawn as `ground` or `surroundings` (not the water's own banks) gets
 * `skipWater` once (a no-op without a stencil buffer). Better done by whoever makes those
 * materials, before their variants: see the report.
 */
function groundSkips(scene: Scene, s: Shared) {
  for (const root of scene.children) {
    if (s.seen.has(root)) continue;
    s.seen.add(root);
    // The base plain (look.ts) by its name, the layers' by their role.
    const role =
      (root.userData.styleRole as StyleRole | undefined) ??
      (root.name === 'ground' ? 'ground' : undefined);
    if (root.userData.water || (role !== 'ground' && role !== 'surroundings')) continue;
    const material = (root as Partial<Mesh>).material;
    for (const m of [material ?? []].flat())
      if (!s.skipping.has(m)) {
        s.skipping.add(m);
        if (m.stencilWrite) continue;
        skipWater(m);
        // A drawn style's variant made before is a copy without it: dropped, to be made again
        // (style-pass.ts forgets a material's variants when it is disposed).
        m.dispose();
      }
  }
}

/** The near tile (i, j) of a key `<i>_<j>`. */
const cellOf = (key: string) => key.split('_').map(Number) as [number, number];

function nearView(ctx: LayerViewContext): LayerView {
  const s = sharedOf(ctx);
  const shownBefore = new Set<string>();
  return {
    objects(tile) {
      const [i, j] = cellOf(tile.key);
      const mask = s.mask;
      if (!mask.origin) {
        mask.origin = { x: tile.origin.x - i * NEAR_M, z: tile.origin.z - j * NEAR_M };
        mask.box.value.set(
          mask.origin.x,
          mask.origin.z,
          mask.origin.x + NEAR_GRID * NEAR_M,
          mask.origin.z + NEAR_GRID * NEAR_M,
        );
      }
      const roots = nearObjects(s, tile);
      reflectedRoles(roots);
      s.near.set(tile.key, {
        i,
        j,
        roots,
        levels: (tile.extra as NearWaterExtra).levels,
      });
      for (const root of roots)
        root.addEventListener('removed', () => {
          if (s.near.get(tile.key)?.roots === roots && !roots.some((r) => r.parent))
            s.near.delete(tile.key);
        });
      return roots;
    },
    frame(frame) {
      // The waves by the page's clock (held still for a viewer who prefers reduced motion).
      waterUniforms.waterTime.value = s.reduced ? 0 : ctx.time.value;
      groundSkips(ctx.scene, s);
      // The far water gives way where a near tile's water is shown.
      const data = s.mask.texture.image.data as Uint8Array;
      let changed = false;
      const now = new Set<string>();
      for (const [key, entry] of s.near) {
        const on = entry.roots.some((r) => r.visible && !!r.parent);
        if (!on || entry.i < 0 || entry.j < 0 || entry.i >= NEAR_GRID || entry.j >= NEAR_GRID)
          continue;
        now.add(key);
        if (!shownBefore.has(key)) {
          data[entry.j * NEAR_GRID + entry.i] = 255;
          changed = true;
        }
      }
      for (const key of shownBefore)
        if (!now.has(key)) {
          const [i, j] = cellOf(key);
          data[j * NEAR_GRID + i] = 0;
          changed = true;
        }
      shownBefore.clear();
      for (const key of now) shownBefore.add(key);
      if (changed) s.mask.texture.needsUpdate = true;
      const levels: LevelBox[] = [];
      for (const key of now) levels.push(...s.near.get(key)!.levels);
      if (!levels.length)
        for (const entry of s.far2.values())
          if (entry.roots.some((r) => r.visible && !!r.parent)) levels.push(...entry.levels);
      s.reflection.frame(frame, levels);
    },
    dispose() {
      release2(s, ctx);
    },
  };
}

function farView(ctx: LayerViewContext): LayerView {
  const s = sharedOf(ctx);
  return {
    objects(tile) {
      const roots = farObjects(s, tile);
      reflectedRoles(roots);
      s.far2.set(tile.key, { roots, levels: (tile.extra as FarWaterExtra).levels });
      for (const root of roots)
        root.addEventListener('removed', () => {
          if (s.far2.get(tile.key)?.roots === roots && !roots.some((r) => r.parent))
            s.far2.delete(tile.key);
        });
      return roots;
    },
    dispose() {
      release2(s, ctx);
    },
  };
}

function release2(s: Shared, ctx: LayerViewContext) {
  if (--s.users > 0) return;
  shared.delete(ctx.scene);
  for (const material of [s.banks, s.wet, s.feet, s.footprint, ...Object.values(s.far)])
    material.dispose();
  s.feetBox.dispose();
  s.mask.texture.dispose();
  s.reflection.dispose();
}

/** Tiled region, phase D: the water layers' views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [
  { name: NEAR_WATER, grid: 'near', create: nearView },
  { name: FAR_WATER, grid: 'ground', create: farView },
];
