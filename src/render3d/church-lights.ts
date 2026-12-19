import { Color, Float32BufferAttribute, type BufferGeometry } from 'three';
import { kelvinToHex } from '../render/lighting';

// TASK-521: churches floodlit at night, as European towns light them: warm white projectors on the
// ground at the foot of the walls, aimed up and grazing the stone, brightest at the base and fading
// up the wall, and narrower beams that carry the tower and spire softly to the top. No lights and
// no shadow maps: a term in the building shader from each fragment's height above the church's
// ground, the face's tilt and its place along the wall. It is compiled in only while it is dark
// (`CHURCH_LIGHTS`, set with the lit windows by `setBuildingLights`), so the day's program is the
// one before. Under the same define, a church's windows glow softly and warmly from inside rather
// than as an office's grid of lit rooms.

/** The projectors' colour temperature: warm white, as the sodium-to-LED retrofits of the 2010s and
 * 2020s chose for stone (2700 to 3000 K). */
export const FLOOD_KELVIN = 3000;

/** How strongly a church is floodlit, 0 to 1, from its OSM `building` value, its tallest part and
 * its footprint: cathedrals, basilicas and landmark churches (a 40 m tower or 1,200 m² of nave)
 * fully, a parish church at 0.65, a chapel (or a church under 180 m², as `facadeKind` reads one)
 * at 0.3; anything else not at all. */
export function floodLevel(sub: string | undefined, heightM: number, areaM2: number) {
  if (sub === 'cathedral' || sub === 'basilica') return 1;
  if (sub === 'chapel' || (sub === 'church' && areaM2 < 180)) return 0.3;
  if (sub !== 'church') return 0;
  return heightM >= 40 || areaM2 >= 1200 ? 1 : 0.65;
}

/** Marks a church piece for the floodlight: its own `floodInfo` attribute carries the ground's
 * height under the building (`base`, m) and its level. It is not `uv`, which carries the Model
 * city's wall style (TASK-543, context.ts `windowInfo`). Other buildings have none (`merged` gives
 * them zeros); the shader reads it only where the facade kind is a church's. */
export function floodlit(geometry: BufferGeometry, base: number, level: number) {
  if (level <= 0) return geometry;
  const count = geometry.getAttribute('position').count;
  const info = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    info[i * 2] = base;
    info[i * 2 + 1] = level;
  }
  geometry.setAttribute(FLOOD_ATTRIBUTE, new Float32BufferAttribute(info, 2));
  return geometry;
}

/** The attribute `floodlit` sets. */
export const FLOOD_ATTRIBUTE = 'floodInfo';

/** Whether a packed facade (`facade.x`, kind + 0.9 x variant) is a church's or a chapel's, as the
 * shaders test it: a stone office reaches 3.9, a church starts at 4. */
export const CHURCH_FROM = 3.95;

/** The floodlight on a church's face, relative to its foot's, as the shader computes it (`cfFlood`):
 * `h` metres above the church's ground, `up` the face normal's upward component, `d` metres along
 * the wall from the nearest projector (undefined: the mean across the spacing, as on a roof). */
export function floodFalloff(h: number, up: number, d?: number) {
  h = Math.max(h, 0);
  const foot = 1 / (1 + (h * h) / (FOOT_M * FOOT_M));
  const w = 0.8 + 0.45 * h;
  const cone =
    d === undefined
      ? Math.min(1, (w * Math.sqrt(Math.PI)) / SPACING_M)
      : Math.exp(-(d * d) / (w * w));
  const tower = d === undefined ? SPIRE : TOWER;
  const face = 1 + (0.15 - 1) * smoothstep(0.2, 0.7, up);
  return ((0.55 + 0.45 * cone) * foot + tower * (1 - foot)) * face;
}
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** The height over which the ground projectors' light halves, m. */
const FOOT_M = 10;
/** The projectors' spacing along a wall, m: about one to a bay. */
const SPACING_M = 6;
/** The tower beams' share of the foot's light on a wall, taking over as the ground projectors'
 * falls off, so the tower is lit evenly to the top... */
const TOWER = 0.3;
/** ...and on a roof or spire, which narrow beams from the tower's galleries pick out. */
const SPIRE = 0.45;

const linear = (hex: number) => new Color(hex).convertSRGBToLinear();
const glsl = (c: Color) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
/** A church window's glow, times the windows' glow: candle-warm, softer than a lit room's. */
export const CHURCH_GLASS = glsl(linear(0xffb468).multiplyScalar(0.22));
/** Standard's floodlight on the albedo at the foot of a wall, full level. */
export const STANDARD_FLOOD = '0.5';
/** The projectors' colour as the picture shows it: 3000 K over a night photograph's white of
 * 4000 K (von Kries, channel by channel), so warm stone rather than an orange glare. */
export function floodColour() {
  const warm = linear(kelvinToHex(FLOOD_KELVIN)),
    white = linear(kelvinToHex(4000));
  return new Color(warm.r / white.r, warm.g / white.g, warm.b / white.b);
}
export const floodUniforms = {
  /** The projectors' level: the street lamps' (0 by day). */
  floodLevel: { value: 0 },
  floodColour: { value: floodColour() },
};

/** Vertex declarations and code (after `begin_vertex`), under CHURCH_LIGHTS. `facade` is declared
 * here; the drawn styles' seeded variants declare it only without the define (style-pass.ts). */
export const floodVertexHead = `#ifdef CHURCH_LIGHTS
attribute vec4 facade;
attribute vec2 floodInfo;
varying float vFloodY;
flat varying float vFloodLevel;
flat varying vec4 vChurch;
#endif
`;
export const floodVertex = `#ifdef CHURCH_LIGHTS
vFloodY = (modelMatrix * vec4(transformed, 1.0)).y - floodInfo.x;
vFloodLevel = facade.x > ${CHURCH_FROM} ? floodInfo.y : 0.0;
vChurch = facade;
#endif`;

/** Fragment declarations, under CHURCH_LIGHTS: `cfFlood` (floodFalloff on the GPU) and
 * `cfFloodLight`, the projectors' light on this fragment (linear, times the albedo); and
 * `cfChurchWindow`, a lancet window's mask on a church's wall for the styles that draw none of
 * their own (bays of 5.6 m, 3.6 m in a chapel, fitted to the wall's segment, a tier every 15 m). */
export const floodFragmentHead = `#ifdef CHURCH_LIGHTS
uniform float floodLevel;
uniform vec3 floodColour;
varying float vFloodY;
flat varying float vFloodLevel;
flat varying vec4 vChurch;
float cfFlood(float h, float up, float along, bool wall) {
  h = max(h, 0.0);
  float foot = 1.0 / (1.0 + h * h / ${(FOOT_M * FOOT_M).toFixed(1)});
  float w = 0.8 + 0.45 * h;
  float mean = min(1.0, w * 1.7725 / ${SPACING_M.toFixed(1)});
  float d = abs(fract(along / ${SPACING_M.toFixed(1)}) - 0.5) * ${SPACING_M.toFixed(1)};
  // Each projector's cone, widening up the wall; its mean where the spacing is under a few pixels.
  float cone = wall ? mix(exp(-d * d / (w * w)), mean, smoothstep(0.4, 1.5, fwidth(along))) : mean;
  // The tower's beams take over as the ground projectors' light falls off.
  float tower = wall ? ${TOWER.toFixed(2)} : ${SPIRE.toFixed(2)};
  float face = mix(1.0, 0.15, smoothstep(0.2, 0.7, up));
  return ((0.55 + 0.45 * cone) * foot + tower * (1.0 - foot)) * face;
}
vec3 cfFloodLight(float up, float along, bool wall) {
  if (vFloodLevel <= 0.0) return vec3(0.0);
  return floodColour * (floodLevel * vFloodLevel * cfFlood(vFloodY, up, along, wall));
}
float cfChurchWindow(float u, float y, float aa) {
  bool chapel = vChurch.x > ${CHURCH_FROM + 1};
  float segL = max(vChurch.w, 0.01), wallH = vChurch.y;
  float nb = floor(segL / (chapel ? 3.6 : 5.6) + 0.5);
  float bu = (u - vChurch.z) / segL * max(nb, 1.0), bw = segL / max(nb, 1.0);
  float x = (fract(bu) - 0.5) * bw;
  float plinth = chapel ? 0.6 : 1.1, eaves = wallH - (chapel ? 0.45 : 0.9);
  float usable = max(eaves - plinth, 0.5);
  float tiers = max(1.0, floor(usable / 15.0 + 0.6)), th = usable / tiers;
  float ly = y - plinth - clamp(floor((y - plinth) / th), 0.0, tiers - 1.0) * th;
  float ww = chapel ? min(0.42 * bw, 1.0) : min(0.4 * bw, 2.4), hw = 0.5 * ww;
  float sill = chapel ? min(1.0, 0.25 * th) : min(2.2, 0.22 * th);
  float spring = th - (chapel ? 0.45 : 1.1) - (chapel ? hw : 0.866 * ww);
  float arch = chapel ? length(vec2(x, ly - spring)) - hw : length(vec2(abs(x) + hw, ly - spring)) - ww;
  float d = max(ly < spring ? abs(x) - hw : arch, sill - ly);
  return (1.0 - smoothstep(-aa, aa, d)) * step(0.5, nb) * step(3.0, wallH) * step(y, eaves) * step(plinth, y);
}
#endif
`;
