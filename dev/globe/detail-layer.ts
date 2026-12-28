// Prototype (not for main): the near detail of a tile as it is drawn. A worker's packed layers
// (job-detail.ts) attached to the tile, shown and hidden by layer, and dropped; and the built
// density of all of them merged into one texture for the style pass.
import {
  DataTexture,
  Group,
  LinearFilter,
  Mesh,
  RedFormat,
  Vector4,
  type Object3D,
  type ShaderMaterial,
} from 'three';
import type { Element } from '../../src/render3d/style-looks';
import { detailLayers, type Density, type DetailLayer } from './detail';
import type { PackedLayer } from './pack';
import type { Layer } from './tile-layer';
import { unpack, type Unpacked } from './unpack';
import type { DetailTimes } from './job-detail';

/** The near detail of a tile as it is drawn. */
export interface Detail {
  group: Group;
  unpacked: Unpacked;
  stats: DetailTimes;
  density?: Density;
  /** Milliseconds on the main thread to make its objects. */
  unpackMs: number;
  /** From the moment it was asked for. */
  doneMs: number;
  /** The layers that have joined the scene; the rest wait for a frame of their own. */
  joined: Set<DetailLayer>;
  /** False while the tile is to be drawn without it. */
  on: boolean;
}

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

  /** `parts` is told what each object is drawn as (tiles.ts). */
  constructor(private readonly parts: Map<Object3D, Element>) {}

  /** The near detail from a worker, in place of any the tile had, and drawn in place of the tile's painted ground, plain trees and
   * first buildings where it brings its own. Nothing of it shows yet: gives the names of its layers,
   * for `join`. `asked`: when, on the page's clock. */
  attach(
    layer: Layer,
    packed: PackedLayer,
    offset: { x: number; y: number },
    stats: DetailTimes,
    density: Density | undefined,
    asked: number,
  ) {
    this.drop(layer);
    const start = performance.now();
    const unpacked = unpack(packed);
    const group = new Group();
    group.position.set(offset.x, 0, offset.y);
    for (const part of unpacked.layers.values()) {
      part.traverse(restoreWires);
      group.add(part);
    }
    for (const [object, element] of unpacked.elements) this.parts.set(object, element);
    layer.group.add(group);
    layer.detail = {
      group,
      unpacked,
      stats,
      density,
      unpackMs: performance.now() - start,
      doneMs: performance.now() - asked,
      joined: new Set(),
      on: true,
    };
    this.apply(layer);
    if (density) this.densityDirty = true;
    return [...unpacked.layers.keys()] as DetailLayer[];
  }

  /** A layer of the near detail joins the scene, and what it replaces leaves it. */
  join(layer: Layer, name: DetailLayer) {
    layer.detail?.joined.add(name);
    this.apply(layer);
  }

  /** Draws a tile with its near detail or without it. */
  turn(layer: Layer, on: boolean) {
    if (!layer.detail || layer.detail.on === on) return;
    layer.detail.on = on;
    if (layer.detail.density) this.densityDirty = true;
    this.apply(layer);
  }

  /** The tiles moved with the scene's anchor: the density goes with them. */
  moved() {
    this.densityDirty = true;
  }

  /** What the detail replaces is hidden while the layer that replaces it shows. */
  apply(layer: Layer) {
    const { detail } = layer;
    const has = (name: DetailLayer) =>
      Boolean(detail?.on && detail.joined.has(name) && this.shown.has(name));
    for (const [name, part] of detail?.unpacked.layers ?? [])
      part.visible = has(name as DetailLayer);
    if (layer.ground) layer.ground.visible = !has('ground');
    if (layer.buildings) layer.buildings.visible = !has('buildings');
    for (const mesh of layer.trees) mesh.visible = !has('trees');
  }

  /** Lets go of a tile's near detail; what it replaced shows again. */
  drop(layer: Layer) {
    const detail = layer.detail;
    if (!detail) return;
    for (const object of detail.unpacked.elements.keys()) this.parts.delete(object);
    detail.group.removeFromParent();
    detail.unpacked.dispose();
    layer.detail = undefined;
    this.apply(layer);
    if (detail.density) this.densityDirty = true;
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
      layer.detail?.on && layer.detail.density ? [{ layer, d: layer.detail.density }] : [],
    );
    this.density?.texture.dispose();
    this.density = undefined;
    if (tiles.length) {
      const cellM = 4;
      let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity;
      const placed = tiles.map(({ layer, d }) => {
        const k = layer.group.scale.x;
        const x0 = layer.group.position.x + (layer.detail!.group.position.x + d.rect[0]) * k,
          z0 = layer.group.position.z + (layer.detail!.group.position.z + d.rect[1]) * k;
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
