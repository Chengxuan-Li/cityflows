import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  CustomToneMapping,
  Fog,
  LinearSRGBColorSpace,
  Mesh,
  NeutralToneMapping,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderChunk,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  type DepthTexture,
  type PerspectiveCamera,
  type Texture,
  type ToneMapping as ThreeToneMapping,
  type WebGLRenderer,
} from 'three';
import {
  hexToLinear,
  weatherVisibilityM,
  type SceneLight,
  type ToneMapping,
} from '../render/lighting';

// TASK-510: the 3D view's effects, each where it costs least:
// - tone mapping, from the scene's linear light to the screen: three applies it in every
//   material's shader;
// - the sky dome where nothing was drawn, the CIE standard general sky's luminance pattern: one
//   quad at the far plane, drawn after the opaque scene so the depth test leaves it only the empty
//   pixels (`SkyDome`);
// - distance haze, Koschmieder's visibility law toward the sky's horizon colour: in every lit
//   material's shader, through the scene's fog (`hazeFog`);
// - focal blur, a thin lens's circle of confusion gathered over a golden-angle spiral: the only one
//   that needs the whole frame, so the scene draws into the style pass's target with depth
//   (style-pass.ts) and one frame pass blurs it and tone maps it (`FrameEffects`).
// The first attempt drew the sky and the haze in the frame pass too; drawing into the target cost
// the GPU as much again as the scene (TASK-510's README), so they moved into the scene's own draw.

/** The CIE standard general sky (ISO 15469:2004, CIE S 011/E:2003): a sky element's luminance
 * relative to the zenith is φ(Z) f(χ) / (φ(0) f(Zs)), with the gradation φ(Z) = 1 + a exp(b / cos
 * Z) over the zenith angle Z and the indicatrix f(χ) = 1 + c (exp(dχ) − exp(dπ/2)) + e cos²χ over
 * the angle χ from the sun. */
export interface CieSky {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
}
/** Type 12, the CIE standard clear sky with low luminance turbidity. */
export const clearSky: CieSky = { a: -1, b: -0.32, c: 10, d: -3, e: 0.45 };

/** A cloud layer (TASK-511): its genus fixes the base and the thickness (weather.ts). */
export interface CloudLayer {
  genus: 'cumulus' | 'stratocumulus' | 'nimbostratus';
  /** The share of the sky covered, oktas / 8. */
  cover: number;
  /** Above the ground, m. */
  baseM: number;
  thicknessM: number;
}

/** The view's weather: the sky's luminance pattern (a CIE type), the air's visibility, and
 * TASK-511's light, clouds, rain or snow and wind (weather.ts holds the presets). Visual only.
 * `Scene3D.weather` is the one current weather; TASK-512's water reads its wind. */
export interface Weather {
  sky: CieSky;
  /** Meteorological visibility, m: the distance at which a black object's contrast against the
   * horizon falls to 2% (Koschmieder). */
  visibilityM: number;
  /** The share of the clear sky's Rayleigh blue left: 1 clear, 0 under a cloud deck. */
  blue: number;
  /** The clearness index kt, the global horizontal irradiance over the extraterrestrial: it sets
   * the light's direct share (Erbs et al. 1982) and its level. */
  clearness: number;
  clouds: CloudLayer | null;
  precipitation: 'rain' | 'snow' | null;
  /** Wind at roof height, m/s, and the direction it blows from, degrees clockwise from north. */
  windMs: number;
  windFromDeg: number;
  /** Snow lying on the ground, 0 to 1: TASK-516 draws it (wet-snow.ts); TASK-513's hook. */
  snowCover: number;
}
/** A fair day's city air: a clear sky, and visibility in the WMO's "moderate" band (4 to 10 km),
 * so the haze shows across a city's few kilometres. A clearness index of 0.75 is a cloudless
 * mid-latitude day; a light breeze (Beaufort 2) from the prevailing west-south-west. */
export const fairWeather: Weather = {
  sky: clearSky,
  visibilityM: weatherVisibilityM.clear,
  blue: 1,
  clearness: 0.75,
  clouds: null,
  precipitation: null,
  windMs: 3,
  windFromDeg: 250,
  snowCover: 0,
};

// Khronos PBR Neutral's shoulder alone: the map's palette is chosen in display colours, so every
// value below 0.76 passes unchanged and only highlights roll off toward white, without a hue shift,
// so sunlit roofs and roads stop clipping. The full curve's toe subtracts up to 0.04 from every
// colour, which in the dark map palette and at night takes most of the light (0x222327 to 0x05080f).
ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping( vec3 color ) {
  const float start = 0.8 - 0.04;
  const float desaturation = 0.15;
  color *= toneMappingExposure;
  float peak = max( color.r, max( color.g, color.b ) );
  if ( peak < start ) return color;
  float d = 1.0 - start;
  float newPeak = 1.0 - d * d / ( peak + d - start );
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / ( desaturation * ( peak - newPeak ) + 1.0 );
  return mix( color, vec3( newPeak ), g );
}`,
);

export const toneMappings: Record<ToneMapping, ThreeToneMapping> = {
  off: NoToneMapping,
  highlights: CustomToneMapping,
  // Khronos PBR Neutral whole, with its toe.
  neutral: NeutralToneMapping,
  agx: AgXToneMapping,
  aces: ACESFilmicToneMapping,
};

const indicatrix = ({ c, d, e }: CieSky, chi: number) =>
  1 + c * (Math.exp(d * chi) - Math.exp((d * Math.PI) / 2)) + e * Math.cos(chi) ** 2;

/** The mean of the indicatrix round the horizon, for a sun at unit direction `sun`: the sky's glow
 * is relative to it, so the sky just above the horizon on average keeps the background colour. */
export function horizonMean(sky: CieSky, sun: readonly [number, number, number]) {
  const n = 72;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * 2 * Math.PI;
    const cos = Math.cos(a) * sun[0] + Math.sin(a) * sun[2];
    sum += indicatrix(sky, Math.acos(Math.max(-1, Math.min(1, cos))));
  }
  return sum / n;
}

/** Shared by every material that shows the sky: the sky dome now, TASK-512's reflections next. */
export const skyUniforms = {
  skyHorizon: { value: new Vector3() },
  skySun: { value: new Vector3(0, 1, 0) },
  skySunTint: { value: new Vector3(1, 1, 1) },
  // The CIE pattern's a, b, c, d (and e apart): vectors, not a float array, as three uploads an
  // array uniform at every draw but skips a vector that has not changed (TASK-516: some fifty draws
  // a frame once the wet surfaces reflect the sky).
  skyCie: { value: new Vector4() },
  skyCieE: { value: 0 },
  skyNorm: { value: 1 },
  skyBlue: { value: 1 },
};

/** The sky for the scene's light and the weather: the horizon is the background colour, which
 * follows the time of day; the glow round the sun takes the sun's colour. */
export function setSky(light: SceneLight, weather: Weather) {
  const u = skyUniforms;
  const [r, g, b] = hexToLinear(light.background);
  u.skyHorizon.value.set(r, g, b);
  u.skySun.value.set(...light.sun).normalize();
  const sun = hexToLinear(light.sunColor);
  const luminance = 0.2126 * sun[0] + 0.7152 * sun[1] + 0.0722 * sun[2];
  u.skySunTint.value.set(...sun).divideScalar(Math.max(1e-6, luminance));
  const { a, b: gradation, c, d, e } = weather.sky;
  u.skyCie.value.set(a, gradation, c, d);
  u.skyCieE.value = e;
  u.skyNorm.value = 1 / horizonMean(weather.sky, light.sun);
  u.skyBlue.value = weather.blue;
}

/** `skyColour(dir)`: the sky's linear radiance toward a unit world direction (x east, y up, z
 * south). At and below the horizon (past the edge of the map) it is the scene's background colour;
 * above, the CIE pattern brightens it toward the sun and the zenith turns blue. */
export const skyGlsl = `
uniform vec3 skyHorizon, skySun, skySunTint;
uniform vec4 skyCie;
uniform float skyCieE;
uniform float skyNorm, skyBlue;
// Rayleigh scattering goes as the inverse fourth power of the wavelength: at the dominant
// wavelengths of the sRGB primaries (612, 549, 465 nm), normalised to unit luminance.
const vec3 skyRayleigh = vec3(0.654, 1.006, 1.957);
vec3 skyColour(vec3 dir) {
  float up = max(dir.y, 0.0);
  // Kasten and Young (1989): the relative optical air mass, 1 at the zenith and 37.9 at the
  // horizon. The sky whitens toward the horizon as its light scatters many times on the way.
  float airmass = 1.0 / (up + 0.50572 * pow(degrees(asin(up)) + 6.07995, -1.6364));
  float blue = (1.0 / airmass - 1.0 / 37.92) / (1.0 - 1.0 / 37.92);
  // Under cloud (TASK-511) the blue gives way to the cloud's grey.
  vec3 base = skyHorizon * mix(vec3(1.0), skyRayleigh, blue * skyBlue);
  float gradation = 1.0 + skyCie.x * exp(skyCie.y / max(up, 1e-4));
  float chi = acos(clamp(dot(dir, skySun), -1.0, 1.0));
  float c = cos(chi);
  float f = 1.0 + skyCie.z * (exp(skyCie.w * chi) - exp(skyCie.w * 1.5707963)) + skyCieE * c * c;
  // The indicatrix over its mean round the horizon, rising in over the first 5 degrees: the haze at
  // the horizon is lit evenly, the clear air above it toward the sun. The excess light round the
  // sun takes the sun's colour.
  float glow = (f * skyNorm - 1.0) * smoothstep(0.0, 0.087, up);
  return base * gradation * (1.0 + glow * skySunTint);
}`;

/** The sky behind the scene. With `dome` off it is the flat background colour, drawn only so the
 * tone curve reaches the background as it reaches the haze that meets it. */
export class SkyDome {
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  constructor() {
    const material = new ShaderMaterial({
      uniforms: { ...skyUniforms, skyDome: { value: 1 } },
      vertexShader: `
varying vec3 vDir;
void main() {
  // The far plane, z = w: the depth test passes only where the clear left the depth at 1.
  gl_Position = vec4(position.xy, 1.0, 1.0);
  vec4 view = inverse(projectionMatrix) * gl_Position;
  // The view matrix's rotation is orthonormal: v * M rotates v by its inverse, to the world.
  vDir = (vec4(view.xyz / view.w, 0.0) * viewMatrix).xyz;
}`,
      fragmentShader: `
uniform float skyDome;
varying vec3 vDir;
${skyGlsl}
void main() {
  gl_FragColor = vec4(skyDome > 0.0 ? skyColour(normalize(vDir)) : skyHorizon, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      depthWrite: false,
    });
    this.mesh = new Mesh(new PlaneGeometry(2, 2), material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    // Last of the opaque draws, so the scene's depth hides it; before anything transparent.
    this.mesh.renderOrder = Number.MAX_SAFE_INTEGER;
    this.mesh.visible = false;
    this.mesh.raycast = () => {};
  }
  set dome(on: boolean) {
    this.mesh.material.uniforms.skyDome!.value = on ? 1 : 0;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// The haze rides on three's linear `Fog`, which nothing else in the app uses: its near distance is
// where the haze starts and its far distance the visibility. The air is mixed in before the tone
// curve, as light that adds to the subject's, so the far ground meets the sky dome's horizon
// exactly. Koschmieder: a contrast C0 at distance d is seen as C0 exp(−β d), β = 3.912 / V (a 2%
// threshold at the visibility V). Exponential-squared over the air beyond the subject keeps the
// subject clear and lets the far ground and skyline dissolve into the horizon's colour.
// vFogDepth is the view depth, which is the distance along the view's centre line.
ShaderChunk.tonemapping_fragment =
  `
#if defined( USE_FOG ) && !defined( FOG_EXP2 )
  float hazeX = max( 0.0, vFogDepth - fogNear ) / fogFar;
  gl_FragColor.rgb = mix( fogColor, gl_FragColor.rgb, exp( -3.912 * hazeX * hazeX ) );
#endif
` + ShaderChunk.tonemapping_fragment;
ShaderChunk.fog_fragment = `
#if defined( USE_FOG ) && defined( FOG_EXP2 )
  float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;

/** The scene's fog for the haze: the air beyond `start` m, at the weather's visibility, toward the
 * sky's horizon colour. `toScreen`: the scene draws to the canvas, not into a frame target. */
export function hazeFog(fog: Fog | null, start: number, weather: Weather, toScreen: boolean) {
  const haze = fog ?? new Fog(0xffffff);
  const { x, y, z } = skyUniforms.skyHorizon.value;
  // three hands a fog colour to the shader in the output's colour space, sRGB on the canvas, for
  // its fog after the tone curve; the haze mixes before it, in linear light. Given as sRGB, the
  // linear colour reaches the shader unchanged (TASK-511: the fog preset showed it, its far city
  // fading to a white brighter than the sky).
  haze.color.setRGB(x, y, z, toScreen ? SRGBColorSpace : LinearSRGBColorSpace);
  haze.near = start;
  haze.far = weather.visibilityM;
  return haze;
}

/** The look after a filmic tone curve (AgX, ACES, Neutral), for the model city: Blender's AgX
 * Punchy, as living-boston grades. A firmer toe and a third more colour, gentler at night so the
 * dark keeps its colour, then a warm cast. In the pass that tone maps (TONE_MAPPING is defined only
 * when drawing to the screen); needs the uniforms filmic (0 or 1) and filmicNight. The curve's
 * output is linear, so a power here is the same power on the display's values. */
export const filmicLook = `
#ifdef TONE_MAPPING
if (filmic > 0.5) {
  vec3 fv = pow(max(gl_FragColor.rgb, 0.0), vec3(mix(1.5, 1.25, filmicNight)));
  float fl = dot(fv, vec3(0.2126, 0.7152, 0.0722));
  fv = max(fl + (fv - fl) * mix(1.08, 1.3, filmicNight), 0.0);
  fv = mix(fv, fv * vec3(1.025, 1.0, 0.965), 1.0 - 0.6 * filmicNight);
  gl_FragColor.rgb = min(fv, vec3(1.0));
}
#endif`;
/** With the filmic look, after the colour space: a grain finer than a step of eight bits, against
 * banding in the sky and the haze. */
export const filmicGrain = `
#ifdef TONE_MAPPING
if (filmic > 0.5)
  gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.008;
#endif`;

const vertexShader =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const fragmentShader = `
#include <packing>
uniform sampler2D tColour, tDepth;
uniform vec2 resolution;
uniform float cameraNear, cameraFar, focus, cocInfinity, cocMax, filmic, filmicNight;
varying vec2 vUv;
float depthAt(vec2 uv) {
  return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, cameraNear, cameraFar);
}
// A thin lens focused at s gives a point at distance z a circle of confusion A f |z − s| / (z (s −
// f)). With the aperture scaled to the focus distance, as for a miniature (tilt-shift) look, that
// is c∞ |1 − s / z|: c∞ at the horizon, growing as s / z toward the near ground.
float cocAt(float z) { return min(cocMax, cocInfinity * abs(1.0 - focus / z)); }
// A gather over a golden-angle spiral (Gustafsson, "Bokeh depth of field in a single pass", 2018):
// a sample counts where its own circle reaches this pixel; one behind this pixel reaches no
// further than twice this pixel's circle, so a sharp subject does not smear onto the background.
// The spiral's rings 1.5 / r px apart (about 12 samples at 6 px) look as smooth at these few pixels
// as Gustafsson's 0.75 / r and cost the GPU half as much.
vec3 focal(vec3 colour, float z) {
  float own = cocAt(z);
  vec3 sum = colour;
  float n = 1.0, r = 0.75;
  for (float a = 0.0; r < cocMax; a += 2.39996323) {
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r / resolution;
    float sz = depthAt(uv);
    float size = cocAt(sz);
    if (sz > z) size = min(size, own * 2.0);
    sum += mix(sum / n, texture2D(tColour, uv).rgb, smoothstep(r - 0.5, r + 0.5, size));
    n += 1.0;
    r += 1.5 / r;
  }
  return sum / n;
}
void main() {
  vec3 rgb = focal(texture2D(tColour, vUv).rgb, depthAt(vUv));
  gl_FragColor = vec4(rgb, 1.0);
  #include <tonemapping_fragment>
  ${filmicLook}
  #include <colorspace_fragment>
  ${filmicGrain}
}`;

export interface EffectsFrame {
  /** Multiplies the circle of confusion. */
  blurStrength: number;
  /** Where the lens focuses: the orbit target, m. */
  focus: number;
  /** Whether the frame takes the renderer's tone mapping: the drawn styles keep their own grade. */
  toneMapped: boolean;
  /** The model city's look after a filmic curve (filmicLook), and how far into night it is. */
  filmic?: { night: number };
}

/** The focal blur's frame pass. Its two materials differ only in whether they tone map. */
export class FrameEffects {
  private readonly materials = new Map<boolean, ShaderMaterial>();
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));
  private readonly scene = new Scene().add(this.quad);
  private readonly screen = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly size = new Vector2();

  constructor(private readonly camera: PerspectiveCamera) {
    this.quad.frustumCulled = false;
  }

  private material(toneMapped: boolean) {
    let material = this.materials.get(toneMapped);
    if (material) return material;
    material = new ShaderMaterial({
      uniforms: {
        tColour: { value: null },
        tDepth: { value: null },
        resolution: { value: new Vector2() },
        cameraNear: { value: 1 },
        cameraFar: { value: 2 },
        focus: { value: 1 },
        cocInfinity: { value: 0 },
        cocMax: { value: 0 },
        filmic: { value: 0 },
        filmicNight: { value: 0 },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped,
    });
    this.materials.set(toneMapped, material);
    return material;
  }

  /** Draws `colour`, blurred, to the renderer's current target. */
  draw(renderer: WebGLRenderer, colour: Texture, depth: DepthTexture, frame: EffectsFrame) {
    const material = this.material(frame.toneMapped);
    const u = material.uniforms;
    renderer.getDrawingBufferSize(this.size);
    u.tColour!.value = colour;
    u.tDepth!.value = depth;
    u.resolution!.value.copy(this.size);
    u.cameraNear!.value = this.camera.near;
    u.cameraFar!.value = this.camera.far;
    u.focus!.value = frame.focus;
    // Subtle: 2 px at the horizon on a 1080-pixel-high frame, at most 3 times that near the ground.
    const coc = 2 * frame.blurStrength * (this.size.y / 1080);
    u.cocInfinity!.value = coc;
    u.cocMax!.value = coc * 3;
    u.filmic!.value = frame.filmic ? 1 : 0;
    u.filmicNight!.value = frame.filmic?.night ?? 0;
    this.quad.material = material;
    renderer.render(this.scene, this.screen);
  }

  dispose() {
    for (const material of this.materials.values()) material.dispose();
    this.quad.geometry.dispose();
  }
}
