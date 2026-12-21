import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  MeshLambertMaterial,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vec2 } from '../geo/vec2';
import type { QualityPreset } from '../render/lighting';
import type { SolarTables } from '../render/solar';

// Ground solar's panel tables near the camera (render/solar.ts places them): a slab of panels
// 4 m deep at 25°, its low edge 0.8 m up and toward the equator, on pairs of posts. Each table
// stands at the ground under its middle and follows the ground's rise along its row (its posts
// stay upright); across the row its posts reach a metre into the ground, which takes a slope.
// Over the outer 30% of the reach the tables shrink to their middle, into the ground pattern's
// band under them; past the reach the pattern alone draws them.

/** How far tables stand round the camera's target, m, by preset; none on Low (the pattern only).
 * Custom settings take Balanced's. */
export const solarReach: Record<QualityPreset | 'custom', number> = {
  low: 0,
  balanced: 500,
  custom: 500,
  high: 700,
  ultra: 900,
  cinematic: 900,
};
/** Posts stand only this near the target, m: farther they are thinner than a pixel. */
const POST_REACH_M = 250;
const POST_SPACING_M = 4;

const TILT = (25 * Math.PI) / 180;
const LOW_EDGE_M = 0.8;
/** The slab's middle above the ground. */
const MIDDLE_M = LOW_EDGE_M + 2 * Math.sin(TILT);
/** Across the row (+z toward the low edge): the posts' places and the slab's underside there. */
const POST_Z = 1.4;
const underside = (z: number) => MIDDLE_M - z * Math.tan(TILT) - 0.03;

const colours = {
  top: 0x263246,
  frame: 0xb4b9bf,
  under: 0x8a9099,
  post: 0x9aa0a6,
};

/** Vertex colours, linear, for a box's six faces (+x, -x, +y, -y, +z, -z; four vertices each). */
function paint(box: BufferGeometry, faces: number[]) {
  const data = new Float32Array(box.getAttribute('position').count * 3);
  const c = new Color();
  for (let v = 0; v < data.length / 3; v++) {
    c.setHex(faces[Math.floor(v / 4)]!);
    data.set([c.r, c.g, c.b], v * 3);
  }
  box.setAttribute('color', new Float32BufferAttribute(data, 3));
  return box;
}

/** A unit table: 1 m along x (scaled to its length), the slab tilted about x, its low edge
 * toward +z. */
function panelGeometry() {
  const { top, frame, under } = colours;
  const slab = paint(new BoxGeometry(1, 0.05, 4), [frame, frame, top, under, frame, frame]);
  slab.rotateX(TILT);
  slab.translate(0, MIDDLE_M, 0);
  return slab;
}

/** A pair of posts, front and rear, each a metre into the ground. */
function postGeometry() {
  const post = (z: number) => {
    const height = underside(z) + 1;
    const box = paint(new BoxGeometry(0.08, height, 0.08), Array(6).fill(colours.post));
    return box.translate(0, height / 2 - 1, z);
  };
  const parts = [post(POST_Z), post(-POST_Z)];
  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return merged;
}

/** Made once and kept across builds and places. */
let kept: { panel: BufferGeometry; post: BufferGeometry; material: MeshLambertMaterial };
function parts() {
  if (kept) return kept;
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.customProgramCacheKey = () => 'solar';
  return (kept = { panel: panelGeometry(), post: postGeometry(), material });
}

/** The panel tables round a focus, rebuilt as it moves (`update`). A function of the tables (a
 * place's, or a tile's), the ground and the reach. */
export class SolarField {
  readonly group = new Group();
  count = 0;
  private panels: InstancedMesh | undefined;
  private posts: InstancedMesh | undefined;
  private built: { centre: Vec2; reachM: number } | undefined;

  constructor(
    private readonly tables: SolarTables,
    private readonly groundAt: (x: number, y: number) => number,
  ) {
    this.group.name = 'solar';
  }

  /** Builds the tables within `reachM` of `focus` when it has moved a third of the reach since the
   * last build, or the reach changed; whether it did. A reach of 0 stands none. */
  update(focus: Vec2, reachM: number): boolean {
    const built = this.built;
    if (
      built &&
      built.reachM === reachM &&
      (!reachM || Math.hypot(focus.x - built.centre.x, focus.y - built.centre.y) < reachM / 3)
    )
      return false;
    this.built = { centre: { ...focus }, reachM };
    this.build(focus, reachM);
    return true;
  }

  private build(focus: Vec2, reachM: number) {
    const { tables, groundAt } = this;
    const near: number[] = [];
    let postCount = 0;
    for (let i = 0; i < tables.count; i++) {
      const d = Math.hypot(tables.x[i]! - focus.x, tables.y[i]! - focus.y);
      if (d >= reachM) continue;
      near.push(i);
      if (d < POST_REACH_M) postCount += Math.floor(tables.lengthM[i]! / POST_SPACING_M) + 1;
    }
    const panels = (this.panels = this.mesh(this.panels, 'panel', near.length));
    const posts = (this.posts = this.mesh(this.posts, 'post', postCount));
    const pm = panels.instanceMatrix.array as Float32Array,
      qm = posts.instanceMatrix.array as Float32Array;
    // Shrinking to the middle over the outer 30% of the reach.
    const fade = (d: number) => Math.min(1, Math.max(0, (reachM - d) / (0.3 * reachM)));
    let n = 0,
      m = 0;
    for (const i of near) {
      const x = tables.x[i]!,
        y = tables.y[i]!,
        length = tables.lengthM[i]!,
        facing = tables.facing[i]!;
      const d = Math.hypot(x - focus.x, y - focus.y);
      const f = fade(d);
      if (f < 0.02) continue;
      const c = Math.cos(tables.axis[i]!),
        s = Math.sin(tables.axis[i]!);
      const half = length / 2;
      const g = groundAt(x, y);
      // The ground's rise from one end to the other: the table follows it along the row.
      const rise = groundAt(x + c * half, y + s * half) - groundAt(x - c * half, y - s * half);
      // Column-major: x along the row (scaled to the length, sheared by the rise), y up, z across
      // toward the low edge (+v, `facing`).
      const o = n++ * 16;
      pm[o] = c * length * f;
      pm[o + 1] = rise * f;
      pm[o + 2] = s * length * f;
      pm[o + 3] = 0;
      pm[o + 4] = 0;
      pm[o + 5] = f;
      pm[o + 6] = 0;
      pm[o + 7] = 0;
      pm[o + 8] = -s * facing * f;
      pm[o + 9] = 0;
      pm[o + 10] = c * facing * f;
      pm[o + 11] = 0;
      pm[o + 12] = x;
      pm[o + 13] = g;
      pm[o + 14] = y;
      pm[o + 15] = 1;
      if (d >= POST_REACH_M) continue;
      const k = Math.floor(length / POST_SPACING_M);
      for (let j = 0; j <= k; j++) {
        // Evenly along the table, a little in from its ends.
        const t = (k ? j / k - 0.5 : 0) * (length - 0.6);
        const q = m++ * 16;
        qm[q] = c;
        qm[q + 1] = 0;
        qm[q + 2] = s;
        qm[q + 3] = 0;
        qm[q + 4] = 0;
        qm[q + 5] = 1;
        qm[q + 6] = 0;
        qm[q + 7] = 0;
        qm[q + 8] = -s * facing;
        qm[q + 9] = 0;
        qm[q + 10] = c * facing;
        qm[q + 11] = 0;
        qm[q + 12] = x + c * t;
        qm[q + 13] = g + (rise * t) / length;
        qm[q + 14] = y + s * t;
        qm[q + 15] = 1;
      }
    }
    panels.count = n;
    posts.count = m;
    panels.instanceMatrix.needsUpdate = posts.instanceMatrix.needsUpdate = true;
    this.count = n;
  }

  /** The mesh of a part, kept while it holds `count` instances, else made anew larger. */
  private mesh(mesh: InstancedMesh | undefined, part: 'panel' | 'post', count: number) {
    if (mesh && mesh.instanceMatrix.count >= count) return mesh;
    if (mesh) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    const { material } = parts();
    const made = new InstancedMesh(parts()[part], material, Math.max(16, Math.ceil(count * 1.25)));
    made.name = part === 'panel' ? 'solar panels' : 'solar posts';
    made.castShadow = made.receiveShadow = true;
    made.frustumCulled = false;
    this.group.add(made);
    return made;
  }

  dispose() {
    this.group.removeFromParent();
    // The geometry and material are kept for the next place.
    this.panels?.dispose();
    this.posts?.dispose();
  }
}
