// Prototype (not for main): the trees of one part of the near detail as they are drawn. The worker
// sends all of them as model crowns; what stands for each by its distance (clumps.ts) is made here,
// on the main thread, and again as the camera moves.
import { Group, InstancedMesh, type Object3D } from 'three';
import type { Element } from '../../src/render3d/style-looks';
import { CLUMP_M, standInTrees, type Eye, type TreePlace, type TreeStandIns } from './clumps';
import { TREE_MARGIN_M, treeBands } from './levels';
import { NEAR_WAIT_MS, type Programs } from './programs';
import { releaseAfterUpload } from './unpack';

/** Where the camera and its target are, in units. */
export interface Seen {
  target: { ux: number; uy: number };
  camera: Eye;
}

const isTree = (object: Object3D): object is InstancedMesh =>
  (object as InstancedMesh).isInstancedMesh && /^(tree|crowns)-/.test(object.name);

/** Past this from the camera and its target all trees are clumps, whatever they were. */
const ALL_CLUMPS_M = treeBands.clump.from + TREE_MARGIN_M + 2 * CLUMP_M;

export class NearTrees {
  /** What is drawn. */
  readonly group = new Group();
  /** The trees as the worker sent them. They are never in the scene, so their arrays are not let go
   * of after an upload (unpack.ts); and they are not hidden, since what is hidden is left out. */
  private readonly source = new Group();
  /** The trees' middle, units, and how far they reach from it, metres. */
  private readonly middle: { ux: number; uy: number; reachM: number };
  private held: TreeStandIns;
  /** What takes its place once its programs are ready. */
  private next?: TreeStandIns;

  /** Takes the trees among `objects` out of where they are; undefined if there are none. */
  static from(
    objects: Object3D,
    place: TreePlace,
    seen: Seen,
    parts: Map<Object3D, Element>,
    programs?: Programs,
  ): NearTrees | undefined {
    const trees: InstancedMesh[] = [];
    objects.traverse((object) => void (isTree(object) && trees.push(object)));
    return trees.length ? new NearTrees(trees, place, seen, parts, programs) : undefined;
  }

  private constructor(
    trees: readonly InstancedMesh[],
    private readonly place: TreePlace,
    /** Where the camera was when what is drawn, or is to be, was chosen. */
    private seen: Seen,
    /** What each object is drawn as (tiles.ts). */
    private readonly parts: Map<Object3D, Element>,
    private readonly programs?: Programs,
  ) {
    this.source.add(...trees);
    for (const tree of trees) parts.delete(tree);
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { instanceMatrix, count } of trees)
      for (let i = 0; i < count; i++) {
        const x = instanceMatrix.array[i * 16 + 12]!,
          y = instanceMatrix.array[i * 16 + 14]!;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    const { frame, offset } = place;
    this.middle = {
      ux: frame.cx + ((minX + maxX) / 2 + offset.x) / frame.mPerUnit,
      uy: frame.cy + ((minY + maxY) / 2 + offset.y) / frame.mPerUnit,
      reachM: Math.hypot(maxX - minX, maxY - minY) / 2,
    };
    this.held = this.make(seen);
    this.group.add(this.held.group);
  }

  /** How many trees, low crowns and clumps are drawn. */
  get counts() {
    return this.held.counts;
  }

  /** Metres the camera or its target moved since the trees were chosen, if that may change them. */
  due({ target, camera }: Seen): number {
    const { frame } = this.place;
    const apart = (a: { ux: number; uy: number }, b: { ux: number; uy: number }) =>
      Math.hypot(a.ux - b.ux, a.uy - b.uy) * frame.mPerUnit;
    const was = this.seen;
    const moved = Math.max(
      apart(target, was.target),
      Math.hypot(apart(camera, was.camera), camera.heightM - was.camera.heightM),
    );
    if (moved < TREE_MARGIN_M) return 0;
    const far = (seen: Seen) =>
      Math.min(apart(this.middle, seen.target), apart(this.middle, seen.camera)) -
        this.middle.reachM >
      ALL_CLUMPS_M;
    return far(was) && far({ target, camera }) ? 0 : moved;
  }

  /** New ones are on their way into the scene. */
  get changing() {
    return this.next !== undefined;
  }

  /** Chooses again. What is drawn stays until the programs of what takes its place are ready;
   * `changed` is called then. */
  follow(seen: Seen, changed: () => void) {
    this.seen = seen;
    if (this.next) this.letGo(this.next);
    const next = (this.next = this.make(seen, this.held));
    const swap = () => {
      if (this.next !== next) return;
      this.next = undefined;
      this.group.add(next.group);
      next.group.updateMatrixWorld(true);
      this.letGo(this.held);
      this.held = next;
      changed();
    };
    if (!this.programs) return swap();
    void this.programs.whenReady(next.group, NEAR_WAIT_MS).then((joined) => {
      if (joined !== 'dropped') swap();
    });
  }

  /** Their materials and the model crowns' shapes are the caller's to let go of, after this. */
  dispose() {
    if (this.next) this.letGo(this.next);
    this.next = undefined;
    this.letGo(this.held);
  }

  private make({ target, camera }: Seen, before?: TreeStandIns) {
    const made = standInTrees(
      this.source,
      this.place,
      [target.ux, target.uy],
      before?.choice,
      camera,
    );
    for (const mesh of made.group.children as InstancedMesh[]) {
      this.parts.set(mesh, 'tree');
      // Each has instances of its own, which nothing reads again.
      releaseAfterUpload(mesh.instanceMatrix);
      if (mesh.instanceColor) releaseAfterUpload(mesh.instanceColor);
    }
    return made;
  }

  private letGo(made: TreeStandIns) {
    this.programs?.forget(made.group);
    for (const mesh of made.group.children) this.parts.delete(mesh);
    made.group.removeFromParent();
    made.dispose();
  }
}
