import {
  Matrix4,
  MeshLambertMaterial,
  Vector2,
  Vector4,
  type BufferGeometry,
  type Texture,
} from 'three';
import { fairWeather, skyGlsl, skyUniforms, type Weather } from './effects';

// TASK-512: reflective water for the 3D view's Standard style; the drawn styles take its waves,
// roughness and reflection and colour it their own way (style-looks.ts). The surface keeps today's lit water
// colour and mixes in what it reflects by Fresnel's law; waves tilt the surface, rough water blurs
// the reflection, and the sun leaves a glint. Rules and their reasons:
// - Fresnel: Schlick's approximation for water, n = 1.33, so F0 = ((n − 1) / (n + 1))² = 0.0201:
//   2% looking straight down, all of it at a grazing angle.
// - What it reflects: the sky (TASK-510's `skyColour`), and with the reflected scene on, the
//   buildings, bridges and banks drawn mirrored into a target (reflection.ts), over the sky.
// - Wind waves: the Shore Protection Manual's fetch-limited growth (US Army CERC 1984, eqs 3-33 to
//   3-36) gives the significant height Hs and the peak period Tp for the wind U over the fetch F
//   (here twice the water's mean width, its typical span), up to a fully developed sea. The peak
//   wavelength is the deep-water λp = g Tp² / 2π. A canal 15 m wide in a light breeze has ripples
//   7 cm long, effectively a mirror; a lake a kilometre across has waves a metre long, 4 cm high.
// - Four directional waves at λp, 0.61, 0.37 and 0.23 λp, spread round the wind, share the height
//   so that Hs = 4σ; they travel at the deep-water speed (ω² = g k).
// - A river flows: its surface turbulence (boils about the flow's depth across, taken as a tenth of
//   the width, 1 to 10 m) and its waves drift with the current along the waterway's direction
//   (OSM draws waterways downstream). Mean surface speed: river 0.8 m/s (lowland rivers, 0.5 to
//   1 m/s), stream 0.5 m/s, canal 0.1 m/s (still but for locks and ships); lakes, ponds,
//   reservoirs, harbours, docks, basins and locks are still.
// - The wind is TASK-511's to set; until then a light breeze, Beaufort 2 (1.6 to 3.3 m/s), 2.5 m/s
//   from the west-south-west, the prevailing wind over Central Europe and the British Isles.
// - Roughness: waves shorter than about four pixels would shimmer, so they fade out and their slope
//   variance becomes roughness, which blurs the reflection and widens the glint (a variance-keeping
//   filter, as Toksvig's). Even calm water keeps Cox and Munk's wind-free slope variance 0.003
//   (1954), the capillary ripples always present, so no reflection is mirror-sharp.
// - The wind is TASK-511's weather's (`waterWindOf`): its speed, taken as the 10 m wind the Shore
//   Protection Manual's growth law asks for (511's is at roof height, about as high), and its
//   direction. Rain roughens the surface: 511's rain is moderate, taken as 5 mm/h (the AMS's
//   moderate rain is 2.5 to 7.6 mm/h), and 10 mm/h adds 0.02 to the slope variance (an
//   assumption). Snow settles on water without stirring it.

const g = 9.81;

/** The wind over the water: speed, the unit direction it blows toward on the ground (x east, z
 * south), and rain. */
export interface WaterWind {
  speedMS: number;
  toward: { x: number; z: number };
  rainMmH: number;
}
/** TASK-511's weather as the wind and rain over the water. */
export function waterWindOf(
  weather: Pick<Weather, 'windMs' | 'windFromDeg' | 'precipitation'>,
): WaterWind {
  const toward = ((weather.windFromDeg + 180) * Math.PI) / 180;
  return {
    speedMS: weather.windMs,
    toward: { x: Math.sin(toward), z: -Math.cos(toward) },
    rainMmH: weather.precipitation === 'rain' ? 5 : 0,
  };
}
/** The clear day's: 511's fair weather, Beaufort 2 (3 m/s) from the west-south-west (250°). */
export const lightBreeze: WaterWind = waterWindOf(fairWeather);

/** Fetch-limited deep-water wind waves (Shore Protection Manual 1984, eqs 3-33 to 3-36): the
 * significant height and the peak wavelength for a wind of `speedMS` over `fetchM`. */
export function fetchLimitedWaves(speedMS: number, fetchM: number) {
  const u2 = Math.max(0.1, speedMS) ** 2;
  const x = (g * fetchM) / u2;
  const heightM = (Math.min(1.6e-3 * Math.sqrt(x), 0.2433) * u2) / g;
  const periodS = (Math.min(0.2857 * Math.cbrt(x), 8.134) * Math.sqrt(u2)) / g;
  return { heightM, lengthM: (g * periodS * periodS) / (2 * Math.PI) };
}

/** Typical mean surface speed by waterway class, m/s. */
export const currentMS: Record<string, number> = { river: 0.8, stream: 0.5, canal: 0.1 };

/** Sets the wave heights and lengths of a water surface (its `fetch` per vertex, kept in
 * `userData.fetch`) for `wind`, and the shared wind and rain uniforms. */
export function setWaterWind(geometry: BufferGeometry, wind: WaterWind) {
  const fetch = geometry.userData.fetch as Float32Array;
  const wave = geometry.getAttribute('wave');
  for (let i = 0; i < fetch.length; i++) {
    const { heightM, lengthM } = fetchLimitedWaves(wind.speedMS, fetch[i]!);
    wave.setXY(i, heightM, lengthM);
  }
  wave.needsUpdate = true;
  waterUniforms.waterWind.value.set(wind.toward.x, wind.toward.z);
  waterUniforms.waterRain.value = Math.min(1, wind.rainMmH / 10);
}

/** Shared by every water surface; the reflection (reflection.ts) and the scene set them. */
export const waterUniforms = {
  waterTime: { value: 0 },
  waterWind: { value: new Vector2(lightBreeze.toward.x, lightBreeze.toward.z) },
  waterRain: { value: 0 },
  reflectScene: { value: 0 },
  reflectMap: { value: null as Texture | null },
  reflectDepth: { value: null as Texture | null },
  reflectTextureMatrix: { value: new Matrix4() },
  reflectView: { value: new Matrix4() },
  reflectProjectionInverse: { value: new Matrix4() },
  /** The reflection target's height in pixels, and its last mip level. */
  reflectHeight: { value: 1 },
  reflectLods: { value: 0 },
  tanHalfFov: { value: 0.4 },
  /** The drawn styles' water: metres to the bank (water.ts `shoreDistance`), and where the grid
   * lies (x, z of its corner, one over its width and depth; zero width: none). */
  waterShore: { value: null as Texture | null },
  waterShoreRect: { value: new Vector4(0, 0, 0, 0) },
};

const vertexDeclarations = `
attribute vec3 flow;
attribute vec2 wave;
uniform mat4 reflectTextureMatrix, reflectView;
varying vec3 vWaterWorld, vFlow, vReflectView;
varying vec2 vWave;
varying vec4 vReflectUv;
`;
const vertexMain = `
vec4 waterWorld = modelMatrix * vec4( transformed, 1.0 );
vWaterWorld = waterWorld.xyz;
vFlow = flow;
vWave = wave;
vReflectUv = reflectTextureMatrix * waterWorld;
vReflectView = ( reflectView * waterWorld ).xyz;
`;

const fragmentDeclarations = `
uniform float waterTime, waterRain, reflectScene, reflectHeight, reflectLods, tanHalfFov;
uniform vec2 waterWind;
uniform sampler2D reflectMap, reflectDepth;
uniform mat4 reflectTextureMatrix, reflectView, reflectProjectionInverse;
varying vec3 vWaterWorld, vFlow, vReflectView;
varying vec2 vWave;
varying vec4 vReflectUv;
${skyGlsl}
// The wave-tilted normal (world and view space) and the slope variance left unresolved.
vec3 waterN, waterNView;
float waterSigma2;
const float WATER_G = 9.81;
// The light the water sends up from below, as a share of the palette's water colour lit as land.
const float WATER_BODY = 0.55;
// The reflection on calm water, and the slope variance over which it falls by e (a lake in a breeze).
const float WATER_MIRROR = 0.7;
const float WATER_MIRROR_SIGMA2 = 0.03;
// The flow map's cycle, s: two layers half a cycle apart cross-fade, so the pattern drifts with
// the current without stretching (Vlachos, "Water flow in Portal 2", 2010).
const float WATER_CYCLE = 6.0;

float waterHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
// Value noise's gradient (quintic fade), for the river's boils.
vec2 waterNoiseGradient( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  vec2 du = 30.0 * f * f * ( f * ( f - 2.0 ) + 1.0 );
  float a = waterHash( i ), b = waterHash( i + vec2( 1.0, 0.0 ) );
  float c = waterHash( i + vec2( 0.0, 1.0 ) ), d = waterHash( i + vec2( 1.0, 1.0 ) );
  float k4 = a - b - c + d;
  return du * vec2( b - a + k4 * u.y, c - a + k4 * u.x );
}
// One directional wave of wavelength λ and slope amplitude s (a k), travelling at the deep-water
// speed. Shorter than four pixels, it fades and its slope variance s² / 2 becomes roughness.
void waterWave( inout vec2 slope, inout float lost, vec2 p, vec2 dir, float lambda, float s, float pixel ) {
  float k = 6.2831853 / lambda;
  float keep = clamp( lambda / ( 4.0 * pixel ) - 1.0, 0.0, 1.0 );
  slope += dir * ( s * keep * cos( k * dot( dir, p ) - sqrt( WATER_G * k ) * waterTime ) );
  lost += 0.5 * s * s * ( 1.0 - keep * keep );
}
vec2 waterSlope( vec2 p, float pixel, inout float lost ) {
  vec2 slope = vec2( 0.0 );
  float hs = vWave.x, lp = max( vWave.y, 1e-3 );
  vec2 w = normalize( waterWind );
  // Amplitudes a_i = √2 (Hs / 4) c_i with Σ c_i² = 1 (so 4σ = Hs), c falling as the wavelength.
  const vec4 c = vec4( 0.8063, 0.4838, 0.2903, 0.1774 );
  const vec4 lengths = vec4( 1.0, 0.61, 0.37, 0.23 );
  const vec4 angles = vec4( 0.0, 0.45, -0.6, 0.9 );
  for ( int i = 0; i < 4; i++ ) {
    float lambda = lp * lengths[ i ];
    float a = 0.35355 * hs * c[ i ];
    float ca = cos( angles[ i ] ), sa = sin( angles[ i ] );
    vec2 dir = vec2( ca * w.x - sa * w.y, sa * w.x + ca * w.y );
    waterWave( slope, lost, p, dir, lambda, a * 6.2831853 / lambda, pixel );
  }
  // A flowing river's boils: gentle bulges about the flow's depth across, slopes of a few percent.
  float boil = vFlow.z;
  if ( boil > 0.0 ) {
    float keep = clamp( boil / ( 4.0 * pixel ) - 1.0, 0.0, 1.0 );
    slope += 0.03 * keep * waterNoiseGradient( p / boil );
    lost += 0.0005 * ( 1.0 - keep * keep );
  }
  return slope;
}
void waterSurface() {
  vec2 p = vWaterWorld.xz;
  float pixel = max( length( fwidth( p ) ), 1e-4 );
  float lost = 0.0;
  vec2 slope;
  vec2 current = vFlow.xy;
  if ( dot( current, current ) > 1e-8 ) {
    float t0 = fract( waterTime / WATER_CYCLE ), t1 = fract( t0 + 0.5 );
    float w0 = 1.0 - abs( 2.0 * t0 - 1.0 );
    float lost0 = 0.0, lost1 = 0.0;
    vec2 s0 = waterSlope( p - current * ( t0 * WATER_CYCLE ), pixel, lost0 );
    vec2 s1 = waterSlope( p - current * ( t1 * WATER_CYCLE ) + vec2( 37.0, 17.0 ), pixel, lost1 );
    slope = mix( s1, s0, w0 );
    lost = mix( lost1, lost0, w0 );
  } else {
    slope = waterSlope( p, pixel, lost );
  }
  waterN = normalize( vec3( -slope.x, 1.0, -slope.y ) );
  waterNView = normalize( ( viewMatrix * vec4( waterN, 0.0 ) ).xyz );
  waterSigma2 = lost + 0.003 + 0.02 * waterRain;
}
// The blur's widest mip level: a drawn style may hold it lower (style-looks.ts).
float waterLodCap = 32.0;
// The reflected scene seen in the water at this point moved along the water by 'along' (m), for
// the surface normal n with slope variance s2; its colour carries its coverage (alpha). Clear
// where the point leaves the picture.
vec4 waterScene( vec3 n, float s2, vec2 along ) {
  vec4 shift = vec4( along.x, 0.0, along.y, 0.0 );
  vec4 projected = vReflectUv + reflectTextureMatrix * shift;
  vec2 uv = projected.xy / projected.w;
  float depth = texture2D( reflectDepth, uv ).x;
  vec3 at = vWaterWorld + shift.xyz;
  // L: how far the reflected point is from the surface, along the reflected ray. Where the ray
  // meets only sky, L is taken as the camera's distance, so that a wave-shifted, blurred sample of
  // an object beside it still shows instead of stopping in half-resolution steps.
  vec4 hit = reflectProjectionInverse * vec4( vec3( uv, depth ) * 2.0 - 1.0, 1.0 );
  float toSurface = distance( cameraPosition, at );
  float reach = depth < 1.0 ? distance( hit.xyz / hit.w, vReflectView + ( reflectView * shift ).xyz ) : toSurface;
  // A facet tilted by s moves the reflected point by about 2 s L, seen from D + L away: as far on
  // the screen as a point on the water moved 2 s L D / (D + L).
  vec3 moved = at + vec3( n.x, 0.0, n.z ) * ( 2.0 * reach * toSurface / ( toSurface + reach ) );
  vec4 shifted = reflectTextureMatrix * vec4( moved, 1.0 );
  // Rough water spreads the reflection over a cone of about 2σ: 2σL metres at the reflected
  // point, in pixels of the target seen from D + L.
  float metresPerPixel = ( toSurface + reach ) * 2.0 * tanHalfFov / reflectHeight;
  float lod = clamp( log2( max( 1.0, 2.0 * sqrt( s2 ) * reach / metresPerPixel ) ), 0.0, min( reflectLods, waterLodCap ) );
  // Off the picture (cropped to the water on screen), nothing.
  vec2 shiftedUv = shifted.xy / shifted.w;
  return all( greaterThanEqual( shiftedUv, vec2( 0.0 ) ) ) && all( lessThanEqual( shiftedUv, vec2( 1.0 ) ) )
    ? textureLod( reflectMap, shiftedUv, lod )
    : vec4( 0.0 );
}
// The reflected scene at this point moved along the water, at mip level lod, without the waves'
// shift: for the drawn styles' streaks of light.
vec4 waterSceneAt( vec2 along, float lod ) {
  vec4 projected = vReflectUv + reflectTextureMatrix * vec4( along.x, 0.0, along.y, 0.0 );
  vec2 uv = projected.xy / projected.w;
  return all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) )
    ? textureLod( reflectMap, uv, lod )
    : vec4( 0.0 );
}
// GGX with Smith's height-correlated visibility and Schlick's Fresnel for water.
float waterSpecular( vec3 n, vec3 l, vec3 v, float alpha ) {
  vec3 h = normalize( l + v );
  float nh = saturate( dot( n, h ) ), nl = saturate( dot( n, l ) );
  float nv = max( dot( n, v ), 1e-3 ), vh = saturate( dot( v, h ) );
  float a2 = alpha * alpha;
  float d = nh * nh * ( a2 - 1.0 ) + 1.0;
  float fresnel = 0.0201 + 0.9799 * pow( 1.0 - vh, 5.0 );
  float visibility = 0.5 / ( nl * sqrt( nv * nv * ( 1.0 - a2 ) + a2 ) + nv * sqrt( nl * nl * ( 1.0 - a2 ) + a2 ) + 1e-5 );
  return a2 / ( PI * d * d ) * fresnel * visibility;
}
// The sun's glint, on the wave normal and in the light's shadow, beside Lambert's diffuse light.
void RE_Direct_Water( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Lambert( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float nl = saturate( dot( waterNView, directLight.direction ) );
  // GGX's α for an isotropic slope variance σ² is √(2σ²).
  float alpha = max( sqrt( 2.0 * waterSigma2 ), 0.02 );
  reflectedLight.directSpecular += nl * directLight.color * waterSpecular( waterNView, directLight.direction, geometryViewDir, alpha );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Water
`;

const fragmentReflection = `
vec3 diffuseLight = WATER_BODY * ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance );
vec3 waterView = normalize( cameraPosition - vWaterWorld );
float waterCos = saturate( dot( waterN, waterView ) );
float waterFresnel = 0.0201 + 0.9799 * pow( 1.0 - waterCos, 5.0 );
vec3 waterRay = reflect( -waterView, waterN );
waterRay.y = abs( waterRay.y );
vec3 waterEnvironment = skyColour( normalize( waterRay ) );
if ( reflectScene > 0.5 ) {
  vec4 scene = waterScene( waterN, waterSigma2, vec2( 0.0 ) );
  // The target is cleared to transparent black, so its colours carry their coverage.
  waterEnvironment = scene.rgb + ( 1.0 - scene.a ) * waterEnvironment;
}
// Calm water reads as a near mirror: at the map's 30 to 60 degrees Fresnel gives 2 to 6%, yet a
// photograph of a canal from there shows its reflections clearly, because the water itself is dark
// and the eye and the camera adapt to it. With no such adaptation here, the reflection is raised to
// WATER_MIRROR on calm water, fading as the waves roughen it.
float waterReflectance = max( waterFresnel, WATER_MIRROR * exp( -waterSigma2 / WATER_MIRROR_SIGMA2 ) );
vec3 outgoingLight = mix( diffuseLight, waterEnvironment, waterReflectance ) + reflectedLight.directSpecular;
`;

/** `source` with `find` replaced; throws if three's chunk changed so that `find` is gone. */
export function patch(source: string, find: string, replacement: string) {
  if (!source.includes(find)) throw new Error(`water shader: no "${find}" to patch`);
  return source.replace(find, replacement);
}

/** The reflective surface's material: three's Lambert (its light, shadows and TASK-510's haze and
 * tone curve) with the waves, the reflection and the glint added. */
export function waterMaterial(colour: number) {
  const material = new MeshLambertMaterial({ color: colour });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, skyUniforms, waterUniforms);
    shader.vertexShader = patch(
      patch(shader.vertexShader, '#include <common>', `#include <common>\n${vertexDeclarations}`),
      '#include <fog_vertex>',
      `#include <fog_vertex>\n${vertexMain}`,
    );
    let fragment = patch(
      shader.fragmentShader,
      '#include <lights_lambert_pars_fragment>',
      `#include <lights_lambert_pars_fragment>\n${fragmentDeclarations}`,
    );
    fragment = patch(
      fragment,
      '#include <lights_lambert_fragment>',
      `waterSurface();\n#include <lights_lambert_fragment>`,
    );
    shader.fragmentShader = patch(
      fragment,
      'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
      fragmentReflection,
    );
  };
  material.customProgramCacheKey = () => 'cityflows-water';
  return material;
}
