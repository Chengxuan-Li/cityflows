import {
  Color,
  DepthTexture,
  HalfFloatType,
  LinearMipmapLinearFilter,
  Matrix4,
  PerspectiveCamera,
  Plane,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { WaterLevel } from './water';
import { waterUniforms } from './water-shader';

/** Objects (and the lights) the water reflects: buildings, bridges, banks, trees. */
export const reflectionLayer = 3;

/** Puts objects and everything in them in the reflection. */
export function reflect(...objects: (Object3D | undefined)[]) {
  for (const object of objects) object?.traverse((o) => o.layers.enable(reflectionLayer));
}

/** What only the drawn styles' water reflects: the street lamps' heads and halos, which their
 * water draws out into streaks after dark (style-looks.ts). */
export const styleReflectionLayer = 4;
export function reflectInStyles(...objects: (Object3D | undefined)[]) {
  for (const object of objects) object?.traverse((o) => o.layers.enable(styleReflectionLayer));
}

/**
 * TASK-512: the scene the water reflects, as a planar reflection: the reflection layer drawn from
 * the camera mirrored in the water's plane into a target at half the canvas's width and height,
 * with a mip chain for the blur. Chosen over the other two cheap methods:
 * - screen-space reflection needs the frame and its depth in a target, the multisampled target
 *   whose resolve alone cost TASK-510's focal blur 60% of the GPU frame, and it cannot show what
 *   the screen does not (a bank's far side, a bridge's underside, anything above the frame's top
 *   edge, which a pitched map view reflects most);
 * - a reflection probe (a cube map at one point) puts every reflection at infinity, so a bridge's
 *   reflection would slide away from the bridge across a river.
 * The plane reflection is exact for the water at its level; it is drawn again only when the view,
 * the light or the reflected objects change (the waves only move where the water samples it), so a
 * still camera pays for the water's shader alone.
 * One plane per view: the level of the water body nearest the orbit target (levels differ by at
 * most 1.7 m, TASK-488's 0.3 to 2 m, so other water's reflections are off by at most twice that).
 * An oblique near plane (Lengyel, "Oblique view frustum depth projection and clipping", 2005)
 * clips what lies below the water without a clipping variant of every program.
 */
export class WaterReflection {
  private target: WebGLRenderTarget | undefined;
  private readonly camera = new PerspectiveCamera();
  private readonly size = new Vector2();
  private readonly mirror = new Matrix4();
  private readonly flip = new Matrix4().makeScale(-1, 1, 1);
  private readonly plane = new Plane();
  private readonly clip = new Vector4();
  private readonly q = new Vector4();
  private readonly clearColour = new Color();
  private readonly corner = new Vector4();
  private readonly viewProjection = new Matrix4();
  private readonly crop = new Matrix4();
  private key = '';
  /** Draws in the last frame, for the test report. */
  draws = 0;
  private deferred = false;
  /** Whether the last frame drew, that is the view was moving. */
  private moving = false;

  constructor() {
    this.camera.layers.set(reflectionLayer);
    this.camera.matrixAutoUpdate = false;
  }

  /** Draws the reflection for the plane y = `level`, unless `view` and `level` are as last time
   * ('cached') or the view moved last frame too ('deferred': draw another frame). A single jump
   * after the view stood draws at once. `view` names
   * whatever else changes the reflected picture. `draw` draws the scene from the mirrored camera
   * into the target (a drawn style draws its own variants). */
  update(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    level: number,
    view: string,
    areas: readonly WaterLevel[] = [],
    draw: (mirrored: PerspectiveCamera) => void = (mirrored) => renderer.render(scene, mirrored),
  ) {
    renderer.getDrawingBufferSize(this.size);
    const width = Math.max(1, Math.round(this.size.x / 2)),
      height = Math.max(1, Math.round(this.size.y / 2));
    const target = (this.target ??= new WebGLRenderTarget(width, height, {
      type: HalfFloatType,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      depthTexture: new DepthTexture(width, height),
    }));
    if (target.width !== width || target.height !== height) target.setSize(width, height);
    const key = `${camera.matrixWorld.elements.join()},${camera.projectionMatrix.elements.join()},${level},${width},${height},${view}`;
    const u = waterUniforms;
    u.reflectScene.value = 1;
    u.reflectMap.value = target.texture;
    u.reflectDepth.value = target.depthTexture;
    if (key === this.key) {
      this.moving = false;
      return 'cached';
    }
    // While the view moves, every other frame (third attempt): the water samples the last picture
    // with its own texture matrix, a frame behind the camera; the frame after the view stops draws.
    if (this.moving && !this.deferred) {
      this.deferred = true;
      return 'deferred';
    }
    this.deferred = false;
    this.moving = true;
    this.key = key;
    this.draws++;
    // The mirror image of the camera, with its own x flipped so that it is a proper camera (no
    // reversed winding); the texture matrix maps the water to the picture either way.
    const v = this.camera;
    this.mirror.set(1, 0, 0, 0, 0, -1, 0, 2 * level, 0, 0, 1, 0, 0, 0, 0, 1);
    v.matrix.multiplyMatrices(this.mirror, camera.matrixWorld).multiply(this.flip);
    v.matrix.decompose(v.position, v.quaternion, v.scale);
    v.updateMatrixWorld(true);
    // Only the part of the picture over the water on screen (second attempt): the frustum cropped
    // to it culls what cannot reflect there, at the target's size.
    const [x0, y0, x1, y1] = this.region(camera, areas);
    this.crop.set(
      2 / (x1 - x0), 0, 0, -(x1 + x0) / (x1 - x0),
      0, 2 / (y1 - y0), 0, -(y1 + y0) / (y1 - y0),
      0, 0, 1, 0,
      0, 0, 0, 1,
    ); // prettier-ignore
    v.projectionMatrix.multiplyMatrices(this.crop, camera.projectionMatrix);
    // The near plane on the water (2 cm above, against acne at the waterline).
    this.plane.setFromNormalAndCoplanarPoint(new Vector3(0, 1, 0), new Vector3(0, level + 0.02, 0));
    this.plane.applyMatrix4(v.matrixWorldInverse);
    const c = this.clip.set(
      this.plane.normal.x,
      this.plane.normal.y,
      this.plane.normal.z,
      this.plane.constant,
    );
    const p = v.projectionMatrix.elements;
    this.q.set(
      (Math.sign(c.x) + p[8]!) / p[0]!,
      (Math.sign(c.y) + p[9]!) / p[5]!,
      -1,
      (1 + p[10]!) / p[14]!,
    );
    c.multiplyScalar(2 / c.dot(this.q));
    p[2] = c.x;
    p[6] = c.y;
    p[10] = c.z + 1;
    p[14] = c.w;
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();
    u.reflectTextureMatrix.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(v.projectionMatrix)
      .multiply(v.matrixWorldInverse);
    u.reflectView.value.copy(v.matrixWorldInverse);
    u.reflectProjectionInverse.value.copy(v.projectionMatrixInverse);
    // The picture's height had it covered the whole view, for the blur's pixels.
    u.reflectHeight.value = (height * 2) / (y1 - y0);
    u.reflectLods.value = Math.floor(Math.log2(Math.max(width, height)));
    u.tanHalfFov.value = Math.tan((camera.fov * Math.PI) / 360);
    // Transparent black, so the colours carry their coverage through the mip chain; the shadow map
    // as the main draw left it.
    const { shadowMap } = renderer;
    const autoUpdate = shadowMap.autoUpdate,
      needsUpdate = shadowMap.needsUpdate,
      autoClear = renderer.autoClear;
    const previous = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColour);
    const alpha = renderer.getClearAlpha();
    shadowMap.autoUpdate = shadowMap.needsUpdate = false;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    try {
      draw(v);
    } finally {
      renderer.setRenderTarget(previous);
      renderer.setClearColor(this.clearColour, alpha);
      renderer.autoClear = autoClear;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
    }
    return 'drawn';
  }

  /** The water's areas on screen in the mirrored camera's coordinates (x reversed), with a margin
   * for the waves and the blur: the whole picture where a corner lies behind the camera. */
  private region(camera: PerspectiveCamera, areas: readonly WaterLevel[]) {
    const whole = [-1, -1, 1, 1] as const;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const a of areas) {
      let ax0 = Infinity,
        ay0 = Infinity,
        ax1 = -Infinity,
        ay1 = -Infinity;
      for (const [x, z] of [
        [a.minX, a.minY],
        [a.maxX, a.minY],
        [a.minX, a.maxY],
        [a.maxX, a.maxY],
      ] as const) {
        const c = this.corner.set(x, a.y, z, 1).applyMatrix4(this.viewProjection);
        if (c.w <= 1e-6) return whole;
        ax0 = Math.min(ax0, c.x / c.w);
        ax1 = Math.max(ax1, c.x / c.w);
        ay0 = Math.min(ay0, c.y / c.w);
        ay1 = Math.max(ay1, c.y / c.w);
      }
      if (ax1 < -1 || ax0 > 1 || ay1 < -1 || ay0 > 1) continue;
      x0 = Math.min(x0, ax0);
      y0 = Math.min(y0, ay0);
      x1 = Math.max(x1, ax1);
      y1 = Math.max(y1, ay1);
    }
    if (!(x1 > x0 && y1 > y0)) return whole;
    const margin = 0.15;
    return [
      Math.max(-1, -x1 - margin),
      Math.max(-1, y0 - margin),
      Math.min(1, -x0 + margin),
      Math.min(1, y1 + margin),
    ] as const;
  }

  /** The water reflects the sky alone. */
  off() {
    waterUniforms.reflectScene.value = 0;
    this.key = '';
    this.deferred = this.moving = false;
  }

  dispose() {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.target = undefined;
    this.off();
  }
}
