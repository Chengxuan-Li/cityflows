import {
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
} from 'three';
import { pixelScale } from '../../../render3d/airfield-lights';
import { Aircraft3D } from '../../../render3d/aircraft';
import { AircraftModels } from '../../../render3d/aircraft-models';
import { GroundVehicles3D } from '../../../render3d/ground-vehicles';
import type { AircraftPose } from '../../../render/types';
import {
  describeAircraft,
  wordsOf as followWords,
  type VehicleDescription,
} from '../../../render/vehicle-describe';
import { aircraftTypes } from '../../../schema/aircraft';
import { aircraftStates } from '../../../sim/aircraft';
import type { GroundVehicleKind, GroundVehiclePose } from '../../../sim/ground-vehicles';
import { gunzip } from '../../format';
import { HttpError } from '../../release';
import type { LayerFrame, LayerView, LayerViewContext, LayerViewModule } from '../types';
import { decodeBridges } from './bridges';
import { ReplayBridges3D } from './bridges-view';
import { keyIndex, movementAt, replayRunways, runwayAt } from './flight-words';
import {
  aircraftAt,
  decodeHour,
  FLAG,
  vehicleAt,
  type AircraftKey,
  type AirportHour,
  type AirportManifest,
} from './format';

/**
 * TASK-579 (docs/decisions/2026-12-26-fra-aircraft.md): the airport's day replayed in the tiled 3D
 * view. Not a tiled layer: its files are always on (`airport/manifest.json` and an hour file a
 * hour, format.ts), read from the release's `join.airport` folder or a place folder's `airport/`
 * through the page's tile source (`LayerViewContext.files`, which keeps them: TASK-584),
 * the hour the day's clock is in (and the next, near its end). Each frame the aircraft's and the
 * ground vehicles' poses at the clock are blended from their keyframes and given to the app's own
 * `Aircraft3D` (the glTF models near, the procedural mesh far, gear, lights, shadows) and
 * `GroundVehicles3D`, at the airfield's elevation (the ground under the first runway's middle).
 *
 * The clock is the layer frame's `dayTimeS` (TASK-577's day clock: `&day=HH:MM`,
 * `window.cityflowsTiled.setDayTime(s)`, the Time of day slider); the lights follow the look's
 * artificial light after dark.
 *
 * TASK-586: a manifest of format 2 names the jet bridges' file (bridges.ts): the bridges are drawn
 * here (bridges-view.ts), docking to the aircraft at the times the file gives, and the tiles'
 * airport layer (format 2) has none.
 */

/** Hours read ahead of the clock: the next one, this long before its start. */
const AHEAD_S = 300;
const MARKERS = 512;
/** Below this many pixels long an aircraft is its dot alone (no model drawn). */
const MODEL_PX = 6;
/** Ground vehicles are drawn while a 10 m vehicle would be this many pixels long at the target. */
const VEHICLE_PX = 1.5;
/** Aircraft cast sun shadows while the camera is within this of its target. */
const SHADOW_M = 600;
/** The jet bridges are drawn while a 3 m tunnel would be this many pixels wide at the target. */
const BRIDGE_PX = 0.4;
/** Model files loading at once (TASK-725). */
const MODEL_LOADS = 3;
const lengthOf = new Map(aircraftTypes.map((t) => [t.id, t.lengthM]));

/** Where an aircraft is too small to read (a region view), a dot a few pixels across in its place:
 * white in a dark ring, shown as its length falls under 12 px and whole under 6 px. */
function farMarkers() {
  const material = new ShaderMaterial({
    uniforms: { pixelScale: { value: 0.001 }, radiusPx: { value: 3.5 } },
    vertexShader: `
      uniform float pixelScale;
      uniform float radiusPx;
      attribute vec4 centreLength;
      varying vec2 vUv;
      varying float vShow;
      void main() {
        vUv = uv;
        vec4 centre = modelViewMatrix * vec4(centreLength.xyz, 1.0);
        float metresPerPx = pixelScale * -centre.z;
        vShow = clamp((12.0 - centreLength.w / metresPerPx) / 6.0, 0.0, 1.0);
        centre.xy += position.xy * 2.0 * radiusPx * metresPerPx;
        gl_Position = vShow > 0.0 ? projectionMatrix * centre : vec4(2.0, 0.0, 0.0, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vUv;
      varying float vShow;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        if (d > 1.0) discard;
        vec3 col = d < 0.6 ? vec3(1.0) : vec3(0.13, 0.17, 0.23);
        gl_FragColor = vec4(col, vShow);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  });
  material.userData.lit = true;
  const plane = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(plane.index);
  geometry.setAttribute('position', plane.getAttribute('position'));
  geometry.setAttribute('uv', plane.getAttribute('uv'));
  const centres = new InstancedBufferAttribute(new Float32Array(MARKERS * 4), 4);
  geometry.setAttribute('centreLength', centres);
  geometry.instanceCount = 0;
  const mesh = new Mesh(geometry, material);
  mesh.name = 'aircraft-markers';
  mesh.renderOrder = 7;
  mesh.frustumCulled = false;
  return { mesh, centres, material, geometry };
}

const dayTime = (frame: LayerFrame) => frame.dayTimeS ?? null;
const TAXI = aircraftStates.indexOf('taxi');
const HOLDING = aircraftStates.indexOf('holding');

/** TASK-711: the aircraft drawn as models this frame, for their labels: where each is drawn
 * (world x, y up, z, over its fuselage) and its words: its flight's callsign and registration
 * (`demand/flight-identity.ts`, from its id and type: the files carry no flights), its phase and
 * runway, and the airport at the other end (`flight-words.ts` reads the flight and runway from its
 * track). */
export const aircraftLabelAnchors: (VehicleDescription & {
  key: string;
  x: number;
  y: number;
  z: number;
})[] = [];

/** What the scripts read of the replay (`window.cityflowsTiled.airport()`). */
export interface AirportStats {
  timeS: number | null;
  hour: number | null;
  aircraft: number;
  airborne: number;
  vehicles: number;
  levels: ReturnType<Aircraft3D['levels']> | null;
  /** Aircraft drawn as models (the rest are dots). */
  models: number;
  /** TASK-725: the aircraft model files loaded so far. */
  modelFiles: number;
  /** TASK-586: the jet bridges, docked and moving at the clock (null without the bridges' file). */
  bridges: { bridges: number; docked: number; moving: number; drawn: boolean } | null;
  /** The layer's own work a frame, ms (a moving mean). */
  frameMs: number;
  bytes: number;
  files: string[];
  error: string | null;
  /** TASK-710: the aircraft drawn as models: id, world x and z, speed (for the scripts to aim). */
  drawn: [number, number, number, number][];
}

function create(ctx: LayerViewContext): LayerView {
  const root = new Group();
  root.name = 'airport-replay';
  const hours = new Map<number, Promise<AirportHour | null> | AirportHour | null>();
  let manifest: AirportManifest | null = null;
  let aircraft: Aircraft3D | null = null;
  const models = new AircraftModels();
  let vehicles: GroundVehicles3D | null = null;
  let bridges: ReplayBridges3D | null = null;
  let bridgesAsked = false;
  const markers = farMarkers();
  let elevationM = 0;
  let groundVersion = -1;
  let lastMs = 0;
  let lastPoses: {
    timeS: number | null;
    aircraft: AircraftPose[];
    vehicles: GroundVehiclePose[];
  } = { timeS: null, aircraft: [], vehicles: [] };
  const stats: AirportStats = {
    timeS: null,
    hour: null,
    aircraft: 0,
    airborne: 0,
    vehicles: 0,
    levels: null,
    models: 0,
    modelFiles: 0,
    bridges: null,
    frameMs: 0,
    bytes: 0,
    files: [],
    error: null,
    drawn: [],
  };
  let casting = false;
  let lightOn = 0;
  /** TASK-711: the aircraft given to `Aircraft3D` last, for their labels. */
  let modelled: AircraftPose[] = [];
  /** Every aircraft posed last (for the scripts' `airportFlights`). */
  let replayed: AircraftPose[] = [];
  /** TASK-711: each aircraft's flight and runway, as read at its keyframe `i` of `keys`. */
  const flights = new Map<
    number,
    {
      keys: readonly AircraftKey[];
      i: number;
      runways: number;
      movement: 'arrival' | 'departure' | undefined;
      runwayEnd: string | null;
    }
  >();
  /** TASK-710: every aircraft's pose at the last update (for following and its words). */
  let poseById = new Map<number, AircraftPose>();
  /** The last poses given: when (the frame's and the day's clock) and from which hour's file. */
  const updated = { ms: 0, t: 0, file: null as AirportHour | null };
  void ctx
    .files?.('airport/manifest.json')
    .then((file) => {
      manifest = JSON.parse(new TextDecoder().decode(file)) as AirportManifest;
    })
    .catch((e: unknown) => {
      // A host without the airport (a 404): none drawn.
      if (!(e instanceof HttpError && e.status === 404)) stats.error = String(e);
    });

  function hour(h: number) {
    if (hours.has(h)) return hours.get(h)!;
    const name = String(h).padStart(2, '0');
    if (!manifest || !ctx.files || !(name in manifest.hours)) {
      hours.set(h, null);
      return null;
    }
    // (An hour come round again is decoded again from the file the source kept, not read again.)
    const loading = ctx
      .files(`airport/${name}.bin.gz`)
      .then(async (gz) => {
        stats.bytes += gz.byteLength;
        stats.files.push(name);
        const decoded = decodeHour(await gunzip(gz));
        hours.set(h, decoded);
        return decoded;
      })
      .catch((e: unknown) => {
        stats.error = String(e);
        hours.set(h, null);
        return null;
      });
    hours.set(h, loading);
    return loading;
  }

  // The scripts' handle on the replay's figures.
  const hook = () => {
    const w = window as unknown as { cityflowsTiled?: Record<string, unknown> };
    if (w.cityflowsTiled && !w.cityflowsTiled.airport) {
      w.cityflowsTiled.airport = () => ({ ...stats });
      // TASK-591: the poses last given to the drawing classes (the clock's, from the hour file).
      w.cityflowsTiled.airportPoses = () => ({
        timeS: lastPoses.timeS,
        aircraft: lastPoses.aircraft.map((p) => ({
          reg: p.registration,
          type: p.typeId,
          x: p.x,
          y: p.y,
          heading: p.heading,
          state: p.state,
        })),
        vehicles: lastPoses.vehicles.map(({ id, kind, x, y, heading }) => ({
          id,
          kind,
          x,
          y,
          heading,
        })),
      });
    }
    // TASK-711: what the labels read: the airfield's runways and each aircraft's flight.
    if (w.cityflowsTiled && !w.cityflowsTiled.airportFlights)
      w.cityflowsTiled.airportFlights = () => ({
        runways: [...replayRunways.values()],
        aircraft: replayed.map(({ id, x, y, heading, state, movement, runwayEnd }) => ({
          id,
          x,
          y,
          heading,
          state,
          movement,
          runwayEnd,
        })),
      });
  };

  return {
    objects: () => [],
    pickVehicle(x, y, px) {
      const canvas = ctx.renderer.domElement;
      const hit = aircraft?.pick(ctx.camera, x, y, canvas.clientWidth, canvas.clientHeight);
      return hit?.kind === 'aircraft' ? { target: hit, px: Math.min(px, 1) } : null;
    },
    vehicle(target) {
      if (target.kind !== 'aircraft') return undefined;
      const known = poseById.get(target.id);
      if (!known) return undefined;
      // A model drawn (its blended place), else the pose given last (a dot's).
      const pose = aircraft?.poseOf(target.id) ?? {
        x: known.x,
        y: known.y,
        heightM: known.heightM,
        heading: known.heading,
        speedMps: known.speedMps,
      };
      return {
        pose: { ...pose, heightM: pose.heightM + elevationM },
        // TASK-711: its label's words, its type where there is room.
        words: followWords(
          describeAircraft(known, { icao: manifest?.icao }),
          aircraftTypes.find((t) => t.id === known.typeId)?.name ?? null,
        ),
      };
    },
    frame(frame: LayerFrame) {
      const startMs = performance.now();
      work(frame);
      stats.frameMs += (performance.now() - startMs - stats.frameMs) * 0.05;
    },
    dispose() {
      aircraftLabelAnchors.length = 0;
      root.removeFromParent();
      markers.geometry.dispose();
      markers.material.dispose();
      bridges?.dispose();
    },
  };

  function work(frame: LayerFrame) {
    hook();
    if (!manifest) return;
    if (!aircraft) {
      // TASK-725: the model files only once aircraft are in or near the view, the largest on
      // screen first; the procedural meshes stand in meanwhile.
      aircraft = new Aircraft3D(0, models);
      aircraft.loadInView(MODEL_LOADS);
      vehicles = new GroundVehicles3D(0, (x, y) => ctx.ground.at(x, y) - elevationM);
      root.add(aircraft.group, vehicles.group, markers.mesh);
      aircraft.setQuality(casting, true);
      aircraft.setLight(0);
      vehicles.setLight(0);
      ctx.scene.add(root);
      ctx.tag?.(aircraft.group, 'aircraft');
      ctx.tag?.(vehicles.group, 'vehicle');
      ctx.tag?.(markers.mesh, 'aircraft');
    }
    if (manifest.bridges && !bridgesAsked && ctx.files) {
      bridgesAsked = true;
      void loadBridges(`airport/${manifest.bridges.file}`);
    }
    if (ctx.ground.version !== groundVersion) {
      groundVersion = ctx.ground.version;
      elevationM = ctx.ground.at(manifest.origin.x, manifest.origin.y);
      root.position.y = elevationM;
      root.updateMatrixWorld(true);
      bridges?.setGround();
    }
    const t = dayTime(frame);
    stats.timeS = t;
    const dtS = lastMs ? Math.min(0.1, (frame.nowMs - lastMs) / 1000) : 0;
    lastMs = frame.nowMs;
    if (t === null) return;
    const h = Math.floor(t / 3600);
    stats.hour = h;
    const now = hour(h);
    if (t - h * 3600 > 3600 - AHEAD_S) void hour((h + 1) % 24);
    // Hours behind are let go.
    for (const k of hours.keys()) if (k !== h && k !== (h + 1) % 24) hours.delete(k);
    const file = now instanceof Promise ? null : now;
    const scale = pixelScale(ctx.camera, ctx.renderer.domElement.clientHeight);
    // Poses as the app's snapshots come, ten a second, blended in between by the drawing classes'
    // own tracks; at once after a jump of the clock or a new hour's file.
    const wallS = (frame.nowMs - updated.ms) / 1000;
    const spanS = t - updated.t;
    if (file !== updated.file || spanS < 0 || spanS > 60 || wallS >= 0.1) {
      const speed = wallS > 0 ? Math.max(1, spanS / wallS) : 1;
      posesAt(file, t, scale, frame.distance, speed);
      updated.ms = frame.nowMs;
      updated.t = t;
      updated.file = file;
    }
    if (frame.distance < SHADOW_M !== casting) {
      casting = !casting;
      aircraft!.setQuality(casting, true);
      bridges?.setShadows(casting);
    }
    if (bridges) {
      const shown = 3 >= BRIDGE_PX * scale * frame.distance;
      bridges.group.visible = shown;
      if (shown) bridges.update(t);
    }
    // After dark the aircraft's and vehicles' lights at the light's level (TASK-577).
    const night = ctx.look.light?.airfieldLights ?? 0;
    if (night !== lightOn) {
      lightOn = night;
      aircraft!.setLight(night);
      vehicles!.setLight(night);
    }
    aircraft!.setPixelScale(scale);
    markers.material.uniforms.pixelScale!.value = scale;
    aircraft!.animate(t - updated.t, dtS, true);
    aircraft!.setDetail(ctx.camera, scale);
    vehicles!.setPixelScale(scale);
    vehicles!.animate(t - updated.t, dtS, true);
    stats.levels = aircraft!.levels();
    stats.modelFiles = models.loads.length;
    aircraftLabelAnchors.length = 0;
    for (const pose of modelled) {
      const at = aircraft!.positionOf(pose.id);
      if (at)
        aircraftLabelAnchors.push({
          ...describeAircraft(pose, { icao: manifest.icao }),
          key: `aircraft:${pose.id}`,
          x: at.x,
          y: at.y + elevationM + 6,
          z: at.z,
        });
    }
  }

  /** The jet bridges' file, read once; drawn from the next frame. */
  async function loadBridges(path: string) {
    try {
      const gz = await ctx.files!(path);
      stats.bytes += gz.byteLength;
      stats.files.push('bridges');
      const data = decodeBridges(await gunzip(gz));
      bridges = new ReplayBridges3D(data, (x, y) => ctx.ground.at(x, y) - elevationM);
      bridges.setShadows(casting);
      root.add(bridges.group);
      ctx.tag?.(bridges.group, 'other');
    } catch (e: unknown) {
      stats.error = String(e);
    }
  }

  /** The aircraft's and vehicles' poses at `t`, given to the drawing classes (`speed`: day seconds
   * a wall second, for their blending). */
  function posesAt(
    file: AirportHour | null,
    t: number,
    scale: number,
    distance: number,
    speed: number,
  ) {
    const poses: AircraftPose[] = [];
    let airborne = 0;
    const runways = [...replayRunways.values()];
    if (flights.size > 2048) flights.clear();
    for (const track of file?.aircraft ?? []) {
      const k = aircraftAt(track.keys, t);
      if (!k) continue;
      // TASK-711: its flight and runway, read again as it passes a keyframe.
      const i = keyIndex(track.keys, t);
      let flight = flights.get(track.id);
      if (
        !flight ||
        flight.keys !== track.keys ||
        flight.i !== i ||
        flight.runways !== runways.length
      ) {
        // A taxi the hour's file cannot place (taxiing since before it began, and still at its
        // end) keeps the flight the previous hour's file found for it.
        const taxiing = track.keys[i]!.state === TAXI || track.keys[i]!.state === HOLDING;
        const movement =
          movementAt(track.keys, i) ??
          (taxiing && flight && flight.keys !== track.keys ? flight.movement : undefined);
        flight = {
          keys: track.keys,
          i,
          runways: runways.length,
          movement,
          runwayEnd: runwayAt(runways, track.keys, i, k, movement),
        };
        flights.set(track.id, flight);
      }
      // Heights are above the airfield's elevation (the sim's flat airfield); the terrain under
      // Frankfurt's apron is up to some 10 m off it, so each is lifted by the ground under it.
      const h = k.h + ctx.ground.at(k.x, k.y) - elevationM;
      const air = !!(k.flags & FLAG.airborne);
      if (air) airborne++;
      poses.push({
        id: track.id,
        registration: track.reg,
        typeId: track.type,
        x: k.x,
        y: k.y,
        heightM: h,
        heading: k.heading,
        speedMps: k.speed,
        state: aircraftStates[k.state]!,
        enginesRunning: !!(k.flags & FLAG.engines),
        onRunway: !!(k.flags & FLAG.onRunway),
        airborne: air,
        gearDown: !!(k.flags & FLAG.gearDown),
        visual: {
          x: k.x,
          y: k.y,
          heightM: h,
          heading: k.heading,
          pitch: k.pitch,
          roll: k.roll,
          steering: k.steering,
          gear: k.gear,
        },
        stand: null,
        runwayEnd: flight.runwayEnd,
        ...(flight.movement && { movement: flight.movement }),
        route: [],
      });
    }
    const ground: GroundVehiclePose[] = [];
    const byId = new Map<number, GroundVehiclePose>();
    const carts: { parent: number; slot: number; x: number; y: number; heading: number }[] = [];
    for (const track of file?.vehicles ?? []) {
      const k = vehicleAt(track.keys, t);
      if (!k) continue;
      if (track.parent >= 0) {
        carts.push({
          parent: track.parent,
          slot: track.slot,
          x: k.x,
          y: k.y,
          heading: k.heading,
        });
        continue;
      }
      const pose: GroundVehiclePose = {
        id: track.id,
        kind: track.kind as GroundVehicleKind,
        x: k.x,
        y: k.y,
        heading: k.heading,
        speedMps: k.speed,
        carts: [],
        attachedTo: k.attached,
        stand: null,
      };
      byId.set(track.id, pose);
      ground.push(pose);
    }
    carts.sort((a, b) => a.slot - b.slot);
    for (const c of carts) byId.get(c.parent)?.carts.push(c);
    poses
      .slice(0, MARKERS)
      .forEach((p, i) =>
        markers.centres.setXYZW(i, p.x, p.heightM + 3, p.y, lengthOf.get(p.typeId) ?? 40),
      );
    markers.geometry.instanceCount = Math.min(MARKERS, poses.length);
    markers.centres.needsUpdate = true;
    poseById = new Map(poses.map((p) => [p.id, p]));
    stats.aircraft = poses.length;
    stats.airborne = airborne;
    stats.vehicles = ground.length;
    lastPoses = { timeS: t, aircraft: poses, vehicles: ground };
    // Models only for the aircraft that would show as more than a dot; vehicles only near.
    const v = ctx.camera.matrixWorldInverse.elements;
    const drawn = poses.filter((p) => {
      const y = elevationM + p.heightM;
      const depth = -(v[2]! * p.x + v[6]! * y + v[10]! * p.y + v[14]!);
      return (lengthOf.get(p.typeId) ?? 40) >= MODEL_PX * scale * Math.max(depth, 1);
    });
    stats.models = drawn.length;
    stats.drawn = drawn.map((p) => [
      p.id,
      Math.round(p.x),
      Math.round(p.y),
      Math.round(p.speedMps),
    ]);
    stats.bridges = bridges && { ...bridges.counts(t), drawn: bridges.group.visible };
    aircraft!.update(drawn, t, speed);
    modelled = drawn;
    replayed = poses;
    vehicles!.update(10 >= VEHICLE_PX * scale * distance ? ground : [], poses, t, speed);
  }
}

export const views: LayerViewModule[] = [{ name: 'aircraft', grid: 'ground', create }];
