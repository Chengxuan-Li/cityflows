// Prototype (not for main): the tiles round the camera. Asks the workers for them nearest first,
// places each in the session's frame, hands its buffers to the GPU and drops what falls behind.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DataTexture,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  RedFormat,
  SRGBColorSpace,
  Texture,
  type Material,
  type Object3D,
} from 'three';
import { buildingMaterial } from '../../src/render3d/context';
import { mapPalettes } from '../../src/render/style';
import { latticeUnit } from '../../src/geo/seed';
import { looks, vec, type Element } from '../../src/render3d/style-looks';
import type { Pick } from './assemble';
import {
  EXTENT,
  WORLD,
  lonLatToUnit,
  tileFrame,
  tileKey,
  type TileFrame,
  type TileId,
} from './overture';
import { regionTouches, sheetKey, type Sheets } from './sheets';
import { cacheHas, cacheKey } from './cache';
import { Fetcher } from './fetcher';
import { detailLayers, type Density, type DetailLayer } from './detail';
import type { PackedLayer } from './pack';
import { unpack, type Unpacked } from './unpack';
import type { BuildJob, DetailJob, DetailTimes, Packed, TileStats } from './worker';

const EARTH_M = 2 * Math.PI * 6378137;
const GROUND_N = 65;

/** The painted ground keeps its own colours in a drawn style, lit and shaded as the style does. */
const GROUND_ELEMENT: Element = 'other';

// The ground is painted in a pale map palette (ground.ts). In a drawn style (`CF_DRAWN`, which
// style-pass.ts defines in its variants) the paint is taken to the Model city's palette: greens to
// its lawn, darker where the paint is (woods), blues to its water, and the rest darkened so that
// open land reads as its stone ground and a carriageway as its asphalt. Snow stays white.
const model = looks.model.palette;
const groundGrade = `
#ifdef CF_DRAWN
{
  vec3 c = diffuseColor.rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float green = smoothstep(0.02, 0.08, c.g - max(c.r, c.b));
  float blue = smoothstep(0.03, 0.10, c.b - c.r) * (1.0 - green) * (1.0 - smoothstep(0.72, 0.84, lum));
  vec3 at = (styleCamera * vec4(-vViewPosition, 1.0)).xyz;
  float grain = cfNoise(at.xz / 28.0) * 0.6 + cfNoise(at.xz / 7.0) * 0.4;
  vec3 plain = c * mix(mix(0.42, 0.57, smoothstep(0.6, 0.75, lum)), 1.0, smoothstep(0.86, 0.92, lum));
  vec3 lawn = ${vec(model.grass)} * pow(lum / 0.67, 1.6) * (0.7 + 0.24 * grain);
  diffuseColor.rgb = mix(mix(plain, lawn, green), ${vec(model.water)}, blue);
}
#endif`;

function groundMaterial() {
  const material = new MeshLambertMaterial({ color: 0xffffff });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>${groundGrade}`,
    );
  };
  material.customProgramCacheKey = () => 'globe-ground';
  return material;
}

export interface Settings {
  release: string;
  /** Tiles each way round the camera's tile drawn in full; one more ring is drawn plain. */
  near: number;
  far: number;
  useCache: boolean;
  workers: number;
  /** How many of the tiles nearest the camera's target get the near detail (detail.ts): streets,
   * the graded ground, trees and the rest. 0: none. */
  detail: number;
  /** The layers of it that are built. */
  layers: DetailLayer[];
  /** Cells of its terrain grid along a tile's side. */
  cells: number;
  /** Satellite land cover under it, where OSM maps nothing. */
  landCover: boolean;
  /** The model city's lobed crowns, or the plain kits'. */
  crowns: 'model' | 'kit';
}

/** The near detail of a tile as it is drawn. */
interface Detail {
  group: Group;
  unpacked: Unpacked;
  stats: DetailTimes;
  density?: Density;
  /** Milliseconds on the main thread to make its objects. */
  unpackMs: number;
  /** From the moment it was asked for. */
  doneMs: number;
}

interface Layer {
  group: Group;
  buildings?: Mesh;
  ground?: Mesh;
  texture?: Texture;
  trees: InstancedMesh[];
  picks: Pick[];
  heights?: Float32Array;
  stats?: TileStats;
  sheets: string;
  detail?: Detail;
  /** The near detail: asked for, being built, or failed. */
  detailState?: 'queued' | 'building' | 'failed';
  /** What a failed build measured before it stopped. */
  detailStats?: DetailTimes;
  detailAsked?: number;
  detailError?: string;
}

interface Slot {
  tile: TileId;
  frame: TileFrame;
  detail: 'near' | 'far';
  /** What is drawn. */
  layer?: Layer;
  /** What was drawn before the last rule change, for the before-and-after view. */
  before?: Layer;
  job?: number;
  state: 'queued' | 'building' | 'first' | 'complete' | 'failed';
  /** When the tile was asked for, on the page's clock. */
  asked: number;
  firstAt?: number;
  completeAt?: number;
  error?: string;
}

const tmp = new Matrix4();

function geometryOf(packed: Packed) {
  const geometry = new BufferGeometry();
  for (const [name, a] of Object.entries(packed.attributes))
    geometry.setAttribute(
      name,
      new BufferAttribute(a.array as Float32Array, a.itemSize, a.normalized),
    );
  if (packed.index) geometry.setIndex(new BufferAttribute(packed.index as Uint32Array, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

/** Once a buffer is on the GPU its copy in memory is let go. */
function releaseAfterUpload(geometry: BufferGeometry) {
  const release = function (this: BufferAttribute) {
    (this as unknown as { array: unknown }).array = new Float32Array(0);
  };
  for (const attribute of Object.values(geometry.attributes)) {
    const before = (attribute as BufferAttribute).onUploadCallback as (() => void) | undefined;
    (attribute as BufferAttribute).onUpload(function (this: BufferAttribute) {
      before?.call(this);
      release.call(this);
    });
  }
  geometry.index?.onUpload(release);
}

export class Tiles {
  readonly root = new Group();
  readonly beforeRoot = new Group();
  /** What each mesh is drawn as in the app's drawn styles (style-pass.ts `StyleParts`). */
  readonly parts = new Map<Object3D, Element>();
  private readonly slots = new Map<string, Slot>();
  private readonly workers: Worker[] = [];
  private readonly busy = new Map<Worker, number>();
  private readonly jobs = new Map<number, Slot>();
  private readonly detailJobs = new Map<number, { slot: Slot; layer: Layer }>();
  /** The layers of the near detail that are shown. */
  readonly shown = new Set<DetailLayer>(detailLayers);
  /** The built density under the detail tiles, one grid for the style pass's lawns. */
  density?: { texture: DataTexture; rect: [number, number, number, number] };
  onDensity: () => void = () => {};
  private densityDirty = false;
  private nextJob = 1;
  readonly fetcher: Fetcher;
  private readonly walls: Material;
  private readonly crowns = [new IcosahedronGeometry(1, 0), new ConeGeometry(0.55, 1.6, 6)];
  private readonly crownMaterial = new MeshLambertMaterial({ color: 0xffffff });
  /** Units of the session's origin, and metres to a unit there. */
  private ox = 0;
  private oy = 0;
  private m0 = 1;
  private centre: TileId = { z: 14, x: 0, y: 0 };
  /** Units of the camera's target. */
  private target: [number, number] = [0, 0];
  /** False until a place is chosen: nothing is asked for before. */
  private entered = false;
  /** The page's clock when the place was entered or the rules last changed. */
  epoch = performance.now();
  /** Fires whenever a tile arrives or changes. */
  onChange: () => void = () => {};
  /** After a rule change: buildings whose drawing changed, tiles rebuilt, tiles left alone. */
  lastChange?: { buildings: number; tiles: number; kept: number; startedAt: number; ms?: number };

  constructor(
    public sheets: Sheets,
    readonly settings: Settings,
  ) {
    const walls = buildingMaterial(mapPalettes.light.buildings.window);
    walls.side = DoubleSide;
    this.walls = walls;
    this.crowns[0]!.translate(0, 0.75, 0);
    this.crowns[1]!.translate(0, 0.8, 0);
    this.fetcher = new Fetcher(settings.release);
    for (let i = 0; i < settings.workers; i++) {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => this.received(worker, event.data);
      this.workers.push(worker);
    }
  }

  /** Starts a session at a place: the origin of the scene's frame. */
  enter(lon: number, lat: number) {
    for (const key of [...this.slots.keys()]) this.drop(key);
    [this.ox, this.oy] = lonLatToUnit(lon, lat);
    this.m0 = (EARTH_M / WORLD) * Math.cos((lat * Math.PI) / 180);
    this.epoch = performance.now();
    this.lastChange = undefined;
    this.entered = true;
    this.moveTo(0, 0);
  }

  /** The scene's x and z of a unit. */
  toScene(ux: number, uy: number) {
    return { x: (ux - this.ox) * this.m0, z: (uy - this.oy) * this.m0 };
  }
  toUnit(x: number, z: number): [number, number] {
    return [this.ox + x / this.m0, this.oy + z / this.m0];
  }

  /** Asks for the tiles round a point of the scene and drops those far from it. */
  moveTo(x: number, z: number) {
    if (!this.entered) return;
    const [ux, uy] = this.toUnit(x, z);
    const centre = { z: 14, x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
    this.centre = centre;
    const { near, far } = this.settings;
    const wanted = new Map<string, 'near' | 'far'>();
    for (let dy = -far; dy <= far; dy++)
      for (let dx = -far; dx <= far; dx++) {
        const tile = { z: 14, x: centre.x + dx, y: centre.y + dy };
        if (tile.y < 0 || tile.y >= 2 ** 14) continue;
        tile.x = ((tile.x % 2 ** 14) + 2 ** 14) % 2 ** 14;
        wanted.set(tileKey(tile), Math.max(Math.abs(dx), Math.abs(dy)) <= near ? 'near' : 'far');
      }
    for (const [key, slot] of this.slots) {
      const distance = Math.max(Math.abs(slot.tile.x - centre.x), Math.abs(slot.tile.y - centre.y));
      if (distance > far + 1) this.drop(key);
      // The near detail stays while the tile is near, and goes when it is not.
      else if (distance > near && slot.layer?.detail) this.dropDetail(slot.layer);
    }
    this.target = [ux, uy];
    this.trimDetail();
    const apart = (key: string) => {
      const [, tx, ty] = key.split('/').map(Number);
      return Math.max(Math.abs(tx! - centre.x), Math.abs(ty! - centre.y));
    };
    // The tile under the camera first: the requests of a view share one connection.
    for (const [key, detail] of [...wanted].sort((a, b) => apart(a[0]) - apart(b[0]))) {
      const slot = this.slots.get(key);
      if (!slot) {
        const [z, tx, ty] = key.split('/').map(Number);
        const tile = { z: z!, x: tx!, y: ty! };
        // A near tile is asked for now, unless it is in the cache and needs nothing from the
        // network. A far tile is asked for when a worker starts on it, so that it does not take
        // bandwidth from the first view.
        const texturePx = detail === 'near' ? 2048 : 1024;
        const { release, useCache } = this.settings;
        if (detail === 'far') {
          // Nothing yet.
        } else if (!useCache) this.fetcher.prefetch(tile);
        else
          void cacheHas(
            cacheKey(release, tile, detail, texturePx, sheetKey(this.sheets, tile)),
          ).then((has) => {
            if (!has) this.fetcher.prefetch(tile);
          });
        this.slots.set(key, {
          tile,
          frame: tileFrame(tile),
          detail,
          state: 'queued',
          asked: performance.now(),
        });
      } else if (slot.detail !== detail && detail === 'near') {
        // A plain tile that came near is built again in full; what is drawn stays until then.
        slot.detail = detail;
        if (slot.state !== 'building') slot.state = 'queued';
        slot.asked = performance.now();
        slot.firstAt = slot.completeAt = undefined;
      }
    }
    this.pump();
  }

  /** New rules: the tiles whose key changed are built again; the others stay as they are. */
  setSheets(sheets: Sheets) {
    const previous = this.sheets;
    this.sheets = sheets;
    this.epoch = performance.now();
    let tiles = 0,
      kept = 0;
    for (const slot of this.slots.values()) {
      if (sheetKey(previous, slot.tile) === sheetKey(sheets, slot.tile)) {
        kept++;
        continue;
      }
      tiles++;
      if (slot.before) this.dispose(slot.before);
      slot.before = slot.layer;
      if (slot.before) {
        this.root.remove(slot.before.group);
        this.beforeRoot.add(slot.before.group);
      }
      slot.layer = undefined;
      slot.state = 'queued';
      slot.job = undefined;
      slot.asked = performance.now();
      slot.firstAt = slot.completeAt = undefined;
    }
    this.lastChange = { buildings: 0, tiles, kept, startedAt: this.epoch };
    this.pump();
    this.onChange();
  }

  /** The tiles that get the near detail: the nearest to the camera's target. */
  private detailWanted() {
    const [ux, uy] = this.target;
    const apart = (slot: Slot) => Math.hypot(slot.frame.cx - ux, slot.frame.cy - uy);
    return [...this.slots.values()]
      .filter((slot) => slot.detail === 'near')
      .sort((a, b) => apart(a) - apart(b))
      .slice(0, this.settings.detail);
  }

  /** Lets go of the near detail of tiles that fell behind: those wanted keep theirs, and two
   * more, so that a camera that moves back and forth does not build a tile twice. */
  private trimDetail() {
    const [ux, uy] = this.target;
    const apart = (slot: Slot) => Math.hypot(slot.frame.cx - ux, slot.frame.cy - uy);
    const keep = this.settings.detail ? this.settings.detail + 2 : 0;
    [...this.slots.values()]
      .filter((slot) => slot.layer?.detail)
      .sort((a, b) => apart(a) - apart(b))
      .slice(keep)
      .forEach((slot) => this.dropDetail(slot.layer!));
  }

  /** How many tiles get the near detail, from now on. */
  setDetail(count: number) {
    this.settings.detail = count;
    for (const slot of this.slots.values())
      if (slot.layer?.detailState === 'failed') slot.layer.detailState = undefined;
    this.trimDetail();
    if (count === 0)
      for (const slot of this.slots.values()) if (slot.layer?.detail) this.dropDetail(slot.layer);
    this.pump();
    this.onChange();
  }

  private pump() {
    const queued = [...this.slots.values()]
      .filter((slot) => slot.state === 'queued')
      .sort((a, b) => this.rank(a) - this.rank(b));
    // The near detail waits for every tile's own view.
    const details = queued.length
      ? []
      : this.detailWanted().filter(
          (slot) =>
            slot.state === 'complete' &&
            slot.layer &&
            !slot.layer.detail &&
            (slot.layer.detailState ?? 'queued') === 'queued',
        );
    for (const worker of this.workers) {
      if (this.busy.has(worker)) continue;
      const slot = queued.shift();
      if (!slot) {
        const next = details.shift();
        if (!next?.layer) return;
        const id = this.nextJob++;
        next.layer.detailState = 'building';
        next.layer.detailAsked = performance.now();
        this.detailJobs.set(id, { slot: next, layer: next.layer });
        this.busy.set(worker, id);
        const job: DetailJob = {
          type: 'detail',
          id,
          tile: next.tile,
          sheets: this.sheets,
          layers: this.settings.layers,
          cells: this.settings.cells,
          landCover: this.settings.landCover,
          crowns: this.settings.crowns,
        };
        worker.postMessage(job);
        continue;
      }
      const id = this.nextJob++;
      slot.state = 'building';
      slot.job = id;
      this.jobs.set(id, slot);
      this.busy.set(worker, id);
      const job: BuildJob = {
        type: 'build',
        id,
        tile: slot.tile,
        detail: slot.detail,
        sheets: this.sheets,
        release: this.settings.release,
        useCache: this.settings.useCache,
        texturePx: slot.detail === 'near' ? 2048 : 1024,
      };
      worker.postMessage(job);
    }
  }

  private rank(slot: Slot) {
    const distance = Math.max(
      Math.abs(slot.tile.x - this.centre.x),
      Math.abs(slot.tile.y - this.centre.y),
    );
    return distance + (slot.detail === 'far' ? 10 : 0);
  }

  private received(
    worker: Worker,
    message: {
      type: 'first' | 'complete' | 'error' | 'cache' | 'need' | 'detail';
      id: number;
      layer?: PackedLayer;
      offset?: { x: number; y: number };
      density?: Density;
      theme?: string;
      tile?: TileId;
      buildings?: Packed;
      ground?: {
        positions: Float32Array;
        normals: Float32Array;
        uvs: Float32Array;
        indices: Uint16Array;
      };
      bitmap?: ImageBitmap;
      picks?: Pick[];
      trees?: Float32Array;
      stats?: TileStats;
      message?: string;
    },
  ) {
    if (message.type === 'cache') return;
    // A worker's own requests ('need') count ids of their own: only a result ends a detail job.
    const detailed =
      message.type === 'detail' || message.type === 'error'
        ? this.detailJobs.get(message.id)
        : undefined;
    if (detailed) {
      this.detailJobs.delete(message.id);
      if (this.busy.get(worker) === message.id) this.busy.delete(worker);
      const { slot, layer } = detailed;
      const current = this.slots.get(tileKey(slot.tile)) === slot && slot.layer === layer;
      const stats = message.stats as unknown as DetailTimes | undefined;
      if (message.type === 'detail' && current && message.layer && stats) {
        this.attach(slot, layer, message.layer, message.offset!, stats, message.density);
        layer.detailState = undefined;
      } else if (current) {
        layer.detailState = 'failed';
        layer.detailError =
          message.message ?? stats?.errors.join('; ') ?? 'no detail for this tile';
        if (stats) layer.detailStats = stats;
        console.error('detail', tileKey(slot.tile), layer.detailError);
      }
      this.pump();
      this.onChange();
      return;
    }
    if (message.type === 'need') {
      // A worker asks for a tile of an archive: a copy, since other workers may ask for it too.
      void this.fetcher
        .get(message.theme!, message.tile!)
        .catch(() => undefined)
        .then((data) => {
          const copy = data?.slice(0);
          worker.postMessage({ type: 'have', id: message.id, data: copy }, copy ? [copy] : []);
        });
      return;
    }
    const slot = this.jobs.get(message.id);
    const finished = message.type !== 'first';
    if (finished) {
      this.jobs.delete(message.id);
      if (this.busy.get(worker) === message.id) this.busy.delete(worker);
    }
    // A tile dropped or asked for again while it was being built: its result is not used.
    if (!slot || slot.job !== message.id) {
      message.bitmap?.close();
      if (finished) this.pump();
      return;
    }
    if (message.type === 'error') {
      slot.state = 'failed';
      slot.error = message.message;
      console.error('tile', tileKey(slot.tile), message.message);
    } else if (message.type === 'first') {
      const previous = slot.layer;
      slot.layer = this.layerOf(slot, message);
      if (previous) this.dispose(previous);
      slot.state = 'first';
      slot.firstAt = performance.now();
      if (this.lastChange && slot.before && slot.layer) {
        const was = new Map(slot.before.picks.map((pick) => [pick.ref, pick.drawn]));
        for (const pick of slot.layer.picks)
          if (was.get(pick.ref) !== pick.drawn) this.lastChange.buildings++;
      }
    } else if (slot.layer) {
      if (message.bitmap) this.setTexture(slot.layer, message.bitmap);
      if (message.trees) this.plant(slot, slot.layer, message.trees);
      slot.layer.stats = message.stats;
      slot.state = 'complete';
      slot.completeAt = performance.now();
    }
    if (this.lastChange && !this.lastChange.ms && this.pending().first === 0)
      this.lastChange.ms = performance.now() - this.lastChange.startedAt;
    if (finished) this.pump();
    this.onChange();
  }

  private layerOf(
    slot: Slot,
    message: {
      buildings?: Packed;
      ground?: {
        positions: Float32Array;
        normals: Float32Array;
        uvs: Float32Array;
        indices: Uint16Array;
      };
      bitmap?: ImageBitmap;
      picks?: Pick[];
      stats?: TileStats;
    },
  ): Layer {
    const group = new Group();
    const centre = this.toScene(slot.frame.cx, slot.frame.cy);
    const k = this.m0 / slot.frame.mPerUnit;
    group.position.set(centre.x, 0, centre.z);
    group.scale.set(k, 1, k);
    group.updateMatrixWorld(true);
    group.userData.replaces = Boolean(slot.before);
    const layer: Layer = {
      group,
      trees: [],
      picks: message.picks ?? [],
      stats: message.stats,
      sheets: sheetKey(this.sheets, slot.tile),
    };
    if (message.ground) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(message.ground.positions, 3));
      geometry.setAttribute('uv', new BufferAttribute(message.ground.uvs, 2));
      geometry.setIndex(new BufferAttribute(message.ground.indices, 1));
      geometry.setAttribute('normal', new BufferAttribute(message.ground.normals, 3));
      layer.heights = new Float32Array(GROUND_N * GROUND_N);
      for (let i = 0; i < layer.heights.length; i++)
        layer.heights[i] = message.ground.positions[i * 3 + 1]!;
      layer.ground = new Mesh(geometry, groundMaterial());
      // Always drawn, so that its texture reaches the GPU and the picture in memory is let go.
      layer.ground.frustumCulled = false;
      layer.ground.receiveShadow = true;
      this.parts.set(layer.ground, GROUND_ELEMENT);
      group.add(layer.ground);
      if (message.bitmap) this.setTexture(layer, message.bitmap);
    }
    // A tile without buildings has an empty geometry: no mesh.
    if (message.buildings?.attributes.normal) {
      const geometry = geometryOf(message.buildings);
      // A tile outside the camera's view is not drawn, so its buffers would stay in memory: it is
      // drawn once whatever the view, and culled again from then on.
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, this.walls);
      mesh.frustumCulled = false;
      (geometry.attributes.position as BufferAttribute).onUpload(() => (mesh.frustumCulled = true));
      releaseAfterUpload(geometry);
      mesh.castShadow = mesh.receiveShadow = true;
      this.parts.set(mesh, 'building');
      layer.buildings = mesh;
      group.add(layer.buildings);
    }
    this.root.add(group);
    return layer;
  }

  /** The near detail from a worker, drawn in place of the tile's painted ground, plain trees and
   * first buildings where it brings its own. */
  private attach(
    slot: Slot,
    layer: Layer,
    packed: PackedLayer,
    offset: { x: number; y: number },
    stats: DetailTimes,
    density: Density | undefined,
  ) {
    const start = performance.now();
    const unpacked = unpack(packed);
    const group = new Group();
    group.position.set(offset.x, 0, offset.y);
    for (const [name, part] of unpacked.layers) {
      part.visible = this.shown.has(name as DetailLayer);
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
      doneMs: performance.now() - (layer.detailAsked ?? start),
    };
    this.applyDetail(layer);
    if (density) this.densityDirty = true;
    void slot;
  }

  /** What the detail replaces is hidden while the layer that replaces it shows. */
  private applyDetail(layer: Layer) {
    const has = (name: DetailLayer) =>
      Boolean(layer.detail?.unpacked.layers.has(name) && this.shown.has(name));
    for (const [name, part] of layer.detail?.unpacked.layers ?? [])
      part.visible = this.shown.has(name as DetailLayer);
    if (layer.ground) layer.ground.visible = !has('ground');
    if (layer.buildings) layer.buildings.visible = !has('buildings');
    for (const mesh of layer.trees) mesh.visible = !has('trees');
  }

  /** Shows or hides a layer of the near detail in every tile. */
  show(name: DetailLayer, on: boolean) {
    if (on) this.shown.add(name);
    else this.shown.delete(name);
    for (const slot of this.slots.values())
      for (const layer of [slot.layer, slot.before]) if (layer) this.applyDetail(layer);
    this.onChange();
  }

  private dropDetail(layer: Layer) {
    const detail = layer.detail;
    layer.detailState = undefined;
    if (!detail) return;
    for (const object of detail.unpacked.elements.keys()) this.parts.delete(object);
    detail.group.removeFromParent();
    detail.unpacked.dispose();
    layer.detail = undefined;
    this.applyDetail(layer);
    if (detail.density) this.densityDirty = true;
  }

  /** One density grid over the detail tiles, for the style pass (4 m cells, as the app's). */
  private mergeDensity() {
    this.densityDirty = false;
    const tiles = [...this.slots.values()].flatMap((slot) =>
      slot.layer?.detail?.density
        ? [{ slot, layer: slot.layer, d: slot.layer.detail.density }]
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
    this.onDensity();
  }

  /** Called once a frame: work that waits for several tiles to settle. */
  tick() {
    if (this.densityDirty) this.mergeDensity();
  }

  private setTexture(layer: Layer, bitmap: ImageBitmap) {
    const material = layer.ground?.material as MeshLambertMaterial | undefined;
    if (!material) return bitmap.close();
    const old = layer.texture;
    const texture = new Texture(bitmap);
    texture.colorSpace = SRGBColorSpace;
    texture.flipY = false;
    texture.anisotropy = 8;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    // The bitmap's copy in memory goes once the GPU has it.
    texture.onUpdate = () => bitmap.close();
    material.map = texture;
    material.needsUpdate = true;
    layer.texture = texture;
    old?.dispose();
  }

  private plant(slot: Slot, layer: Layer, trees: Float32Array) {
    for (const mesh of layer.trees) {
      layer.group.remove(mesh);
      this.parts.delete(mesh);
      mesh.dispose();
    }
    layer.trees = [];
    const count = trees.length / 5;
    const byKind = [0, 0];
    for (let i = 0; i < count; i++) byKind[trees[i * 5 + 4]!]!++;
    const colour = new Color();
    for (const kind of [0, 1]) {
      if (!byKind[kind]) continue;
      const mesh = new InstancedMesh(this.crowns[kind]!, this.crownMaterial, byKind[kind]!);
      let n = 0;
      for (let i = 0; i < count; i++) {
        if (trees[i * 5 + 4] !== kind) continue;
        const height = trees[i * 5 + 3]!;
        const width = kind ? height * 0.42 : height * 0.5;
        tmp.makeScale(width, kind ? height / 1.6 : height * 0.62, width);
        tmp.setPosition(
          trees[i * 5]!,
          trees[i * 5 + 1]! + (kind ? 0 : height * 0.12),
          trees[i * 5 + 2]!,
        );
        mesh.setMatrixAt(n, tmp);
        const shade = latticeUnit(
          Math.round(trees[i * 5]! * 10),
          Math.round(trees[i * 5 + 2]! * 10),
        );
        if (kind) colour.setHSL(0.36 + 0.04 * shade, 0.3, 0.27 + 0.07 * shade);
        else colour.setHSL(0.25 + 0.07 * shade, 0.34, 0.36 + 0.1 * shade);
        mesh.setColorAt(n++, colour);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      this.parts.set(mesh, 'tree');
      layer.group.add(mesh);
      layer.trees.push(mesh);
    }
    void slot;
  }

  private dispose(layer: Layer) {
    this.dropDetail(layer);
    layer.group.removeFromParent();
    layer.buildings?.geometry.dispose();
    layer.ground?.geometry.dispose();
    (layer.ground?.material as Material | undefined)?.dispose();
    layer.texture?.dispose();
    for (const mesh of layer.trees) {
      this.parts.delete(mesh);
      mesh.dispose();
    }
    if (layer.ground) this.parts.delete(layer.ground);
    if (layer.buildings) this.parts.delete(layer.buildings);
  }

  private drop(key: string) {
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.layer) this.dispose(slot.layer);
    if (slot.before) this.dispose(slot.before);
    this.slots.delete(key);
  }

  /** Forgets the "before" state of the last rule change. */
  clearBefore() {
    for (const slot of this.slots.values()) {
      if (slot.before) this.dispose(slot.before);
      slot.before = undefined;
      if (slot.layer) slot.layer.group.userData.replaces = false;
    }
  }

  get hasBefore() {
    return [...this.slots.values()].some((slot) => slot.before);
  }

  /** Tiles still to show their first view, and still to complete. */
  pending() {
    let first = 0,
      complete = 0;
    for (const slot of this.slots.values()) {
      if (slot.state === 'queued' || slot.state === 'building') first++;
      if (slot.state !== 'complete' && slot.state !== 'failed') complete++;
    }
    return { first, complete };
  }

  /** The ground's height at a point of the scene, from the tile that holds it. */
  groundAt(x: number, z: number): number | undefined {
    const [ux, uy] = this.toUnit(x, z);
    const slot = this.slots.get(`14/${Math.floor(ux / EXTENT)}/${Math.floor(uy / EXTENT)}`);
    const heights = (slot?.layer ?? slot?.before)?.heights;
    if (!slot || !heights) return undefined;
    const fx = ((ux - slot.tile.x * EXTENT) / EXTENT) * (GROUND_N - 1),
      fy = ((uy - slot.tile.y * EXTENT) / EXTENT) * (GROUND_N - 1);
    const c = Math.min(GROUND_N - 2, Math.max(0, Math.floor(fx))),
      r = Math.min(GROUND_N - 2, Math.max(0, Math.floor(fy)));
    const dx = fx - c,
      dy = fy - r,
      i = r * GROUND_N + c;
    return (
      (heights[i]! * (1 - dx) + heights[i + 1]! * dx) * (1 - dy) +
      (heights[i + GROUND_N]! * (1 - dx) + heights[i + GROUND_N + 1]! * dx) * dy
    );
  }

  /** The building a ray meets first: stepped along the ray, 2 m at a time. */
  pick(
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ) {
    for (let t = 5; t < 6000; t += 2) {
      const x = origin.x + direction.x * t,
        y = origin.y + direction.y * t,
        z = origin.z + direction.z * t;
      const ground = this.groundAt(x, z);
      if (ground === undefined) continue;
      if (y < ground - 1) return undefined;
      if (y > ground + 400) continue;
      const [ux, uy] = this.toUnit(x, z);
      const home = { x: Math.floor(ux / EXTENT), y: Math.floor(uy / EXTENT) };
      // A building may be drawn by the tile next door.
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const slot = this.slots.get(`14/${home.x + dx}/${home.y + dy}`);
          if (!slot?.layer) continue;
          const lx = (ux - slot.frame.cx) * slot.frame.mPerUnit,
            ly = (uy - slot.frame.cy) * slot.frame.mPerUnit;
          for (const pick of slot.layer.picks) {
            if (lx < pick.box[0] || ly < pick.box[1] || lx > pick.box[2] || ly > pick.box[3])
              continue;
            if (y > ground + pick.topM + 3) continue;
            let inside = false;
            const ring = pick.ring;
            for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
              const ax = ring[i]!,
                ay = ring[i + 1]!,
                bx = ring[j]!,
                by = ring[j + 1]!;
              if (ay > ly !== by > ly && lx < ((bx - ax) * (ly - ay)) / (by - ay) + ax)
                inside = !inside;
            }
            if (inside) return { pick, tile: slot.tile, at: { x, y, z } };
          }
        }
    }
    return undefined;
  }

  /** What the page and the measurements read. */
  report() {
    const tiles = [...this.slots.values()].map((slot) => ({
      tile: tileKey(slot.tile),
      detail: slot.detail,
      state: slot.state,
      distance: Math.max(
        Math.abs(slot.tile.x - this.centre.x),
        Math.abs(slot.tile.y - this.centre.y),
      ),
      firstAt: slot.firstAt === undefined ? undefined : slot.firstAt - this.epoch,
      completeAt: slot.completeAt === undefined ? undefined : slot.completeAt - this.epoch,
      touched: regionTouches(this.sheets.region, slot.tile),
      stats: slot.layer?.stats,
      error: slot.error,
      detailState: slot.layer?.detail ? 'done' : slot.layer?.detailState,
      detailStats: slot.layer?.detail?.stats ?? slot.layer?.detailStats,
      detailUnpackMs: slot.layer?.detail?.unpackMs,
      detailDoneMs: slot.layer?.detail?.doneMs,
      detailError: slot.layer?.detailError,
    }));
    const wanted = this.detailWanted();
    const done = (
      which: 'firstAt' | 'completeAt',
      filter: (t: (typeof tiles)[number]) => boolean,
    ) => {
      const set = tiles.filter(filter);
      return set.length && set.every((t) => t[which] !== undefined || t.state === 'failed')
        ? Math.max(0, ...set.map((t) => t[which] ?? 0))
        : undefined;
    };
    return {
      centre: tileKey(this.centre),
      /** The page's clock at the moment the times below count from. */
      epochMs: this.epoch,
      tiles,
      /** Milliseconds from entering (or from the rule change) to the tile under the camera, to
       * every near tile, and to everything. */
      firstViewCentreMs: done('firstAt', (t) => t.distance === 0),
      firstViewNearMs: done('firstAt', (t) => t.detail === 'near'),
      completeNearMs: done('completeAt', (t) => t.detail === 'near'),
      completeAllMs: done('completeAt', () => true),
      pending: this.pending(),
      /** Tiles whose near detail is still to come. */
      detailPending: wanted.filter(
        (slot) => !slot.layer?.detail && slot.layer?.detailState !== 'failed',
      ).length,
      detailWanted: wanted.length,
      lastChange: this.lastChange,
    };
  }

  cache(op: 'clear' | 'stats') {
    return new Promise<{ tiles: number; bytes: number }>((resolve) => {
      const worker = this.workers[0]!;
      const id = this.nextJob++;
      const listen = (event: MessageEvent) => {
        if (event.data?.type !== 'cache' || event.data.id !== id) return;
        worker.removeEventListener('message', listen);
        resolve(event.data.stats);
      };
      worker.addEventListener('message', listen);
      worker.postMessage({ type: 'cache', op, id });
    });
  }
}
