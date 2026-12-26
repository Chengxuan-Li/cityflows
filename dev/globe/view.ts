// Prototype (not for main): the 3D view. A plain three.js scene with the app's sun and sky, map
// controls that keep their target on the ground, and a before-and-after split.
import {
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import type { Tiles } from './tiles';

export class View {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(42, 1, 4, 90000);
  readonly renderer: WebGLRenderer;
  readonly controls: MapControls;
  /** 0 to 1: the share of the width that shows the state before the last rule change. */
  split = 0;
  private dirty = true;
  private grounded = false;
  private lastTile = '';
  frames = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly tiles: Tiles,
  ) {
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    const sky = new Color(0xcfe1ee);
    this.scene.background = sky;
    this.scene.fog = new Fog(sky, 3500, 16000);
    const sun = new DirectionalLight(0xffffff, 0.95);
    sun.position.set(-0.55, 0.75, 0.45);
    this.scene.add(sun, new HemisphereLight(0xffffff, 0xd9dad6, 2));
    this.scene.add(tiles.root, tiles.beforeRoot);
    this.controls = new MapControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 30;
    this.controls.maxDistance = 9000;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener('change', () => (this.dirty = true));
    tiles.onChange = () => this.changed();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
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
    this.lastTile = '';
    this.controls.update();
    this.dirty = true;
  }

  /** Sets the camera by its target (scene x and z), distance, pitch and bearing. */
  look(x: number, z: number, distance: number, pitchDeg: number, bearingDeg: number) {
    const pitch = (pitchDeg * Math.PI) / 180,
      bearing = (bearingDeg * Math.PI) / 180;
    const y = this.tiles.groundAt(x, z) ?? this.controls.target.y;
    this.controls.target.set(x, y, z);
    this.camera.position.set(
      x + Math.sin(bearing) * Math.cos(pitch) * distance,
      y + Math.sin(pitch) * distance,
      z + Math.cos(bearing) * Math.cos(pitch) * distance,
    );
    this.controls.update();
    this.tiles.moveTo(x, z);
    this.dirty = true;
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
    // The first ground under the target lifts the camera to it.
    const target = this.controls.target;
    const ground = this.tiles.groundAt(target.x, target.z);
    if (ground !== undefined && !this.grounded) {
      this.grounded = true;
      const lift = ground - target.y;
      target.y += lift;
      this.camera.position.y += lift;
      this.controls.update();
    }
    this.dirty = true;
  }

  private frame() {
    this.controls.update();
    const target = this.controls.target;
    const key = `${Math.floor(target.x / 200)}/${Math.floor(target.z / 200)}`;
    if (key !== this.lastTile) {
      this.lastTile = key;
      this.tiles.moveTo(target.x, target.z);
    }
    if (this.grounded) {
      const ground = this.tiles.groundAt(target.x, target.z);
      if (ground !== undefined && Math.abs(ground - target.y) > 0.5) {
        const lift = ground - target.y;
        target.y += lift;
        this.camera.position.y += lift;
        this.dirty = true;
      }
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.frames++;
    const { renderer, scene, camera, tiles } = this;
    const size = renderer.getSize(new Vector2());
    const cut = tiles.hasBefore ? Math.round(size.x * this.split) : 0;
    renderer.setScissorTest(true);
    if (cut > 0) {
      // Left of the cut: the tiles as they were. A tile the change left alone has no "before"
      // and shows on both sides.
      tiles.beforeRoot.visible = true;
      const hidden = tiles.root.children.filter((group) => group.userData.replaces);
      for (const group of hidden) group.visible = false;
      renderer.setScissor(0, 0, cut, size.y);
      renderer.render(scene, camera);
      for (const group of hidden) group.visible = true;
    }
    tiles.beforeRoot.visible = false;
    renderer.setScissor(cut, 0, size.x - cut, size.y);
    renderer.render(scene, camera);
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
