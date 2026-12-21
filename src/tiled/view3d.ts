import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  Frustum,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
  Vector4,
  WebGLRenderer,
  type Material,
} from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import type { Vec2 } from '../geo/vec2';
import { punctualityColours } from '../render/debug-geometry';
import type { DemoCameraPose } from '../render/demo-camera';
import { mapPalettes, markingThemes, style } from '../render/style';
import { buildingMaterial } from '../render3d/context';
import {
  farBuildingMaterial,
  farDepthMaterial,
  farRoadMaterial,
  setFarFocus,
  type FarLayer,
} from '../render3d/far';
import { focusTilesUniforms, setFocusTiles } from '../render3d/focus-tiles';
import { flatOrder } from '../render3d/ground-depth';
import { paintUniforms, thinPaint } from '../render3d/markings';
import { reflect } from '../render3d/reflection';
import { surfaceTexture } from '../render3d/vegetation';
import { punctualityBand } from '../sim/debug-snapshot';
import type { TiledDemoCamera } from './demo';
import { placePuppets, type CellDetail, type MapTile } from './detail';
import { gunzip } from './format';
import { decodeTile3d, toBufferGeometry, type MeshKind } from './geometry3d';
import type { DensityView, RoadHeightsView } from './layers/decks/view';
import { decodeLayerTile, type LayerManifest } from './layers/format';
import type { LayerFrame, LayerView, LayerViewModule, StyleRole } from './layers/types';
import { layerViews } from './layers/views';
import { createLook, type LookStyle } from './look';
import type { SnapshotMessage } from './protocol';
import {
  carMatrix,
  farCovered,
  placeCars,
  quantiles,
  shareOnLine,
  tilesByPriority,
  type TileSquare,
} from './stream3d';
import { createLoader, type Bounds } from './tiles';

/**
 * Tiled region, phase C2: the tiled page's 3D view. It compiles nothing: the region's 3D tiles
 * (phase C1's build) stream from the tile host round the camera's target, the near tiles (500 m)
 * within 2 km nearest first and those in the view before the rest, the far layer's tiles (2 km)
 * out to the horizon wherever a near tile is not shown, four requests in flight, kept least
 * recently used first past a budget of geometry bytes. Each mesh is drawn with the app's material
 * for its kind. The traffic is the worker's snapshots, as the 2D view draws them: the coarse cars
 * as boxes along their roads' lines from the loaded map tiles, the activated cells' puppets on
 * their lanes. The demo camera is a marker with its footprint on the ground; the owner's camera
 * only watches, by hand or following the demo camera from behind and above.
 *
 * Phase D: the layers (layers/views.ts) stream with the tiles; everything draws in the Model
 * style's look (look.ts), each mesh as its part (`look.tag`) with the scene's shadow flags, a
 * tile joining once its programs are compiled. The near tiles' bridge piers are drawn, and the
 * cars stand on the raised roads' surfaces (layers/decks `road-heights`).
 */

interface Entry3d {
  bytes: number;
  raw: number;
  triangles: Record<string, number>;
  box?: { min: [number, number, number]; max: [number, number, number] };
}
interface Manifest3d {
  origin: { x: number; z: number };
  tileM: number;
  farM: number;
  grid: { cols: number; rows: number };
  near: Record<string, Entry3d>;
  far: Record<string, Entry3d>;
}

interface Tile3d {
  key: string;
  far: boolean;
  /** A layer's tile (phase D): its layer; its key is `L:<layer>:<key>`. */
  layer?: string;
  meshes: Object3D[];
  /** Phase D: its programs in the look are compiled (it may join the scene). */
  ready: boolean;
  /** Geometry bytes (attributes and index, as decoded), gzipped bytes fetched, triangles. */
  bytes: number;
  gz: number;
  triangles: number;
}

/** Near tiles within this of the target, while the camera is at most `NEAR_DISTANCE_M` from it
 * (further off the far layer alone shows); far tiles out to this or 1.5 times the camera's
 * distance; the geometry kept at most, bytes; uploaded a frame at most, bytes. */
const NEAR_RADIUS_M = 2000;
const NEAR_DISTANCE_M = 5000;
const FAR_REACH_M = 12_000;
const BUDGET_BYTES = 150e6;
const UPLOAD_BYTES = 6e6;
const IN_FLIGHT = 4;
const CAMERA = 0x1f4e9c;
const ACTIVATED = 0xc2185b;
/** The coarse cars' box (length, height, width) and the puppets' (a little larger), metres; their
 * floor above the flat ground (the road surfaces lie 0.05 to 0.3 m up). */
const CAR = [4.5, 1.5, 1.8] as const;
const PUPPET = [5, 1.8, 2.1] as const;
const LIFT_M = 0.12;
/** The overlays' height above the ground. */
const OVERLAY_M = 0.6;
/** Following the demo camera: the owner's camera eases there with this time constant, ms. */
const FOLLOW_EASE_MS = 450;
const FOLLOW_PITCH_DEG = 38;

const palette = mapPalettes.light;
const bandColours = (lighten: number) =>
  [...punctualityColours, 0x8e8e93].map((hex) => {
    const c = new Color(hex).lerp(new Color(0xffffff), lighten);
    return [c.r, c.g, c.b] as const;
  });
const CAR_BANDS = bandColours(0.3);
const PUPPET_BANDS = bandColours(0);

export interface View3dStats {
  near: { shown: number; kept: number; wanted: number; gzMB: number };
  far: { shown: number; kept: number; wanted: number; gzMB: number };
  requested: number;
  inFlight: number;
  evicted: number;
  geometryMB: number;
  budgetMB: number;
  triangles: number;
  calls: number;
  frameMs: { median: number; p95: number; frames: number };
  /** The main thread's work a tile: gunzip (awaited, streamed) and the decode and meshes after
   * it (one synchronous piece), ms. */
  decode: { tiles: number; gunzipMs: number; buildMs: number; buildMaxMs: number };
  /** Phase D: each layer with a manifest, its tiles shown and kept and their gz MB. */
  layers: Record<string, { shown: number; kept: number; gzMB: number }>;
  cars: number;
  puppets: number;
  camera: { centre: Vec2; zoom: number; pitch: number; bearing: number };
  following: boolean;
}

export interface Frame3d {
  snapshot: SnapshotMessage | null;
  roadTile: readonly (MapTile | null)[];
  roadLine: ReadonlyMap<number, number>;
  details: ReadonlyMap<number, CellDetail>;
  demo: TiledDemoCamera | null;
  hulls: readonly (readonly Vec2[])[];
}

/** An instanced box whose capacity grows by doubling; `made` is told of each mesh made. */
function boxes(
  size: readonly [number, number, number],
  scene: Scene,
  made: (mesh: InstancedMesh) => void,
) {
  const geometry = new BoxGeometry(size[0], size[1], size[2]).translate(0, size[1] / 2, 0);
  const material = new MeshLambertMaterial();
  let mesh: InstancedMesh | null = null;
  let record = new Int32Array(0);
  return {
    /** Room for `n`; the matrices and the records to fill. */
    reserve(n: number) {
      if (!mesh || mesh.instanceMatrix.count < n) {
        let size = 1024;
        while (size < n) size *= 2;
        if (mesh) {
          scene.remove(mesh);
          mesh.dispose();
        }
        mesh = new InstancedMesh(geometry, material, size);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(size * 3), 3);
        mesh.frustumCulled = false;
        made(mesh);
        scene.add(mesh);
        record = new Int32Array(size);
      }
      return { matrix: mesh.instanceMatrix.array as Float32Array, record };
    },
    commit(n: number, colour: (k: number) => readonly [number, number, number]) {
      if (!mesh) return;
      const colours = mesh.instanceColor!.array as Float32Array;
      for (let k = 0; k < n; k++) colours.set(colour(k), 3 * k);
      mesh.count = n;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, 16 * n);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.clearUpdateRanges();
      mesh.instanceColor!.addUpdateRange(0, 3 * n);
      mesh.instanceColor!.needsUpdate = true;
    },
  };
}

/** Lines or triangles on the ground whose points change every frame. */
function dynamic<T extends Mesh | LineSegments>(object: T) {
  let array = new Float32Array(3 * 64);
  object.geometry.setAttribute('position', new BufferAttribute(array, 3));
  object.frustumCulled = false;
  return {
    object,
    set(points: readonly number[]) {
      if (points.length > array.length) {
        let size = array.length;
        while (size < points.length) size *= 2;
        array = new Float32Array(size);
        object.geometry.setAttribute('position', new BufferAttribute(array, 3));
      }
      array.set(points);
      object.geometry.getAttribute('position').needsUpdate = true;
      object.geometry.setDrawRange(0, points.length / 3);
    },
  };
}

export function createView3d(
  canvas: HTMLCanvasElement,
  base: string,
  options: { onOwnerInput: () => void },
) {
  // With a stencil, as the scene's (the ground skips the lowered water by it).
  const renderer = new WebGLRenderer({ canvas, antialias: true, stencil: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.2, 50_000);
  const controls = new MapControls(camera, canvas);
  controls.minPolarAngle = (5 * Math.PI) / 180;
  controls.maxPolarAngle = (80 * Math.PI) / 180;
  controls.minDistance = 10;
  controls.maxDistance = 40_000;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = false;
  controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The owner's own pan, turn or zoom ends the following.
  canvas.addEventListener('pointerdown', options.onOwnerInput);
  canvas.addEventListener('wheel', options.onOwnerInput, { passive: true });

  // The light, ground, sky and haze, and how a frame is drawn (look.ts): the Model style's, or
  // Standard's with `&look=standard`.
  const lookStyle: LookStyle =
    new URLSearchParams(window.location.search).get('look') === 'standard' ? 'standard' : 'model';
  const look = createLook(renderer, scene, camera, lookStyle);
  // Test builds: the scene and its look, for headless checks.
  if (import.meta.env.MODE === 'test')
    (window as unknown as { cityflowsTiled3d?: unknown }).cityflowsTiled3d = {
      renderer,
      scene,
      camera,
      look,
    };

  // Each kind's material, as the 3D view's (scene.ts addSurfaces, addPaint; context.ts; far.ts).
  const surfaces = new MeshLambertMaterial({ color: style.asphalt, side: DoubleSide });
  surfaces.map = surfaceTexture('asphalt');
  const markings = new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide });
  markings.vertexColors = true;
  thinPaint(markings);
  const far: FarLayer = {
    buildings: new BufferGeometry(),
    roads: new BufferGeometry(),
    uniforms: {
      farFocus: { value: new Vector4() },
      farFadeM: { value: 1 },
      farGuess: { value: 0 },
      farFlatRoof: { value: new Color(palette.buildings.flatRoof) },
      farPitchedRoof: { value: new Color(palette.buildings.pitchedRoof) },
      ...focusTilesUniforms,
    },
    counts: { buildings: 0, ridges: 0, guessed: 0 },
  };
  /** Each kind's material, draw order, part in the drawn style (scene.ts styleParts: the far
   * buildings and roads as the buildings and roads, slabs and piers by their colour as decks) and
   * shadows (scene.ts addMesh, addSurfaces on flat ground, addPaint, addFarSteps, addPiers). */
  interface KindLook {
    material: Material;
    order: number;
    role: StyleRole;
    cast: boolean;
  }
  const materials: Partial<Record<MeshKind, KindLook>> = {
    surfaces: { material: surfaces, order: flatOrder.road, role: 'road', cast: true },
    slabs: {
      material: new MeshLambertMaterial({ color: 0x899b99, side: DoubleSide }),
      order: 0,
      role: 'deck',
      cast: true,
    },
    markings: { material: markings, order: flatOrder.markings, role: 'marking', cast: false },
    crossings: {
      material: new MeshLambertMaterial({
        color: markingThemes.de.colors.stop,
        side: DoubleSide,
      }),
      order: flatOrder.crossings,
      role: 'marking',
      cast: false,
    },
    detailedBuildings: {
      material: buildingMaterial(palette.buildings.window),
      order: 0,
      role: 'building',
      cast: true,
    },
    farBuildings: {
      material: farBuildingMaterial(far, palette.buildings.window),
      order: 0,
      role: 'building',
      cast: true,
    },
    farRoads: { material: farRoadMaterial(far), order: 0, role: 'road', cast: false },
  };
  // The far buildings' shadows sink with them where a near tile is shown (far.ts).
  const farDepth = farDepthMaterial(far);
  // The bridge piers (scene.ts addPiers).
  const pierMaterial = new MeshLambertMaterial({ color: 0x95a29c });

  let manifest: Manifest3d | null = null;
  let nearSquares: TileSquare[] = [];
  let farSquares: TileSquare[] = [];
  const boxOf = new Map<string, Box3>();
  let error: string | null = null;
  const decode = { tiles: 0, gunzipMs: 0, buildMs: 0, buildMaxMs: 0 };
  let evicted = 0;

  void fetch(new URL('3d-manifest.json', base))
    .then((r) => {
      if (!r.ok) throw new Error(`3d-manifest.json: ${r.status}`);
      return r.json() as Promise<Manifest3d>;
    })
    .then((m) => {
      manifest = m;
      const square = (prefix: string, key: string, sizeM: number, sep: string) => {
        const [c, r] = key.split(sep).map(Number) as [number, number];
        const minX = m.origin.x + c * sizeM,
          minZ = m.origin.z + r * sizeM;
        return { key: prefix + key, minX, minZ, maxX: minX + sizeM, maxZ: minZ + sizeM };
      };
      nearSquares = Object.keys(m.near).map((k) => square('n:', k, m.tileM, '_'));
      farSquares = Object.keys(m.far).map((k) => square('f:', k, m.farM, '-'));
      for (const [prefix, entries] of [
        ['n:', m.near],
        ['f:', m.far],
      ] as const)
        for (const [key, entry] of Object.entries(entries))
          if (entry.box)
            boxOf.set(
              prefix + key,
              new Box3(new Vector3(...entry.box.min), new Vector3(...entry.box.max)),
            );
      // The far layer gives way, by tile, wherever a near tile is shown (the whole grid is the
      // focus's box; the fade is a metre).
      gridBox = {
        minX: m.origin.x,
        minY: m.origin.z,
        maxX: m.origin.x + m.grid.cols * m.tileM,
        maxY: m.origin.z + m.grid.rows * m.tileM,
      };
      setFarFocus(
        far,
        {
          ...gridBox,
          centre: { x: (gridBox.minX + gridBox.maxX) / 2, y: (gridBox.minY + gridBox.maxY) / 2 },
        },
        1,
      );
      maskDirty = true;
    })
    .catch((e: unknown) => (error = String(e)));
  let gridBox: Bounds | null = null;

  // Phase D: the layers (layers/views.ts), each from its own manifest; one that has none is off.
  const layerTime = { value: 0 };
  interface LayerState {
    module: LayerViewModule;
    view: LayerView;
    manifest: LayerManifest | null;
    squares: TileSquare[];
  }
  const layers = new Map<string, LayerState>();
  for (const module of layerViews) {
    const state: LayerState = {
      module,
      view: module.create({ scene, renderer, camera, look: look.state, time: layerTime }),
      manifest: null,
      squares: [],
    };
    layers.set(module.name, state);
    void fetch(new URL(`layers/${module.name}/manifest.json`, base))
      .then((r) => (r.ok ? (r.json() as Promise<LayerManifest>) : null))
      .then((m) => {
        if (!m) return;
        const prefix = `L:${module.name}:`;
        const sep = m.grid === 'near' ? '_' : '-';
        state.squares = Object.keys(m.tiles).map((key) => {
          const [c, r] = key.split(sep).map(Number) as [number, number];
          const minX = m.origin.x + c * m.tileM,
            minZ = m.origin.z + r * m.tileM;
          return { key: prefix + key, minX, minZ, maxX: minX + m.tileM, maxZ: minZ + m.tileM };
        });
        for (const [key, entry] of Object.entries(m.tiles))
          if (entry.box)
            boxOf.set(
              prefix + key,
              new Box3(new Vector3(...entry.box.min), new Vector3(...entry.box.max)),
            );
        state.manifest = m;
      })
      .catch((e: unknown) => (error = `layer ${module.name}: ${String(e)}`));
  }

  /** A layer tile's objects and their geometry bytes. */
  function layerTile(key: string, raw: Uint8Array, gz: number): Tile3d {
    const name = key.slice(2, key.indexOf(':', 2));
    const state = layers.get(name)!;
    const decoded = decodeLayerTile(raw);
    const objects = state.view.objects(decoded);
    // Its part in the drawn style, by its roots' `userData.styleRole`.
    for (const o of objects) look.tag(o);
    let bytes = 0;
    const seen = new Set<unknown>();
    for (const o of objects)
      o.traverse((child) => {
        const g = (child as Mesh).geometry as BufferGeometry | undefined;
        if (!g || seen.has(g)) return;
        seen.add(g);
        for (const a of Object.values(g.attributes)) bytes += a.array.byteLength;
        if (g.index) bytes += g.index.array.byteLength;
        const im = (child as InstancedMesh).instanceMatrix as BufferAttribute | undefined;
        if (im && !seen.has(im)) {
          seen.add(im);
          bytes += im.array.byteLength;
        }
      });
    let triangles = 0;
    for (const m of Object.values(decoded.meshes)) triangles += m.index.length / 3;
    return { key, far: false, layer: name, meshes: objects, bytes, gz, triangles, ready: false };
  }

  /** Tiles decoded and waiting to join the scene (`UPLOAD_BYTES` a frame), and those in it. */
  const pending: Tile3d[] = [];
  const inScene = new Map<string, Tile3d>();
  /** The near tiles shown: in the scene and wanted. */
  const shown = new Set<string>();
  let maskDirty = true;

  const loader = createLoader<Tile3d>({
    cap: Infinity,
    capBytes: BUDGET_BYTES,
    maxInFlight: IN_FLIGHT,
    load: async (key) => {
      if (key.startsWith('L:')) {
        const at = key.indexOf(':', 2);
        const path = `layers/${key.slice(2, at)}/${key.slice(at + 1)}.bin.gz`;
        const response = await fetch(new URL(path, base));
        if (!response.ok) throw new Error(`${path}: ${response.status}`);
        const gz = new Uint8Array(await response.arrayBuffer());
        const t0 = performance.now();
        const raw = await gunzip(gz);
        const t1 = performance.now();
        const tile = layerTile(key, raw, gz.byteLength);
        const t2 = performance.now();
        decode.tiles++;
        decode.gunzipMs += t1 - t0;
        decode.buildMs += t2 - t1;
        decode.buildMaxMs = Math.max(decode.buildMaxMs, t2 - t1);
        return { value: tile, bytes: tile.bytes };
      }
      const isFar = key.startsWith('f:');
      const name = key.slice(2);
      const path = `${isFar ? 'far' : '3d'}/${name}.bin.gz`;
      const response = await fetch(new URL(path, base));
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      const gz = new Uint8Array(await response.arrayBuffer());
      const t0 = performance.now();
      const raw = await gunzip(gz);
      const t1 = performance.now();
      const { meta, meshes, piers } = decodeTile3d(raw);
      const tile: Tile3d = {
        key,
        far: isFar,
        meshes: [],
        bytes: 0,
        gz: gz.byteLength,
        triangles: 0,
        ready: false,
      };
      const box = meta.box;
      for (const [name, plain] of Object.entries(meshes) as [
        MeshKind,
        (typeof meshes)[MeshKind],
      ][]) {
        const kind = materials[name];
        if (!kind || !plain) continue;
        const geometry = toBufferGeometry(plain);
        // Its bounds from the tile's (no pass over the positions), from the tile's corner.
        if (box) {
          geometry.boundingBox = new Box3(
            new Vector3(box.min[0] - meta.origin.x, box.min[1], box.min[2] - meta.origin.z),
            new Vector3(box.max[0] - meta.origin.x, box.max[1], box.max[2] - meta.origin.z),
          );
          geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
          // The far buildings' ridges rise in the shader (far.ts): a few metres more.
          if (isFar) geometry.boundingSphere.radius += 30;
        }
        for (const attribute of [...Object.values(geometry.attributes), geometry.index!]) {
          tile.bytes += attribute.array.byteLength;
          // The arrays leave once uploaded (as the scene's far layer's): the budget counts them
          // as the GPU holds them.
          (attribute as BufferAttribute).onUpload(function (this: { array: unknown }) {
            this.array = null;
          });
        }
        tile.triangles += plain.index.length / 3;
        const mesh = new Mesh(geometry, kind.material);
        mesh.position.set(meta.origin.x, 0, meta.origin.z);
        mesh.renderOrder = kind.order;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        mesh.raycast = () => {};
        mesh.receiveShadow = true;
        mesh.castShadow = kind.cast;
        if (name === 'farBuildings') mesh.customDepthMaterial = farDepth;
        // TASK-512: they show in the water (scene.ts: the buildings, slabs and piers).
        if (name === 'detailedBuildings' || name === 'slabs') reflect(mesh);
        look.tag(mesh, kind.role);
        tile.meshes.push(mesh);
      }
      // The bridge piers (scene.ts addPiers): x, z, height and base a pier.
      if (piers.length) {
        const count = piers.length / 4;
        const mesh = new InstancedMesh(new BoxGeometry(1.2, 1, 1.2), pierMaterial, count);
        const m = new Matrix4();
        for (let k = 0; k < count; k++) {
          const height = piers[4 * k + 2]!;
          m.makeScale(1, height, 1).setPosition(
            piers[4 * k]!,
            piers[4 * k + 3]! + height / 2,
            piers[4 * k + 1]!,
          );
          mesh.setMatrixAt(k, m);
        }
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.name = 'piers';
        mesh.raycast = () => {};
        reflect(mesh);
        look.tag(mesh, 'deck');
        tile.bytes += mesh.instanceMatrix.array.byteLength;
        tile.triangles += 12 * count;
        tile.meshes.push(mesh);
      }
      const t2 = performance.now();
      decode.tiles++;
      decode.gunzipMs += t1 - t0;
      decode.buildMs += t2 - t1;
      decode.buildMaxMs = Math.max(decode.buildMaxMs, t2 - t1);
      return { value: tile, bytes: tile.bytes };
    },
    onLoad: (_, tile) => {
      pending.push(tile);
      // Its programs in the look, compiled in the background before it joins (scene.ts prepare).
      const ready = () => (tile.ready = true);
      look.prepare(tile.meshes).then(ready, ready);
    },
    onEvict: (key, tile) => {
      evicted++;
      const at = pending.indexOf(tile);
      if (at >= 0) pending.splice(at, 1);
      for (const object of tile.meshes) {
        object.removeFromParent();
        look.untag(object);
        object.traverse((child) => {
          (child as Mesh).geometry?.dispose();
          if (child instanceof InstancedMesh) child.dispose();
        });
      }
      inScene.delete(key);
      if (shown.delete(key.slice(2))) maskDirty = true;
    },
    onError: (key, e) => (error = `${key}: ${String(e)}`),
  });

  // Traffic and the demo camera's marks. The cars cast shadows and draw as vehicles (scene.ts
  // applyCasters, styleParts).
  const vehicle = (mesh: InstancedMesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
    look.tag(mesh, 'vehicle');
  };
  const cars = boxes(CAR, scene, vehicle);
  const puppets = boxes(PUPPET, scene, vehicle);
  const marker = new Mesh(
    new ConeGeometry(0.5, 1.4, 4, 1)
      .rotateY(Math.PI / 4)
      .translate(0, -0.7, 0)
      .rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: CAMERA, emissive: CAMERA, emissiveIntensity: 0.35 }),
  );
  marker.frustumCulled = false;
  const overlay = (colour: number, opacity: number) =>
    new MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false });
  const cameraLines = dynamic(
    new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: CAMERA })),
  );
  const hullLines = dynamic(
    new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: ACTIVATED })),
  );
  const zoneFill = dynamic(new Mesh(new BufferGeometry(), overlay(CAMERA, 0.18)));
  const hullFill = dynamic(new Mesh(new BufferGeometry(), overlay(ACTIVATED, 0.12)));
  for (const o of [
    marker,
    cameraLines.object,
    hullLines.object,
    zoneFill.object,
    hullFill.object,
  ]) {
    // The marks keep their colours: not tinted as unlit surfaces are, drawn as `other`.
    for (const m of [(o as Mesh).material].flat()) m.userData.lit = true;
    look.tag(o, 'other');
    scene.add(o);
  }
  zoneFill.object.renderOrder = hullFill.object.renderOrder = 5;

  // The owner's view (scene.ts setView's maths, on flat ground).
  function setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
    viewSet = true;
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    controls.target.set(centre.x, 0, centre.y);
    camera.position.copy(poseFor(centre, zoom, pitch, bearing));
    controls.update();
  }
  function poseFor(centre: Vec2, zoom: number, pitch: number, bearing: number) {
    const distance =
      Math.max(1, canvas.clientHeight) / (2 * Math.tan((camera.fov * Math.PI) / 360) * zoom);
    return distanceFor(centre, distance, pitch, bearing);
  }
  function distanceFor(centre: Vec2, distance: number, pitch: number, bearing: number) {
    const angle = (pitch * Math.PI) / 180,
      azimuth = (bearing * Math.PI) / 180;
    return new Vector3(
      centre.x + distance * Math.cos(angle) * Math.sin(azimuth),
      distance * Math.sin(angle),
      centre.y + distance * Math.cos(angle) * Math.cos(azimuth),
    );
  }
  function getView() {
    const offset = camera.position.clone().sub(controls.target);
    const length = offset.length();
    return {
      centre: { x: controls.target.x, y: controls.target.z },
      zoom:
        Math.max(1, canvas.clientHeight) / (2 * Math.tan((camera.fov * Math.PI) / 360) * length),
      pitch: (Math.asin(offset.y / length) * 180) / Math.PI,
      bearing: (Math.atan2(offset.x, offset.z) * 180) / Math.PI,
    };
  }
  let viewSet = false;

  /** The owner's camera behind and above the demo camera, looking where it looks: its target where
   * the demo camera's axis meets the ground (at most 500 m ahead), eased there each frame. */
  function followTarget(pose: DemoCameraPose) {
    const rad = (pose.headingDeg * Math.PI) / 180;
    const ahead = Math.min(
      500,
      pose.heightM / Math.tan((Math.max(5, pose.pitchDeg) * Math.PI) / 180),
    );
    const centre = { x: pose.x + Math.sin(rad) * ahead, y: pose.y - Math.cos(rad) * ahead };
    const distance = Math.min(9000, Math.max(250, pose.heightM * 2 + 150));
    return {
      target: new Vector3(centre.x, 0, centre.y),
      position: distanceFor(centre, distance, FOLLOW_PITCH_DEG, -pose.headingDeg),
    };
  }
  let followed = false;

  // Screen and ground: the demo camera's handles (demo.ts) are placed and dragged through these.
  const ndc = new Vector3();
  const toScreen = (p: Vec2): Vec2 => {
    ndc.set(p.x, 0, p.y).project(camera);
    if (ndc.z > 1) return { x: -9999, y: -9999 };
    return {
      x: ((ndc.x + 1) / 2) * canvas.clientWidth,
      y: ((1 - ndc.y) / 2) * canvas.clientHeight,
    };
  };
  const toWorld = (s: Vec2): Vec2 => {
    const ray = new Vector3(
      (s.x / Math.max(1, canvas.clientWidth)) * 2 - 1,
      1 - (s.y / Math.max(1, canvas.clientHeight)) * 2,
      0.5,
    )
      .unproject(camera)
      .sub(camera.position)
      .normalize();
    // Above the horizon: as far as 30 km along the ground in that direction.
    const reach = ray.y < -1e-4 ? Math.min(30_000, -camera.position.y / ray.y) : 30_000;
    return { x: camera.position.x + ray.x * reach, y: camera.position.z + ray.z * reach };
  };

  const frustum = new Frustum();
  const projScreen = new Matrix4();
  let lastWanted = '';
  let wantedNear = new Set<string>();
  let wantedFar = new Set<string>();
  let wantedLayers = new Set<string>();
  function want() {
    if (!manifest) return;
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    const inView = (key: string) => {
      const box = boxOf.get(key);
      return !!box && frustum.intersectsBox(box);
    };
    const target = { x: controls.target.x, z: controls.target.z };
    const distance = camera.position.distanceTo(controls.target);
    const near =
      distance <= NEAR_DISTANCE_M
        ? tilesByPriority(nearSquares, target, NEAR_RADIUS_M, inView)
        : [];
    wantedNear = new Set(near.map((k) => k.slice(2)));
    // A far tile whose near tiles are all shown has nothing to show.
    const m = manifest;
    const perFar = m.farM / m.tileM;
    const farOpen = farSquares.filter((t) => {
      const [c, r] = t.key.slice(2).split('-').map(Number) as [number, number];
      return !farCovered(
        c,
        r,
        perFar,
        (k) => k in m.near,
        (k) => shown.has(k),
      );
    });
    const reach = Math.max(FAR_REACH_M, distance * 1.5);
    const farKeys = tilesByPriority(farOpen, target, reach, inView);
    wantedFar = new Set(farKeys);
    // The layers' tiles: a near layer's within the near tiles' reach (from its own tiles: a wood
    // has trees but no 3D near tile), a far one's where the far layer's are, the ground's every one
    // in reach. In view: by its own box, or as the far tile it goes with.
    const layerNear: [string, boolean][] = [],
      layerGround: [string, boolean][] = [],
      layerFar: [string, boolean][] = [];
    wantedLayers = new Set();
    for (const [name, state] of layers) {
      const m = state.manifest;
      if (!m) continue;
      const prefix = `L:${name}:`;
      if (m.grid === 'near') {
        if (distance <= NEAR_DISTANCE_M)
          for (const key of tilesByPriority(state.squares, target, NEAR_RADIUS_M, inView))
            layerNear.push([key, inView(key) || inView(`n:${key.slice(prefix.length)}`)]);
      } else if (m.grid === 'far')
        for (const k of farKeys) {
          const key = k.slice(2);
          if (key in m.tiles) layerFar.push([prefix + key, inView(k)]);
        }
      else
        for (const key of tilesByPriority(state.squares, target, reach, inView))
          layerGround.push([key, inView(key)]);
    }
    for (const list of [layerNear, layerGround, layerFar])
      for (const [key] of list) wantedLayers.add(key);
    const seen = (keys: string[], yes: boolean) => keys.filter((k) => inView(k) === yes);
    const pick = (list: [string, boolean][], yes: boolean) =>
      list.filter(([, v]) => v === yes).map(([k]) => k);
    const order = [
      ...seen(near, true),
      ...pick(layerGround, true),
      ...pick(layerNear, true),
      ...seen(farKeys, true),
      ...pick(layerFar, true),
      ...seen(near, false),
      ...pick(layerGround, false),
      ...pick(layerNear, false),
      ...seen(farKeys, false),
      ...pick(layerFar, false),
    ];
    const key = order.join();
    if (key !== lastWanted) {
      lastWanted = key;
      loader.want(order);
    }
  }

  /** Joins decoded tiles whose programs are ready to the scene, a few MB a frame, in the order
   * they came, and shows the near tiles wanted. The labels layer's objects draw over the finished
   * frame (look.ts `overlay`). */
  function stage() {
    let added = 0;
    for (let k = 0; k < pending.length && added < UPLOAD_BYTES;) {
      const tile = pending[k]!;
      if (!tile.ready) {
        k++;
        continue;
      }
      pending.splice(k, 1);
      const parent =
        tile.layer === 'labels' || tile.layer === 'place-labels' ? look.overlay : scene;
      for (const mesh of tile.meshes) parent.add(mesh);
      inScene.set(tile.key, tile);
      added += tile.bytes;
    }
    for (const [key, tile] of inScene) {
      // A layer's tile shows while wanted (as the tile it goes with is).
      if (tile.layer) {
        const on = wantedLayers.has(key);
        for (const object of tile.meshes) object.visible = on;
        continue;
      }
      // A far tile shows while wanted: in reach and not covered by the near tiles shown.
      if (tile.far) {
        const on = wantedFar.has(key);
        for (const mesh of tile.meshes) mesh.visible = on;
        continue;
      }
      const name = key.slice(2);
      const on = wantedNear.has(name);
      for (const mesh of tile.meshes) mesh.visible = on;
      if (on !== shown.has(name)) {
        if (on) shown.add(name);
        else shown.delete(name);
        maskDirty = true;
      }
    }
    if (maskDirty && manifest && gridBox) {
      maskDirty = false;
      setFocusTiles(gridBox, manifest.grid.cols, manifest.grid.rows, (i, j) =>
        shown.has(`${i}_${j}`),
      );
    }
  }

  // Phase D: the raised roads' heights (layers/decks), so the cars stand on decks and ramps; the
  // built density for the model city's lawns.
  const roadHeights = layers.get('road-heights')?.view as RoadHeightsView | undefined;
  const density = layers.get('built-density')?.view as DensityView | undefined;
  const heightOf =
    roadHeights && ((road: number, share: number) => roadHeights.heightAt(road, share));

  let carCount = 0;
  let puppetCount = 0;
  function drawTraffic(input: Frame3d) {
    const snap = input.snapshot;
    carCount = puppetCount = 0;
    if (!snap) {
      cars.commit(0, () => CAR_BANDS[0]!);
      puppets.commit(0, () => PUPPET_BANDS[0]!);
      return;
    }
    const { records } = snap;
    const placed = input.details.size ? placePuppets(input.details, records, snap.timeS) : null;
    let skip: Uint8Array | null = null;
    if (placed) {
      skip = new Uint8Array(records.count);
      for (const i of placed.record) skip[i] = 1;
      const out = puppets.reserve(placed.count);
      for (let k = 0; k < placed.count; k++) {
        const a = placed.heading[k]!;
        // The puppet's place is its front; its body runs back along its heading.
        const half = PUPPET[0] / 2;
        const x = placed.x[k]! - Math.cos(a) * half,
          z = placed.y[k]! - Math.sin(a) * half;
        // On a raised road: its surface's height at the share of its line nearest the puppet.
        let y = LIFT_M;
        const road = records.road[placed.record[k]!]!;
        const tile = input.roadTile[road];
        if (roadHeights?.has(road) && tile) {
          const share = shareOnLine(
            tile.offsets,
            tile.xy,
            tile.cum,
            input.roadLine.get(road)!,
            x,
            z,
          );
          y += roadHeights.heightAt(road, share);
        }
        carMatrix(out.matrix, 16 * k, x, y, z, a);
      }
      puppetCount = placed.count;
      puppets.commit(
        placed.count,
        (k) => PUPPET_BANDS[punctualityBand(records.delayS[placed.record[k]!]!)]!,
      );
    } else puppets.commit(0, () => PUPPET_BANDS[0]!);
    const out = cars.reserve(records.count);
    carCount = placeCars(
      records,
      input.roadTile,
      input.roadLine,
      skip,
      LIFT_M,
      out.matrix,
      out.record,
      heightOf,
    );
    cars.commit(carCount, (k) => CAR_BANDS[punctualityBand(records.delayS[out.record[k]!]!)]!);
  }

  function drawDemo(input: Frame3d) {
    const demo = input.demo;
    marker.visible = !!demo;
    if (!demo) return;
    const pose = demo.pose();
    const rad = (pose.headingDeg * Math.PI) / 180,
      pitch = (pose.pitchDeg * Math.PI) / 180;
    marker.position.set(pose.x, pose.heightM, pose.y);
    marker.lookAt(
      pose.x + Math.sin(rad) * Math.cos(pitch),
      pose.heightM - Math.sin(pitch),
      pose.y - Math.cos(rad) * Math.cos(pitch),
    );
    marker.scale.setScalar(Math.max(8, camera.position.distanceTo(marker.position) * 0.04));
    const { trapezoid, zone } = demo.footprint();
    const lines: number[] = [];
    const loop = (ring: readonly Vec2[], out: number[]) => {
      ring.forEach((p, k) => {
        const q = ring[(k + 1) % ring.length]!;
        out.push(p.x, OVERLAY_M, p.y, q.x, OVERLAY_M, q.y);
      });
    };
    loop(trapezoid, lines);
    loop(zone, lines);
    for (const p of trapezoid) lines.push(pose.x, pose.heightM, pose.y, p.x, OVERLAY_M, p.y);
    cameraLines.set(lines);
    const fan = (ring: readonly Vec2[], out: number[]) => {
      for (let k = 1; k + 1 < ring.length; k++)
        for (const p of [ring[0]!, ring[k]!, ring[k + 1]!]) out.push(p.x, OVERLAY_M, p.y);
    };
    const zoneTriangles: number[] = [];
    fan(zone, zoneTriangles);
    zoneFill.set(zoneTriangles);
    const hullEdges: number[] = [],
      hullTriangles: number[] = [];
    for (const c of demo.activated()) {
      const ring = input.hulls[c];
      if (!ring?.length) continue;
      loop(ring, hullEdges);
      fan(ring, hullTriangles);
    }
    hullLines.set(hullEdges);
    hullFill.set(hullTriangles);
  }

  const frameTimes: number[] = [];
  let lastFrameMs = 0;
  let marked = false;
  let triangles = 0;
  let calls = 0;
  let size = { w: 0, h: 0 };

  return {
    toScreen,
    toWorld,
    /** The ground round the target that the traffic's map tiles should cover. */
    groundBounds(): Bounds {
      const t = controls.target;
      const reach = Math.max(2000, camera.position.distanceTo(t) * 2);
      return { minX: t.x - reach, minY: t.z - reach, maxX: t.x + reach, maxY: t.z + reach };
    },
    /** Draws a frame at `now`. */
    frame(now: number, input: Frame3d) {
      if (lastFrameMs) {
        frameTimes.push(now - lastFrameMs);
        if (frameTimes.length > 3600) frameTimes.shift();
      }
      const dt = lastFrameMs ? now - lastFrameMs : 16;
      lastFrameMs = now;
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      if (w !== size.w || h !== size.h) {
        size = { w, h };
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      // Over the old town until told otherwise (or following the demo camera).
      if (!viewSet) setView({ x: -950, y: 35 }, 0.6, 50, 30);
      const bounds = input.demo?.followBounds();
      const pose = input.demo?.pose();
      if (bounds && pose) {
        const goal = followTarget(pose);
        const k = followed ? 1 - Math.exp(-dt / FOLLOW_EASE_MS) : 1;
        controls.target.lerp(goal.target, k);
        camera.position.lerp(goal.position, k);
        followed = true;
      } else followed = false;
      controls.update();
      const distance = camera.position.distanceTo(controls.target);
      camera.near = Math.max(0.2, distance / 10);
      camera.far = Math.max(20_000, distance * 10);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      look.frame(camera, controls.target, distance);
      want();
      stage();
      layerTime.value = now / 1000;
      const layerFrame: LayerFrame = {
        nowMs: now,
        target: controls.target,
        distance,
        simTimeS: input.snapshot?.timeS ?? null,
      };
      for (const { view } of layers.values()) view.frame?.(layerFrame);
      if (density) look.setDensity(density.texture, density.rect);
      // The far layer's guessed ridges rise in the style that guesses roofs (scene.ts addFarSteps).
      far.uniforms.farGuess.value = look.drawn() === 'model' ? 1 : 0;
      drawTraffic(input);
      drawDemo(input);
      renderer.getDrawingBufferSize(paintUniforms.paintViewport.value);
      look.render(camera);
      triangles = renderer.info.render.triangles;
      calls = renderer.info.render.calls;
      // The first frame in the look chosen with a near tile shown.
      if (!marked && shown.size && look.drawn() === lookStyle) {
        marked = true;
        performance.mark('cityflows:first-frame-3d');
      }
    },
    setView(centre: Vec2, zoom: number, pitch = 55, bearing = 0) {
      followed = false;
      setView(centre, zoom, pitch, bearing);
    },
    getView,
    stats(): View3dStats {
      const kinds = { near: { shown: 0, kept: 0, gz: 0 }, far: { shown: 0, kept: 0, gz: 0 } };
      const byLayer: View3dStats['layers'] = {};
      for (const [name, state] of layers)
        if (state.manifest) byLayer[name] = { shown: 0, kept: 0, gzMB: 0 };
      for (const [, { value }] of loader.entries()) {
        if (value.layer) {
          const l = byLayer[value.layer]!;
          l.kept++;
          l.gzMB += value.gz / 1e6;
          continue;
        }
        const k = value.far ? kinds.far : kinds.near;
        k.kept++;
        k.gz += value.gz;
      }
      for (const tile of inScene.values())
        if (tile.layer && tile.meshes[0]?.visible) byLayer[tile.layer]!.shown++;
      for (const l of Object.values(byLayer)) l.gzMB = Math.round(l.gzMB * 100) / 100;
      for (const tile of inScene.values())
        if (tile.far && !tile.layer && tile.meshes[0]?.visible) kinds.far.shown++;
      kinds.near.shown = shown.size;
      const s = loader.stats();
      const t = quantiles(frameTimes);
      const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
      return {
        near: {
          shown: kinds.near.shown,
          kept: kinds.near.kept,
          wanted: wantedNear.size,
          gzMB: round(kinds.near.gz / 1e6, 2),
        },
        far: {
          shown: kinds.far.shown,
          kept: kinds.far.kept,
          wanted: wantedFar.size,
          gzMB: round(kinds.far.gz / 1e6, 2),
        },
        requested: s.requested,
        inFlight: s.inFlight,
        evicted,
        geometryMB: round(s.bytes / 1e6),
        budgetMB: BUDGET_BYTES / 1e6,
        triangles,
        calls,
        frameMs: { median: round(t.median), p95: round(t.p95), frames: frameTimes.length },
        decode: {
          tiles: decode.tiles,
          gunzipMs: round(decode.gunzipMs / Math.max(1, decode.tiles)),
          buildMs: round(decode.buildMs / Math.max(1, decode.tiles)),
          buildMaxMs: round(decode.buildMaxMs),
        },
        layers: byLayer,
        cars: carCount,
        puppets: puppetCount,
        camera: getView(),
        following: followed,
      };
    },
    resetFrameTimes() {
      frameTimes.length = 0;
    },
    error: () => error,
    requestOrder: () => loader.requestOrder(),
    destroy() {
      canvas.removeEventListener('pointerdown', options.onOwnerInput);
      canvas.removeEventListener('wheel', options.onOwnerInput);
      controls.dispose();
      for (const tile of inScene.values())
        for (const object of tile.meshes)
          object.traverse((child) => (child as Mesh).geometry?.dispose());
      for (const { view } of layers.values()) view.dispose?.();
      pierMaterial.dispose();
      farDepth.dispose();
      look.dispose();
      renderer.dispose();
    },
  };
}
export type View3d = ReturnType<typeof createView3d>;
