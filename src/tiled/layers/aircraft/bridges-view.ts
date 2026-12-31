import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  MeshLambertMaterial,
  Object3D,
} from 'three';
import type { BridgePose, BridgeTransition } from '../../../render/apron';
import {
  bridgeFixedParts,
  bridgeMovingParts,
  BRIDGE_MOVING_BOXES,
  type BridgePart,
} from '../../../render3d/apron';
import { bridgePoseAt, bridgeProgressAt, type AirportBridges } from './bridges';

/**
 * TASK-586 (docs/decisions/2026-12-26-fra-jet-bridges.md): the airport replay's jet bridges in the
 * tiled 3D view, as the app's `Apron3D` draws them (its parts, `bridgeFixedParts` and
 * `bridgeMovingParts`): every box one instanced mesh and every cylinder another, two draw calls
 * for all the bridges; only a bridge whose cab moved rewrites its instances. Each bridge stands on
 * the ground under its rotunda, and its cab docks at the door's sill above the ground under the
 * cab (the replay lifts each aircraft by the ground under it, view.ts).
 */
export class ReplayBridges3D {
  readonly group = new Group();
  private readonly boxes: InstancedMesh;
  private readonly rounds: InstancedMesh;
  private readonly transform = new Object3D();
  private readonly color = new Color();
  /** The ground under each rotunda, above the replay's origin. */
  private bases: number[] = [];
  /** Each bridge's transitions, the docked floor above its base. */
  private events: BridgeTransition[][] = [];
  private readonly drawn: (BridgePose | null)[];
  private readonly fixed: ReturnType<typeof bridgeFixedParts>[];

  constructor(
    private readonly data: AirportBridges,
    /** The ground's height above the replay's origin at a point. */
    private readonly groundAt: (x: number, y: number) => number,
  ) {
    this.group.name = 'airport-bridges';
    this.fixed = data.bridges.map(bridgeFixedParts);
    const n = data.bridges.length;
    const links = this.fixed.reduce((s, f) => s + f.links.length, 0);
    const rounds = this.fixed.reduce((s, f) => s + f.rounds.length + f.posts.length, 0);
    this.boxes = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshLambertMaterial(),
      n * BRIDGE_MOVING_BOXES + links,
    );
    this.boxes.instanceMatrix.setUsage(DynamicDrawUsage);
    this.rounds = new InstancedMesh(
      new CylinderGeometry(1, 1, 1, 14),
      new MeshLambertMaterial(),
      rounds,
    );
    for (const mesh of [this.boxes, this.rounds]) {
      mesh.name = mesh === this.boxes ? 'bridge-boxes' : 'bridge-rounds';
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    this.drawn = data.bridges.map(() => null);
    this.setGround();
  }

  /** The bridges stood on the ground again (its heights changed): the fixed parts placed, every
   * cab drawn again at the next `update`. */
  setGround() {
    const { bridges } = this.data;
    this.bases = bridges.map((b) => this.groundAt(b.rotunda.x, b.rotunda.y));
    this.events = this.data.events.map((list, i) =>
      list.map((e) =>
        e.dock
          ? {
              ...e,
              dock: {
                ...e.dock,
                floorM: e.dock.floorM + this.groundAt(e.dock.cab.x, e.dock.cab.y) - this.bases[i]!,
              },
            }
          : e,
      ),
    );
    let r = 0;
    let b = bridges.length * BRIDGE_MOVING_BOXES;
    this.fixed.forEach((f, i) => {
      for (const part of [...f.rounds, ...f.posts])
        this.put(this.rounds, r++, part, this.bases[i]!);
      for (const part of f.links) this.put(this.boxes, b++, part, this.bases[i]!);
    });
    this.rounds.instanceMatrix.needsUpdate = true;
    if (this.rounds.instanceColor) this.rounds.instanceColor.needsUpdate = true;
    // (Their bounds with them: not drawn out of the view, TASK-738.)
    this.rounds.computeBoundingSphere();
    this.drawn.fill(null);
  }

  private put(mesh: InstancedMesh, index: number, part: BridgePart, base: number) {
    const { transform } = this;
    transform.position.set(part.x, base + part.y, part.z);
    transform.rotation.set(0, part.yaw, part.pitch, 'YXZ');
    transform.scale.set(part.sx, part.sy, part.sz);
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
    mesh.setColorAt(index, this.color.setHex(part.color));
  }

  /** The cabs at `timeS`; true if any moved. */
  update(timeS: number) {
    let moved = false;
    this.data.bridges.forEach((bridge, i) => {
      const pose = bridgePoseAt(bridge, this.events[i]!, timeS);
      const last = this.drawn[i];
      if (
        last &&
        last.cab.x === pose.cab.x &&
        last.cab.y === pose.cab.y &&
        last.facing === pose.facing &&
        last.floorM === pose.floorM
      )
        return;
      this.drawn[i] = pose;
      bridgeMovingParts(bridge, pose).forEach((part, k) =>
        this.put(this.boxes, i * BRIDGE_MOVING_BOXES + k, part, this.bases[i]!),
      );
      moved = true;
    });
    if (moved) {
      this.boxes.instanceMatrix.needsUpdate = true;
      if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
      this.boxes.computeBoundingSphere();
    }
    return moved;
  }

  setShadows(cast: boolean) {
    this.boxes.castShadow = this.rounds.castShadow = cast;
  }

  /** Bridges docked and moving at `timeS`. */
  counts(timeS: number) {
    let docked = 0,
      moving = 0;
    for (const list of this.data.events) {
      const p = bridgeProgressAt(list, timeS);
      if (p === 1) docked++;
      else if (p > 0) moving++;
    }
    return { bridges: this.data.bridges.length, docked, moving };
  }

  dispose() {
    for (const mesh of [this.boxes, this.rounds]) {
      mesh.geometry.dispose();
      (mesh.material as MeshLambertMaterial).dispose();
      mesh.dispose();
    }
  }
}
