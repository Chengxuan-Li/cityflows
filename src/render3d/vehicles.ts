import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PlaneGeometry,
  type Camera,
} from 'three';
import { lampColors } from '../render/lighting';
import { beamTexture } from './lights';
import type { CompiledCity } from '../network';
import { style } from '../render/style';
import { vehicleClasses } from '../schema/city';
import {
  vehicleCullMarginM,
  VehiclePoses,
  type PresentationSnapshot,
} from '../render/vehicle-pose';
import {
  heightAt,
  heightSlopeAt,
  roadStation,
  terrainVehicleOffset,
  type cityHeights,
} from './heights';
import { VehicleDetailBatches, vehicleShadowLayer, type VehicleDetailView } from './vehicle-detail';
import {
  VehicleModelSet,
  vehicleModelHeights,
  vehicleModelIndex,
  type VehicleRegion,
} from './vehicle-models';

/** TASK-163: head- and tail-lamps painted on each body's front and rear faces, in the unit box
 * (front face at x = 0, rear at x = -1, z across, y up) before the instance's scale. */
function vehicleMaterial(lights: { value: number }) {
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.vehicleLights = lights;
    shader.vertexShader =
      '#ifdef VEHICLE_LIGHTS\nvarying vec3 vBox; varying vec3 vBoxNormal;\n#endif\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n#ifdef VEHICLE_LIGHTS\nvBox = position; vBoxNormal = normal;\n#endif',
      );
    shader.fragmentShader =
      '#ifdef VEHICLE_LIGHTS\nuniform float vehicleLights; varying vec3 vBox; varying vec3 vBoxNormal;\n#endif\n' +
      shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef VEHICLE_LIGHTS
          float across = abs(vBox.z);
          float head = step(0.5, vBoxNormal.x) * step(0.16, across) * step(across, 0.46)
            * step(0.22, vBox.y) * step(vBox.y, 0.46);
          float tail = step(0.5, -vBoxNormal.x) * step(0.18, across) * step(across, 0.48)
            * step(0.3, vBox.y) * step(vBox.y, 0.52);
          totalEmissiveRadiance += vehicleLights
            * (head * vec3(1.6, 1.5, 1.3) + tail * vec3(1.4, 0.06, 0.04));
        #endif`,
      );
  };
  return material;
}

export class Vehicles3D {
  readonly poses = new VehiclePoses();
  private readonly lights = { value: 0 };
  private readonly kerbSide = { value: 1 };
  private readonly geometry = new BoxGeometry(1, 1, 1).translate(-0.5, 0.5, 0);
  private readonly material = vehicleMaterial(this.lights);
  readonly models = new VehicleModelSet();
  mesh = this.createMesh(1024);
  /** Headlight beams on the road ahead, drawn from the bodies' own instance matrices. */
  readonly beams = this.createBeams();
  readonly group = new Group();
  private readonly detail = new VehicleDetailBatches(
    this.mesh,
    this.models,
    false,
    this.kerbSide,
    this.lights,
  );
  private model = new Uint8Array(1024);
  /** The snapshot car each instance draws (cars far outside the view are not drawn), and each
   * snapshot car's instance (-1: not drawn). */
  private order = new Int32Array(1024);
  private slot = new Int32Array(1024);
  /** Each snapshot car's colour (r, g, b), copied to its instance. */
  private colours = new Float32Array(3 * 1024);
  private readonly planes = new Float64Array(24);
  private readonly projection = new Matrix4();
  private readonly frustum = new Frustum();
  private region: VehicleRegion = 'eu';
  /** A drawn car's matrix (TASK-523, street: written out, not through an Object3D's quaternion). */
  private readonly matrix = new Matrix4();
  /** TASK-523: the pose each vehicle is read into, one object for the frame. */
  private readonly pose = { x: 0, y: 0, heading: 0 };
  private readonly color = new Color();
  /** TASK-523 (street): each colour as `Color.setHex` makes it (r, g, b), by its hex. */
  private readonly hexColours = new Map<number, readonly [number, number, number]>();
  private colourByClass = false;

  constructor() {
    this.group.add(this.mesh, this.beams, this.detail.group);
  }

  private createMesh(capacity: number) {
    const mesh = new InstancedMesh(this.geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.count = 0;
    mesh.frustumCulled = false;
    return mesh;
  }

  private createBeams() {
    const material = new MeshBasicMaterial({
      map: beamTexture(),
      color: lampColors.street,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    material.userData.lit = true;
    // Ahead of the bumper by 1.3 body lengths and 1.4 body widths across, 2 cm over the road.
    const geometry = new PlaneGeometry(1.3, 1.4).rotateX(-Math.PI / 2).translate(0.65, 0.015, 0);
    const beams = new InstancedMesh(geometry, material, 1);
    beams.instanceMatrix = this.mesh.instanceMatrix;
    beams.count = 0;
    beams.frustumCulled = false;
    beams.visible = false;
    beams.renderOrder = 5;
    beams.name = 'vehicle-beams';
    return beams;
  }

  /** 0 turns the lamps off (the Day shader); above 0 they glow with that strength. */
  setLights(level: number) {
    const on = level > 0;
    const material = this.material;
    if (on !== (material.defines?.VEHICLE_LIGHTS !== undefined)) {
      material.defines = on ? { VEHICLE_LIGHTS: '' } : {};
      material.needsUpdate = true;
    }
    this.lights.value = level;
    this.beams.visible = on;
    (this.beams.material as MeshBasicMaterial).opacity = 0.55 * level;
  }

  setGeometry(city: CompiledCity, durationS?: number) {
    this.kerbSide.value = city.drivingSide === 'left' ? -1 : 1;
    this.poses.setGeometry(city, durationS);
  }

  clear() {
    this.poses.snapshot = null;
    this.mesh.count = this.beams.count = 0;
    this.detail.clear();
  }

  /** TASK-533: the city's vehicle region, for the model mix (vehicle-models.ts). */
  setRegion(region: VehicleRegion) {
    if (region === this.region) return;
    this.region = region;
    if (this.poses.snapshot) this.classify(this.poses.snapshot);
  }

  private classify(snapshot: PresentationSnapshot) {
    this.detail.reserve(snapshot.count, (i) => {
      const model = vehicleModelIndex(snapshot.vclass[i]!, snapshot.id[i]!, this.region);
      this.model[i] = model;
      return model;
    });
  }

  /** With `glide` (playing), the cars glide on to `snapshot`; paused, they are drawn there. */
  setSnapshot(snapshot: PresentationSnapshot, glide = true) {
    this.poses.update(snapshot, glide);
    if (snapshot.count > this.mesh.instanceMatrix.count) {
      const previous = this.mesh;
      this.mesh = this.createMesh(2 ** Math.ceil(Math.log2(snapshot.count)));
      this.group.add(this.mesh);
      previous.removeFromParent();
      previous.dispose();
      this.beams.instanceMatrix = this.mesh.instanceMatrix;
      const capacity = this.mesh.instanceMatrix.count;
      this.model = new Uint8Array(capacity);
      this.order = new Int32Array(capacity);
      this.slot = new Int32Array(capacity);
      this.colours = new Float32Array(3 * capacity);
    }
    this.classify(snapshot);
    // Each car its own instance until a frame culls: the matrices are the last frame's, as before.
    for (let i = 0; i < snapshot.count; i++) this.order[i] = this.slot[i] = i;
    this.mesh.count = this.beams.count = snapshot.count;
    this.recolour();
  }

  /** The instance drawing car `id`, or -1 (none: not in the snapshot, or not drawn). */
  instanceOf(id: number) {
    const snapshot = this.poses.snapshot;
    const i = snapshot ? snapshot.id.subarray(0, snapshot.count).indexOf(id) : -1;
    return i < 0 ? -1 : this.slot[i]!;
  }

  /** The id of the car instance `instance` draws. */
  idAt(instance: number) {
    return this.poses.snapshot!.id[this.order[instance]!]!;
  }

  setColourByClass(enabled: boolean) {
    if (this.colourByClass === enabled) return;
    this.colourByClass = enabled;
    this.recolour();
  }

  private recolour() {
    const snapshot = this.poses.snapshot;
    if (!snapshot) return;
    const colours = this.colours;
    for (let i = 0; i < snapshot.count; i++) {
      const hex = this.colourByClass
        ? style.vehicleClasses[vehicleClasses[snapshot.vclass[i]!]!].color
        : (snapshot.vehicleHues?.[snapshot.id[i]! - 1] ?? style.driving);
      let rgb = this.hexColours.get(hex);
      if (!rgb) {
        this.color.setHex(hex);
        this.hexColours.set(hex, (rgb = [this.color.r, this.color.g, this.color.b]));
      }
      colours[3 * i] = rgb[0];
      colours[3 * i + 1] = rgb[1];
      colours[3 * i + 2] = rgb[2];
    }
    // Every instance a frame may use (its car's colour stays with it while it draws the same car).
    if (!snapshot.count) return;
    if (!this.mesh.instanceColor) this.mesh.setColorAt(0, this.color);
    const instances = this.mesh.instanceColor!.array as Float32Array;
    for (let k = 0; k < snapshot.count; k++) {
      const from = 3 * this.order[k]!;
      instances[3 * k] = colours[from]!;
      instances[3 * k + 1] = colours[from + 1]!;
      instances[3 * k + 2] = colours[from + 2]!;
    }
    this.mesh.instanceColor!.needsUpdate = true;
  }

  /** The camera's six frustum planes (normal x, y, z, constant), or none without a camera. */
  private cullPlanes(camera: Camera | undefined) {
    if (!camera) return null;
    this.frustum.setFromProjectionMatrix(
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    this.frustum.planes.forEach(({ normal, constant }, p) => {
      this.planes[4 * p] = normal.x;
      this.planes[4 * p + 1] = normal.y;
      this.planes[4 * p + 2] = normal.z;
      this.planes[4 * p + 3] = constant;
    });
    return this.planes;
  }

  /** Poses and draws the cars at `elapsedS` after the snapshot. With `camera`, only those that
   * can be in its view (TASK-523): a car whose snapshot place, at the ground's height, is further
   * than `vehicleCullMarginM` and its speed times `elapsedS` outside the view is not posed. */
  animate(
    elapsedS: number,
    city: CompiledCity,
    heights: ReturnType<typeof cityHeights>,
    view: VehicleDetailView,
    camera?: Camera,
  ) {
    const snapshot = this.poses.snapshot;
    if (!snapshot) return;
    if (view.active) this.detail.clear();
    this.detail.group.visible = view.active;
    this.mesh.layers.set(view.active ? vehicleShadowLayer : 0);
    const terrain = heights.terrain.grid;
    const planes = this.cullPlanes(camera);
    this.poses.beginFrame(elapsedS);
    const colours = this.mesh.instanceColor?.array as Float32Array | undefined;
    let drawn = 0,
      reordered = false;
    for (let i = 0; i < snapshot.count; i++) {
      if (planes) {
        const x = snapshot.x[i]!,
          y = snapshot.y[i]!,
          ground = terrain ? heights.terrain.groundAt(x, y) : 0;
        const reach = -(vehicleCullMarginM + Math.abs(snapshot.speed[i]! * elapsedS));
        let inside = true;
        for (let p = 0; p < 24 && inside; p += 4)
          inside =
            planes[p]! * x + planes[p + 1]! * ground + planes[p + 2]! * y + planes[p + 3]! >= reach;
        if (!inside) {
          this.slot[i] = -1;
          continue;
        }
      }
      const pose = this.poses.at(i, elapsedS, this.pose);
      const lane = (snapshot.poseLane?.[i] ?? -1) >= 0 ? snapshot.poseLane![i]! : snapshot.lane[i]!;
      let z: number,
        slope = 0,
        station: number | undefined;
      if (lane < 0) {
        const movement = city.movements[-lane - 1]!;
        z = heights.nodes[movement.node]!;
        const before = heights.roads[city.lanes[movement.fromLane]!.road]!;
        if (!city.nodes[movement.node]!.outline.length)
          slope = heightSlopeAt(before, before.lengthM);
      } else {
        const road = city.roads[city.lanes[lane]!.road]!;
        const height = heights.roads[road.idx]!;
        station = roadStation(road, pose);
        z = heightAt(height, station);
        slope = heightSlopeAt(height, station);
      }
      if (terrain) z += terrainVehicleOffset(city, heights, lane, pose, station);
      const dimensions = style.vehicleClasses[vehicleClasses[snapshot.vclass[i]!]!];
      const fade = snapshot.fade[i]!;
      const instance = drawn++;
      // Turned to the heading about y, then tilted to the slope about z (Euler YXZ of (0,
      // -heading, atan(slope))), scaled, at (x, z, y): as Object3D.updateMatrix makes it.
      const sx = dimensions.lengthM * fade,
        sy = vehicleModelHeights[this.model[i]!]! * fade,
        sz = dimensions.widthM * fade;
      const c = Math.cos(pose.heading),
        s = -Math.sin(pose.heading),
        cp = 1 / Math.sqrt(1 + slope * slope),
        sp = slope * cp;
      const e = this.matrix.elements;
      e[0] = c * cp * sx;
      e[1] = sp * sx;
      e[2] = -s * cp * sx;
      e[4] = -c * sp * sy;
      e[5] = cp * sy;
      e[6] = s * sp * sy;
      e[8] = s * sz;
      e[9] = 0;
      e[10] = c * sz;
      e[12] = pose.x;
      e[13] = z;
      e[14] = pose.y;
      const matrices = this.mesh.instanceMatrix.array as Float32Array;
      for (let k = 0, at = 16 * instance; k < 16; k++) matrices[at + k] = e[k]!;
      this.slot[i] = instance;
      // The instances hold the drawn cars in order: a car's colour moves with its instance.
      if (this.order[instance] !== i) {
        this.order[instance] = i;
        if (colours) {
          colours[3 * instance] = this.colours[3 * i]!;
          colours[3 * instance + 1] = this.colours[3 * i + 1]!;
          colours[3 * instance + 2] = this.colours[3 * i + 2]!;
        }
        reordered = true;
      }
      if (view.active)
        this.detail.append(view, instance, this.matrix, this.model[i]!, this.mesh.instanceColor!);
    }
    this.mesh.count = this.beams.count = drawn;
    if (reordered && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (view.active) this.detail.flush();
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  destroy() {
    this.detail.dispose();
    this.models.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
    this.beams.geometry.dispose();
    (this.beams.material as MeshBasicMaterial).map?.dispose();
    (this.beams.material as MeshBasicMaterial).dispose();
    this.beams.dispose();
  }
}
