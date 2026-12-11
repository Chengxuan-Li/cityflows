import {
  Color,
  CustomBlending,
  DoubleSide,
  Group,
  MaxEquation,
  Mesh,
  MeshBasicMaterial,
  OneFactor,
  OrthographicCamera,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  type BufferGeometry,
  type Object3D,
  type WebGLRenderer,
} from 'three';

// TASK-516: the drainage map, for where water stands and snow is cleared (wet-snow.ts). The
// carriageway's, the buildings' and the walks' cover from straight above, in red, green and blue,
// round the view, then blurred: a kerb is where the carriageway's falls to a half, an inside corner
// where it falls further, the foot of a wall where the buildings' rises to a half. Drawn on the GPU
// from the meshes the scene already has (no CPU raster of the city), only while rain or snow
// lies, and again only when the view moves far enough to need another square.

/** The map's square: `sizeM` across in `texels`, its corner on a `stepM` grid, redrawn when the
 * focus leaves its middle `keepM` square; and each cover's blur (a Gaussian's sigma, metres). */
export const drainMap = {
  sizeM: 512,
  texels: 1024,
  stepM: 64,
  keepM: 192,
  sigmaM: { road: 1.6, building: 1.5, walk: 0.5 },
};

/** The map's west and north corner (x, z) for `focus`: `current` while the focus stays in its
 * middle, else the focus's, on the grid. */
export function drainCorner(
  focus: { x: number; z: number },
  current?: { x: number; z: number },
): { x: number; z: number } {
  const half = drainMap.sizeM / 2;
  if (
    current &&
    Math.abs(focus.x - (current.x + half)) <= drainMap.keepM / 2 &&
    Math.abs(focus.z - (current.z + half)) <= drainMap.keepM / 2
  )
    return current;
  const snap = (v: number) => Math.round(v / drainMap.stepM) * drainMap.stepM - half;
  return { x: snap(focus.x), z: snap(focus.z) };
}

/** What the map is drawn from: each the scene's meshes. */
export interface DrainSources {
  road: Object3D[];
  building: Object3D[];
  walk: Object3D[];
}

const blurVertex =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// A separable Gaussian with each channel's own sigma (in texels), 25 taps.
const blurFragment = `
uniform sampler2D source;
uniform vec2 step;
uniform vec3 sigma;
varying vec2 vUv;
void main() {
  vec3 sum = vec3(0.0), weight = vec3(0.0);
  for (int i = -12; i <= 12; i++) {
    float x = float(i);
    vec3 w = exp(-0.5 * x * x / (sigma * sigma));
    sum += w * texture2D(source, vUv + step * x).rgb;
    weight += w;
  }
  gl_FragColor = vec4(sum / weight, 1.0);
}`;

export class DrainMap {
  private readonly raw = new WebGLRenderTarget(drainMap.texels, drainMap.texels);
  private readonly across = new WebGLRenderTarget(drainMap.texels, drainMap.texels);
  private readonly blurred = new WebGLRenderTarget(drainMap.texels, drainMap.texels);
  private readonly camera = new OrthographicCamera(
    -drainMap.sizeM / 2,
    drainMap.sizeM / 2,
    drainMap.sizeM / 2,
    -drainMap.sizeM / 2,
    1,
    20000,
  );
  private readonly paint = (['road', 'building', 'walk'] as const).map(
    (_, i) =>
      new MeshBasicMaterial({
        color: [0xff0000, 0x00ff00, 0x0000ff][i],
        side: DoubleSide,
        depthTest: false,
        depthWrite: false,
        blending: CustomBlending,
        blendEquation: MaxEquation,
        blendSrc: OneFactor,
        blendDst: OneFactor,
      }),
  );
  private readonly blur = new ShaderMaterial({
    uniforms: {
      source: { value: null },
      step: { value: [0, 0] },
      sigma: { value: new Vector3() },
    },
    vertexShader: blurVertex,
    fragmentShader: blurFragment,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new Mesh(new PlaneGeometry(2, 2), this.blur);
  private readonly clearColour = new Color();
  private corner: { x: number; z: number } | undefined;
  private drawnFrom = '';

  constructor() {
    this.camera.up.set(0, 0, -1);
    this.quad.frustumCulled = false;
  }

  get texture() {
    return this.blurred.texture;
  }

  /** The map's box for wet-snow.ts's `surfDrainBox`: west edge, north edge (z), 1 / size. */
  box() {
    const c = this.corner;
    return c ? ([c.x, c.z + drainMap.sizeM, 1 / drainMap.sizeM] as const) : undefined;
  }

  /** Draws the map round `focus` if it has none there yet, or `version` (what it is drawn from)
   * changed. Returns whether it drew. */
  update(
    renderer: WebGLRenderer,
    focus: { x: number; z: number },
    sources: DrainSources,
    version: string,
  ) {
    const corner = drainCorner(focus, version === this.drawnFrom ? this.corner : undefined);
    if (corner === this.corner) return false;
    this.corner = corner;
    this.drawnFrom = version;
    const half = drainMap.sizeM / 2;
    this.camera.position.set(corner.x + half, 10000, corner.z + half);
    this.camera.lookAt(corner.x + half, 0, corner.z + half);
    this.camera.updateMatrixWorld();
    const group = new Group();
    const proxies: Mesh[] = [];
    (['road', 'building', 'walk'] as const).forEach((key, i) => {
      for (const root of sources[key])
        root.traverse((o) => {
          const mesh = o as Mesh<BufferGeometry>;
          if (!mesh.isMesh || (mesh as { isInstancedMesh?: boolean }).isInstancedMesh) return;
          const proxy = new Mesh(mesh.geometry, this.paint[i]);
          proxy.matrixAutoUpdate = false;
          proxy.matrix.copy(mesh.matrixWorld);
          proxy.matrixWorld.copy(mesh.matrixWorld);
          proxy.matrixWorldAutoUpdate = false;
          proxies.push(proxy);
        });
    });
    group.add(...proxies);
    const target = renderer.getRenderTarget();
    const clear = renderer.getClearColor(this.clearColour);
    const alpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.raw);
    renderer.render(group, this.camera);
    const texel = drainMap.sizeM / drainMap.texels;
    const s = drainMap.sigmaM;
    this.blur.uniforms.sigma!.value.set(s.road / texel, s.building / texel, s.walk / texel);
    for (const [from, to, step] of [
      [this.raw, this.across, [1 / drainMap.texels, 0]],
      [this.across, this.blurred, [0, 1 / drainMap.texels]],
    ] as const) {
      this.blur.uniforms.source!.value = from.texture;
      this.blur.uniforms.step!.value = step;
      renderer.setRenderTarget(to);
      renderer.render(this.quad, this.camera);
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = autoClear;
    group.clear();
    return true;
  }

  /** Forgets the square, so the next update draws again. */
  reset() {
    this.corner = undefined;
  }

  dispose() {
    for (const t of [this.raw, this.across, this.blurred]) t.dispose();
    for (const m of this.paint) m.dispose();
    this.blur.dispose();
    this.quad.geometry.dispose();
  }
}
