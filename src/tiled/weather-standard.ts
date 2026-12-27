import { Material, type MeshLambertMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import type { Element } from '../render3d/style-looks';
import { coverGlslOf, coverUniforms, surfaceCoverCode, type CoverNames } from './weather';

/**
 * TASK-595 (docs/decisions/2026-12-27-after-weather.md): the tiled view's wet and snowy surfaces in
 * the Standard look, which draws the layers' own Lambert materials (no drawn style's variants, so
 * TASK-581's `surfaceCover` never ran there). The same code as the drawn styles' (weather.ts
 * `coverGlslOf`, `surfaceCoverCode`), patched into each material once, compiled in from the start
 * and driven by the same uniforms, so a weather change compiles nothing. It stays out of a drawn
 * style's variant of the material (`CF_DRAWN`, which takes TASK-581's tail instead) and out of the
 * seasons' ground (`CF_SEASON`, which draws its own snow). Standard has none of the drawn styles'
 * head: its night, sky and sun come from uniforms of their own, the town's density is not known
 * (a puddle mirrors the sky only) nor are the clouds.
 */

const names: CoverNames = {
  base: 'diffuseColor.rgb',
  col: 'outgoingLight',
  wp: 'cfxWp',
  sw: 'cfxSw',
  shade: '1.0',
  sunColour: 'cfxSunColour',
  sunView: 'cfxSunView',
  night: 'cfxDark',
};

/** What the drawn styles' head gives the cover's code, Standard's way. */
const shims = `
uniform float cfxDark;
uniform vec3 cfxSkyHorizon, cfxSkyZenith, cfxSunColour, cfxSunView;
float cfxStdHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float cfxStdNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cfxStdHash(i), cfxStdHash(i + vec2(1.0, 0.0)), u.x),
             mix(cfxStdHash(i + vec2(0.0, 1.0)), cfxStdHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float cfxStdBuilt(vec2 p) { return 0.0; }
#define cfNoise cfxStdNoise
#define cfHash2 cfxStdHash
#define cfBuilt cfxStdBuilt
#define styleDark cfxDark
#define styleHorizon cfxSkyHorizon
#define styleZenith cfxSkyZenith
`;
const unshim = `
#undef cfNoise
#undef cfHash2
#undef cfBuilt
#undef styleDark
#undef styleHorizon
#undef styleZenith
`;

const outgoing =
  'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;';

const anchors = [
  '#include <lights_lambert_pars_fragment>',
  '#include <lights_lambert_fragment>',
  outgoing,
];

/** `shader` (a Lambert material's) with element `e`'s cover; unchanged if `e` takes none, or if a
 * patch before this one took away a chunk it goes by (never a throw: the drawn styles' variants
 * run this too). */
export function standardCoverShader(shader: WebGLProgramParametersWithUniforms, e: Element) {
  const code = surfaceCoverCode(e, names);
  if (!code || !anchors.every((a) => shader.fragmentShader.includes(a))) return;
  Object.assign(shader.uniforms, coverUniforms);
  const patch = (source: string, find: string, replacement: string) =>
    source.replace(find, replacement);
  let fragment = patch(
    shader.fragmentShader,
    '#include <lights_lambert_pars_fragment>',
    `#include <lights_lambert_pars_fragment>
#if !defined(CF_DRAWN) && !defined(CF_SEASON)
${shims}${coverGlslOf(false)}${unshim}
#endif`,
  );
  fragment = patch(
    fragment,
    '#include <lights_lambert_fragment>',
    `#if !defined(CF_DRAWN) && !defined(CF_SEASON)
vec3 cfxWp = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz + cameraPosition;
vec3 cfxSw = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
${code.before}
#endif
#include <lights_lambert_fragment>`,
  );
  shader.fragmentShader = patch(
    fragment,
    outgoing,
    `${outgoing}
#if !defined(CF_DRAWN) && !defined(CF_SEASON)
#define styleDark cfxDark
#define styleHorizon cfxSkyHorizon
#define styleZenith cfxSkyZenith
${code.after}
#undef styleDark
#undef styleHorizon
#undef styleZenith
#endif`,
  );
}

/** Gives `material` element `e`'s cover in Standard, once (the first element found for it stays);
 * returns whether it was patched now. */
export function standardCover(material: MeshLambertMaterial, e: Element) {
  if (material.userData.cfxStandard !== undefined || !surfaceCoverCode(e)) return false;
  material.userData.cfxStandard = e;
  const previous = material.onBeforeCompile.bind(material);
  // Its own key asked anew each time; the default (its `onBeforeCompile`'s source) taken now.
  const own = material.customProgramCacheKey;
  const fixed = own === Material.prototype.customProgramCacheKey ? own.call(material) : null;
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    standardCoverShader(shader, e);
  };
  material.customProgramCacheKey = () => `${fixed ?? own.call(material)}-cfx-${e}`;
  material.needsUpdate = true;
  return true;
}
