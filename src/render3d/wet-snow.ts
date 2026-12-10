import {
  DataTexture,
  LinearFilter,
  Material,
  RedFormat,
  RepeatWrapping,
  type MeshLambertMaterial,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { mix32 } from '../render/lighting';
import { skyGlsl, skyUniforms, type Weather } from './effects';

// TASK-516: wet and snowy surfaces in the 3D view while rain or snow falls, in Standard and the
// drawn styles (docs/findings/2026-12-10-516-wet-snow). Visual only, and the viewer's weather.
// Rules and their reasons:
// - Rain wets the paving (roads, walks, squares, car parks, bridge decks, roofs, bare ground) and
//   leaves puddles on what is flat and paved: never on grass, water or walls. A wet porous surface
//   is darker, because light caught in the water film is scattered back into it (Lekner and Dorf
//   1988, "Why some things are darker when wet"); asphalt, with its dark binder, darkens most.
// - Where water stands comes from a noise: the paving's micro-relief, metres across. Puddles fill
//   its hollows first and the water's level rises with the rain (after Lagarde 2013, "Water drop
//   2b: dynamic rain and its effects"); paving wets from the hollows up and dries back into them.
//   "Low" is this relief only: the map has no drainage, kerb or camber data to put water in the
//   gutters.
// - A puddle reflects as TASK-512's river does: Schlick's Fresnel for water, raised toward a mirror
//   on still water, the sky by `skyColour`, the sun's GGX glint; rain's rings roughen it. It does
//   not reflect the scene: TASK-512's planar reflection mirrors one plane at the water's level,
//   cropped to the water on screen, and puddles lie at every height of the city; a second planar
//   draw cost +12% at London City while moving, so puddles take the sky alone. The street lamps
//   are drawn into them after dark by their light pools (lights.ts), as a point light's highlight.
//   Wet paving keeps a rough sheen: Fresnel's share of the sky at 0.6, and a broad glint.
// - Snow settles on what faces up (roofs to about 45 degrees, the ground, tree crowns, parked
//   cars) by `Weather.snowCover`, broken up by a drift noise that fills in as it deepens. Traffic
//   and feet clear roads and walks to grey slush: roads keep less than half, walks about two thirds.
// - Both build up in real time after the weather changes and fade after it stops, compressed so a
//   viewer sees it happen (`surfaceTimes`). A view that opens in rain or snow shows it settled, and
//   so does a viewer who prefers reduced motion (and tests that do not draw continuously).
// - A material takes this code once it is found under a weathered part of the scene; the code
//   compiles in only while the define CF_WEATHER is set, so clear weather and Low draw exactly the
//   programs they drew before.

/** What a surface is, for the rules: the drawn styles' elements (style-looks.ts) that weather. */
export type SurfaceKind =
  | 'road'
  | 'marking'
  | 'walk'
  | 'deck'
  | 'ground'
  | 'place'
  | 'surroundings'
  | 'building'
  | 'tree'
  | 'vehicle';
export const surfaceKinds: readonly SurfaceKind[] = [
  'road',
  'marking',
  'walk',
  'deck',
  'ground',
  'place',
  'surroundings',
  'building',
  'tree',
  'vehicle',
];

interface SurfaceRule {
  /** The share of the flat, paved surface under water once the puddles are full. */
  puddles: number;
  /** The albedo when wet, over dry: 1 takes no water. */
  dark: number;
  /** The share of the snow cleared by traffic or feet. */
  clear: number;
}
/** Perceptual values, tuned against before/after pictures; the reasons are above. */
export const surfaceRules: Record<SurfaceKind, SurfaceRule> = {
  road: { puddles: 0.12, dark: 0.55, clear: 0.55 },
  marking: { puddles: 0.12, dark: 0.85, clear: 0.55 },
  walk: { puddles: 0.08, dark: 0.65, clear: 0.3 },
  deck: { puddles: 0.06, dark: 0.7, clear: 0.4 },
  ground: { puddles: 0, dark: 0.8, clear: 0 },
  place: { puddles: 0, dark: 0.85, clear: 0 },
  // Puddles and wet only on paved squares and hard land use; grass takes the snow alone.
  surroundings: { puddles: 0.08, dark: 0.7, clear: 0 },
  // Roofs: flat ones hold water; walls neither wet nor hold snow.
  building: { puddles: 0.06, dark: 0.75, clear: 0 },
  tree: { puddles: 0, dark: 1, clear: 0 },
  vehicle: { puddles: 0, dark: 1, clear: 0 },
};

/** How much water and snow lie: wet paving, the puddles' fill and the snow, each 0 to 1. */
export interface SurfaceState {
  wet: number;
  puddles: number;
  snow: number;
}
export const drySurfaces: SurfaceState = { wet: 0, puddles: 0, snow: 0 };
/** Seconds of real time from none to full and back: paving wets in a few minutes of rain and
 * puddles in half an hour; compressed about a hundredfold, the puddles lagging the wet and
 * lasting longer after it. Rain on snow melts it three times as fast. */
export const surfaceTimes = {
  wetS: 20,
  dryS: 90,
  puddlesS: 45,
  drainS: 150,
  snowS: 60,
  meltS: 120,
};

/** Where the surfaces settle under `weather`: rain wets and fills the puddles; the snow lying is
 * `snowCover` (1 in the snow preset). */
export function surfaceTarget(weather: Pick<Weather, 'precipitation' | 'snowCover'>): SurfaceState {
  const rain = weather.precipitation === 'rain' ? 1 : 0;
  return { wet: rain, puddles: rain, snow: weather.snowCover };
}

/** The surfaces `dtS` seconds on, moving toward `weather`'s at `surfaceTimes`' rates. */
export function stepSurfaces(
  state: SurfaceState,
  weather: Pick<Weather, 'precipitation' | 'snowCover'>,
  dtS: number,
): SurfaceState {
  const target = surfaceTarget(weather);
  const t = surfaceTimes;
  const toward = (v: number, to: number, upS: number, downS: number) =>
    v < to ? Math.min(to, v + dtS / upS) : Math.max(to, v - dtS / downS);
  return {
    wet: toward(state.wet, target.wet, t.wetS, t.dryS),
    puddles: toward(state.puddles, target.puddles, t.puddlesS, t.drainS),
    snow: toward(state.snow, target.snow, t.snowS, target.wet > 0 ? t.meltS / 3 : t.meltS),
  };
}

export const settled = (a: SurfaceState, b: SurfaceState) =>
  a.wet === b.wet && a.puddles === b.puddles && a.snow === b.snow;
export const anyWeather = (s: SurfaceState) => s.wet > 0 || s.puddles > 0 || s.snow > 0;

// The noise's lattice: a random value at each integer point, repeating every `lattice` cells, kept
// in a texture so the shader reads a cell's four corners in one filtered fetch (a value noise of
// sine hashes cost Standard about 15% of its GPU frame). The fetch lands between the texel centres
// by the smoothstep of the cell's fraction, so the noise is as smooth as the hashed one, and the
// JavaScript twin below matches it (to the filter's precision). The values are 0 to 255, each
// sixteen times in a random order, so the noise's mean is exactly a half.
const lattice = 64;
const latticeValues = (() => {
  const keys = Array.from({ length: lattice * lattice }, (_, i) =>
    mix32(i * 2654435761 + 0x51ed270b),
  );
  const values = new Uint8Array(keys.length);
  keys
    .map((_, i) => i)
    .sort((a, b) => keys[a]! - keys[b]!)
    .forEach((i, rank) => (values[i] = Math.floor((rank * 256) / keys.length)));
  return values;
})();
let latticeTexture: DataTexture | undefined;
function noiseLattice() {
  if (!latticeTexture) {
    latticeTexture = new DataTexture(latticeValues, lattice, lattice, RedFormat);
    latticeTexture.wrapS = latticeTexture.wrapT = RepeatWrapping;
    latticeTexture.magFilter = latticeTexture.minFilter = LinearFilter;
    latticeTexture.needsUpdate = true;
  }
  return latticeTexture;
}
const at = (x: number, y: number) => {
  const m = (v: number) => ((v % lattice) + lattice) % lattice;
  return latticeValues[m(y) * lattice + m(x)]! / 255;
};
const noise = (x: number, y: number) => {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy);
  const a = at(ix, iy),
    b = at(ix + 1, iy),
    c = at(ix, iy + 1),
    d = at(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};
/** The paving's micro-relief at (x, z), 0 to 1: three octaves, 3.5, 1.3 and 0.45 m. */
export function relief(x: number, z: number) {
  return (
    0.5 * noise(x / 3.5, z / 3.5) +
    0.3 * noise(x / 1.3 + 17.3, z / 1.3 + 17.3) +
    0.2 * noise(x / 0.45 + 5.1, z / 0.45 + 5.1)
  );
}

/** The relief's level under which `share` of the ground lies: the puddles' water line when full.
 * The relief is near normal, mean 0.5 and standard deviation 0.133 (measured on its JavaScript
 * twin); the quantile by Abramowitz and Stegun's 26.2.23. */
export function puddleLevel(share: number) {
  if (share <= 0) return 0;
  const p = Math.min(share, 1 - share);
  const t = Math.sqrt(-2 * Math.log(p));
  const z =
    t -
    (2.515517 + 0.802853 * t + 0.010328 * t * t) /
      (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t);
  return 0.5 + 0.133 * (share < 0.5 ? -z : z);
}

/** Shared by every weathered material; the scene sets them each frame. `surfTime`: seconds, for
 * rain's rings; `surfRain`: 1 while rain falls; `poolReach`: how far the lamps' pools reach for
 * their reflections. */
export const surfaceUniforms = {
  surfWet: { value: 0 },
  surfPuddle: { value: 0 },
  surfSnow: { value: 0 },
  surfTime: { value: 0 },
  surfRain: { value: 0 },
  poolReach: { value: 1 },
  surfNoise: { value: noiseLattice() },
};

/** The shader functions, for Standard's patch, the drawn styles' variants and the lamp pools. */
export const surfaceGlsl = `
uniform float surfWet, surfPuddle, surfSnow, surfTime, surfRain;
uniform sampler2D surfNoise;
float cfwPuddle = 0.0, cfwWet = 0.0, cfwSnowy = 0.0;
// The ground a pixel spans, in metres: taken outside every branch, as derivatives must be.
vec2 cfwSpan = vec2(0.0);
float cfwHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Value noise on the lattice texture: one filtered fetch, between texel centres by the smoothstep.
float cfwNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  return texture2D(surfNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / ${lattice.toFixed(1)}).r;
}
// The paving's micro-relief, 0 to 1: water stands where it is low. An octave finer than about two
// pixels gives way to its mean, so far paving neither aliases nor pays for it.
float cfwRelief(vec2 p) {
  float span = max(cfwSpan.x, cfwSpan.y);
  float r = 0.5 * cfwNoise(p / 3.5);
  float fine = smoothstep(0.3, 0.65, span);
  r += fine < 1.0 ? mix(0.3 * cfwNoise(p / 1.3 + 17.3), 0.15, fine) : 0.15;
  float finest = smoothstep(0.1, 0.225, span);
  r += finest < 1.0 ? mix(0.2 * cfwNoise(p / 0.45 + 5.1), 0.1, finest) : 0.1;
  return r;
}
// The albedo at world point p with world normal n, wet, under water and under snow; sets cfwPuddle,
// cfwWet and cfwSnowy. level: the relief under which water stands when the puddles are full (0:
// none); dark: the albedo wet, over dry; clear: the share of snow traffic clears; paved: takes
// water (0 to 1); snowable: holds snow.
vec3 cfwSurface(vec3 albedo, vec3 p, vec3 n, float level, float dark, float clear, float paved, float snowable) {
  cfwSpan = fwidth(p.xz);
  // Each part only while it lies and where it can: walls, grass and water skip the noise.
  float takes = paved * smoothstep(0.2, 0.6, n.y);
  if ((surfWet > 0.0 || surfPuddle > 0.0) && takes > 0.0) {
    float flatness = smoothstep(0.96, 0.99, n.y);
    bool pools = level > 0.0 && flatness > 0.0 && surfPuddle > 0.0;
    // Soaked paving (surfWet over 0.9) is wet whatever its relief: the noise only where puddles
    // may stand or the paving is still wetting or drying.
    if (pools || surfWet < 0.9) {
      float relief = cfwRelief(p.xz);
      // The relief changes by up to about 0.8 a metre.
      float aa = 0.8 * (cfwSpan.x + cfwSpan.y) + 0.003;
      float water = mix(0.1, level, surfPuddle);
      cfwPuddle = pools ? paved * flatness * (1.0 - smoothstep(water - aa, water + aa, relief)) : 0.0;
      cfwWet = takes * smoothstep(relief - 0.15, relief + 0.15, surfWet * 1.45 - 0.15);
    } else cfwWet = takes;
    albedo *= mix(1.0, dark, cfwWet) * mix(1.0, 0.5, cfwPuddle);
  }
  float up = snowable * smoothstep(0.45, 0.85, n.y);
  if (surfSnow > 0.0 && up > 0.0) {
    float drift = cfwNoise(p.xz / 2.1) * 0.65 + cfwNoise(p.xz / 0.6 + 3.3) * 0.35;
    cfwSnowy = up * smoothstep(drift - 0.08, drift + 0.08, surfSnow * (1.0 - clear) * 1.3 - 0.12);
    // Fresh snow's albedo is about 0.85; slush, driven or trodden, greyer.
    albedo = mix(albedo, vec3(0.83, 0.86, 0.9) * mix(1.0, 0.62, clear), cfwSnowy);
  }
  return albedo;
}
// Rain's rings on standing water: in each cell of 0.6 m a ring grows from a random point 1.2 times
// a second, in two offset layers; faded out where a pixel spans more than a few centimetres.
vec2 cfwRipples(vec2 p) {
  float fade = 1.0 - smoothstep(0.015, 0.05, length(cfwSpan));
  if (fade <= 0.0) return vec2(0.0);
  vec2 slope = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p / 0.6 + vec2(0.5, 0.25) * float(k);
    vec2 cell = floor(q);
    vec2 d = fract(q) - 0.5 - (vec2(cfwHash(cell + 1.7), cfwHash(cell + 9.2)) - 0.5) * 0.3;
    float phase = fract(surfTime * 1.2 + cfwHash(cell + 4.1 * float(k + 1)));
    float r = length(d);
    float x = (r - 0.32 * phase) / 0.035;
    slope += d / max(r, 1e-3) * sin(x * 3.14159) * exp(-x * x) * (1.0 - phase);
  }
  return slope * 0.12 * fade;
}
// The surface normal with the puddles' water level and rings on it.
vec3 cfwNormal(vec3 p, vec3 n) {
  if (cfwPuddle <= 0.0) return n;
  vec2 s = surfRain > 0.0 ? cfwRipples(p.xz) * surfRain : vec2(0.0);
  return normalize(mix(n, vec3(-s.x, 1.0, -s.y), cfwPuddle));
}
// The share of the sky reflected toward v: on still water a near mirror, as TASK-512's
// (water-shader.ts's WATER_MIRROR and its slope variance), rain's rings roughening it; on wet
// paving a rough sheen, Fresnel's share at 0.6.
float cfwReflectance(vec3 n, vec3 v) {
  float f = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  float mirror = max(f, 0.7 * exp(-(0.003 + 0.05 * surfRain) / 0.03));
  return cfwPuddle * mirror + (1.0 - cfwPuddle) * cfwWet * f * 0.6;
}
// GGX's alpha: broad on wet paving, narrow on still water, wider while rain rings it.
float cfwRoughness() { return mix(0.3, mix(0.06, 0.16, surfRain), cfwPuddle); }
// GGX with Smith's height-correlated visibility and Schlick's Fresnel for water, as the river's.
// Nothing where the light lies more than about 66 degrees off the mirror direction, where the
// broadest lobe here (alpha 0.35) has fallen to a tenth of its peak: most pixels stop there.
float cfwSpecular(vec3 n, vec3 l, vec3 v, float alpha) {
  if (dot(reflect(-v, n), l) < 0.4) return 0.0;
  vec3 h = normalize(l + v);
  float nh = clamp(dot(n, h), 0.0, 1.0), nl = clamp(dot(n, l), 0.0, 1.0);
  float nv = max(dot(n, v), 1e-3), vh = clamp(dot(v, h), 0.0, 1.0);
  float a2 = alpha * alpha;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float fresnel = 0.0201 + 0.9799 * pow(1.0 - vh, 5.0);
  float visibility = 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2) + 1e-5);
  return a2 / (3.14159265 * d * d) * fresnel * visibility;
}
`;

/** The call that weathers an albedo `albedo` for `kind`, at world point `p` with world normal `n`;
 * `paved` and `snowable` are GLSL for the surroundings' (their surface and colour say). */
export function surfaceCall(
  kind: SurfaceKind,
  albedo: string,
  p: string,
  n: string,
  paved = '1.0',
  snowable = '1.0',
) {
  const r = surfaceRules[kind];
  const takesWater = r.dark < 1 ? paved : '0.0';
  return `cfwSurface(${albedo}, ${p}, ${n}, ${puddleLevel(r.puddles).toFixed(4)}, ${r.dark.toFixed(3)}, ${r.clear.toFixed(3)}, ${takesWater}, ${snowable})`;
}

/** The surroundings' paved share and water, from their surface (context.ts's `surfaceIndex`: 4
 * pavement, 6 hard land use) and their colour (the drawn styles' `sBlue`). */
const surroundingsGlsl = `
#ifdef CF_SURFACES
float cfwPaved = abs(vSurfaceIndex - 4.0) < 0.5 || abs(vSurfaceIndex - 6.0) < 0.5 ? 1.0 : 0.0;
#else
float cfwPaved = 0.0;
#endif
#ifdef USE_COLOR
float cfwWater = smoothstep(0.02, 0.07, vColor.b - vColor.r) * (1.0 - smoothstep(0.02, 0.06, vColor.g - max(vColor.r, vColor.b)));
#else
float cfwWater = 0.0;
#endif`;

/** `source` with `find` replaced; throws if three's chunk changed so that `find` is gone. */
function patch(source: string, find: string, replacement: string) {
  if (!source.includes(find)) throw new Error(`wet-snow: no "${find}" to patch`);
  return source.replace(find, replacement);
}

const outgoing =
  'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;';

/** Standard's weathered Lambert: the albedo wet, under water or snow before the light; the sun's
 * glint in the light; the sky reflected after it. The drawn styles' variants (style-pass.ts,
 * which define CF_DRAWN) take the declarations and colour it their own way (style-looks.ts). */
export function weatherShader(shader: WebGLProgramParametersWithUniforms, kind: SurfaceKind) {
  Object.assign(shader.uniforms, skyUniforms, surfaceUniforms);
  const surroundings = kind === 'surroundings';
  let fragment = patch(
    shader.fragmentShader,
    '#include <lights_lambert_pars_fragment>',
    `#include <lights_lambert_pars_fragment>
#ifdef CF_WEATHER
${surfaceGlsl}
${skyGlsl}
#ifndef CF_DRAWN
vec3 cfwWorld, cfwN;
void RE_Direct_Wet( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Lambert( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float shine = max( cfwPuddle, cfwWet * 0.5 );
  if ( shine > 0.0 ) {
    vec3 n = normalize( ( viewMatrix * vec4( cfwN, 0.0 ) ).xyz );
    reflectedLight.directSpecular += shine * saturate( dot( n, directLight.direction ) ) * directLight.color * cfwSpecular( n, directLight.direction, geometryViewDir, cfwRoughness() );
  }
}
#undef RE_Direct
#define RE_Direct RE_Direct_Wet
#endif
#endif`,
  );
  fragment = patch(
    fragment,
    '#include <lights_lambert_fragment>',
    `#if defined( CF_WEATHER ) && !defined( CF_DRAWN )
cfwWorld = ( vec4( -vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition;
{
  vec3 cfwUp = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
  ${surroundings ? surroundingsGlsl : ''}
  diffuseColor.rgb = ${surroundings ? surfaceCall(kind, 'diffuseColor.rgb', 'cfwWorld', 'cfwUp', 'cfwPaved', '(1.0 - cfwWater)') : surfaceCall(kind, 'diffuseColor.rgb', 'cfwWorld', 'cfwUp')};
  cfwN = cfwNormal( cfwWorld, cfwUp );
}
#endif
#include <lights_lambert_fragment>`,
  );
  shader.fragmentShader = patch(
    fragment,
    outgoing,
    `${outgoing}
#if defined( CF_WEATHER ) && !defined( CF_DRAWN )
{
  vec3 cfwV = normalize( cameraPosition - cfwWorld );
  float cfwK = cfwPuddle + cfwWet > 0.0 ? cfwReflectance( cfwN, cfwV ) : 0.0;
  if ( cfwK > 0.0 ) {
    // Wet paving's rough sheen, Fresnel's at a grazing angle, takes the horizon's light: the whole
    // sky's model only where water stands.
    vec3 cfwR = reflect( -cfwV, cfwN );
    cfwR.y = abs( cfwR.y );
    outgoingLight = mix( outgoingLight, cfwPuddle > 0.0 ? skyColour( normalize( cfwR ) ) : skyHorizon, cfwK );
  }
  outgoingLight += reflectedLight.directSpecular;
}
#endif`,
  );
}

/** Gives `material` the weather's code for `kind` (once: the first kind found for it stays) and
 * turns it on or off. Returns whether its programs change. A material is left untouched until the
 * weather first turns it on, so a clear sky never recompiles anything. */
export function weatherMaterial(material: MeshLambertMaterial, kind: SurfaceKind, on: boolean) {
  if (!on && material.userData.surfaceKind === undefined) return false;
  if (material.userData.surfaceKind === undefined) {
    material.userData.surfaceKind = kind;
    const previous = material.onBeforeCompile;
    // The key the material had: three's default is its onBeforeCompile's source, which is about to
    // become this wrapper's for every material.
    const own = material.customProgramCacheKey;
    const key =
      own === Material.prototype.customProgramCacheKey
        ? () => previous.toString()
        : () => own.call(material);
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      weatherShader(shader, kind);
    };
    material.customProgramCacheKey = () => `${key()}|cf-weather-${kind}`;
    material.needsUpdate = true;
  }
  return setWeatherDefine(material, on);
}

/** Sets or clears CF_WEATHER on `material`; returns whether it changed. */
export function setWeatherDefine(
  material: Material & { defines?: Record<string, unknown> },
  on: boolean,
) {
  const defines = (material.defines ??= {});
  if ('CF_WEATHER' in defines === on) return false;
  if (on) defines.CF_WEATHER = '';
  else delete defines.CF_WEATHER;
  material.needsUpdate = true;
  return true;
}
