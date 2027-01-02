/** What stands on the plain town's roofs (roofs.ts), in one of the app's scenes: drawn only round what the
 * camera looks at, as in the app, for there it is seen and nowhere else is it held by the graphics card. */
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  type Group,
  InstancedMesh,
  type Material,
  Mesh,
  MeshLambertMaterial,
} from 'three';
import { WedgeGeometry } from '../../render3d/themes/extras';
import { geometryOf } from './arrays';
import { fill, type Lie, type Picked } from './instances';
import {
  propShapes,
  type PropKit,
  type PropShape,
  type RoofDetails,
  type RoofProps,
  type Stretches,
} from './roofs';

/** How far from what the camera looks at they reach, metres, as the app's chimneys do, and from how far
 * off no longer: a parapet is less than a pixel then. */
const REACH_M = 800,
  AWAY_M = 1600;
/** They are chosen again once the camera looks so far from where it did, metres. */
const MOVED_M = 60;

export interface Roofing {
  blocks: { mesh: Mesh; stretches: Stretches; x: number; y: number; r: number; some: boolean }[];
  /** `stands`: whether each one's building does. */
  props: (RoofProps & { stands: Uint8Array })[];
  at: Lie;
}

export class RoofParts {
  private readonly roofings = new Set<Roofing>();
  private readonly near: Record<PropShape, InstancedMesh>;
  private readonly material = new MeshLambertMaterial({ color: 0xffffff });
  private readonly focused = { x: NaN, y: NaN, reach: 0 };

  constructor(
    /** What the scene draws beside its city. */
    into: Group,
  ) {
    const meshOf = (shape: BufferGeometry) => {
      const mesh = new InstancedMesh(shape.translate(0, 0.5, 0), this.material, 0);
      mesh.castShadow = mesh.receiveShadow = true;
      // They stand round the camera.
      mesh.frustumCulled = false;
      into.add(mesh);
      return mesh;
    };
    this.near = {
      box: meshOf(new BoxGeometry(1, 1, 1)),
      tank: meshOf(new CylinderGeometry(1, 1, 1, 12)),
      cap: meshOf(new ConeGeometry(1, 1, 12)),
      wedge: meshOf(new WedgeGeometry().translate(0, -0.5, 0)),
    };
  }

  /** Meshes for what stands on a tile's roofs, unseen until `keep` and `focus`. */
  stand({ blocks, props }: RoofDetails, material: Material): Roofing {
    const roofing: Roofing = {
      blocks: blocks.map(({ arrays, stretches }) => {
        const geometry = geometryOf(arrays);
        geometry.computeBoundingSphere();
        const { center, radius } = geometry.boundingSphere!;
        const mesh = new Mesh(geometry, material);
        mesh.castShadow = this.cast;
        mesh.receiveShadow = true;
        mesh.userData.element = 'building';
        mesh.visible = false;
        return { mesh, stretches, x: center.x, y: center.z, r: radius, some: false };
      }),
      props: props.map((each) => ({
        ...each,
        stands: new Uint8Array(each.middles.length / 2),
      })),
      at: { x: 0, y: 0, k: 1 },
    };
    this.roofings.add(roofing);
    return roofing;
  }

  /** Whose buildings stand (`stands` takes a place in the tile's frame), and where the tile lies. */
  keep(roofing: Roofing, at: Lie, stands: (x: number, y: number) => boolean) {
    roofing.at = at;
    for (const block of roofing.blocks)
      block.some = keepStretches(block.mesh.geometry, block.stretches, stands) > 0;
    for (const { middles, stands: kept } of roofing.props)
      for (let i = 0; i < kept.length; i++) kept[i] = +stands(middles[2 * i]!, middles[2 * i + 1]!);
    this.focused.x = NaN;
  }

  remove(roofing: Roofing) {
    this.roofings.delete(roofing);
    for (const { mesh } of roofing.blocks) mesh.geometry.dispose();
    this.focused.x = NaN;
  }

  /** What the camera looks at, in the scene's x and z, and from how far. */
  focus(x: number, y: number, awayM: number) {
    const { focused } = this;
    const reach = this.shown && awayM < AWAY_M ? REACH_M : 0;
    if (reach === focused.reach && (!reach || Math.hypot(x - focused.x, y - focused.y) < MOVED_M))
      return;
    Object.assign(focused, { x, y, reach });
    const chosen: Record<PropShape, Picked> = { box: [], tank: [], cap: [], wedge: [] };
    for (const { blocks, props, at } of this.roofings) {
      const away = (u: number, v: number) => Math.hypot(at.x + u * at.k - x, at.y + v * at.k - y);
      for (const block of blocks) {
        const near =
          block.some && this.kit === 'guessed' && away(block.x, block.y) < reach + block.r;
        // What is out of sight leaves the graphics card.
        if (block.mesh.visible && !near) block.mesh.geometry.dispose();
        block.mesh.visible = near;
      }
      if (reach)
        for (const each of props.filter(({ kit }) => kit === this.kit))
          for (let i = 0; i < each.stands.length; i++)
            if (each.stands[i] && away(each.middles[2 * i]!, each.middles[2 * i + 1]!) < reach)
              chosen[each.shape].push([each, i, at]);
    }
    for (const shape of propShapes) fill(this.near[shape], chosen[shape]);
  }

  /** Whether they are drawn at all, from the next `focus` on. */
  shown = true;
  /** Those of which kit; what stands on guessed roofs goes with its own. None: the style has none. */
  set kind(kit: PropKit | undefined) {
    if (kit === this.kit) return;
    this.kit = kit;
    this.focused.x = NaN;
  }
  private kit: PropKit | undefined = 'guessed';

  /** Whether they throw a shadow, as the buildings do. */
  set casting(cast: boolean) {
    if (cast === this.cast) return;
    this.cast = cast;
    for (const mesh of Object.values(this.near)) mesh.castShadow = cast;
    for (const { blocks } of this.roofings) for (const { mesh } of blocks) mesh.castShadow = cast;
  }
  private cast = true;

  destroy() {
    for (const roofing of [...this.roofings]) this.remove(roofing);
    for (const mesh of Object.values(this.near)) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.material.dispose();
  }
}

/** Draws of a mesh only the buildings that stand; how many of its first `first` corners are drawn. */
export function keepStretches(
  geometry: BufferGeometry,
  stretches: Stretches,
  stands: (x: number, y: number) => boolean,
  first = Infinity,
) {
  const total = geometry.getAttribute('position')?.count ?? 0;
  const index = new Uint32Array(total);
  let n = 0,
    early = 0;
  for (let i = 0; i < stretches.length; i += 4) {
    if (!stands(stretches[i + 2]!, stretches[i + 3]!)) continue;
    const end = stretches[i]! + stretches[i + 1]!;
    for (let j = stretches[i]!; j < end; j++) index[n++] = j;
    if (end <= first) early = n;
  }
  // Three.js frees no index but the one a geometry has as it is disposed; the rest is loaded again.
  if (geometry.index) geometry.dispose();
  geometry.setIndex(
    n === total ? null : new BufferAttribute(n ? index.slice(0, n) : new Uint32Array(3), 1),
  );
  return early;
}
