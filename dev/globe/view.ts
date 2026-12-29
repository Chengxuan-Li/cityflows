// Prototype (not for main): the 3D view. A three.js scene drawn by the app's Model city pass
// (src/render3d/style-pass.ts) or plain, map controls that keep their target on the ground, and a
// before-and-after split.
import {
  BackSide,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { firstVisual, sceneLight } from '../../src/render/lighting';
import { fairWeather, setSky, toneMappings } from '../../src/render3d/effects';
import { paintUniforms } from '../../src/render3d/markings';
import { StylePass } from '../../src/render3d/style-pass';
import { numberOf } from './address';
import { FOV_DEG, GLOBE_ABOVE_M, type GeoPose, type Side } from './handover';
import { geoOf, sceneOf, shiftCamera, shiftPattern, sightOf, type Shift } from './scene-frame';
import { LookPrograms } from './programs';
import { TileLayers } from './tile-layer';
import type { Tiles } from './tiles';
import { Warm, nearSamples, stageOf, tileSamples, type Sample } from './warm';

export type Look = 'model' | 'plain';
/** The app's first-visit settings: the Model city in its own light. */
const visual = firstVisual;
const PLAIN_SKY = 0xcfe1ee;
/** The plain look's haze in a street view: where it begins and where it hides all, metres. */
const PLAIN_HAZE = [3500, 16000] as const;

/** The far ground under the horizon: where it stands, of the way to the far plane, and how far it
 * goes below the ground at the target, metres. A hole in the tiles nearer than about half that way
 * still shows. */
const FAR_GROUND = 0.96;
const FAR_GROUND_BELOW_M = 300;
/** At this many times the visibility nothing shows through the haze. */
const CLEAR = 3;

export class View implements Side {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(FOV_DEG, 1, 4, 90000);
  readonly renderer: WebGLRenderer;
  readonly controls: MapControls;
  /** 0 to 1: the share of the width that shows the state before the last rule change. */
  split = 0;
  private dirty = true;
  private grounded = false;
  frames = 0;
  /** Called when the scene's anchor moved, for what else stands in the scene. */
  onShift: (by: Shift) => void = () => {};
  /** Called at the start of every frame, also while the canvas is hidden, with the page's clock. */
  onFrame: (now: number) => void = () => {};
  style: Look = 'model';
  private readonly sun = new DirectionalLight();
  private readonly sky = new HemisphereLight();
  private readonly haze = new Fog(PLAIN_SKY, ...PLAIN_HAZE);
  /** The tiles end at the far plane, short of the horizon: a ring of haze up to the camera's height
   * closes the strip between them. */
  readonly farGround = new Mesh(
    new CylinderGeometry(1, 1, 1, 96, 1, true),
    new MeshBasicMaterial({ color: PLAIN_SKY, side: BackSide }),
  );
  private readonly light = sceneLight(visual, 12 * 3600);
  readonly styles: StylePass;
  /** The shader programs of what is drawn, by look: what joins the scene waits for them. */
  readonly programs: LookPrograms<Look>;
  private samples?: Sample[];
  /** The look that is to be drawn once its programs are ready. */
  private lookAhead?: Look;
  /** The origin of the ground's patterns, so that they stay on the ground when the anchor moves. */
  private pattern = { x: 0, z: 0 };

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly tiles: Tiles,
  ) {
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    // `scale` in the address draws more pixels than the screen has (the app's render scale): the
    // style pass multisamples below a ratio of 2 and draws plain from 2 up.
    const scale = numberOf(new URLSearchParams(location.search), 'scale', 1, [0.25, 4]);
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio) * scale);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.scene.background = new Color(PLAIN_SKY);
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.00008;
    this.scene.add(this.sun, this.sun.target, this.sky);
    this.farGround.frustumCulled = false;
    this.scene.add(tiles.root, tiles.beforeRoot, this.farGround);
    // The pass as the app sets it for a first visit (scene.ts `setVisual`).
    this.styles = new StylePass(this.renderer, this.camera);
    this.styles.occlusion = visual.ambientOcclusion;
    this.styles.occlusionStrength = visual.occlusionStrength;
    this.styles.setBuildingColour(visual.buildingSaturation, visual.buildingHue);
    this.styles.bloom = visual.bloom;
    this.styles.sky = visual.sky;
    this.styles.haze = visual.haze;
    this.styles.shadowRadius = visual.shadowSoft ? 3 * visual.shadowSoftness : 1;
    this.styles.fog = {
      visibilityM: fairWeather.visibilityM * visual.fogDistance,
      heightM: visual.fogHeight,
      cover: 0,
      wet: false,
    };
    setSky(this.light, fairWeather);
    // Until its own few programs are ready the style pass draws nothing.
    const started = this.styles.select('model', this.scene, { roots: tiles.parts });
    const draw = () => (this.dirty = true);
    void started.then(draw, draw);
    this.programs = new LookPrograms(
      () => this.style,
      (look) => this.warmOf(look),
      started,
    );
    this.setLook(this.style);
    this.controls = new MapControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 30;
    // Beyond the hand-over to the globe (handover.ts), so that the camera can cross it.
    this.controls.maxDistance = 2 * GLOBE_ABOVE_M;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener('change', () => (this.dirty = true));
    tiles.onChange = () => this.changed();
    tiles.onDensity = () => {
      this.styles.setDensity(tiles.density?.texture ?? null, tiles.density?.rect ?? [0, 0, 0, 0]);
      this.dirty = true;
    };
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop((now) => this.frame(now));
  }

  /** The programs of a look, compiled as it draws whichever look shows. */
  private warmOf(look: Look) {
    const { renderer, scene, tiles, styles } = this;
    return new Warm(
      stageOf({
        renderer,
        scene,
        styles: {
          prepare: (...object) => {
            if (look === this.style) return styles.prepare(...object);
            // three.js reads the lights, the haze and the tone curve as it is asked, not later.
            this.lightAs(look);
            try {
              return styles.prepare(...object);
            } finally {
              this.lightAs(this.style);
            }
          },
        },
        parts: tiles.parts,
        styled: () => look === 'model',
        density: () => tiles.density,
      }),
      () => this.redraw(),
    );
  }

  /** Compiles the programs of the tiles and of the near detail in the background, before the first of
   * them comes: called once the look at the start is set. */
  warmUp() {
    this.samples ??= [
      ...tileSamples((parts) => new TileLayers(parts)),
      ...nearSamples(),
      { object: this.farGround },
    ];
    return this.programs.ahead(this.samples);
  }

  /** The look that was chosen: the one that is drawn, or that is to be. */
  get chosenLook(): Look {
    return this.lookAhead ?? this.style;
  }

  /** Changes the look once its programs are ready; what is drawn stays as it is until then. */
  async changeLook(look: Look) {
    this.lookAhead = look;
    const { tiles, scene } = this;
    const objects = () => {
      // What waits to join is in `parts` alone.
      const all = new Set(tiles.parts.keys());
      scene.traverse((object) => void all.add(object));
      return all;
    };
    if (!(await this.programs.change(look, this.samples ?? [], objects))) return;
    this.lookAhead = undefined;
    if (look !== this.style) this.setLook(look);
  }

  /** The Model city as the app draws it, or the flat light the prototype began with: at once. */
  setLook(look: Look) {
    this.style = look;
    this.lightAs(look);
    this.dirty = true;
  }

  /** The lights, the haze and the tone curve of a look. */
  private lightAs(look: Look) {
    const model = look === 'model';
    const { sun, sky, light } = this;
    sun.color.setHex(model ? light.sunColor : 0xffffff);
    sun.intensity = model ? light.sunIntensity : 0.95;
    sun.castShadow = model;
    sky.color.setHex(model ? light.sky : 0xffffff);
    sky.groundColor.setHex(model ? light.ground : 0xd9dad6);
    sky.intensity = model ? light.skyIntensity : 2;
    // The pass draws its own sky and haze.
    this.scene.fog = model ? null : this.haze;
    this.renderer.toneMapping = model ? toneMappings[visual.toneMapping] : NoToneMapping;
  }

  /** The sun along the look's light, its shadow map round the camera's target (scene.ts). */
  private aimSun() {
    const { sun, camera } = this;
    const target = this.controls.target;
    const [dx, dy, dz] = this.style === 'model' ? this.light.sun : ([-0.55, 0.75, 0.45] as const);
    const extent = Math.max(40, camera.position.distanceTo(target) * 2);
    const reach = extent * Math.hypot(1, 1.5, 1);
    sun.shadow.normalBias = Math.max(0.05, (2 * extent) / sun.shadow.mapSize.x);
    sun.target.position.copy(target);
    sun.position.set(target.x + dx * reach, target.y + dy * reach, target.z + dz * reach);
    const shadow = sun.shadow.camera;
    shadow.left = shadow.bottom = -extent;
    shadow.right = shadow.top = extent;
    shadow.far = extent * 5;
    shadow.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
  }

  /** The near and far planes and the air, for the camera's distance to its target. */
  private aimSight() {
    const { camera, haze, styles } = this;
    const { near, far, air } = sightOf(camera.position.distanceTo(this.controls.target));
    if (camera.near !== near || camera.far !== far) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
    const { x, y, z } = camera.position;
    const bottom = this.controls.target.y - FAR_GROUND_BELOW_M;
    this.farGround.position.set(x, (y + bottom) / 2, z);
    this.farGround.scale.set(far * FAR_GROUND, Math.max(1, y - bottom), far * FAR_GROUND);
    haze.near = PLAIN_HAZE[0] * air;
    haze.far = PLAIN_HAZE[1] * air;
    styles.fog = {
      ...styles.fog,
      visibilityM: fairWeather.visibilityM * visual.fogDistance * air,
      heightM: visual.fogHeight * air,
    };
  }

  private draw() {
    const { renderer, scene, camera } = this;
    if (this.style === 'model' && this.styles.style === 'model')
      this.styles.draw(scene, this.light, this.sun, { roots: this.tiles.parts });
    else renderer.render(scene, camera);
  }

  /** Looks at the scene's origin from the south, as a place is entered. */
  reset(distance = 900, pitchDeg = 38, bearingDeg = 20) {
    const pitch = (pitchDeg * Math.PI) / 180,
      bearing = (bearingDeg * Math.PI) / 180;
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(
      Math.sin(bearing) * Math.cos(pitch) * distance,
      Math.sin(pitch) * distance,
      Math.cos(bearing) * Math.cos(pitch) * distance,
    );
    this.grounded = false;
    this.setPattern({ x: 0, z: 0 });
    this.controls.update();
    this.dirty = true;
  }

  /** Sets the camera by its target (scene x and z), distance, pitch and bearing. */
  look(x: number, z: number, distance: number, pitchDeg: number, bearingDeg: number) {
    // Just short of straight down, where the camera's offset would hold no bearing.
    const pitch = (Math.min(89.99, pitchDeg) * Math.PI) / 180,
      bearing = (bearingDeg * Math.PI) / 180;
    const y = this.tiles.groundAt(x, z) ?? this.controls.target.y;
    this.controls.target.set(x, y, z);
    this.camera.position.set(
      x + Math.sin(bearing) * Math.cos(pitch) * distance,
      y + Math.sin(pitch) * distance,
      z + Math.cos(bearing) * Math.cos(pitch) * distance,
    );
    this.controls.update();
    this.see();
    this.dirty = true;
  }

  /** Follows the scene's anchor after it moved (scene-frame.ts `SceneFrame.follow`): the camera and
   * its target go with the ground, so nothing moves on screen. */
  shift(by: Shift) {
    const { camera, controls } = this;
    const moved = shiftCamera(by, controls.target, camera.position);
    controls.target.copy(moved.target);
    camera.position.copy(moved.camera);
    this.setPattern(shiftPattern(by, this.pattern));
    this.dirty = true;
  }

  private setPattern(origin: { x: number; z: number }) {
    this.pattern = origin;
    this.styles.setPatternOrigin(origin.x, origin.z);
  }

  get element() {
    return this.canvas;
  }

  /** Every tile that is wanted shows something. */
  get ready() {
    return this.tiles.pending().first === 0;
  }

  /** The camera over the Earth, its distance in true metres at its target. */
  at(): GeoPose {
    const { x, z, distance, pitch, bearing } = this.pose();
    return { ...geoOf(this.tiles, x, z, distance), pitch, bearing };
  }

  /** Sets the camera over the Earth. A place out of sight of the tiles that are held is entered. */
  goTo(pose: GeoPose) {
    const { tiles } = this;
    let at = sceneOf(tiles, pose);
    if (!tiles.entered || Math.hypot(at.x, at.z) > 2 * GLOBE_ABOVE_M) {
      tiles.enter(pose.lon, pose.lat);
      this.grounded = false;
      this.setPattern({ x: 0, z: 0 });
      at = sceneOf(tiles, pose);
    }
    this.look(at.x, at.z, at.distance, pose.pitch, pose.bearing);
  }

  /** The canvas's height when it last showed: it has none while the globe is in its place. */
  private heightPx = 900;

  /** Tells the tiles what the camera sees. */
  private see() {
    const { camera, controls, tiles, canvas } = this;
    this.heightPx = canvas.clientHeight || this.heightPx;
    const { x, y, z } = camera.position,
      { target } = controls;
    const [ux, uy] = tiles.toUnit(target.x, target.z);
    const [cx, cy] = tiles.toUnit(x, z);
    const { far, air } = sightOf(camera.position.distanceTo(target));
    tiles.see({
      camera: { ux: cx, uy: cy, heightM: y - target.y },
      target: { ux, uy, heightM: 0 },
      fovDeg: camera.fov,
      aspect: camera.aspect,
      // Not the pixels drawn: more of those (`scale`) must not ask for more tiles.
      heightPx: this.heightPx,
      farM: far,
      clearM: CLEAR * fairWeather.visibilityM * visual.fogDistance * air,
    });
  }

  private resize() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private changed() {
    // The first ground under the target lifts the camera to it, and so does each finer one.
    const target = this.controls.target;
    const ground = this.tiles.groundAt(target.x, target.z);
    if (ground !== undefined && (!this.grounded || Math.abs(ground - target.y) > 0.01)) {
      this.grounded = true;
      const lift = ground - target.y;
      target.y += lift;
      this.camera.position.y += lift;
      this.controls.update();
    }
    this.dirty = true;
  }

  private frame(now: number) {
    this.controls.update();
    const { target } = this.controls;
    const shift = this.tiles.follow(target.x, target.z);
    if (shift) {
      this.shift(shift);
      this.onShift(shift);
    }
    this.onFrame(now);
    this.see();
    if (this.grounded) {
      const ground = this.tiles.groundAt(target.x, target.z);
      if (ground !== undefined && Math.abs(ground - target.y) > 0.5) {
        const lift = ground - target.y;
        target.y += lift;
        this.camera.position.y += lift;
        this.dirty = true;
      }
    }
    this.tiles.tick(now);
    // Nothing is drawn while the globe is in its place.
    if (!this.dirty || !this.canvas.clientHeight) return;
    this.dirty = false;
    this.frames++;
    const { renderer, tiles } = this;
    // Road paint thins with the pixels it covers (markings.ts).
    renderer.getDrawingBufferSize(paintUniforms.paintViewport.value);
    this.aimSight();
    this.aimSun();
    const size = renderer.getSize(new Vector2());
    const cut = tiles.hasBefore ? Math.round(size.x * this.split) : 0;
    renderer.setScissorTest(true);
    if (cut > 0) {
      // Left of the cut: the tiles as they were. A tile the change left alone has no "before"
      // and shows on both sides.
      tiles.beforeRoot.visible = true;
      const hidden = tiles.replacing();
      for (const group of hidden) group.visible = false;
      renderer.setScissor(0, 0, cut, size.y);
      this.draw();
      for (const group of hidden) group.visible = true;
    }
    tiles.beforeRoot.visible = false;
    renderer.setScissor(cut, 0, size.x - cut, size.y);
    this.draw();
    renderer.setScissorTest(false);
  }

  redraw() {
    this.dirty = true;
  }

  /** The ray under a point of the canvas. */
  ray(clientX: number, clientY: number) {
    const box = this.canvas.getBoundingClientRect();
    const point = new Vector2(
      ((clientX - box.left) / box.width) * 2 - 1,
      -((clientY - box.top) / box.height) * 2 + 1,
    );
    const caster = new Raycaster();
    caster.setFromCamera(point, this.camera);
    return { origin: caster.ray.origin.clone(), direction: caster.ray.direction.clone() };
  }

  /** The camera as numbers, for a link or a picture. */
  pose() {
    const offset = new Vector3().subVectors(this.camera.position, this.controls.target);
    const distance = offset.length();
    return {
      x: this.controls.target.x,
      z: this.controls.target.z,
      distance,
      pitch: (Math.asin(offset.y / distance) * 180) / Math.PI,
      bearing: (Math.atan2(offset.x, offset.z) * 180) / Math.PI,
    };
  }
}
