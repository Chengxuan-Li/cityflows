import {
  AdditiveBlending,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector4,
  type Texture,
} from 'three';

/**
 * TASK-577: the night's glow over settled land as it is seen from far off: the lit windows of the
 * built-up blocks and the street lights along the main roads, warm. One rule, `cfNightGlow`, for
 * two sources that meet without a step as the view zooms:
 * - inside the light grid round the target (light-grid.ts, its blue channel the built-density
 *   layer's share) a glow laid over everything drawn there (`createGlowOverlay`), the detailed
 *   levels' buildings and ground and any coarse tile alike: the Model style's building shader
 *   keeps its own windows and ignores emissive light, so the city's blocks could not glow
 *   themselves;
 * - beyond it, each coarse tile's ground (coarse-view.ts: its texture of its built share and main
 *   roads), faded out where the overlay fades in (`FEATHER_M` inside the grid's edge).
 * Both fade in from `GLOW_FROM_M` of the eye: near by, the windows and the lamps' pools show.
 */

/** The fade in: none nearer than the first, all of it beyond the second, metres from the eye. */
export const GLOW_FROM_M = [2500, 9000] as const;
/** The overlay fades out over this much inside the grid's edge, and the coarse glow in. */
export const FEATHER_M = 1500;

/** The light's levels and the grid, set by the 3D view once a frame. */
export const nightGlow = {
  /** The lit windows' level (1 at the Night light's share) and the street lamps'. */
  cfGlowWindows: { value: 0 },
  cfGlowLamps: { value: 0 },
  /** The light grid (its blue channel the built share) and its rect: x, z of its corner and one
   * over its width and depth; z 0 for none. */
  cfGlowGrid: { value: null as Texture | null },
  cfGlowRect: { value: new Vector4(0, 0, 0, 0) },
};

/** `cfNightGlow(built, roads, eye)`: the glow at `eye` metres from the eye for a built share and a
 * main road's light (0 to 1 each): none under 6 % built (fields, woods, a farm), the whole from
 * half built over. `cfGridShare(xz)`: how far inside the grid `xz` is, 0 at its edge, 1 from
 * `FEATHER_M` in. */
export const nightGlowGlsl = `
uniform float cfGlowWindows, cfGlowLamps;
uniform vec4 cfGlowRect;
vec3 cfNightGlow(float built, float roads, float eye) {
  float far = smoothstep(${GLOW_FROM_M[0].toFixed(1)}, ${GLOW_FROM_M[1].toFixed(1)}, eye);
  float b = smoothstep(0.06, 0.5, built);
  return far * (vec3(0.17, 0.105, 0.045) * b * cfGlowWindows
    + vec3(0.22, 0.1, 0.02) * roads * cfGlowLamps);
}
float cfGridShare(vec2 xz) {
  if (cfGlowRect.z <= 0.0) return 0.0;
  vec2 uv = (xz - cfGlowRect.xy) * cfGlowRect.zw;
  vec2 m = min(uv, 1.0 - uv) / cfGlowRect.zw;
  return smoothstep(0.0, ${FEATHER_M.toFixed(1)}, min(m.x, m.y));
}`;

/** The glow over the light grid: a quad on the ground at the grid's rect, added over the frame
 * with no depth test (seen from kilometres up the city's blocks and streets are all lit). Its
 * height follows the target's ground (`place`). */
export function createGlowOverlay() {
  const material = new ShaderMaterial({
    uniforms: { ...nightGlow },
    vertexShader: `
      varying vec2 vXZ;
      varying vec3 vView;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vXZ = world.xz;
        vec4 view = viewMatrix * world;
        vView = view.xyz;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform sampler2D cfGlowGrid;
      varying vec2 vXZ;
      // The eye's distance per fragment (a varying distance would run straight across the quad).
      varying vec3 vView;
      ${nightGlowGlsl}
      void main() {
        vec2 uv = (vXZ - cfGlowRect.xy) * cfGlowRect.zw;
        vec3 glow = cfNightGlow(texture2D(cfGlowGrid, uv).b, 0.0, length(vView)) * cfGridShare(vXZ);
        gl_FragColor = vec4(glow, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.userData.lit = true;
  const mesh = new Mesh(
    new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0.5),
    material,
  );
  mesh.name = 'night glow';
  mesh.frustumCulled = false;
  mesh.renderOrder = 7;
  mesh.raycast = () => {};
  mesh.visible = false;
  return {
    mesh,
    /** Over the grid's rect at `groundM`, shown while there is a grid and a night. */
    place(groundM: number) {
      const [x, z, sx, sz] = nightGlow.cfGlowRect.value.toArray();
      mesh.visible = sx > 0 && nightGlow.cfGlowWindows.value > 0;
      if (!mesh.visible) return;
      mesh.position.set(x, groundM, z);
      mesh.scale.set(1 / sx, 1, 1 / sz);
      mesh.updateMatrixWorld();
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
