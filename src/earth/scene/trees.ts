/** The trees of the plain town in one of the app's scenes: the app's own kits (render3d/vegetation.ts,
 * crowns.ts, branched-trees.ts), at three distances from what the camera looks at. Near they are the ones
 * the app draws of a bundled city's; further off a trunk under one simple crown of the same outline, for
 * there are a hundred thousand of them. */
import {
  type BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Float32BufferAttribute,
  type Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  MeshDepthMaterial,
  MeshLambertMaterial,
  RGBADepthPacking,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createGeoReference,
  localToLonLat,
  lonLatToLocal,
  type GeoReference,
} from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { TreeKit } from '../../render/lighting';
import { style } from '../../render/style';
import { branchedGeometry, branchedKits } from '../../render3d/branched-trees';
import { crownGeometry, leafy, puffyKits } from '../../render3d/crowns';
import { bareGeometry, kitGeometry } from '../../render3d/vegetation';
import { fill, type Lie, type Picked } from './instances';

/** A place in some frame as the same numbers for every frame: by it a tree has its kit and its tone, so
 * that it keeps them as the full piece comes over it. Its kit is picked by tenths of these, whole metres. */
export function treePlace(geo: GeoReference) {
  return (pos: Vec2): Vec2 => {
    const { lon, lat } = localToLonLat(geo, pos);
    const at = lonLatToLocal(WORLD_FRAME, { lon, lat });
    return { x: at.x / 10, y: at.y / 10 };
  };
}
const WORLD_FRAME = createGeoReference({ lon: 0, lat: 0 });

/** The trees of one kit: a matrix and a colour each, as the app has them for its kit's mesh. */
export interface Planting {
  kit: TreeKit;
  /** In leaf, as twigs in winter, or in the map's plain shape, as the app draws the kit then. */
  form: 'leaf' | 'bare' | 'plain';
  /** Up close its branches have no leaves. */
  twigs: boolean;
  /** So many of them, the first, stand in every style; the rest are the groves and what grows on the
   * banks, which only some styles have. */
  own: number;
  matrices: Float32Array;
  colours: Float32Array;
}

type Shape = Pick<Planting, 'kit' | 'form' | 'twigs'>;

/** What the app draws of a kit in a season (crowns.ts `crownTwins`). */
export function shapeOf(kit: TreeKit, winter: boolean, seasonal: boolean): Shape {
  if (needle(kit)) return { kit, form: 'leaf', twigs: false };
  if (!winter) return { kit, form: puffyKits.has(kit) ? 'leaf' : 'plain', twigs: false };
  const sheds = seasonal && kit !== 'palm' && kit !== 'umbrella';
  return { kit, form: sheds ? 'bare' : 'plain', twigs: true };
}
const needle = (kit: TreeKit) => kit === 'cone' || kit === 'cypress';
/** The same kit in the styles that keep the map's shapes: bare or whole, without lobes and boughs. */
const mapShape = ({ kit, form }: Shape): Shape => ({
  kit,
  form: form === 'bare' ? 'bare' : 'plain',
  twigs: false,
});

/** Within how far of what the camera looks at the trees have branches, and further out the app's crowns,
 * metres, from a camera so far from it: the first as Scene3D has it for the city's own trees. */
export function reachOf(awayM: number) {
  const branched = awayM < 700 ? Math.min(320, Math.max(140, awayM * 0.9)) : 0;
  const crowns = awayM < 1200 ? Math.min(700, Math.max(260, awayM * 1.15)) : 0;
  return { branched, crowns };
}
/** They are chosen again once the camera looks so far from where it did, metres. */
const MOVED_M = 25;

/** The app's shape of a kit, a trunk and a crown one high on a crown of radius one. */
const nearShape = ({ kit, form }: Shape) =>
  form === 'bare'
    ? bareGeometry(kit)
    : form === 'plain'
      ? kitGeometry(kit)
      : needle(kit)
        ? branchedGeometry(kit, false)
        : crownGeometry(kit);

/** The same outline with some fifty triangles; twigs and the map's shapes have few as they are. */
export function farShape(plants: Shape): BufferGeometry {
  if (plants.form !== 'leaf') return nearShape(plants);
  const near = nearShape(plants);
  // The crown's own box: the trunk stands within it.
  const position = near.getAttribute('position');
  let wide = 0,
    low = 1,
    high = 0;
  const p = new Vector3();
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i);
    const r = Math.hypot(p.x, p.z);
    if (r < 0.15) continue;
    wide = Math.max(wide, r);
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
  }
  // Lobes and boughs leave gaps, which a full body of their size would not.
  const r = wide * 0.93;
  const crown = needle(plants.kit)
    ? new ConeGeometry(r, high - low, 7, 1, true).translate(0, (low + high) / 2, 0)
    : new SphereGeometry(1, 7, 4).scale(r, (high - low) / 2, r).translate(0, (low + high) / 2, 0);
  const middle = (low + high) / 2;
  const trunk = new CylinderGeometry(0.07, 0.1, middle, 3, 1, true).translate(0, middle / 2, 0);
  const bark = new Color(style.vegetation.trunk).toArray();
  const parts = [trunk, crown].map((part) => {
    const at = part.getAttribute('position');
    const colours = Array.from({ length: at.count }, (_, i) => {
      if (part === trunk) return bark;
      // Darker underneath and light on top, as the app's crowns are.
      const top = Math.min(1, Math.max(0, (at.getY(i) - 0.35) / 0.6));
      return Array<number>(3).fill(0.55 + 0.55 * top);
    });
    return part.setAttribute('color', new Float32BufferAttribute(colours.flat(), 3));
  });
  const whole = mergeGeometries(parts, false)!;
  for (const part of parts) part.dispose();
  return whole;
}

/** The trees of a tile, each kit a mesh. */
export interface Stand {
  meshes: InstancedMesh[];
  /** Of each mesh, its kit and how many of it stand, in all and in every style. */
  kits: { shape: Shape; all: number; own: number }[];
  at: Lie;
}

/** A kit's trees near the camera, of all tiles. */
interface Near {
  crowns: InstancedMesh;
  branched: InstancedMesh | undefined;
}

export class Trees {
  private readonly stands = new Set<Stand>();
  private readonly far = new Map<string, { shape: BufferGeometry; material: Material }>();
  private readonly near = new Map<string, Near>();
  /** The middle of the trees drawn near, in the scene's x and z, and how far out: the tiles' own meshes
   * leave them out. */
  private readonly hole = { value: new Vector3() };
  private readonly focused = { x: NaN, y: NaN, branched: 0, crowns: 0 };
  private readonly depth = this.leftOut(new MeshDepthMaterial({ depthPacking: RGBADepthPacking }));

  constructor(
    /** What the scene draws beside its city. */
    private readonly into: Group,
  ) {}

  /** Meshes for a tile's trees, empty until `keep`. */
  stand(plantings: readonly Planting[]): Stand {
    const meshes = plantings.map((plants) => {
      const key = keyOf(plants);
      if (!this.near.has(key)) this.near.set(key, this.nearOf(plants));
      const { shape, material } = this.farOf(plants);
      const mesh = treesOf(shape, material);
      mesh.castShadow = this.cast;
      mesh.customDepthMaterial = this.depth;
      return mesh;
    });
    const kits = plantings.map(({ kit, form, twigs }) => {
      return { shape: { kit, form, twigs }, all: 0, own: 0 };
    });
    const stand = { meshes, kits, at: { x: 0, y: 0, k: 1 } };
    this.stands.add(stand);
    return stand;
  }

  private farOf(shape: Shape) {
    const key = keyOf(shape);
    let made = this.far.get(key);
    if (!made) {
      const material = new MeshLambertMaterial({ vertexColors: true });
      made = {
        shape: farShape(shape),
        material: this.leftOut(
          shape.form === 'leaf' ? leafy(material, needle(shape.kit), false) : material,
        ),
      };
      this.far.set(key, made);
    }
    return made;
  }

  /** What the style has of them: the groves and the plants of the banks, and the app's own crowns in place
   * of the map's shapes. */
  setStyle(groves: boolean, crowns: boolean) {
    if (groves === this.groves && crowns === this.crowns) return;
    Object.assign(this, { groves, crowns });
    for (const stand of this.stands) this.dress(stand);
  }
  private groves = true;
  private crowns = true;

  /** Has a tile's trees drawn as the style has them. */
  private dress({ meshes, kits }: Stand) {
    meshes.forEach((mesh, n) => {
      const { shape, all, own } = kits[n]!;
      const drawn = this.crowns ? shape : mapShape(shape);
      const made = this.farOf(drawn);
      mesh.geometry = made.shape;
      mesh.material = made.material;
      mesh.name = keyOf(drawn);
      mesh.count = this.groves ? all : own;
      mesh.visible = this.show && mesh.count > 0;
      mesh.computeBoundingSphere();
    });
    this.focused.x = NaN;
  }

  /** Those of a tile's trees that stand (`stands` takes a place in the tile's frame), and where the tile
   * lies. */
  keep(
    stand: Stand,
    plantings: readonly Planting[],
    at: Lie,
    stands: (x: number, y: number) => boolean,
  ) {
    stand.at = at;
    stand.meshes.forEach((mesh, n) => {
      const { matrices, colours, own } = plantings[n]!;
      const count = matrices.length / 16;
      const kept: number[] = [];
      for (let i = 0; i < count; i++)
        if (stands(matrices[16 * i + 12]!, matrices[16 * i + 14]!)) kept.push(i);
      const some = (list: Float32Array, size: number) => {
        if (kept.length === count) return list;
        const out = new Float32Array(kept.length * size);
        kept.forEach((i, to) => out.set(list.subarray(i * size, (i + 1) * size), to * size));
        return out;
      };
      mesh.dispose();
      mesh.instanceMatrix = new InstancedBufferAttribute(some(matrices, 16), 16);
      mesh.instanceColor = new InstancedBufferAttribute(some(colours, 3), 3);
      const late = kept.findIndex((i) => i >= own);
      Object.assign(stand.kits[n]!, { all: kept.length, own: late < 0 ? kept.length : late });
    });
    this.dress(stand);
  }

  /** Whether they are drawn at all, up close from the next `focus` on. */
  set shown(show: boolean) {
    if (show === this.show) return;
    this.show = show;
    for (const { meshes } of this.stands)
      for (const mesh of meshes) mesh.visible = show && mesh.count > 0;
    this.focused.x = NaN;
  }
  private show = true;

  /** Whether they throw a shadow. */
  set casting(cast: boolean) {
    if (cast === this.cast) return;
    this.cast = cast;
    for (const { meshes } of this.stands) for (const mesh of meshes) mesh.castShadow = cast;
    for (const { crowns, branched } of this.near.values()) {
      crowns.castShadow = cast;
      if (branched) branched.castShadow = cast;
    }
  }
  private cast = true;

  remove(stand: Stand) {
    this.stands.delete(stand);
    for (const mesh of stand.meshes) mesh.dispose();
    this.focused.x = NaN;
  }

  /** What the camera looks at, in the scene's x and z, and from how far. */
  focus(x: number, y: number, awayM: number) {
    const { focused } = this;
    // The map's shapes are the same near and far.
    const { branched, crowns } =
      this.show && this.crowns ? reachOf(awayM) : { branched: 0, crowns: 0 };
    // By steps: at each one all are chosen again.
    const same =
      Math.abs(branched - focused.branched) < 40 && Math.abs(crowns - focused.crowns) < 60;
    if (same && !branched === !focused.branched && !crowns === !focused.crowns)
      if (!crowns || Math.hypot(x - focused.x, y - focused.y) < MOVED_M) return;
    Object.assign(focused, { x, y, branched, crowns });
    this.hole.value.set(x, y, crowns);
    const chosen = new Map<string, { crowns: Picked; branched: Picked }>();
    if (crowns)
      for (const { meshes, at } of this.stands)
        // A tile is at most 2.5 km wide.
        if (Math.hypot(at.x - x, at.y - y) < crowns + 1800)
          for (const mesh of meshes) {
            const from = mesh.instanceMatrix.array;
            const all = { matrices: from, colours: mesh.instanceColor!.array };
            let into = chosen.get(mesh.name);
            if (!into) chosen.set(mesh.name, (into = { crowns: [], branched: [] }));
            for (let i = 0; i < mesh.count; i++) {
              const dx = at.x + from[16 * i + 12]! * at.k - x,
                dy = at.y + from[16 * i + 14]! * at.k - y;
              const away = dx * dx + dy * dy;
              if (away >= crowns * crowns) continue;
              const near = away < branched * branched && this.near.get(mesh.name)!.branched;
              (near ? into.branched : into.crowns).push([all, i, at]);
            }
          }
    for (const [key, near] of this.near) {
      const { crowns = [], branched = [] } = chosen.get(key) ?? {};
      fill(near.crowns, crowns);
      if (near.branched) fill(near.branched, branched);
    }
  }

  /** How many are drawn as the app's own, for the page's report. */
  get detailed() {
    let count = 0;
    for (const { crowns, branched } of this.near.values())
      count += crowns.count + (branched?.count ?? 0);
    return count;
  }

  destroy() {
    for (const stand of [...this.stands]) this.remove(stand);
    for (const { shape, material } of this.far.values()) {
      shape.dispose();
      material.dispose();
    }
    for (const { crowns, branched } of this.near.values())
      for (const mesh of [crowns, branched]) {
        if (!mesh) continue;
        mesh.removeFromParent();
        (mesh.material as Material).dispose();
        mesh.customDepthMaterial?.dispose();
        mesh.dispose();
      }
    this.depth.dispose();
    this.far.clear();
    this.near.clear();
  }

  private nearOf(plants: Planting): Near {
    const { kit, form, twigs } = plants;
    const lumpy = form === 'leaf' && !needle(kit);
    const material = () => new MeshLambertMaterial({ vertexColors: true });
    const add = (mesh: InstancedMesh) => {
      // They stand round the camera.
      mesh.frustumCulled = false;
      mesh.castShadow = this.cast;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      this.into.add(mesh);
      return mesh;
    };
    const crowns = add(
      treesOf(
        nearShape(plants),
        form === 'leaf' ? leafy(material(), needle(kit), lumpy) : material(),
      ),
    );
    if (lumpy)
      crowns.customDepthMaterial = leafy(
        new MeshDepthMaterial({ depthPacking: RGBADepthPacking }),
        false,
        true,
        true,
      );
    const branched = branchedKits.has(kit)
      ? add(
          treesOf(
            branchedGeometry(kit, twigs),
            twigs ? material() : leafy(material(), needle(kit), false),
          ),
        )
      : undefined;
    return { crowns, branched };
  }

  /** A material that leaves out the trees that are drawn near. */
  private leftOut<M extends Material>(material: M): M {
    const before = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      before(shader, renderer);
      shader.uniforms.treeHole = this.hole;
      shader.vertexShader =
        'uniform vec3 treeHole;\n' +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          `#include <project_vertex>
#ifdef USE_INSTANCING
  if (distance((modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xz, treeHole.xy) < treeHole.z)
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
#endif`,
        );
    };
    material.customProgramCacheKey = () => `tree-hole:${key}`;
    return material;
  }
}

const keyOf = ({ kit, form, twigs }: Shape) => `${kit} ${form} ${twigs}`;

function treesOf(shape: BufferGeometry, material: Material) {
  const mesh = new InstancedMesh(shape, material, 0);
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(0), 3);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.element = 'tree';
  return mesh;
}
