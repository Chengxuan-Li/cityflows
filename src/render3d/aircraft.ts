import {
  AdditiveBlending,
  BufferGeometry,
  BoxGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PlaneGeometry,
  Raycaster,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  Sphere,
  Vector2,
  Vector3,
  BackSide,
  type PerspectiveCamera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { aircraftTypes, type AircraftType } from '../schema/aircraft';
import { fixedWingGearStations } from '../sim/aircraft-motion';
import { aircraftLayout, buildAircraftOutline } from '../render/aircraft-outline';
import { aircraftLivery, type AircraftLivery } from '../render/livery-schemes';
import { AircraftPoseTrack, pushbackDrawbarM } from '../render/aircraft-pose';
import { aircraftFlash, aircraftLights, type AircraftLightState } from '../render/airfield-lights';
import type { AircraftPose, Pick } from '../render/types';
import type { FollowPose } from '../render/follow';
import { AircraftBatches, batchedLayer, type BatchedPart } from './aircraft-batches';
import {
  batchAircraftMesh,
  buildAircraftMesh,
  gearFoldMaterial,
  gearLayout,
  type AircraftMesh,
} from './aircraft-mesh';
import { placeAircraft } from './aircraft-attitude';
import {
  modelGear,
  modelInfo,
  modelLodObject,
  selectLod,
  type AircraftModels,
} from './aircraft-models';
import { liveryMaterial, PaintTable } from './aircraft-paint';
import { beamTexture } from './lights';
import { pointHalos } from './airfield-lights';

/** TASK-725: in `loadInView`, an aircraft counts as in view while its bounding sphere, grown by
 * this share of its depth (some 15 degrees round the frustum's sides), reaches into the frustum. */
const VIEW_MARGIN = 0.25;

// TASK-298: TASK-307's aircraft models placed from the sim's poses: on the airside, and on the
// approaches and climbs over the empty surround beyond the map. Heights are above the airfield's
// elevation, with rotation and flare pivoting at the main wheels.
// TASK-301: driven by the same poses: a livery per flight, propellers and rotors spinning
// up while the engines run, gear by the sim, navigation, beacon, strobe, landing and taxi lights,
// and, to read against the near-white surround, a thin dark outline and, off the ground, a
// shadow straight below with a drop line.

/** Spin rates at full power, rad/s: slow enough to read as turning at 60 frames a second. */
const SPIN = { propeller: 19, rotor: 11, tailRotor: 31 };
const lightColors = {
  red: 0xff2a1e,
  green: 0x2eff6e,
  white: 0xffffff,
  landing: 0xfff6e6,
} as const;

interface Model {
  mesh: AircraftMesh;
  type: AircraftType;
  radiusM: number;
  shadow: Mesh<ShapeGeometry, MeshBasicMaterial>;
  drop: Line<BufferGeometry, LineBasicMaterial>;
  discs: Mesh<CircleGeometry, MeshBasicMaterial>[];
  track: AircraftPoseTrack;
  mainX: number;
  gearStowY: number;
  tug: Group | null;
  lights: AircraftLightState;
  /** 0 to 1: how far the propellers and rotors have spun up. */
  spin: number;
  /** The scheme's row in the paint table. */
  scheme: number;
  /** TASK-318: the procedural mesh, drawn as the far level and for types without a model. */
  far: Group;
  /** The real model's levels once built, with their spinning parts and discs. */
  levels: ({ group: Group; spinners: Object3D[]; discs: Disc[] } | null)[];
  /** 0 near, 1 middle, 2 far. */
  lod: number;
  /** TASK-331: the main and nose gear batches, which draw the type's shared gear at the real
   * model's levels and their own procedural gear (`far`) at the far level. */
  gear: { mesh: Mesh; far: BufferGeometry }[];
  /** TASK-359: the parts drawn by the batches, and the gear's extension for them. */
  parts: BatchedPart[];
  gearValues: { gearExtension: number[] };
}

type Disc = Mesh<CircleGeometry, MeshBasicMaterial>;

/** Translucent discs that stand in for spinning blades, one in each spinner's plane. */
function spinnerDiscs(spinners: readonly Object3D[]) {
  return spinners.map((spinner) => {
    let radius = 0;
    spinner.traverse((o) => {
      if (o instanceof Mesh) {
        o.geometry.computeBoundingSphere();
        radius = Math.max(radius, o.geometry.boundingSphere!.radius);
      }
    });
    const disc = new Mesh(
      new CircleGeometry(radius, 24).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({
        color: 0x4d5964,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: DoubleSide,
      }),
    );
    disc.material.userData.lit = true;
    disc.position.copy(spinner.position);
    disc.visible = false;
    spinner.parent!.add(disc);
    return disc;
  });
}

/** Towbar and tug are attached at the nose axle and turn with its steering. */
function pushbackTug(noseX: number, drawbar: number) {
  const tug = new Group();
  tug.name = 'pushback-tug';
  tug.position.x = noseX;
  const body = new MeshLambertMaterial({ color: 0xe8e4db });
  const dark = new MeshLambertMaterial({ color: 0x46505a });
  const box = (
    x: number,
    y: number,
    l: number,
    h: number,
    w: number,
    material: MeshLambertMaterial,
  ) => {
    const part = new Mesh(new BoxGeometry(l, h, w).translate(x, y, 0), material);
    part.matrixAutoUpdate = false;
    return part;
  };
  tug.add(
    box(drawbar / 2, 0.32, drawbar, 0.12, 0.12, dark),
    box(drawbar + 1.6, 0.35, 3.2, 0.7, 2.2, dark),
    box(drawbar + 1.6, 0.71, 3.2, 0.45, 2.2, body),
    box(drawbar + 2.45, 1.15, 1.25, 0.62, 1.7, dark),
  );
  tug.visible = false;
  return tug;
}

/** A thin dark rim in screen pixels: the back faces pushed out along their normals. Instanced
 * (TASK-359) like three's own materials: the instance matrix turns the normal, scaled per axis. */
const outlineVertex = `
  uniform float pixelScale;
  uniform float widthPx;
  void main() {
    vec4 local = vec4(position, 1.0);
    vec3 objectNormal = normal;
    #ifdef USE_INSTANCING
      local = instanceMatrix * local;
      mat3 im = mat3(instanceMatrix);
      objectNormal = im * (objectNormal / vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2])));
    #endif
    vec4 mv = modelViewMatrix * local;
    mv.xyz += normalize(normalMatrix * objectNormal) * widthPx * pixelScale * -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;

function outlineMaterial() {
  const material = new ShaderMaterial({
    uniforms: {
      pixelScale: { value: 0.001 },
      widthPx: { value: 1.1 },
      color: { value: new Color(0x2f3a46) },
    },
    vertexShader: outlineVertex,
    fragmentShader: `
      uniform vec3 color;
      void main() {
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
    side: BackSide,
  });
  material.userData.lit = true;
  return material;
}

export class Aircraft3D {
  readonly group = new Group();
  private readonly models = new Map<number, Model>();
  private readonly outline = outlineMaterial();
  private readonly paint = new PaintTable();
  /** TASK-359: the batches' materials: airframes in their liveries, TASK-307's sliding gear, and
   * the folding gear. */
  private readonly livery = liveryMaterial(this.paint);
  private readonly plain = new MeshLambertMaterial({ vertexColors: true });
  private readonly gearFold = gearFoldMaterial();
  private readonly batches = new AircraftBatches();
  /** The procedural meshes' geometry by type, shared by every aircraft of it. */
  private readonly procedural = new Map<string, Mesh[]>();
  private readonly halos = pointHalos(512, 1.6, 2);
  private readonly beams: InstancedMesh;
  private readonly shadowShapes = new Map<string, ShapeGeometry>();
  private readonly transform = new Object3D();
  private readonly point = new Vector3();
  private readonly color = new Color();
  private renderedAgeS = NaN;
  private playing = false;
  private clockS = 0;
  private on = 0;
  /** TASK-341: aircraft as shadow casters, and their drop lines. */
  private casting = false;
  private dropLines = true;
  private readonly modelMaterial = new MeshLambertMaterial({
    vertexColors: true,
    side: DoubleSide,
  });
  private readonly requested = new Set<string>();
  /** TASK-725 (`loadInView`): levels wanted by aircraft in view and not yet asked for, with the
   * largest on-screen size wanting each; the loads running and how many may run at once. */
  private lazy: {
    concurrent: number;
    running: number;
    wanted: Map<string, { typeId: string; lengthM: number; level: 0 | 1; px: number }>;
  } | null = null;
  private readonly frustum = new Frustum();
  private readonly sphere = new Sphere();
  private readonly toClip = new Matrix4();
  /** TASK-318: `loader` loads the real models (null: procedural meshes only); `onLoad` asks
   * for a frame when a model file has arrived; `liveryOf` picks each aircraft's scheme. */
  constructor(
    private readonly elevationM: number,
    private readonly loader: AircraftModels | null = null,
    private readonly onLoad: () => void = () => {},
    private readonly liveryOf: (
      registration: string,
      typeId: string,
    ) => AircraftLivery = aircraftLivery,
  ) {
    this.group.name = 'aircraft';
    this.halos.mesh.name = 'aircraft-lights';
    this.halos.centres.setUsage(DynamicDrawUsage);
    const beamMaterial = new MeshBasicMaterial({
      map: beamTexture(),
      color: lightColors.landing,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    beamMaterial.userData.lit = true;
    this.beams = new InstancedMesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), beamMaterial, 32);
    this.beams.name = 'aircraft-beams';
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.instanceMatrix.setUsage(DynamicDrawUsage);
    this.group.matrixAutoUpdate = false;
    this.beams.matrixAutoUpdate = false;
    this.group.add(this.halos.mesh, this.beams, this.batches.group);
    this.setLight(0);
  }

  private shadowShape(type: AircraftType) {
    let geometry = this.shadowShapes.get(type.id);
    if (!geometry) {
      const shapes = buildAircraftOutline(type).flatMap((part) =>
        'points' in part
          ? [new ShapeGeometry(new Shape(part.points.map((p) => new Vector2(p.x, p.y))))]
          : [],
      );
      geometry = (mergeGeometries(shapes) as ShapeGeometry).rotateX(Math.PI / 2);
      for (const shape of shapes) shape.dispose();
      this.shadowShapes.set(type.id, geometry);
    }
    return geometry;
  }

  private build(pose: AircraftPose, timeS: number): Model {
    const type = aircraftTypes.find((t) => t.id === pose.typeId)!;
    const mesh = buildAircraftMesh(type);
    const scheme = this.paint.scheme(this.liveryOf(pose.registration, type.id));
    mesh.root.userData.aircraft = pose.id;
    const discs = spinnerDiscs([...mesh.propellers, ...mesh.rotors]);
    const batched = batchAircraftMesh(mesh, this.outline);
    this.shareProcedural(type.id, mesh.root);
    // Everything but the landing gear is the far level; the real model's levels share the gear.
    const far = new Group();
    far.name = 'procedural';
    far.matrixAutoUpdate = false;
    for (const part of [...mesh.root.children]) if (part !== mesh.gear) far.add(part);
    mesh.root.add(far);
    const info = modelInfo(type.id);
    if (info) mesh.lightMounts = info.lights;
    const gear =
      info && gearLayout(type)
        ? [mesh.gear, mesh.noseGear!].map((frame) => {
            const batch = frame.children.find((c): c is Mesh => c instanceof Mesh)!;
            return { mesh: batch, far: batch.geometry };
          })
        : [];
    // The airframe, its outline and the gear are drawn by the batches; the gear of a type with a
    // real model folds (`gearFoldMaterial`), at every level.
    const gearValues = { gearExtension: [1] };
    const parts: BatchedPart[] = [];
    for (const { frame, batch, contour } of batched) {
      if (frame !== mesh.root && frame !== mesh.gear && frame !== mesh.noseGear) continue;
      const folds = gear.length > 0 && frame !== mesh.root;
      parts.push({
        mesh: batch,
        materials: [frame === mesh.root ? this.livery : folds ? this.gearFold : this.plain],
        values:
          frame === mesh.root
            ? { paintRows: [scheme, this.paint.type(type, false)] }
            : folds
              ? gearValues
              : undefined,
      });
      if (contour) parts.push({ mesh: contour, materials: [this.outline] });
    }
    for (const part of parts) part.mesh.layers.set(batchedLayer);
    const { bodyY, radius } = aircraftLayout(type);
    const { noseX, mainX } = fixedWingGearStations(type);
    const tug = mesh.noseGear ? pushbackTug(noseX, pushbackDrawbarM(type)) : null;
    if (tug) mesh.root.add(tug);
    const shadow = new Mesh(
      this.shadowShape(type),
      new MeshBasicMaterial({
        color: 0x1b2430,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        side: DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -6,
        polygonOffsetUnits: -6,
      }),
    );
    shadow.material.userData.lit = true;
    shadow.renderOrder = 4;
    const drop = new Line(
      new BufferGeometry().setAttribute(
        'position',
        new Float32BufferAttribute(new Float32Array(6), 3),
      ),
      new LineBasicMaterial({ color: 0x1b2430, transparent: true, opacity: 0.35 }),
    );
    drop.material.userData.lit = true;
    this.group.add(mesh.root, shadow, drop);
    if (this.casting) castShadows(mesh.root, true);
    return {
      mesh,
      type,
      radiusM: Math.hypot(type.lengthM, type.spanM) / 2,
      shadow,
      drop,
      discs,
      track: new AircraftPoseTrack(pose, timeS),
      mainX: mesh.noseGear ? mainX : 0,
      gearStowY: bodyY - radius * 0.65,
      tug,
      lights: aircraftLights(pose),
      spin: pose.enginesRunning ? 1 : 0,
      scheme,
      far,
      levels: [null, null],
      lod: 2,
      gear,
      parts,
      gearValues,
    };
  }

  /** Gives an aircraft's procedural meshes the geometry of the first aircraft of its type, so
   * that the batches draw them together; the trees are alike, mesh for mesh. */
  private shareProcedural(key: string, root: Object3D) {
    const meshes: Mesh[] = [];
    root.traverse((object) => {
      if (object instanceof Mesh && !(object instanceof InstancedMesh)) meshes.push(object);
    });
    const shared = this.procedural.get(key);
    if (!shared) this.procedural.set(key, meshes);
    meshes.forEach((mesh, i) => {
      mesh.userData.shared = true;
      if (!shared) return;
      mesh.geometry.dispose();
      mesh.geometry = shared[i]!.geometry;
    });
  }

  update(poses: readonly AircraftPose[], timeS: number, playbackSpeed = 0) {
    this.renderedAgeS = NaN;
    const seen = new Set<number>();
    for (const pose of poses) {
      seen.add(pose.id);
      const model = this.models.get(pose.id);
      if (model) {
        model.track.update(pose, timeS, playbackSpeed);
        model.lights = aircraftLights(pose);
      } else this.models.set(pose.id, this.build(pose, timeS));
    }
    for (const [id, model] of this.models)
      if (!seen.has(id)) {
        model.mesh.root.removeFromParent();
        model.shadow.removeFromParent();
        model.drop.removeFromParent();
        for (const { mesh, far } of model.gear) mesh.geometry = far;
        model.mesh.root.traverse((object) => {
          if (!(object instanceof Mesh) || object.userData.shared) return;
          object.geometry.dispose();
          if (!object.userData.outline) (object.material as MeshLambertMaterial).dispose();
          if (object instanceof InstancedMesh) object.dispose();
        });
        model.shadow.material.dispose();
        model.drop.geometry.dispose();
        model.drop.material.dispose();
        this.models.delete(id);
      }
  }

  /** Interpolates aircraft between snapshots and advances spinning
   * parts and flashing lights by `dtS` wall seconds (0 while paused). */
  animate(ageS: number, dtS: number, playing = ageS > 0) {
    if (ageS === this.renderedAgeS && dtS === 0 && playing === this.playing) return;
    this.renderedAgeS = ageS;
    this.playing = playing;
    this.clockS += dtS;
    const { transform, point, color } = this;
    const { centres, tints, geometry } = this.halos;
    let halo = 0,
      beam = 0;
    const addHalo = (matrix: Matrix4, mount: readonly number[], radiusM: number, hex: number) => {
      if (halo >= centres.count) return;
      point.set(mount[0]!, mount[1]!, mount[2]!).applyMatrix4(matrix);
      centres.setXYZW(halo, point.x, point.y, point.z, 2 * radiusM);
      color.setHex(hex);
      tints.setXYZ(halo++, color.r, color.g, color.b);
    };
    for (const model of this.models.values()) {
      const { track, mesh, lights, tug } = model;
      track.sample(ageS, playing);
      const { pose } = track;
      const { heightM, heading, visual } = pose;
      const root = mesh.root;
      // The real models' gear folds; TASK-307's slides up.
      const folds = model.lod < 2 && model.gear.length > 0;
      placeAircraft(mesh, pose, this.elevationM, model.mainX, folds ? 0 : model.gearStowY);
      model.gearValues.gearExtension[0] = folds ? visual.gear : 1;
      // A real helicopter model carries its own skids.
      if (model.lod < 2 && !mesh.noseGear) mesh.gear.visible = false;
      const { x, z: y } = root.position;
      if (tug) {
        tug.visible = pose.state === 'pushback' || pose.state === 'ready-for-pushback';
        if (tug.visible) tug.rotation.y = -visual.steering;
      }
      const matrix = root.matrix;
      // Shadow and drop line, off the ground: darker the lower it flies.
      const airborne = heightM > 1.5;
      model.shadow.visible = airborne;
      model.drop.visible = airborne && this.dropLines;
      if (airborne) {
        model.shadow.position.set(x, this.elevationM + 0.15, y);
        model.shadow.rotation.set(0, -heading, 0);
        model.shadow.material.opacity =
          0.34 * Math.max(0.35, 1 - heightM / 1200) * (1 - 0.6 * this.on);
        const line = model.drop.geometry.getAttribute('position') as Float32BufferAttribute;
        line.setXYZ(0, x, this.elevationM + 0.15, y);
        line.setXYZ(1, x, root.position.y, y);
        line.needsUpdate = true;
        // (Its bounds with it: not drawn out of the view, TASK-738.)
        model.drop.geometry.computeBoundingSphere();
      }
      // Spinning parts follow the engines, spooling up and down over a couple of seconds.
      model.spin += ((pose.enginesRunning ? 1 : 0) - model.spin) * Math.min(1, dtS / 1.5);
      for (const propeller of mesh.propellers)
        propeller.rotation.y += SPIN.propeller * model.spin * dtS;
      mesh.rotors.forEach((rotor, i) => {
        rotor.rotation.y += (i === 0 ? SPIN.rotor : SPIN.tailRotor) * model.spin * dtS;
      });
      const level = model.lod < 2 ? model.levels[model.lod] : null;
      for (const blades of level?.spinners ?? [])
        blades.rotation.y +=
          SPIN[
            blades.name === 'propeller'
              ? 'propeller'
              : blades.name === 'rotor'
                ? 'rotor'
                : 'tailRotor'
          ] *
          model.spin *
          dtS;
      for (const disc of level ? level.discs : model.discs) {
        disc.visible = model.spin > 0.3;
        disc.material.opacity = 0.2 * model.spin;
      }
      // Lights at TASK-307's mounts.
      const m = mesh.lightMounts;
      const flash = aircraftFlash(this.clockS, pose.id);
      if (lights.nav) {
        addHalo(matrix, m.navLeft, 0.7, lightColors.red);
        addHalo(matrix, m.navRight, 0.7, lightColors.green);
        addHalo(matrix, m.navTail, 0.6, lightColors.white);
      }
      if (lights.beacon && flash.beacon) addHalo(matrix, m.beacon, 1.3, lightColors.red);
      if (lights.strobes && flash.strobe)
        for (const s of m.strobes) addHalo(matrix, s, 2.8, lightColors.white);
      if (lights.landing) for (const l of m.landing) addHalo(matrix, l, 2.4, lightColors.landing);
      if (lights.taxi) addHalo(matrix, m.taxi, 1.1, lightColors.landing);
      // Beams on the ground ahead of the nose: taxi lights, and landing lights near the ground.
      const lit = (lights.taxi && heightM < 1) || (lights.landing && heightM < 30);
      if (this.on > 0 && lit && beam < this.beams.instanceMatrix.count) {
        const length = lights.landing ? 150 : 45,
          width = lights.landing ? 46 : 22;
        const c = Math.cos(heading),
          s = Math.sin(heading);
        const from = model.type.lengthM / 2;
        transform.position.set(
          x + c * (from + length / 2),
          this.elevationM + 0.2,
          y + s * (from + length / 2),
        );
        transform.rotation.set(0, -heading, 0);
        transform.scale.set(length, 1, width);
        transform.updateMatrix();
        this.beams.setMatrixAt(beam++, transform.matrix);
      }
    }
    geometry.instanceCount = halo;
    if (halo) centres.needsUpdate = tints.needsUpdate = true;
    this.beams.count = beam;
    if (beam) this.beams.instanceMatrix.needsUpdate = true;
  }

  /** `on`: the scene's artificial light. Aircraft lights shine by day too, dimmer. */
  setLight(on: number) {
    if (this.on !== on) this.renderedAgeS = NaN;
    this.on = on;
    this.halos.material.uniforms.intensity!.value = 0.45 + 0.75 * on;
    (this.beams.material as MeshBasicMaterial).opacity = 0.45 * on;
  }

  /** TASK-341: whether the models cast sun shadows, and whether airborne aircraft show a line
   * down to their shadow. */
  setQuality(casting: boolean, dropLines: boolean) {
    if (casting !== this.casting)
      for (const model of this.models.values()) castShadows(model.mesh.root, casting);
    this.batches.setCasting(casting);
    if (dropLines !== this.dropLines) this.renderedAgeS = NaN;
    this.casting = casting;
    this.dropLines = dropLines;
  }

  setPixelScale(scale: number) {
    this.halos.material.uniforms.pixelScale!.value = scale;
    this.outline.uniforms.pixelScale!.value = scale;
  }

  /** Cabin panes are at most 54 cm across on fixed-wing aircraft. Omit the rows when
   * even the near side of the aircraft projects each pane to less than a tenth of a pixel. */
  setDetail(camera: PerspectiveCamera, scale: number) {
    const view = camera.matrixWorldInverse.elements;
    const lazy = this.lazy;
    if (lazy) {
      // The frustum in the group's own frame, where the aircraft are placed.
      this.toClip
        .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        .multiply(this.group.matrixWorld);
      this.frustum.setFromProjectionMatrix(this.toClip);
      lazy.wanted.clear();
    }
    for (const model of this.models.values()) {
      const { mesh, type, radiusM } = model;
      const { x, y, z } = mesh.root.position;
      const depth = -(view[2]! * x + view[6]! * y + view[10]! * z + view[14]!);
      if (type.class !== 'helicopter') {
        const detailed = (depth - radiusM) * scale < 5.4;
        for (const row of mesh.windowRows) row.visible = detailed;
      }
      if (!this.loader || !modelInfo(type.id)) continue;
      let px = (2 * radiusM) / (Math.max(depth, radiusM) * scale);
      if (lazy) {
        // Out of view (behind the camera too, which the size above takes for near): the
        // procedural mesh, and nothing loaded for it.
        this.sphere.center.copy(mesh.root.position);
        this.sphere.radius = radiusM + VIEW_MARGIN * Math.max(depth, 0);
        if (!this.frustum.intersectsSphere(this.sphere)) px = 0;
      }
      this.chooseLevel(model, px);
    }
    if (lazy) this.startLoads(lazy);
    // Called before every drawn frame, with the levels chosen: the batches take this frame's parts.
    this.batches.draw(this.parts(), this.group);
  }

  private *parts() {
    for (const model of this.models.values()) yield* model.parts;
  }

  /** TASK-318: the real model's level by on-screen size, loading levels as they are first
   * needed; until one has loaded the nearest loaded level, or the procedural mesh, stands in. */
  private chooseLevel(model: Model, px: number) {
    const loader = this.loader!;
    const wanted = selectLod(model.lod, px);
    let lod = 2;
    if (wanted < 2) {
      for (const level of wanted === 0 ? ([0, 1] as const) : ([1] as const)) {
        const key = `${model.type.id}:${level}`;
        if (this.requested.has(key)) continue;
        if (this.lazy) {
          const asked = this.lazy.wanted.get(key);
          if (!asked || asked.px < px)
            this.lazy.wanted.set(key, {
              typeId: model.type.id,
              lengthM: model.type.lengthM,
              level,
              px,
            });
          continue;
        }
        this.requested.add(key);
        void loader.load(model.type.id, model.type.lengthM, level)!.then(this.onLoad);
      }
      const loaded = loader.get(model.type.id);
      lod = wanted === 0 && loaded?.lods[0] ? 0 : loaded?.lods[1] ? 1 : 2;
    }
    if (lod === model.lod) return;
    if (lod < 2 && !model.levels[lod]) {
      const level = modelLodObject(
        loader.get(model.type.id)!,
        lod as 0 | 1,
        this.modelMaterial,
        this.outline,
      );
      level.body.layers.set(batchedLayer);
      level.contour.layers.set(batchedLayer);
      model.parts.push({
        mesh: level.body,
        materials: [this.livery, this.outline],
        values: { paintRows: [model.scheme, this.paint.type(model.type, true)] },
      });
      model.mesh.root.add(level.group);
      if (this.casting) castShadows(level.group, true);
      model.levels[lod] = { ...level, discs: spinnerDiscs(level.spinners) };
    }
    model.lod = lod;
    model.far.visible = lod === 2;
    if (model.gear.length) {
      const shared = lod < 2 ? modelGear(loader.get(model.type.id)!, lod as 0 | 1) : null;
      const [main, nose] = model.gear;
      main!.mesh.geometry = shared ? shared.main : main!.far;
      nose!.mesh.geometry = shared ? shared.nose : nose!.far;
    }
    model.levels.forEach((level, i) => {
      if (level) level.group.visible = i === lod;
    });
  }

  /** TASK-725: loads model files only for aircraft in or near the view, at most `concurrent`
   * at a time, the level wanted by the largest aircraft on screen first (the lighter level first
   * where both are). Until a level has loaded, the nearest loaded one or the procedural mesh
   * stands in. Without it (the city scene), each level loads as soon as an aircraft wants it. */
  loadInView(concurrent: number) {
    this.lazy = { concurrent, running: 0, wanted: new Map() };
  }

  private startLoads(lazy: NonNullable<Aircraft3D['lazy']>) {
    if (lazy.running >= lazy.concurrent || !lazy.wanted.size) return;
    const order = [...lazy.wanted].sort(([, a], [, b]) => b.px - a.px || b.level - a.level);
    for (const [key, { typeId, lengthM, level }] of order) {
      if (lazy.running >= lazy.concurrent) break;
      this.requested.add(key);
      lazy.running++;
      void this.loader!.load(typeId, lengthM, level)!
        .then(this.onLoad, (e: unknown) => console.error(e))
        .finally(() => lazy.running--);
    }
  }

  /** Where an aircraft is drawn now, or null. */
  positionOf(id: number) {
    return this.models.get(id)?.mesh.root.position ?? null;
  }

  /** TASK-710: where aircraft `id` is drawn, its heading and speed; null when it is not. */
  poseOf(id: number): FollowPose | null {
    const model = this.models.get(id);
    if (!model) return null;
    const { x, y: heightM, z: y } = model.mesh.root.position;
    const { heading, speedMps } = model.track.pose;
    return { x, y, heightM, heading, speedMps };
  }

  /** Whether anything moves or flashes, so the scene keeps drawing frames. */
  get animating() {
    return this.models.size > 0;
  }

  get count() {
    return this.models.size;
  }

  /** TASK-318: aircraft drawn at each level: real model near and middle, procedural far. */
  levels() {
    const counts = { near: 0, middle: 0, far: 0 };
    for (const { lod } of this.models.values())
      counts[lod === 0 ? 'near' : lod === 1 ? 'middle' : 'far']++;
    return counts;
  }

  /** Lit aircraft lights by kind, and spinning parts, for tests and the canvas dataset. */
  report() {
    const lights = { nav: 0, beacon: 0, strobes: 0, landing: 0, taxi: 0 };
    let spinning = 0,
      gearDown = 0,
      shadows = 0;
    for (const model of this.models.values()) {
      for (const key of Object.keys(lights) as (keyof typeof lights)[])
        if (model.lights[key]) lights[key]++;
      if (model.spin > 0.3 && model.mesh.propellers.length + model.mesh.rotors.length) spinning++;
      if (model.mesh.gear.visible) gearDown++;
      if (model.shadow.visible) shadows++;
    }
    return { lights, spinning, gearDown, shadows };
  }

  pick(
    camera: PerspectiveCamera,
    x: number,
    y: number,
    width: number,
    height: number,
  ): Pick | null {
    if (!this.models.size) return null;
    const raycaster = new Raycaster();
    raycaster.layers.enable(batchedLayer);
    raycaster.setFromCamera(new Vector2((2 * x) / width - 1, 1 - (2 * y) / height), camera);
    const roots = [...this.models.values()].map((m) => m.mesh.root);
    const hit = raycaster.intersectObjects(roots, true).find(({ object }) => {
      if (object.userData.outline) return false;
      for (let part: Object3D | null = object; part; part = part.parent)
        if (!part.visible) return false;
      return true;
    });
    for (let object: Object3D | null = hit?.object ?? null; object; object = object.parent)
      if (object.userData.aircraft !== undefined)
        return { kind: 'aircraft', id: object.userData.aircraft as number };
    // A distant aircraft is a few pixels across: the nearest within 12 px of the pointer.
    let best: Pick | null = null,
      bestPx = 12;
    const p = new Vector3();
    for (const [id, model] of this.models) {
      p.copy(model.mesh.root.position).project(camera);
      if (p.z > 1) continue;
      const px = Math.hypot(((p.x + 1) * width) / 2 - x, ((1 - p.y) * height) / 2 - y);
      if (px < bestPx) [best, bestPx] = [{ kind: 'aircraft', id }, px];
    }
    return best;
  }
}

function castShadows(root: Object3D, cast: boolean) {
  root.traverse((object) => {
    if (object instanceof Mesh) object.castShadow = cast;
  });
}
