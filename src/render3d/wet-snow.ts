import {
  DataTexture,
  LinearFilter,
  Material,
  RGBAFormat,
  RedFormat,
  RepeatWrapping,
  Vector4,
  type MeshLambertMaterial,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { mix32 } from '../render/lighting';
import { skyGlsl, skyUniforms, type Weather } from './effects';
import { COVER_SURFACE, coverWeatherGlsl } from './land-cover';

// TASK-524: wet and snowy surfaces in the 3D view while rain or snow falls, in Standard and the
// drawn styles (docs/findings/2026-12-10-524-wet-snow). Visual only, and the viewer's weather.
// Rules and their reasons:
// - Rain wets the paving (roads, walks, squares, car parks, bridge decks, roofs, bare ground) and
//   leaves puddles on what is flat and paved: never on grass, water or walls. A wet porous surface
//   is darker, because light caught in the water film is scattered back into it (Lekner and Dorf
//   1988, "Why some things are darker when wet"); asphalt, with its dark binder, darkens most.
// - Water runs to where the surface drains: the carriageway's gutters along the kerb and its inside
//   corners, the foot of walls, the edges of flat roofs. The drainage map (drain-map.ts) is the
//   carriageway's, the buildings' and the walks' cover from above round the view, blurred: one
//   minus the carriageway's cover is a hollow that is a half at the kerb, more in a corner and
//   nothing in the open; the buildings' cover is a half at the foot of a wall. Water stands where
//   that hollow, a broad noise (9 m) and the paving's micro-relief (3.5 to 0.45 m) lie over the
//   water line, which falls as the puddles fill: long puddles along the gutters, broken where the
//   broad noise is low, and the odd large one in the open where it is high (after Lagarde 2013,
//   "Water drop 2b: dynamic rain and its effects"). A screen-space occlusion would put water at the
//   foot of every parked car and tree and change as the view moves; the map is the city's own.
// - A puddle reflects as TASK-512's river does, Schlick's Fresnel for water and the sky by
//   `skyColour`, but toned: never more than half the sky, so at a grazing view it is dark water
//   showing the sky, not a white sheet; from above, at Fresnel's 2%, it is the darker, wetter
//   ground. It does not reflect the scene: TASK-512's planar reflection mirrors one plane at the
//   water's level and puddles lie at every height of the city; a second planar draw cost +12% at
//   London City while moving. The street lamps are drawn into them after dark by their light
//   pools (lights.ts), as a point light's highlight that a grazing view draws out into a streak.
// - Wet paving without standing water is no mirror: its grains catch the light. A fine sparkle
//   (round specks in 4 mm and 1 cm cells, a fifth of them lit, the mean kept as a pixel spans many)
//   breaks the sun's and the lamps' glints into specks, and a little of the sky's sheen; the rest
//   is the darker albedo.
// - Reflections give way where a pixel spans more than 0.2 to 0.7 m of ground, so far streets keep
//   only their wet albedo.
// - Snow is not rain: it covers evenly what faces up (roofs to about 45 degrees, the ground,
//   grass, tree crowns, shrubs, parked cars, props), a noise only shading it and breaking the first
//   dusting.
//   It has volume: a layer on the roofs, thinner on steeper pitches, rounded and overhanging at
//   their edges (roof-snow.ts); snow cleared off the walks and roads lies piled on
//   the free ground beside them (snow-banks.ts). Roads, walks and bridge decks are cleared: wet and dark, with grey slush along
//   the kerb and a walk's margins (the drainage map's covers again).
// - Both build up in real time after the weather changes and fade after it stops, compressed so a
//   viewer sees it happen (`surfaceTimes`). A view that opens in rain or snow shows it settled, and
//   so does a viewer who prefers reduced motion (and tests that do not draw continuously).
// - A material takes this code once it is found under a weathered part of the scene; the code
//   compiles in only while the define CF_WEATHER is set, so clear weather and Low draw exactly the
//   programs they drew before.

/** What a surface is, for the rules: the drawn styles' elements (style-looks.ts) that weather, and
 * props (street furniture, roof props, bus stops: snow on their tops only). */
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
  | 'vehicle'
  | 'prop';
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
  'prop',
];

/** What a mesh outside the drawn styles' surfaces is, for the weather: a shrub of their greenery, a
 * tram's grass bed, or a prop (street furniture, a roof's props, a bus stop). */
export type WeatherExtra = 'shrub' | 'grass-bed' | 'prop';
/** The surface kind a mesh weathers as, by its drawn element (style-looks.ts) and what else it is:
 * a surface as itself; shrubs as trees, a tram's grass bed as the ground, props on their tops; the
 * rest (rail, water, moving vehicles' kind is the caller's) not at all. */
export function weatherKind(element: string, extra?: WeatherExtra): SurfaceKind | undefined {
  const kind = surfaceKinds.find((k) => k === element);
  if (kind) return kind;
  if (extra === 'shrub') return 'tree';
  if (extra === 'grass-bed') return 'ground';
  if (extra === 'prop' || element === 'furniture') return 'prop';
  return undefined;
}

/** Where water drains to on a surface (the drainage map's hollow): the carriageway's gutters and
 * corners, the foot of walls, a roof's edges; or nowhere. */
export type Drain = 'gutter' | 'wall' | 'roof' | 'none';
const drainCode: Record<Drain, number> = { none: 0, gutter: 1, wall: 2, roof: 3 };

interface SurfaceRule {
  drain: Drain;
  /** The water line over the hollow and the noise when the puddles are full: lower holds more
   * water (`standing`); 0, none. */
  pool: number;
  /** The albedo when wet, over dry: 1 takes no water. */
  dark: number;
  /** Cleared of snow (roads, walks): wet, with slush at the edges, instead of covered. */
  cleared: boolean;
  /** Of covered paving, how much of the snow is trodden grey. */
  trodden: number;
  /** The upward share of the normal from which snow lies whole (it starts 0.4 below): crowns and
   * shrubs hold it on steeper faces than roofs and ground. */
  holds?: number;
}
/** Perceptual values, tuned against before/after pictures; the reasons are above. */
export const surfaceRules: Record<SurfaceKind, SurfaceRule> = {
  road: { drain: 'gutter', pool: 0.36, dark: 0.55, cleared: true, trodden: 0 },
  marking: { drain: 'gutter', pool: 0.36, dark: 0.85, cleared: true, trodden: 0 },
  walk: { drain: 'wall', pool: 0.4, dark: 0.65, cleared: true, trodden: 0 },
  deck: { drain: 'wall', pool: 0.42, dark: 0.7, cleared: true, trodden: 0 },
  ground: { drain: 'none', pool: 0, dark: 0.8, cleared: false, trodden: 0 },
  place: { drain: 'none', pool: 0, dark: 0.85, cleared: false, trodden: 0 },
  // Puddles and wet only on paved squares and hard land use; grass takes the snow alone.
  surroundings: { drain: 'wall', pool: 0.4, dark: 0.7, cleared: false, trodden: 0.35 },
  // Roofs: flat ones hold water at their edges; walls neither wet nor hold snow.
  building: { drain: 'roof', pool: 0.38, dark: 0.75, cleared: false, trodden: 0 },
  tree: { drain: 'none', pool: 0, dark: 1, cleared: false, trodden: 0, holds: 0.45 },
  vehicle: { drain: 'none', pool: 0, dark: 1, cleared: false, trodden: 0 },
  // Props take snow on their tops; too small to show a wet sheen worth its sky lookup.
  prop: { drain: 'none', pool: 0, dark: 1, cleared: false, trodden: 0, holds: 0.7 },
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
  snowS: 30,
  meltS: 120,
};

/** Where the surfaces settle under `weather`: rain wets and fills the puddles, and so does the
 * water an "after rain" leaves lying (`wetCover`, TASK-595); the snow lying is `snowCover` (1 in
 * the snow presets). */
export function surfaceTarget(
  weather: Pick<Weather, 'precipitation' | 'snowCover' | 'wetCover'>,
): SurfaceState {
  const rain = weather.precipitation === 'rain' ? 1 : (weather.wetCover ?? 0);
  return { wet: rain, puddles: rain, snow: weather.snowCover };
}

/** The surfaces `dtS` seconds on, moving toward `weather`'s at `surfaceTimes`' rates. */
export function stepSurfaces(
  state: SurfaceState,
  weather: Pick<Weather, 'precipitation' | 'snowCover' | 'wetCover'>,
  dtS: number,
): SurfaceState {
  const target = surfaceTarget(weather);
  const t = surfaceTimes;
  const toward = (v: number, to: number, upS: number, downS: number) =>
    v < to ? Math.min(to, v + dtS / upS) : Math.max(to, v - dtS / downS);
  return {
    wet: toward(state.wet, target.wet, t.wetS, t.dryS),
    puddles: toward(state.puddles, target.puddles, t.puddlesS, t.drainS),
    snow: toward(
      state.snow,
      target.snow,
      t.snowS,
      weather.precipitation === 'rain' ? t.meltS / 3 : t.meltS,
    ),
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

/** The broad noise (9 m) that breaks the gutters' water and makes the odd large puddle in the open. */
export const broad = (x: number, z: number) => noise(x / 9 + 41, z / 9 + 41);

/** The weight of the broad noise and of the micro-relief (in its standard deviations, 0.133) in
 * where water lies, over the drainage map's hollow. */
export const puddleWeights = { broad: 0.82, relief: 0.07 };

/** Whether water stands at (x, z), with the drainage map's `hollow` there (0 in the open, a half at
 * a kerb or a wall), when the puddles are `fill` full, for a rule's water line `pool` (the shader's
 * test, without its antialiasing). */
export function standing(hollow: number, x: number, z: number, fill: number, pool: number) {
  if (pool <= 0 || fill <= 0) return false;
  const lie =
    hollow +
    puddleWeights.broad * (broad(x, z) - 0.5) +
    (puddleWeights.relief * (relief(x, z) - 0.5)) / 0.133;
  return lie > 1.6 + (pool - 1.6) * fill;
}

/** A 1 by 1 placeholder for the drainage map until it is drawn: the open carriageway and walk. */
const openDrain = new DataTexture(new Uint8Array([255, 0, 255, 255]), 1, 1, RGBAFormat);
openDrain.needsUpdate = true;

/** Shared by every weathered material; the scene sets them each frame. `surfTime`: seconds, for
 * rain's rings; `surfRain`: 1 while rain falls; `poolReach`: how far the lamps' pools reach for
 * their reflections; `surfDrain`: the drainage map (drain-map.ts), over `surfDrainBox`: its
 * west edge, its south edge (z), one over its size, and 1 once drawn. */
export const surfaceUniforms = {
  surfWet: { value: 0 },
  surfPuddle: { value: 0 },
  surfSnow: { value: 0 },
  surfTime: { value: 0 },
  surfRain: { value: 0 },
  poolReach: { value: 1 },
  surfNoise: { value: noiseLattice() },
  surfDrain: { value: openDrain as Texture },
  surfDrainBox: { value: new Vector4(0, 0, 0, 0) },
};

/** The shader functions, for Standard's patch, the drawn styles' variants and the lamp pools. */
export const surfaceGlsl = `
uniform float surfWet, surfPuddle, surfSnow, surfTime, surfRain;
uniform sampler2D surfNoise, surfDrain;
uniform vec4 surfDrainBox;
float cfwPuddle = 0.0, cfwWet = 0.0, cfwSnowy = 0.0, cfwFade = 1.0, cfwSpeck = 1.0;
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
// The drainage map at p: the carriageway's, the buildings' and the walks' cover round it, blurred,
// and in a how far p is inside the map (0 outside it, where nothing drains anywhere).
vec4 cfwField(vec2 p) {
  vec2 uv = vec2(p.x - surfDrainBox.x, surfDrainBox.y - p.y) * surfDrainBox.z;
  float inside = surfDrainBox.w * smoothstep(0.0, 0.06, min(min(uv.x, uv.y), 1.0 - max(uv.x, uv.y)));
  return inside > 0.0 ? vec4(texture2D(surfDrain, uv).rgb, inside) : vec4(0.0);
}
// A wet grain's specks: round specks in cells of 4 mm and 1 cm, a fifth of the cells lit at
// random strengths, with a mean of 1. A layer gives way to that mean as its cells shrink under
// a pixel (the footprint's longer side), so far paving darkens smoothly and nothing shimmers. The
// cells are hashed on the world wrapped every 4096 cells, so millimetres stay exact far from the
// origin; the hash is sine-free for the same reason.
float cfwGrainHash(vec2 i) {
  vec3 p3 = fract(vec3(i.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float cfwGrainLayer(vec2 p, float cell, float span) {
  float near = 1.0 - smoothstep(0.5 * cell, 2.0 * cell, span);
  if (near <= 0.0) return 1.0;
  vec2 q = mod(p, cell * 4096.0) / cell;
  vec2 i = floor(q);
  float h = cfwGrainHash(i);
  // A speck a quarter of the cell across in radius, somewhere in it, edged by the pixel's size.
  vec2 centre = 0.25 + 0.5 * vec2(fract(h * 13.7), fract(h * 71.3));
  float edge = 0.5 * span / cell + 0.02;
  float speck = 1.0 - smoothstep(0.25 - edge, 0.25 + edge, length(q - i - centre));
  // A fifth lit; the speck's area is 0.196 of the cell: 25.5 times its strength's mean of 1.
  return mix(1.0, step(0.8, h) * speck * 25.5 * (0.5 + fract(h * 37.7)), near);
}
float cfwGrain(vec2 p) {
  float span = max(cfwSpan.x, cfwSpan.y);
  return 0.5 * (cfwGrainLayer(p, 0.004, span) + cfwGrainLayer(p + 0.37, 0.01, span));
}
// The albedo at world point p with world normal n, wet, under water and under snow; sets cfwPuddle,
// cfwWet, cfwSnowy, cfwFade and cfwSpeck. drain: where water runs to (0 nowhere, 1 the gutters, 2
// the foot of walls, 3 a roof's edges); pool: the water line when the puddles are full (0: none);
// dark: the albedo wet, over dry; cleared: 1 where snow is cleared; trodden: the share of covered
// snow trodden grey; holds: the normal's upward share from which snow lies whole; paved: takes water
// (0 to 1); snowable: holds snow.
vec3 cfwSurface(vec3 albedo, vec3 p, vec3 n, float drain, float pool, float dark, float cleared, float trodden, float holds, float paved, float snowable) {
  cfwSpan = fwidth(p.xz);
  // Reflections give way where a pixel spans more than a few decimetres of ground (its footprint's
  // side), far off or at a grazing view from high: there only the wet albedo is left.
  cfwFade = 1.0 - smoothstep(0.2, 0.7, sqrt(cfwSpan.x * cfwSpan.y));
  float takes = paved * smoothstep(0.2, 0.6, n.y);
  float up = snowable * smoothstep(holds - 0.4, holds, n.y);
  bool snows = surfSnow > 0.0 && up > 0.0;
  // Cleared paving under snow is wet: what traffic, feet and salt leave of it.
  float wetting = max(surfWet, cleared * surfSnow);
  bool pools = pool > 0.0 && surfPuddle > 0.0 && n.y > 0.96;
  vec4 field = drain > 0.5 && (pools || (snows && cleared > 0.5)) ? cfwField(p.xz) : vec4(0.0);
  float hollow = field.a * (drain < 1.5 ? 1.0 - field.r : drain < 2.5 ? field.g : 1.0 - field.g);
  // Each part only while it lies and where it can: walls, grass and water skip the noise.
  if (wetting > 0.0 && takes > 0.0) {
    // Soaked paving (over 0.9) is wet whatever its relief: the noise only where puddles may stand
    // or the paving is still wetting or drying.
    if (pools || wetting < 0.9) {
      float relief = cfwRelief(p.xz);
      if (pools) {
        float lie = hollow + ${puddleWeights.broad.toFixed(2)} * (cfwNoise(p.xz / 9.0 + 41.0) - 0.5) + ${(puddleWeights.relief / 0.133).toFixed(4)} * (relief - 0.5);
        // What lies changes by about 0.9 a metre: the relief's share, the broad noise's, the hollow's.
        float aa = 0.45 * (cfwSpan.x + cfwSpan.y) + 0.002;
        float line = mix(1.6, pool, surfPuddle);
        cfwPuddle = paved * smoothstep(0.96, 0.99, n.y) * smoothstep(line - aa, line + aa, lie);
      }
      cfwWet = takes * smoothstep(relief - 0.15, relief + 0.15, wetting * 1.45 - 0.15);
    } else cfwWet = takes;
    cfwSpeck = cfwWet > cfwPuddle && cfwFade > 0.0 ? cfwGrain(p.xz) : 1.0;
    // Cleared paving under snow is slush-wet and dirty: darker again.
    albedo *= mix(1.0, dark, cfwWet) * mix(1.0, 0.3, cfwPuddle) * mix(1.0, 0.7, cleared * surfSnow);
  }
  if (snows) {
    if (cleared > 0.5) {
      // Slush where the plough and the shovels leave it: along the kerb, at a walk's margins.
      float margin = field.a * (drain < 1.5 ? 1.0 - field.r : 1.0 - field.b);
      float slush = smoothstep(0.3, 0.42, margin + 0.22 * (cfwNoise(p.xz / 1.7 + 7.0) - 0.5));
      cfwSnowy = up * surfSnow * slush * (0.5 + 0.5 * cfwNoise(p.xz / 0.5 + 3.0));
      albedo = mix(albedo, vec3(0.5, 0.52, 0.55), cfwSnowy);
    } else {
      // Even from the first dusting: whole by a third of the fall, the noise only breaking the
      // first tenth; it shades it a little.
      float thin = cfwNoise(p.xz / 6.0 + 3.3);
      cfwSnowy = up * smoothstep(0.0, 0.35, surfSnow - 0.1 * thin);
      vec3 snow = vec3(0.83, 0.86, 0.9) * (0.95 + 0.1 * cfwNoise(p.xz / 1.9 + 11.0));
      albedo = mix(albedo, snow * mix(1.0, 0.72, trodden * paved), cfwSnowy);
    }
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
// The share of the sky reflected toward v. Standing water: Schlick's Fresnel for water, as
// TASK-512's river, at least 4% and at most a half, so a grazing view sees dark water showing the
// sky. Wet paving: Fresnel's up to a fifth, at a third, a third of it in its grains' specks (the
// lights' glints are all in them, cfwShine). Both give way as a pixel spans more ground.
float cfwReflectance(vec3 n, vec3 v) {
  float f = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  float pond = clamp(f, 0.04, 0.5);
  float grains = min(f, 0.2) * 0.33 * mix(1.0, cfwSpeck, 0.3);
  return min(cfwFade * (cfwPuddle * pond + (1.0 - cfwPuddle) * cfwWet * grains), 1.0);
}
// How much of a light's glint the surface shows: all of it on standing water, wet paving's in its
// specks, both faded with distance.
float cfwShine() { return cfwFade * (cfwPuddle + (1.0 - cfwPuddle) * cfwWet * 0.5 * cfwSpeck); }
// GGX's alpha: broad on wet paving, narrow on still water, wider while rain rings it.
float cfwRoughness() { return mix(0.25, mix(0.05, 0.1, surfRain), cfwPuddle); }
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
  return min(a2 / (3.14159265 * d * d) * fresnel * visibility, 60.0);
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
  return `cfwSurface(${albedo}, ${p}, ${n}, ${drainCode[r.drain].toFixed(1)}, ${r.pool.toFixed(3)}, ${r.dark.toFixed(3)}, ${r.cleared ? '1.0' : '0.0'}, ${r.trodden.toFixed(3)}, ${(r.holds ?? 0.85).toFixed(2)}, ${takesWater}, ${snowable})`;
}

/** The surroundings' paved share and water, from their surface (context.ts's `surfaceIndex`: 4
 * pavement, 6 hard land use, 7 open water, TASK-513's) and their colour (the drawn styles'
 * `sBlue`). */
const surroundingsGlsl = `
#ifdef CF_SURFACES
float cfwPaved = abs(vSurfaceIndex - 4.0) < 0.5 || abs(vSurfaceIndex - 6.0) < 0.5 ? 1.0 : 0.0;
float cfwOpenWater = step(6.5, vSurfaceIndex) * step(vSurfaceIndex, 7.5);
#else
float cfwPaved = 0.0;
float cfwOpenWater = 0.0;
#endif
#ifdef USE_COLOR
float cfwWater = max(cfwOpenWater, smoothstep(0.02, 0.07, vColor.b - vColor.r) * (1.0 - smoothstep(0.02, 0.06, vColor.g - max(vColor.r, vColor.b))));
#else
float cfwWater = cfwOpenWater;
#endif`;

/** Land cover's own weather (land-cover.ts's `coverWeatherGlsl`) on a surroundings' albedo
 * `albedo` at world point `p`: declares `cfwAlbedo`, soaked, and `cfwCoverHold`, the share a snow
 * covers, for `surfaceCall`; other grass darkens wet as a lawn does, the rest keeps its own. */
export const coverWeatherCall = (albedo: string, p: string) => `
  // Grass of no land cover kind (a lawn's surface, a bank): darker wet, as a lawn's kind.
  vec3 cfwGrassWet = ${albedo} * (1.0 - 0.15 * surfWet * smoothstep(0.02, 0.06, ${albedo}.g - max(${albedo}.r, ${albedo}.b)));
#if defined( CF_COVER ) && defined( CF_SURFACES )
  bool cfwCover = vSurfaceIndex > ${(COVER_SURFACE - 0.5).toFixed(1)};
  vec3 cfwAlbedo = cfwCover ? cfCoverRain(${albedo}, vSurfaceIndex, ${p}.xz) : cfwGrassWet;
  float cfwCoverHold = cfwCover ? cfCoverSnow(vSurfaceIndex, ${p}.xz) : 1.0;
#else
  vec3 cfwAlbedo = cfwGrassWet;
  float cfwCoverHold = 1.0;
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
#ifdef CF_COVER
${coverWeatherGlsl}
#endif
#ifndef CF_DRAWN
vec3 cfwWorld, cfwN;
void RE_Direct_Wet( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Lambert( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float shine = cfwShine();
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
  ${surroundings ? coverWeatherCall('diffuseColor.rgb', 'cfwWorld') : ''}
  diffuseColor.rgb = ${surroundings ? surfaceCall(kind, 'cfwAlbedo', 'cfwWorld', 'cfwUp', 'cfwPaved', '(1.0 - cfwWater) * cfwCoverHold') : surfaceCall(kind, 'diffuseColor.rgb', 'cfwWorld', 'cfwUp')};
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
    // Wet paving's specks take the horizon's light; standing water the whole sky's model, darkened
    // as water over asphalt is.
    vec3 cfwR = reflect( -cfwV, cfwN );
    cfwR.y = abs( cfwR.y );
    outgoingLight = mix( outgoingLight, cfwPuddle > 0.0 ? 0.85 * skyColour( normalize( cfwR ) ) : skyHorizon, cfwK );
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
