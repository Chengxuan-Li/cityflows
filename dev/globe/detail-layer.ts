// Prototype (not for main): the near detail of a tile as it is drawn. A worker's packed layers
// (job-detail.ts) joined to the tile one by one, each in the place of the layer it had, shown and
// hidden by layer, and dropped; and the built density of all of them merged into one texture for the
// style pass.
import {
  DataTexture,
  Group,
  LinearFilter,
  Mesh,
  RedFormat,
  Vector4,
  type Material,
  type Object3D,
  type ShaderMaterial,
} from 'three';
import { groundTier, setGroundTier } from '../../src/render3d/ground-depth';
import type { Element } from '../../src/render3d/style-looks';
import { detailLayers, type Density, type DetailLayer } from './detail';
import type { NearEdit } from './near-rebuild';
import { NearTrees } from './near-trees';
import { extentOf, type Eye } from './clumps';
import type { TileFrame } from './overture';
import type { Programs } from './programs';
import type { Layer } from './tile-layer';
import { unpack, type Unpacked } from './unpack';
import type { DetailTimes, PartMessage } from './job-detail';

/** One layer of a tile's near detail (or of a quarter of it), as objects. */
export interface NearPart {
  readonly name: DetailLayer;
  readonly block: number;
  readonly blocks: number;
  /** The second part of its layer. */
  readonly rest?: true;
  /** The job that made it. */
  readonly job: number;
  readonly group: Group;
  readonly unpacked: Unpacked;
  /** Its trees, by their distance. */
  readonly trees?: NearTrees;
  /** Without anything in it: the tile has nothing of this layer. */
  readonly empty: boolean;
  readonly bytes: number;
  density?: Density;
  /** Milliseconds: from the start of its job until it was made, on the main thread to make its
   * objects, and from the moment the near detail was asked for until it joined. */
  readonly atMs: number;
  readonly unpackMs: number;
  shownMs?: number;
}

/** The near detail of a tile as it is drawn. After a change of the rules it is of two jobs for a
 * while: what the new one has not sent yet is still the old one's. */
export interface Detail {
  /** What has joined the scene, by layer and block, in the order it did. */
  parts: Map<string, NearPart>;
  /** What waits for a frame of its own. */
  waiting: Set<NearPart>;
  /** Of the job that was finished last; none yet while the first is under way. */
  stats?: DetailTimes;
  /** From the moment it was asked for. */
  doneMs?: number;
  /** False while the tile is to be drawn without it. */
  on: boolean;
}

const nothingYet = (): Detail => ({ parts: new Map(), waiting: new Set(), on: true });

/** While its near detail comes in, a tile's painted ground lies this far under where it was, metres:
 * the near streets and ground lie on it, and differ from it by the cuts and banks along the streets.
 * It is also the last in the order of the ground's layers (ground-depth.ts): from afar the near ground
 * is pushed back in depth by more than this. */
const UNDER_M = 0.6;
function layUnder(ground: Mesh, own: Material, under: boolean) {
  // Its own material, and a stand-in while that draws it.
  for (const material of new Set([own, ground.material as Material]))
    if (under) setGroundTier(material, groundTier.base + 1);
    else material.polygonOffset = false;
  ground.position.y = under ? -UNDER_M : 0;
  ground.updateMatrixWorld();
}

const keyOf = ({ name, block, blocks, rest }: NearPart) =>
  `${name}${rest ? ' (rest)' : ''} ${block}/${blocks}`;

/** The trees are chosen again no sooner than this many times what the last choice took, so that a
 * camera on the move keeps most of its frames free of it. */
const TREES_REST = 10;

/** A mesh's `onBeforeRender` is code, and does not come out of the worker. The power lines' wires
 * (power-wires.ts) take the size of the picture that is being drawn from theirs, and without it each
 * wire is as wide as the screen. */
export function restoreWires(object: Object3D) {
  const material = (object as Mesh).material as ShaderMaterial | undefined;
  if (object.name !== 'power wires' || !material?.uniforms?.viewport) return;
  const viewport = new Vector4(0, 0, 1, 1);
  material.uniforms.viewport.value = viewport;
  object.onBeforeRender = (renderer) => void renderer.getCurrentViewport(viewport);
}

export class DetailLayers {
  /** The layers of the near detail that are shown. */
  readonly shown = new Set<DetailLayer>(detailLayers);
  /** The built density under the detail tiles, one grid for the style pass's lawns. */
  density?: { texture: DataTexture; rect: [number, number, number, number] };
  private densityDirty = false;
  /** When the trees of a tile may next be chosen, on the page's clock. */
  private treesFrom = 0;

  /** `parts` is told what each object is drawn as (tiles.ts). `programs`: those that a part waits for
   * before it joins the scene, where it does. */
  constructor(
    private readonly parts: Map<Object3D, Element>,
    private readonly programs: () => Programs | undefined = () => undefined,
  ) {}

  /** A part from a worker as objects. Nothing of it shows yet: it is to `join`, or be let go of
   * (`discard`). `frame`: the tile's; `eye`: where the camera is, for the trees. */
  make(layer: Layer, message: PartMessage, frame: TileFrame, eye: Eye): NearPart {
    const start = performance.now();
    const { id, name, block, blocks, rest, place, bytes, density, atMs } = message;
    const unpacked = unpack(message.layer);
    const group = new Group();
    group.position.set(place.x, 0, place.y);
    group.scale.set(place.scale, 1, place.scale);
    for (const objects of unpacked.layers.values()) {
      objects.traverse(restoreWires);
      group.add(objects);
    }
    for (const [object, element] of unpacked.elements) this.parts.set(object, element);
    // Its own metres are the tile's but for `place.scale`.
    const { mPerUnit } = frame;
    const trees = NearTrees.from(
      group,
      {
        frame: { ...frame, mPerUnit: mPerUnit / place.scale },
        offset: { x: place.x / place.scale, y: place.y / place.scale },
        own: extentOf(frame, block, blocks),
      },
      eye,
      this.parts,
      this.programs(),
    );
    if (trees) group.add(trees.group);
    const part = {
      ...{ name, block, blocks, rest, job: id, group, unpacked, trees, bytes, density, atMs },
      empty: unpacked.layers.size === 0,
      unpackMs: performance.now() - start,
    };
    layer.detail ??= nothingYet();
    layer.detail.waiting.add(part);
    return part;
  }

  /** A part joins the scene in the place of what the tile had of its layer: the same part of an older
   * near detail goes, and what the tile drew itself is hidden (`apply`). Until here both are as they
   * were, so nothing is ever bare. `asked`: when the near detail was, on the page's clock.
   *
   * The caller waits for the shader programs of `part.group` first (tiles.ts `stage`). `edit`: only some
   * layers are made anew (near-rebuild.ts). The density comes with none of those, and goes over; and the
   * part that is replaced goes to what the tile was `before`. */
  join(layer: Layer, part: NearPart, asked: number, edit?: { before: () => Layer | undefined }) {
    const { detail } = layer;
    if (!detail?.waiting.delete(part)) return;
    for (const [key, old] of [...detail.parts]) {
      if (key !== keyOf(part) && (old.name !== part.name || old.blocks === part.blocks)) continue;
      const before = edit?.before();
      if (edit) part.density ??= old.density;
      if (before) {
        detail.parts.delete(key);
        (before.detail ??= nothingYet()).parts.set(key, old);
        before.group.add(old.group);
        old.group.updateMatrixWorld(true);
        part.group.userData.replaces = true;
      } else this.release(detail, key);
    }
    detail.parts.set(keyOf(part), part);
    layer.group.add(part.group);
    part.group.updateMatrixWorld(true);
    part.shownMs = performance.now() - asked;
    if (part.density) this.densityDirty = true;
    this.apply(layer);
  }

  /** A part that was made and is not to join after all. */
  discard(layer: Layer, part: NearPart) {
    layer.detail?.waiting.delete(part);
    this.letGo(part);
  }

  private letGo(part: NearPart) {
    // Its own materials are back in place then, to be let go of.
    this.programs()?.forget(part.group);
    part.trees?.dispose();
    for (const object of part.unpacked.elements.keys()) this.parts.delete(object);
    part.group.removeFromParent();
    part.unpacked.dispose();
  }

  /** All parts of a job have joined: what an older one left, of layers the new one has none of,
   * goes. After an `edit` it stays, and with it what was measured of it, and what failed of it: but for
   * layers that were made anew in every block. */
  finish(layer: Layer, job: number, stats: DetailTimes, asked: number, edit?: NearEdit) {
    const detail = (layer.detail ??= nothingYet());
    if (edit && detail.stats) {
      // No part is made of a near detail whose streets get other lanes: what gave them theirs stands.
      const { errors, uses } = stats;
      const anew = edit.blocks.length === uses.blocks.length ? edit.layers : [];
      const stand = detail.stats.errors.filter(
        (error) => !errors.includes(error) && !anew.some((name) => error.startsWith(`${name}:`)),
      );
      detail.stats = { ...detail.stats, uses, errors: [...stand, ...errors] };
      return this.apply(layer);
    }
    for (const [key, part] of [...detail.parts]) if (part.job !== job) this.release(detail, key);
    detail.stats = stats;
    detail.doneMs = performance.now() - asked;
    this.apply(layer);
  }

  /** Bytes the parts of a tile hold on the GPU, those that wait to join included; of one job, or of
   * all. */
  bytesOf({ detail }: Layer, job?: number) {
    let bytes = 0;
    for (const part of detail ? [...detail.parts.values(), ...detail.waiting] : [])
      if (job === undefined || part.job === job) bytes += part.bytes;
    return bytes;
  }

  private release(detail: Detail, key: string) {
    const part = detail.parts.get(key)!;
    detail.parts.delete(key);
    this.letGo(part);
    if (part.density) this.densityDirty = true;
  }

  /** The trees that are drawn. */
  private *treesOf(layers: readonly Layer[]) {
    for (const { detail } of layers)
      if (detail?.on)
        for (const { trees, group } of detail.parts.values())
          if (trees && group.visible) yield trees;
  }

  /** Has the trees follow the camera: called once a frame. One part's are chosen again in a frame,
   * those first for which the camera moved most. */
  followTrees(layers: readonly Layer[], eye: Eye, now: number, changed: () => void) {
    if (now < this.treesFrom) return;
    let most = 0,
      next: NearTrees | undefined;
    for (const trees of this.treesOf(layers)) {
      const moved = trees.due(eye);
      if (moved > most) [most, next] = [moved, trees];
    }
    if (!next) return;
    const start = performance.now();
    next.follow(eye, changed);
    this.treesFrom = now + TREES_REST * (performance.now() - start);
  }

  /** How many trees are drawn as model crowns and low crowns, the clumps and the trees `gathered` in
   * them, and the parts of which the trees are to change (`due`). */
  treesDrawn(layers: readonly Layer[], eye: Eye) {
    const sum = { 'model-crown': 0, 'low-crown': 0, clump: 0, gathered: 0, due: 0 };
    for (const trees of this.treesOf(layers)) {
      for (const step of ['model-crown', 'low-crown', 'clump', 'gathered'] as const)
        sum[step] += trees.counts[step];
      if (trees.changing || trees.due(eye)) sum.due++;
    }
    return sum;
  }

  /** Draws a tile with its near detail or without it. */
  turn(layer: Layer, on: boolean) {
    if (!layer.detail || layer.detail.on === on) return;
    layer.detail.on = on;
    this.densityDirty = true;
    this.apply(layer);
  }

  /** The tiles moved with the scene's anchor: the density goes with them. */
  moved() {
    this.densityDirty = true;
  }

  /** What the detail replaces is hidden while the layer that replaces it shows: the buildings and the
   * plain trees by theirs, once all blocks of the tile have it. The painted ground is several layers
   * in one picture. It goes with the near ground, but shows its water through that until the near
   * water is in; and while the near streets are in and the near ground is not, it lies under them. */
  apply(layer: Layer) {
    const { detail } = layer;
    const parts = [...(detail?.parts.values() ?? [])];
    for (const part of parts) part.group.visible = Boolean(detail?.on) && this.shown.has(part.name);
    const of = (name: DetailLayer) => parts.filter((part) => part.name === name);
    const all = (name: DetailLayer) => {
      const list = of(name).filter(({ rest }) => !rest);
      return list.length > 0 && list.length >= list[0]!.blocks;
    };
    const draws = (name: DetailLayer) =>
      of(name).some(({ group, empty }) => group.visible && !empty);
    const replaced = (name: DetailLayer) => all(name) && draws(name);
    if (layer.ground) {
      const whole = Boolean(detail?.stats);
      layer.ground.visible = !(replaced('ground') && (whole || all('water')));
      const own = this.programs()?.materialOf(layer.ground) ?? (layer.ground.material as Material);
      layUnder(layer.ground, own, !whole && (draws('streets') || draws('ground')));
    }
    if (layer.buildings) layer.buildings.visible = !replaced('buildings');
    for (const mesh of layer.trees) mesh.visible = !replaced('trees');
  }

  /** Lets go of a tile's near detail; what it replaced shows again. (Parts that wait to join are the
   * caller's to `discard`.) */
  drop(layer: Layer) {
    const { detail } = layer;
    if (!detail) return;
    for (const key of [...detail.parts.keys()]) this.release(detail, key);
    layer.detail = undefined;
    this.apply(layer);
  }

  /** Merges the density of the layers drawn, if any of it changed since the last call. True when
   * `density` is new. */
  refresh(layers: () => readonly Layer[]) {
    if (!this.densityDirty) return false;
    this.mergeDensity(layers());
    return true;
  }

  /** One density grid over the detail tiles, for the style pass (4 m cells, as the app's). */
  private mergeDensity(layers: readonly Layer[]) {
    this.densityDirty = false;
    const tiles = layers.flatMap((layer) =>
      layer.detail?.on
        ? [...layer.detail.parts.values()].flatMap(({ group, density: d }) =>
            d ? [{ layer, group, d }] : [],
          )
        : [],
    );
    this.density?.texture.dispose();
    this.density = undefined;
    if (tiles.length) {
      const cellM = 4;
      let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity;
      const placed = tiles.map(({ layer, group, d }) => {
        const own = group.scale.x,
          k = layer.group.scale.x * own;
        const at = (outer: number, inner: number, start: number) =>
          outer + (inner + start * own) * layer.group.scale.x;
        const x0 = at(layer.group.position.x, group.position.x, d.rect[0]),
          z0 = at(layer.group.position.z, group.position.z, d.rect[1]);
        const w = k / d.rect[2],
          h = k / d.rect[3];
        minX = Math.min(minX, x0);
        minZ = Math.min(minZ, z0);
        maxX = Math.max(maxX, x0 + w);
        maxZ = Math.max(maxZ, z0 + h);
        return { d, x0, z0, w, h };
      });
      const cols = Math.ceil((maxX - minX) / cellM),
        rows = Math.ceil((maxZ - minZ) / cellM);
      const data = new Uint8Array(cols * rows);
      for (const { d, x0, z0, w, h } of placed) {
        const c0 = Math.round((x0 - minX) / cellM),
          r0 = Math.round((z0 - minZ) / cellM);
        const cs = Math.round(w / cellM),
          rs = Math.round(h / cellM);
        for (let r = 0; r < rs; r++) {
          const sr = Math.min(d.height - 1, Math.floor(((r + 0.5) / rs) * d.height));
          for (let c = 0; c < cs; c++) {
            const sc = Math.min(d.width - 1, Math.floor(((c + 0.5) / cs) * d.width));
            const at = (r0 + r) * cols + c0 + c;
            if (r0 + r < rows && c0 + c < cols)
              data[at] = Math.max(data[at]!, d.data[sr * d.width + sc]!);
          }
        }
      }
      const texture = new DataTexture(data, cols, rows, RedFormat);
      texture.magFilter = texture.minFilter = LinearFilter;
      texture.needsUpdate = true;
      this.density = { texture, rect: [minX, minZ, 1 / (cols * cellM), 1 / (rows * cellM)] };
    }
  }
}
