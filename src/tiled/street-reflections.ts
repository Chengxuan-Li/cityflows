import {
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector4,
  WebGLRenderTarget,
  type DepthTexture,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';

/**
 * TASK-716 (docs/decisions/2026-12-29-snow-puddles.md): puddles and wet paving that mirror the
 * street, not only the sky. The drawn style's last frame (its colour and depth, style-pass.ts
 * `lastFrame`) is copied at half resolution, the colour mipmapped and the distance along the view
 * in alpha (`capture`, before the next frame draws over it), with the camera it was drawn from. A
 * wet pixel (weather.ts `surfaceCoverCode`) marches its mirror ray through the world, projects
 * each step into that frame and takes its colour where the ray passes just behind what the frame
 * drew there (`cfxStreet`): buildings, lit windows, the lamps' heads and halos, vehicles and their
 * lights. A puddle reads it sharp; wet asphalt reads it blurred, and drawn out along the ray's
 * course on the screen, the streak a glossy wet road draws of a light toward the viewer. Where the
 * ray leaves the frame or meets nothing, TASK-595's mirror stays (the sky, the clouds' layer, the
 * facades' fake). A frame late, through the camera that drew it, so a turning camera's reflections
 * stay put; a moving car's lag a frame.
 *
 * Only while something is wet and the Look's "Reflected scene" and "Wet and snowy surfaces" are
 * on, and only in a drawn style (Standard draws to the canvas: its wet paving keeps TASK-595's).
 */

/** The march's steps (from `STEP0_M`, each `STEP_GROWTH` times the last plus `STEP0_M`: about 700 m
 * in 22, `REACH_M` sure) and the binary search at a crossing. */
const STEPS = 22;
const REACH_M = 500;
const STEP0_M = 0.25;
const STEP_GROWTH = 1.35;
const REFINE = 6;
/** How high over the wet surface the ray must be before it can meet anything, m: nearer, the
 * surface itself (and what lies flat on it) would mirror itself. */
const LIFT_M = 0.15;
/** The copy's mip levels read at most (a glossy streak's blur). */
const MAX_LOD = 5;
/** The distance stored where the frame drew sky, m. */
const SKY_M = 60000;

/** The uniforms the wet surfaces read: the copy (rgb its colour, a its distance along the view,
 * m), the clip transform of the camera that drew it, and x whether there is one, y its deepest mip
 * read, z the metres a texel spans at a metre's distance, w its height in texels. */
export const streetUniforms = {
  cfxHist: { value: null as Texture | null },
  cfxHistViewProj: { value: new Matrix4() },
  cfxHistOn: { value: new Vector4(0, MAX_LOD, 1, 1) },
};

/** The march (see above): from p (world) along the unit r, with `rough` the surface's roughness
 * (an angle, rad: 0 a still puddle). Returns the colour mirrored and how sure the hit is (0: none,
 * keep the sky's mirror). */
export const streetGlsl = `
uniform sampler2D cfxHist;
uniform mat4 cfxHistViewProj;
uniform vec4 cfxHistOn;
vec2 cfxHistUv(vec4 c) { return c.xy / c.w * 0.5 + 0.5; }
float cfxHistDepth(vec2 uv) {
  vec2 size = vec2(textureSize(cfxHist, 0));
  return texelFetch(cfxHist, ivec2(clamp(uv * size, vec2(0.0), size - 1.0)), 0).a;
}
vec4 cfxStreet(vec3 p, vec3 r, float rough) {
  if (cfxHistOn.x <= 0.0 || r.y <= 0.0) return vec4(0.0);
  vec4 c0 = cfxHistViewProj * vec4(p, 1.0);
  if (c0.w <= 0.05) return vec4(0.0);
  vec2 uv0 = cfxHistUv(c0);
  // From where the ray is a little over the surface it left (at a grazing angle the copy's depth,
  // at half resolution and a frame old, cannot tell the two apart nearer).
  float last = 0.0, t = clamp(${LIFT_M.toFixed(2)} / r.y, ${STEP0_M.toFixed(2)}, 4.0);
  for (int i = 0; i < ${STEPS}; i++) {
    vec4 c = cfxHistViewProj * vec4(p + r * t, 1.0);
    if (c.w <= 0.05) break;
    vec2 uv = cfxHistUv(c);
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) break;
    float behind = c.w - cfxHistDepth(uv);
    // Just behind what the frame drew: the ray went into it within this step.
    if (behind > 0.0 && behind < (t - last) + 0.3 + 0.02 * t) {
      float lo = last, hi = t;
      vec4 m = c;
      for (int k = 0; k < ${REFINE}; k++) {
        float mid = 0.5 * (lo + hi);
        vec4 q = cfxHistViewProj * vec4(p + r * mid, 1.0);
        if (q.w > cfxHistDepth(cfxHistUv(q))) { hi = mid; m = q; } else lo = mid;
      }
      uv = cfxHistUv(m);
      float scene = cfxHistDepth(uv);
      // A thin thing the ray only passed behind: no hit, march on.
      if (abs(m.w - scene) < 0.25 + 0.03 * m.w && scene < ${(SKY_M / 2).toFixed(1)} && hi * r.y > ${LIFT_M.toFixed(2)}) {
        // Sure where the frame has room round it and not at the march's end.
        vec2 edge = min(uv, 1.0 - uv);
        float sure = smoothstep(0.0, 0.05, min(edge.x, edge.y)) * (1.0 - smoothstep(0.6, 1.0, hi / ${REACH_M.toFixed(1)}));
        // The blur: the roughness's spread at the hit, in texels of the copy, and the streak along
        // the ray's course on the screen, some five times as long.
        float spread = rough * hi / max(m.w * cfxHistOn.z, 1e-4);
        float lod = clamp(log2(max(spread, 1.0)), 0.0, cfxHistOn.y);
        if (rough <= 0.0) return vec4(textureLod(cfxHist, uv, 0.0).rgb, sure);
        vec2 along = normalize(uv - uv0 + 1e-6) * spread * 2.5 / cfxHistOn.w;
        vec3 sum = vec3(0.0);
        for (int k = 0; k < 4; k++) sum += textureLod(cfxHist, uv + along * (float(k) - 1.0), lod).rgb;
        return vec4(sum * 0.25, sure);
      }
    }
    last = t;
    t = t * ${STEP_GROWTH.toFixed(2)} + ${STEP0_M.toFixed(2)};
  }
  return vec4(0.0);
}
`;

const copyVertex =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const copyFragment = `
uniform sampler2D tColour, tDepth;
uniform mat4 projectionInverse;
varying vec2 vUv;
void main() {
  float d = texture2D(tDepth, vUv).x;
  float dist = ${SKY_M.toFixed(1)};
  if (d < 0.9999999) {
    vec4 v = projectionInverse * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    dist = -v.z / v.w;
  }
  gl_FragColor = vec4(min(texture2D(tColour, vUv).rgb, vec3(64.0)), dist);
}`;

/** The copy of the last frame and the camera it was drawn from (see above). */
export function createStreetReflections() {
  const target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGBAFormat,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
  });
  const material = new ShaderMaterial({
    uniforms: {
      tColour: { value: null as Texture | null },
      tDepth: { value: null as DepthTexture | null },
      projectionInverse: { value: new Matrix4() },
    },
    vertexShader: copyVertex,
    fragmentShader: copyFragment,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new Mesh(new PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new Scene().add(quad);
  const screen = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** The camera the last frame was drawn from: its clip transform, its projection's inverse, the
   * metres a frame pixel spans at a metre, and the frame's size; null before one. */
  let drawn: {
    viewProj: Matrix4;
    projectionInverse: Matrix4;
    pixelM: number;
    width: number;
    height: number;
  } | null = null;
  const stats = { captures: 0, on: false };
  const bufferSize = new Vector2();

  return {
    /** Before a drawn-style frame: copies the last one (`last`, style-pass.ts `lastFrame`) when
     * `wanted`, then notes `camera` as the one this frame draws from. Not wanted, or no last frame
     * of this size: none this frame. */
    capture(
      renderer: WebGLRenderer,
      last: { colour: Texture; depth: DepthTexture; width: number; height: number } | null,
      camera: PerspectiveCamera,
      wanted: boolean,
    ) {
      const u = streetUniforms;
      const usable =
        wanted && !!last && !!drawn && last.width === drawn.width && last.height === drawn.height;
      if (usable) {
        const w = Math.max(1, Math.round(last!.width / 2)),
          h = Math.max(1, Math.round(last!.height / 2));
        if (target.width !== w || target.height !== h) target.setSize(w, h);
        material.uniforms.tColour!.value = last!.colour;
        material.uniforms.tDepth!.value = last!.depth;
        (material.uniforms.projectionInverse!.value as Matrix4).copy(drawn!.projectionInverse);
        const previous = renderer.getRenderTarget();
        const autoClear = renderer.autoClear;
        renderer.autoClear = true;
        renderer.setRenderTarget(target);
        try {
          renderer.render(scene, screen);
        } finally {
          renderer.setRenderTarget(previous);
          renderer.autoClear = autoClear;
        }
        u.cfxHist.value = target.texture;
        u.cfxHistViewProj.value.copy(drawn!.viewProj);
        // A texel of the copy spans two of the frame.
        u.cfxHistOn.value.set(1, MAX_LOD, drawn!.pixelM * 2, h);
        stats.captures++;
      } else u.cfxHistOn.value.x = 0;
      stats.on = usable;
      // This frame's camera, for the next.
      if (!wanted || !last) {
        drawn = null;
        return usable;
      }
      camera.updateMatrixWorld();
      drawn ??= {
        viewProj: new Matrix4(),
        projectionInverse: new Matrix4(),
        pixelM: 1,
        width: 0,
        height: 0,
      };
      drawn.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      drawn.projectionInverse.copy(camera.projectionMatrixInverse);
      const size = renderer.getDrawingBufferSize(bufferSize);
      drawn.width = size.x;
      drawn.height = size.y;
      drawn.pixelM = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, size.y);
      return usable;
    },
    /** For the page's tests and probes. */
    stats() {
      return { ...stats, gpuMB: +((target.width * target.height * 8 * 4) / 3 / 1e6).toFixed(1) };
    },
    dispose() {
      target.dispose();
      material.dispose();
      quad.geometry.dispose();
    },
  };
}
export type StreetReflections = ReturnType<typeof createStreetReflections>;
