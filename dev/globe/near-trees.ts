// Prototype (not for main): the trees of one part of the near detail as they are drawn. The worker
// sends all of them as model crowns; what stands for each by its distance (clumps.ts) is made here,
// on the main thread, and again as the camera moves.
import { Group, InstancedMesh, type Object3D } from 'three';
import type { Element } from '../../src/render3d/style-looks';
import {
  CLUMP_BELT,
  CLUMP_REACH_M,
  standInTrees,
  type Eye,
  type TreePlace,
  type TreeStandIns,
} from './clumps';
import { TREE_MARGIN_M, treeBands } from './levels';
import { NEAR_WAIT_MS, type Programs } from './programs';
import { releaseAfterUpload } from './unpack';

const isTree = (object: Object3D): object is InstancedMesh =>
  (object as InstancedMesh).isInstancedMesh && /^(tree|crowns)-/.test(object.name);

/** Past this from the camera all stands are clumps, whatever they were. */
const ALL_CLUMPS_M = treeBands.clump.from * (1 + CLUMP_BELT) + TREE_MARGIN_M + CLUMP_REACH_M;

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
    eye: Eye,
    parts: Map<Object3D, Element>,
    programs?: Programs,
  ): NearTrees | undefined {
    const trees: InstancedMesh[] = [];
    objects.traverse((object) => void (isTree(object) && trees.push(object)));
    return trees.length ? new NearTrees(trees, place, eye, parts, programs) : undefined;
  }

  private constructor(
    trees: readonly InstancedMesh[],
    private readonly place: TreePlace,
    /** Where the camera was when what is drawn, or is to be, was chosen. */
    private eye: Eye,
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
    this.held = this.make(eye);
    this.group.add(this.held.group);
  }

  /** What is drawn: model crowns, low crowns and clumps, and how many trees the clumps stand for. */
  get counts() {
    return { ...this.held.counts, gathered: this.held.gathered };
  }

  /** Metres the camera moved since the trees were chosen, if that may change them. */
  due(eye: Eye): number {
    const { frame } = this.place;
    const apart = (a: { ux: number; uy: number }, b: { ux: number; uy: number }) =>
      Math.hypot(a.ux - b.ux, a.uy - b.uy) * frame.mPerUnit;
    const was = this.eye;
    const moved = Math.hypot(apart(eye, was), eye.heightM - was.heightM);
    if (moved < TREE_MARGIN_M) return 0;
    const far = (from: Eye) => {
      const across = Math.max(0, apart(this.middle, from) - this.middle.reachM);
      return Math.hypot(across, from.heightM) > ALL_CLUMPS_M;
    };
    return far(was) && far(eye) ? 0 : moved;
  }

  /** New ones are on their way into the scene. */
  get changing() {
    return this.next !== undefined;
  }

  /** Chooses again. What is drawn stays until the programs of what takes its place are ready;
   * `changed` is called then. */
  follow(eye: Eye, changed: () => void) {
    this.eye = eye;
    if (this.next) this.letGo(this.next);
    const next = (this.next = this.make(eye, this.held));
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
    void this.programs.whenReady(next.group, NEAR_WAIT_MS).then(
      (joined) => {
        if (joined !== 'dropped') swap();
      },
      (error: unknown) => {
        console.error('shader programs of the near trees', error);
        // The frame that draws them compiles what is missing.
        swap();
      },
    );
  }

  /** Their materials and the model crowns' shapes are the caller's to let go of, after this. */
  dispose() {
    if (this.next) this.letGo(this.next);
    this.next = undefined;
    this.letGo(this.held);
  }

  private make(eye: Eye, before?: TreeStandIns) {
    const made = standInTrees(this.source, this.place, eye, before?.choice);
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
