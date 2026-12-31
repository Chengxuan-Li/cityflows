import {
  BufferGeometry,
  DynamicDrawUsage,
  Euler,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Sphere,
  Vector3,
  type BufferAttribute,
  type InterleavedBufferAttribute,
  type MeshLambertMaterial,
} from 'three';
import {
  bodyGeometry,
  bodyMaterial,
  carFlags,
  carState,
  farGeometry,
  formationOf,
  gearGeometry,
  gearMaterial,
  gearSlots,
  type FormationOf,
} from '../../../render3d/train-kit';
import { TrainAtlas } from '../../../render3d/train-atlas';
import {
  builtVariant,
  frankfurtBrands,
  regionalVariant,
  vgfTram,
  type TrainVariantId,
} from '../../../render3d/train-variants';
import {
  describedTrain,
  wordsOf as followWords,
  type VehicleDescription,
  type VehicleLabelKind,
} from '../../../render/vehicle-describe';
import type { TrainCategory } from '../../../importers/gtfs/gtfs';
import { gunzip } from '../../format';
import type { FollowTarget } from '../../../render/follow';
import type { LayerFrame, LayerView, LayerViewContext, LayerViewModule } from '../types';
import { setBoardSource } from './boards';
import { categoryRuns, decodeGeo, decodeIndex } from './files';
import { TrainsModel, type TrackPoint, type TrainAt } from './model';

/**
 * TASK-578 (docs/decisions/2026-12-26-trains.md): the region's trains and trams on the tiled 3D
 * view, by the layer frame's day clock, from the release's `join.trains` files (files.ts). The
 * geometry tiles within `GEO_REACH_M` of the target are read; each frame the trains whose head
 * lies within `DRAW_M` are posed (model.ts) and drawn with the app's train models (train-kit.ts),
 * a car's full model while it is at least `NEAR_PX` long on screen, its box down to `FAR_PX`, none
 * below; a car in a tunnel is not drawn.
 */

const GEO_REACH_M = 7000;
const GEO_KEEP_M = 10000;
const DRAW_M = 9000;
const NEAR_PX = 60,
  NEAR_LEAVE_PX = 48,
  FAR_PX = 1.2;
/** How often the wanted geometry tiles are found again. */
const WANT_MS = 400;

interface VariantMeshes {
  formation: FormationOf;
  material: MeshLambertMaterial;
  body: InstancedMesh;
  gear: InstancedMesh;
  far: InstancedMesh;
  capacity: number;
}

/** Marks the first `count` items of an instance attribute for upload (none: nothing sent). */
function upload(a: BufferAttribute | InterleavedBufferAttribute, count: number) {
  if (!count) return;
  const b = a as BufferAttribute;
  b.clearUpdateRanges();
  b.addUpdateRange(0, count * b.itemSize);
  b.needsUpdate = true;
}

const attribute = (capacity: number) => {
  const a = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  a.setUsage(DynamicDrawUsage);
  return a;
};

export interface TrainsStats {
  loaded: boolean;
  error: string | null;
  tiles: number;
  /** Trains in the day's service now (region), posed near the camera, and cars drawn. */
  running: number;
  posed: number;
  near: number;
  far: number;
  bytes: number;
  /** The layer's own work a frame, milliseconds (smoothed). */
  frameMs: number;
  /** The posed trains' heads (world x, z) and categories, for the scripts to aim at. */
  heads: [number, number, string][];
}
/** The last frame's counts, for the page's stats (`window.cityflowsTiled.stats`). */
export const trainsStats: TrainsStats = {
  loaded: false,
  error: null,
  tiles: 0,
  running: 0,
  posed: 0,
  near: 0,
  far: 0,
  bytes: 0,
  frameMs: 0,
  heads: [],
};

/** TASK-711: each train's label kind by its category. */
const labelKind: Record<TrainCategory, Exclude<VehicleLabelKind, 'aircraft'>> = {
  ICE: 'train',
  IC: 'train',
  EC: 'train',
  NJ: 'train',
  FLX: 'train',
  RE: 'train',
  RB: 'train',
  S: 'sbahn',
  U: 'metro',
  Tram: 'tram',
};
/** TASK-711: a stop as a label names it: without the local feed's town prefix ("F Hausen"). */
const labelPlace = (name: string) => name.replace(/^(?:F|FF|OF) (?=\S)/, '');

/** TASK-711: the trains posed this frame for their labels: the middle car drawn, over its roof
 * (world x, y up, z), with the train's words: its line's badge (the feed has no route colours, so
 * the published Rhine-Main colours, `render/line-badges.ts`) and its destination. */
export const trainLabelAnchors: (VehicleDescription & {
  key: string;
  x: number;
  y: number;
  z: number;
})[] = [];

declare global {
  interface Window {
    /** The trains layer's counts, for the scripts (TASK-578). */
    cityflowsTrains?: TrainsStats;
  }
}

function create(ctx: LayerViewContext): LayerView {
  window.cityflowsTrains = trainsStats;
  const group = new Group();
  group.name = 'trains';
  group.userData.styleRole = 'vehicle';
  ctx.scene.add(group);
  ctx.tag?.(group, 'vehicle');
  const lights = { value: 0 };
  const atlas = new TrainAtlas();
  const variants = new Map<string, VariantMeshes>();
  let model: TrainsModel | null = null;
  const loading = new Map<string, Promise<void>>();
  let wantedAt = -Infinity;
  let disposed = false;

  if (ctx.files)
    void ctx
      .files('trains/index.bin.gz')
      .then(async (gz) => {
        trainsStats.bytes += gz.byteLength;
        const index = decodeIndex(await gunzip(gz));
        if (disposed) return;
        model = new TrainsModel(index);
        setBoardSource(model);
        trainsStats.loaded = true;
      })
      .catch((e: unknown) => {
        // A release without trains: none drawn.
        trainsStats.error = String(e);
      });

  const meshesOf = (id: string) => {
    let m = variants.get(id);
    if (m) return m;
    // The trams of Mainz and Darmstadt share the model, not the livery.
    const generic = id === 'tram-generic';
    const variant = builtVariant(generic ? 'tram' : (id as TrainVariantId));
    const material = bodyMaterial(variant, lights, atlas, generic ? {} : frankfurtBrands);
    if (lights.value > 0) material.defines = { CABIN_LIGHTS: '' };
    m = {
      formation: formationOf(variant),
      material,
      body: new InstancedMesh(bodyGeometry(variant), material, 0),
      gear: new InstancedMesh(gearGeometry(variant), gearMaterial(), 0),
      far: new InstancedMesh(farGeometry(variant), material, 0),
      capacity: 0,
    };
    variants.set(id, m);
    grow(m, 64);
    return m;
  };
  /** (Re)makes a variant's meshes for `capacity` cars at each level. */
  function grow(m: VariantMeshes, capacity: number) {
    // What this frame staged so far is kept.
    const make = (old: InstancedMesh, gear: boolean) => {
      const geometry = old.geometry as BufferGeometry;
      for (const name of gear ? ['aGear0', 'aGear1'] : ['aCar']) {
        const before = geometry.getAttribute(name)?.array as Float32Array | undefined;
        const a = attribute(capacity);
        if (before) a.array.set(before.subarray(0, Math.min(before.length, a.array.length)));
        geometry.setAttribute(name, a);
      }
      const mesh = new InstancedMesh(geometry, old.material, capacity);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      const matrices = old.instanceMatrix.array as Float32Array;
      (mesh.instanceMatrix.array as Float32Array).set(
        matrices.subarray(0, Math.min(matrices.length, capacity * 16)),
      );
      mesh.count = old.count;
      mesh.frustumCulled = false;
      group.remove(old);
      old.dispose();
      group.add(mesh);
      return mesh;
    };
    m.body = make(m.body, false);
    m.gear = make(m.gear, true);
    m.gear.instanceMatrix = m.body.instanceMatrix;
    m.far = make(m.far, false);
    m.capacity = capacity;
  }

  /** Reads the geometry tiles near the target and lets go of those far from it. */
  function want(target: { x: number; z: number }) {
    const m = model!;
    const { origin, tileM, tiles } = m.index.meta;
    const near = (key: string) => {
      const [c, r] = key.split('_').map(Number) as [number, number];
      const minX = origin.x + c * tileM,
        minZ = origin.y + r * tileM;
      return Math.hypot(
        Math.max(minX - target.x, 0, target.x - minX - tileM),
        Math.max(minZ - target.z, 0, target.z - minZ - tileM),
      );
    };
    for (const key of Object.keys(tiles)) {
      const d = near(key);
      if (d > GEO_KEEP_M && m.hasTile(key)) m.dropTile(key);
      if (d > GEO_REACH_M || m.hasTile(key) || loading.has(key)) continue;
      loading.set(
        key,
        ctx.files!(`trains/geo/${key}.bin.gz`, () => near(key))
          .then(async (gz) => {
            trainsStats.bytes += gz.byteLength;
            const tile = decodeGeo(await gunzip(gz));
            if (!disposed && near(key) <= GEO_KEEP_M) m.addTile(tile);
          })
          .catch((e: unknown) => {
            trainsStats.error = `${key}: ${String(e)}`;
          })
          .finally(() => loading.delete(key)),
      );
    }
    trainsStats.tiles = m.tileKeys.filter((k) => m.hasTile(k)).length;
  }

  const matrix = new Matrix4();
  const projection = new Matrix4();
  const frustum = new Frustum();
  const sphere = new Sphere();
  const rotation = new Euler(0, 0, 0, 'YXZ');
  const carData = new Float32Array(4);
  const gearData = new Float32Array(8);
  const frontGear = gearData.subarray(0, 4),
    rearGear = gearData.subarray(4, 8);
  const head: TrackPoint = { x: 0, y: 0, z: 0, tunnel: false };
  /** TASK-710: the trains of the last frame (the region's), and the drawn cars' middles (trip, x, y,
   * z), for picking and following. */
  let lastTrains: TrainAt[] = [];
  let lastTime: number | null = null;
  const drawnCars: number[] = [];
  const middle: TrackPoint = { x: 0, y: 0, z: 0, tunnel: false };
  const front: TrackPoint = { x: 0, y: 0, z: 0, tunnel: false };
  const rear: TrackPoint = { x: 0, y: 0, z: 0, tunnel: false };
  /** Per train (trip) and car, whether it was drawn near (for the level's hysteresis). */
  const wasNear = new Map<number, number>();
  /** TASK-711: each trip's words. */
  const labelWords = new Map<number, VehicleDescription>();
  const wordsOf = (trip: number, category: TrainCategory) => {
    let words = labelWords.get(trip);
    if (words === undefined) {
      const ix = model!.index;
      const line = ix.meta.lines[ix.tripLine[trip]!]?.trim() || null;
      const dest = ix.meta.places[ix.tripDest[trip]!]?.trim();
      words = describedTrain(labelKind[category], line, dest ? labelPlace(dest) : null, {
        region: 'rhein-main',
      });
      labelWords.set(trip, words);
    }
    return words;
  };

  function frame(frame: LayerFrame) {
    const t0 = performance.now();
    pose(frame);
    trainsStats.frameMs = trainsStats.frameMs * 0.95 + (performance.now() - t0) * 0.05;
  }

  /** Cabins and lamps by the night's rail lights, as the app's scene sets them (scene.ts). */
  function light() {
    const level = ctx.look.light?.railLights ?? 0;
    if (level === lights.value) return;
    for (const { material } of variants.values())
      if (level > 0 !== (material.defines?.CABIN_LIGHTS !== undefined)) {
        material.defines = level > 0 ? { CABIN_LIGHTS: '' } : {};
        material.needsUpdate = true;
      }
    lights.value = level;
  }

  function pose(frame: LayerFrame) {
    light();
    const time = frame.dayTimeS;
    for (const m of variants.values()) m.body.count = m.gear.count = m.far.count = 0;
    trainLabelAnchors.length = 0;
    if (!model || time === null || time === undefined) return;
    if (frame.nowMs - wantedAt >= WANT_MS) {
      wantedAt = frame.nowMs;
      want(frame.target);
    }
    const camera = ctx.camera;
    camera.updateMatrixWorld();
    const view = camera.matrixWorldInverse.elements;
    const height = ctx.renderer.domElement.clientHeight || 1;
    // Metres a pixel at unit depth.
    const scale = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    frustum.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const trains = model.trainsAt(time);
    lastTrains = trains;
    lastTime = time;
    drawnCars.length = 0;
    atlas.beginFrame();
    trainsStats.running = trains.length;
    let posed = 0,
      nearCars = 0,
      farCars = 0;
    const heads: TrainsStats['heads'] = [];
    const seen = new Set<number>();
    for (const train of trains) {
      if (!model.pointAt(train.run, train.headM, head)) continue;
      if (Math.hypot(head.x - frame.target.x, head.z - frame.target.z) > DRAW_M) continue;
      // A train wholly out of the view is not posed.
      const reach = categoryRuns[train.category].cars * categoryRuns[train.category].pitchM;
      sphere.center.set(head.x, head.y, head.z);
      sphere.radius = reach;
      if (!frustum.intersectsSphere(sphere)) continue;
      posed++;
      seen.add(train.trip);
      heads.push([Math.round(head.x), Math.round(head.z), train.category]);
      const run = categoryRuns[train.category];
      const words = wordsOf(train.trip, train.category);
      const meshes = meshesOf(
        run.variant === 'doubledeck'
          ? regionalVariant(words.line)
          : run.variant === 'tram' && !vgfTram(words.line)
            ? 'tram-generic'
            : run.variant,
      );
      let display = -1;
      const n = run.cars;
      const halfM = (run.pitchM - 0.7) * 0.4;
      const nearMask = wasNear.get(train.trip) ?? 0;
      let nextMask = 0;
      for (let j = 0; j < n; j++) {
        // The car's middle first: a car not drawn, or drawn as a box, needs no more.
        const atM = train.headM - run.pitchM * (j + 0.5);
        if (!model.pointAt(train.run, atM, middle) || middle.tunnel) continue;
        const depth = -(
          view[2]! * middle.x +
          view[6]! * (middle.y + 2) +
          view[10]! * middle.z +
          view[14]!
        );
        const px = depth > 0 ? run.pitchM / (Math.max(depth, 1) * scale) : 0;
        if (px < FAR_PX) continue;
        const wasNearCar = (nearMask >> j) & 1;
        const isNear = px >= (wasNearCar ? NEAR_LEAVE_PX : NEAR_PX);
        if (isNear) nextMask |= 1 << j;
        const poseLengthM = run.pitchM - 0.7;
        const turn = carState(
          meshes.formation,
          n,
          j,
          poseLengthM,
          false,
          false,
          carData,
          0,
          gearData,
          0,
          poseLengthM,
        );
        let heading = Math.atan2(middle.hz!, middle.hx!),
          pitch = 0;
        if (
          isNear &&
          model.pointAt(train.run, atM + halfM, front) &&
          model.pointAt(train.run, atM - halfM, rear)
        ) {
          const dx = front.x - rear.x,
            dz = front.z - rear.z;
          heading = Math.atan2(dz, dx);
          pitch = Math.atan2(front.y - rear.y, Math.hypot(dx, dz));
        }
        rotation.set(0, -heading - (turn ? Math.PI : 0), turn ? -pitch : pitch);
        matrix.makeRotationFromEuler(rotation).setPosition(middle.x, middle.y, middle.z);
        const shift = gearData[gearSlots.bodyOffset]!;
        if (shift !== 0) {
          const e = matrix.elements;
          matrix.setPosition(
            middle.x + shift * e[0]!,
            middle.y + shift * e[1]!,
            middle.z + shift * e[2]!,
          );
        }
        drawnCars.push(train.trip, middle.x, middle.y, middle.z);
        if (j === n >> 1)
          trainLabelAnchors.push({
            ...words,
            key: `train:${train.trip}`,
            x: middle.x,
            y: middle.y + 4,
            z: middle.z,
          });
        let mesh = isNear ? meshes.body : meshes.far;
        if (mesh.count >= meshes.capacity) {
          grow(meshes, meshes.capacity * 2);
          mesh = isNear ? meshes.body : meshes.far;
        }
        const at = mesh.count++;
        matrix.toArray(mesh.instanceMatrix.array as Float32Array, at * 16);
        const aCar = mesh.geometry.getAttribute('aCar').array as Float32Array;
        aCar.set(carData, at * 4);
        if (isNear) {
          if (display < 0) display = atlas.display(words.line, words.destination);
          aCar[at * 4 + 1]! += display * 4;
          (meshes.gear.geometry.getAttribute('aGear0').array as Float32Array).set(
            frontGear,
            at * 4,
          );
          (meshes.gear.geometry.getAttribute('aGear1').array as Float32Array).set(rearGear, at * 4);
          nearCars++;
        } else {
          // The far box has no noses: its ends are its fronts.
          aCar[at * 4 + 2] = aCar[at * 4 + 2]! & ~(carFlags.cabFront | carFlags.cabRear);
          farCars++;
        }
      }
      wasNear.set(train.trip, nextMask);
    }
    for (const trip of wasNear.keys()) if (!seen.has(trip)) wasNear.delete(trip);
    for (const m of variants.values()) {
      m.gear.count = m.body.count;
      m.body.visible = m.gear.visible = m.body.count > 0;
      m.far.visible = m.far.count > 0;
      // Only what this frame staged goes to the GPU.
      upload(m.body.instanceMatrix, m.body.count);
      upload(m.far.instanceMatrix, m.far.count);
      upload(m.body.geometry.getAttribute('aCar'), m.body.count);
      upload(m.far.geometry.getAttribute('aCar'), m.far.count);
      upload(m.gear.geometry.getAttribute('aGear0'), m.body.count);
      upload(m.gear.geometry.getAttribute('aGear1'), m.body.count);
    }
    trainsStats.posed = posed;
    trainsStats.heads = heads;
    trainsStats.near = nearCars;
    trainsStats.far = farCars;
  }

  /** TASK-710: a train's trip as a follow target, and back. */
  const targetOf = (trip: number): FollowTarget => ({
    kind: 'train',
    id: `trip:${trip}`,
    route: trip,
  });
  const point = new Vector3();
  return {
    objects: () => [],
    frame,
    pickVehicle(x, y, px) {
      const camera = ctx.camera,
        canvas = ctx.renderer.domElement;
      let best: { target: FollowTarget; px: number } | null = null;
      for (let k = 0; k < drawnCars.length; k += 4) {
        point.set(drawnCars[k + 1]!, drawnCars[k + 2]! + 2, drawnCars[k + 3]!).project(camera);
        if (point.z < -1 || point.z > 1) continue;
        const d = Math.hypot(
          ((point.x + 1) * canvas.clientWidth) / 2 - x,
          ((1 - point.y) * canvas.clientHeight) / 2 - y,
        );
        if (d < (best?.px ?? px)) best = { target: targetOf(drawnCars[k]!), px: d };
      }
      return best;
    },
    vehicle(target) {
      if (target.kind !== 'train' || !model || lastTime === null) return undefined;
      const train = lastTrains.find((t) => t.trip === target.route);
      if (!train) return undefined;
      const run = categoryRuns[train.category];
      const at: TrackPoint = { x: 0, y: 0, z: 0, tunnel: false };
      // Its middle, where the whole train is on the track; else its head.
      if (
        !model.pointAt(train.run, train.headM - (run.cars * run.pitchM) / 2, at) &&
        !model.pointAt(train.run, train.headM, at)
      )
        return null;
      return {
        pose: {
          x: at.x,
          y: at.z,
          heightM: at.y,
          heading: Math.atan2(at.hz ?? 0, at.hx ?? 1),
          speedMps: train.speedMps,
        },
        // TASK-711: its label's words.
        words: followWords(wordsOf(train.trip, train.category)),
      };
    },
    dispose() {
      disposed = true;
      trainLabelAnchors.length = 0;
      setBoardSource(null);
      atlas.texture.dispose();
      for (const m of variants.values()) {
        for (const mesh of [m.body, m.gear, m.far]) {
          mesh.geometry.dispose();
          mesh.dispose();
        }
        m.material.dispose();
        (m.gear.material as MeshLambertMaterial).dispose();
      }
      group.removeFromParent();
    },
  };
}

/** Not a tiled layer of its own grid: it reads the release's `join.trains` files (its manifest
 * is never there, so the host asks it for no tiles). */
export const views: LayerViewModule[] = [{ name: 'trains', grid: 'ground', create }];
