import {
  BackSide,
  BoxGeometry,
  BufferGeometry,
  Color,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  Frustum,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Scene,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type DepthTexture,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { pointInPolygon } from '../geo/polyline';
import type { ContextFeature } from '../schema';
import type { Season, SceneLight } from '../render/lighting';
import { centroid, structureOutlines } from '../render/structures';
import type { Vec2 } from '../geo/vec2';
import { tagTopM } from './roofs';
import { pixelScale } from './airfield-lights';
import { cloudColors, sharedNoise } from './clouds';
import type { Weather } from './effects';
import type { StructureInstance } from './structures';
import { weatherBalance } from './weather';

// Plumes over chimneys and cooling towers, in the model city only (looks' `extras.plumes`):
// animated volumes of water vapour, purely visual.
//
// Emitters (`plumeEmitters`). Whether a plant runs is rarely mapped, so the rule is a best guess:
// - a cooling tower emits unless it is idle (importers/osm/structures.ts: tagged disused,
//   abandoned or historic; a demolished one is not imported at all): one left standing mostly
//   still works, and a natural-draft tower's plume is the plant's landmark;
// - a chimney emits if it is not idle and stands in industrial land use (a power plant or works
//   is mapped so) or is at least 100 m tall (only plants build such stacks); a house's or a
//   bakery's chimney is no mapped structure, and a short one outside industry is taken as cold;
//   a chimney or cooling tower mapped as a building or a building's part (`structure_chimney`,
//   `structure_cooling_tower`: Staudinger's working 195 m stack, Höchst's cooling cells) by the
//   same rule, from its top, at its outline's centre and width.
// Both give off water vapour: a cooling tower's from its rim, wide and slow; a chimney's from its
// narrow top, a thinner, shorter plume (flue gas is washed, what shows is its moisture).
//
// The plume (`plumeShape`, and the same functions in the shader), in a frame at the outlet with
// x downwind, y up and z across the wind:
// - the centreline rises by Briggs' two-thirds law, Δh = 1.6 F^⅓ x^⅔ / U, with the buoyancy
//   flux F = g w r² ΔT/T of the outlet, and levels out smoothly at Briggs' final rise for a
//   neutral day (x* = 34 F^0.4), half of it under fog's stable air; a lid (a cloud deck's base,
//   or the top of fog's inversion, 300 m) stops it below, where it spreads flat;
// - its width grows with the distance travelled, σ = 0.7 r₀ + k s (a Gaussian plume's linear
//   spread), k with the wind's turbulence; across it the density falls as a Gaussian, and along
//   it as the vapour mixes into drier air, gone by the visible length L;
// - inverted Worley billows (clouds.ts's noise) ride downwind at the wind's speed and eat the
//   edges, more with distance, so the plume breaks into puffs that drift off and fade.
// Weather (`plumeWeather`): a plume shows as long as the air stays near saturation, so its
// visible length and density follow the humidity (the preset) and the cold (the season and
// snow): a warm, dry, sunny day leaves a stub, rain, snow and fog a long white trail; strong
// wind tears it and bends it low (the rise falls as 1/U).
//
// Drawing (`Plumes`): after the styled scene, into a half-resolution target clipped by the frame's
// depth, one draw a plume. The nearest few plumes large enough on screen are marched: the box's
// back faces, each pixel's ray through the density, lit by the sun through the plume (two samples
// toward it) and by the sky from above. The rest, and all of them on the Low preset, are ribbons:
// a strip along the centreline turned to face the camera, with the same density across it and
// the same billows. Both write the sunlight and skylight scattered toward the eye, the distance
// and the opacity, as clouds.ts does; the frame pass (style-pass.ts) composites them in the
// clouds' colours, nearly white (`plumeTuning`), fogging them at their own distance.

/** The look's knobs, in one place for tuning. */
export const plumeTuning = {
  /** The share of the sun's tint the vapour keeps; the rest is white light of the same level. */
  sunTint: 0.2,
  /** The skylight's tint at its own level: neutral, a touch cool. */
  skyTint: [0.97, 0.99, 1.03] as const,
  /** A chimney's plume against a tower's: its length per outlet diameter and its density. */
  chimneyLength: 2.5,
  chimneyDensity: 0.6,
  /** Under a lid the section spreads this much wider (in fog, `fogWide`) and `lidThin` as tall. */
  lidWide: 1.6,
  fogWide: 2.4,
  lidThin: 0.45,
  /** The wind's tearing never falls below this (in fog, `fogTurbulence`): billows still show. */
  turbulence: 0.1,
  fogTurbulence: 0.35,
  /** How much the plume breaks into puffs along its length, the billows' contrast (both more
   * with the wind's tearing) and how ragged its edge is. */
  breakup: 1,
  contrast: 1,
  ragged: 1,
  /** A plume is marched while its outlet is at least this many pixels across (a big tower's to
   * about 1.6 km), at most `marchedMax` of them, the nearest; the rest are ribbons. Within
   * `fadeBand` of the size either way both draw, cross-fading. */
  marchedPx: 40,
  marchedMax: 4,
  fadeBand: 0.25,
  /** A block of cooling cells: a plume a cell about `cellM` square, at most `cellsMax`, each from
   * a fan this share of the cell's width across, rising to `cellRise` of the block's height
   * before it bends. */
  cellM: 18,
  cellsMax: 8,
  cellFan: 0.35,
  cellRise: 1.5,
};

/** One chimney or cooling tower giving off vapour. World coordinates (x, z the map's x, y). */
export interface Emitter {
  kind: 'tower' | 'chimney';
  x: number;
  z: number;
  /** The ground under it and its outlet, world y, m. */
  ground: number;
  top: number;
  /** The outlet's radius, m. */
  radiusM: number;
  /** The most the plume rises over its outlet, m (a cooling cell's fan plume). */
  riseCapM?: number;
  /** Its stretch of the noise, 0 to 1: by default its place in the list `Plumes` is given (the
   * tiled view gives each the one its place in the whole list gives it). */
  seed?: number;
}

/** Chimneys at least this tall emit anywhere. */
const tallChimneyM = 100;

/** The kinds of building and part `structure_*` subs that emit (importers/osm/structures.ts R1
 * and R5: a chimney's or cooling tower's outline that is not round, or a building's part). */
const pieceKinds: Record<string, Emitter['kind']> = {
  structure_chimney: 'chimney',
  structure_cooling_tower: 'tower',
};

/** The emitters among the structures, and the chimneys and cooling towers mapped as buildings or
 * building parts (the rule above; an idle one's sub is `structure_<kind>_idle`, which does not
 * emit); `groundAt` gives a building's ground. */
export function plumeEmitters(
  instances: readonly StructureInstance[],
  features: readonly ContextFeature[],
  groundAt: (x: number, y: number) => number,
): Emitter[] {
  const candidates = instances.filter(
    (i) =>
      (i.structure.kind === 'cooling_tower' || i.structure.kind === 'chimney') &&
      i.structure.type !== 'idle',
  );
  // A round outline is drawn as its structure point, which emits already.
  const outlines = structureOutlines(features);
  const pieces: { kind: Emitter['kind']; ring: readonly Vec2[]; topM: number }[] = [];
  for (const f of features) {
    if (f.kind !== 'area' || f.class !== 'building') continue;
    for (const piece of [...(outlines.has(f) ? [] : [f]), ...(f.parts ?? [])]) {
      const kind = pieceKinds[piece.sub ?? ''];
      if (kind) pieces.push({ kind, ring: piece.rings[0]!, topM: tagTopM(piece) });
    }
  }
  if (!candidates.length && !pieces.length) return [];
  const industrial = features.filter(
    (f): f is Extract<ContextFeature, { kind: 'area' }> =>
      f.kind === 'area' && f.class === 'landuse' && f.sub === 'industrial',
  );
  const inIndustry = (p: Vec2) =>
    industrial.some(
      (a) => pointInPolygon(p, a.rings[0]!) && !a.rings.slice(1).some((h) => pointInPolygon(p, h)),
    );
  const emitters: Emitter[] = [];
  for (const i of candidates) {
    const s = i.structure;
    const tower = s.kind === 'cooling_tower';
    if (!tower && s.heightM < tallChimneyM && !inIndustry(i.pos)) continue;
    emitters.push({
      kind: tower ? 'tower' : 'chimney',
      x: i.pos.x,
      z: i.pos.y,
      ground: i.base,
      top: i.base + s.heightM,
      // A natural-draft tower's rim is about 0.6 of its base's width; a chimney's top, half.
      radiusM: tower ? 0.3 * s.diameterM : Math.max(1, 0.25 * s.diameterM),
    });
  }
  for (const { kind, ring, topM } of pieces) {
    const c = centroid(ring);
    if (!c || (kind === 'chimney' && topM < tallChimneyM && !inIndustry(c))) continue;
    const ground = Math.min(...ring.map((p) => groundAt(p.x, p.y)));
    const at = { ground, top: ground + topM };
    if (kind === 'tower' && !round(ring, c.area)) {
      for (const { x, z, radiusM } of coolingCells(ring))
        emitters.push({ kind, x, z, radiusM, ...at, riseCapM: (plumeTuning.cellRise - 1) * topM });
      continue;
    }
    emitters.push({
      kind,
      x: c.x,
      z: c.y,
      ...at,
      // A chimney's top is about half its foot, a natural-draft tower's rim 0.6 of it.
      radiusM: Math.max(1, (kind === 'tower' ? 0.6 : 0.5) * Math.sqrt(c.area / Math.PI)),
    });
  }
  return emitters;
}

/** Whether an outline of area `area` is round (a natural-draft tower's), as the importer's R2. */
function round(ring: readonly Vec2[], area: number) {
  let perimeter = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return ring.length >= 6 && (4 * Math.PI * area) / perimeter ** 2 >= 0.85;
}

/** A block of mechanical-draft cooling cells: cells about `cellM` square in rows along its long
 * axis (its outline's smallest box), a fan plume each (the caller caps its rise at `cellRise`
 * of the block's height). */
export function coolingCells(outline: readonly Vec2[]) {
  const [first, last] = [outline[0]!, outline[outline.length - 1]!];
  const ring = first.x === last.x && first.y === last.y ? outline.slice(0, -1) : outline;
  // The smallest box round it along one of its edges.
  let best = { area: Infinity, u: { x: 1, y: 0 }, u0: 0, u1: 0, v0: 0, v1: 0 };
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const edge = Math.hypot(q.x - p.x, q.y - p.y);
    if (edge < 1e-6) return;
    const u = { x: (q.x - p.x) / edge, y: (q.y - p.y) / edge };
    const along = ring.map((r) => r.x * u.x + r.y * u.y),
      across = ring.map((r) => r.y * u.x - r.x * u.y);
    const box = {
      u,
      u0: Math.min(...along),
      u1: Math.max(...along),
      v0: Math.min(...across),
      v1: Math.max(...across),
    };
    const area = (box.u1 - box.u0) * (box.v1 - box.v0);
    if (area < best.area - 1e-6) best = { area, ...box };
  });
  // Its long side along u.
  const long = best.u1 - best.u0 >= best.v1 - best.v0;
  const u = long ? best.u : { x: -best.u.y, y: best.u.x },
    v = { x: -u.y, y: u.x };
  const [u0, u1, v0, v1] = long
    ? [best.u0, best.u1, best.v0, best.v1]
    : [best.v0, best.v1, -best.u1, -best.u0];
  const length = u1 - u0,
    width = Math.max(1, v1 - v0);
  // Cells about `cellM` square: rows along the block, a row or two across it.
  const { cellM, cellsMax, cellFan } = plumeTuning;
  let nu = Math.max(1, Math.round(length / cellM)),
    nv = Math.max(1, Math.round(width / cellM));
  if (nu * nv > cellsMax) {
    const k = Math.sqrt(cellsMax / (nu * nv));
    nv = Math.max(1, Math.floor(nv * k));
    nu = Math.max(1, Math.floor(cellsMax / nv));
  }
  const radiusM = Math.max(1, cellFan * Math.min(length / nu, width / nv));
  return Array.from({ length: nu * nv }, (_, k) => {
    const a = u0 + ((Math.floor(k / nv) + 0.5) * length) / nu,
      b = v0 + (((k % nv) + 0.5) * width) / nv;
    return { x: u.x * a + v.x * b, z: u.y * a + v.y * b, radiusM };
  });
}

/** What the weather makes of a plume. */
export interface PlumeWeather {
  /** The visible length, in outlet diameters, of a cooling tower's plume. */
  lengthD: number;
  /** 0 to 1: how dense the vapour is. */
  density: number;
  /** 0 to 1: how much the wind tears it. */
  turbulence: number;
  /** The final rise's share of a neutral day's. */
  stability: number;
  /** The lid's height above the ground, m (a cloud deck's base, fog's inversion), or none; and
   * how much wider the section spreads under it. */
  lidM: number | null;
  lidWide: number;
  windMs: number;
  windFromDeg: number;
}

const cold: Record<Season, number> = { winter: 1, autumn: 0.4, spring: 0.4, summer: 0 };

/** The weather's plume: its humidity from the preset's sky, rain, snow and fog; its cold from the
 * season and snow; its turbulence from the wind. */
export function plumeWeather(weather: Weather, season: Season): PlumeWeather {
  const fog = !weather.clouds && weather.visibilityM < 1000;
  const deck = !!weather.clouds && weather.clouds.genus !== 'cumulus';
  const [lengthD, density] =
    weather.precipitation === 'snow'
      ? [18, 1]
      : weather.precipitation === 'rain'
        ? [12, 0.9]
        : fog
          ? [14, 0.95]
          : deck
            ? [8, 0.75]
            : weather.clouds
              ? [4, 0.55]
              : [2.5, 0.35];
  const chill = weather.precipitation === 'snow' || weather.snowCover > 0 ? 1 : cold[season];
  const wind = Math.min(1, Math.max(0, (weather.windMs - 2) / 8));
  return {
    // Cold air holds little moisture: the vapour stays visible longer; wind mixes it away.
    lengthD: lengthD * (1 + 0.8 * chill) * (1 - 0.35 * wind),
    density: density + 0.25 * chill * (1 - density),
    turbulence: Math.max(wind, fog ? plumeTuning.fogTurbulence : plumeTuning.turbulence),
    stability: fog ? 0.5 : 1,
    lidM: fog ? 300 : (weather.clouds?.baseM ?? null),
    lidWide: fog ? plumeTuning.fogWide : plumeTuning.lidWide,
    windMs: weather.windMs,
    windFromDeg: weather.windFromDeg,
  };
}

/** One plume's shape, as the shaders draw it. */
export interface PlumeShape {
  /** Downwind, a unit vector in the world's x, z. */
  axis: [number, number];
  /** The wind at the outlet, m/s (at least 1). */
  windMs: number;
  /** Briggs' coefficient: the rise is `riseA` x^⅔ near the outlet. */
  riseA: number;
  /** The final rise, m (under the lid). */
  riseM: number;
  /** Whether the lid holds the rise down, and how much wider the section spreads under it. */
  capped: boolean;
  lidWide: number;
  radiusM: number;
  /** The visible length along the plume, m. */
  lengthM: number;
  /** The width's growth, σ per metre along. */
  spread: number;
  density: number;
  turbulence: number;
  /** The box round it, in its frame: x downwind, y up, z across, from the outlet. */
  min: [number, number, number];
  max: [number, number, number];
}

const g = 9.81;

/** The centreline's rise at `x` m downwind. */
export function riseAt(shape: Pick<PlumeShape, 'riseA' | 'riseM'>, x: number) {
  const { riseA: a, riseM: h } = shape;
  return h * (1 - Math.exp((-a * Math.max(x, 0) ** (2 / 3)) / h));
}

/** The plume of `e` in the weather `w`. */
export function plumeShape(e: Emitter, w: PlumeWeather): PlumeShape {
  const tower = e.kind === 'tower';
  const r = e.radiusM;
  // The wind at the outlet: the roof-height wind by the power law (exponent 0.2).
  const U = Math.max(1, w.windMs * Math.max(1, (e.top - e.ground) / 20) ** 0.2);
  // Buoyancy flux, m⁴/s³: a tower's warm, saturated air leaves at about 4 m/s, some 4% warmer
  // than the air outside; a chimney's flue gas at about 15 m/s and 20% warmer.
  const F = g * r * r * (tower ? 4 * 0.04 : 15 * 0.2);
  const riseA = (1.6 * Math.cbrt(F)) / U;
  const xStar = F >= 55 ? 34 * F ** 0.4 : 14 * F ** 0.625;
  const final = riseA * (3.5 * xStar) ** (2 / 3) * w.stability;
  const lid = w.lidM === null ? Infinity : w.lidM + e.ground - e.top - 10;
  // A cooling cell's fan plume rises only a little over its block (`riseCapM`).
  const riseM = Math.min(e.riseCapM ?? Infinity, Math.max(20, Math.min(final, lid)));
  const capped = lid < final;
  // A chimney's plume is shorter and thinner for its size: it is a jet of little vapour.
  const lengthM = 2 * r * w.lengthD * (tower ? 1 : plumeTuning.chimneyLength);
  const spread = 0.1 + 0.08 * w.turbulence;
  const toward = ((w.windFromDeg + 180) * Math.PI) / 180;
  const shape: PlumeShape = {
    // North is −z (the map's y points south).
    axis: [Math.sin(toward), -Math.cos(toward)],
    windMs: U,
    riseA,
    riseM,
    capped,
    lidWide: w.lidWide,
    radiusM: r,
    lengthM,
    spread,
    density: w.density * (tower ? 1 : plumeTuning.chimneyDensity),
    turbulence: w.turbulence,
    min: [0, 0, 0],
    max: [0, 0, 0],
  };
  // The box: out to where the centreline has run the visible length, as wide as the widest
  // section allows (2.5 σ, flatter and wider under a lid).
  let x = 0;
  while (x < lengthM && Math.hypot(x, riseAt(shape, x)) < lengthM) x += lengthM / 64;
  const sigma = 0.7 * r + spread * lengthM;
  const wide = capped ? w.lidWide : 1,
    flat = capped ? plumeTuning.lidThin : 1;
  const top = riseAt(shape, x);
  shape.min = [-1.5 * r - sigma, -1.5 * r, -2.5 * sigma * wide];
  shape.max = [x + 2.5 * sigma, top + 2.5 * sigma * flat, 2.5 * sigma * wide];
  return shape;
}

/** `n + 1` points along the centreline, evenly by the distance along it: [x, rise, s] each. */
export function centreline(shape: PlumeShape, n: number) {
  const fine = 512;
  const xs: number[] = [],
    hs: number[] = [],
    ss: number[] = [];
  const xEnd = shape.max[0];
  for (let i = 0; i <= fine; i++) {
    const x = (xEnd * i) / fine;
    xs.push(x);
    hs.push(riseAt(shape, x));
    ss.push(i ? ss[i - 1]! + Math.hypot(x - xs[i - 1]!, hs[i]! - hs[i - 1]!) : 0);
  }
  const points: [number, number, number][] = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = Math.min((shape.lengthM * k) / n, ss[fine]!);
    while (j < fine - 1 && ss[j + 1]! < s) j++;
    const t = (s - ss[j]!) / Math.max(1e-6, ss[j + 1]! - ss[j]!);
    points.push([xs[j]! + (xs[j + 1]! - xs[j]!) * t, hs[j]! + (hs[j + 1]! - hs[j]!) * t, s]);
  }
  return points;
}

// The uniforms both draws share, and the section.
const common = `
precision highp sampler3D;
uniform sampler3D plumeNoise;
uniform sampler2D plumeDepth;
uniform mat4 plumeProjectionInverse;
uniform vec2 plumeTarget;
uniform vec3 plumeSun;
uniform float plumeTime;
// Per plume: the outlet, the downwind axis, the box in the plume's frame, the shape (Briggs'
// coefficient, final rise, outlet radius, visible length), the look (spread, density, turbulence,
// the lid's widening or 0 without a lid), the wind and a seed.
uniform vec3 plumeOrigin;
uniform vec2 plumeAxis;
uniform vec3 plumeMin, plumeMax;
uniform vec4 plumeShape, plumeLook;
uniform float plumeWind, plumeSeed;
// The look's break-up, billow contrast and ragged edge (plumeTuning); this draw's share of the
// plume while it cross-fades between march and ribbon.
uniform vec3 plumeBreak;
uniform float plumeFade;

// The section's σ across (x) and up (y) at s along, its centreline h over the outlet.
vec2 section(float s, float h) {
  float sigma = 0.7 * plumeShape.z + plumeLook.x * s;
  // Under the lid the plume spreads flat.
  float capped = step(0.5, plumeLook.w) * smoothstep(0.7, 1.0, h / plumeShape.y);
  return sigma * vec2(mix(1.0, plumeLook.w, capped), mix(1.0, LID_THIN, capped));
}`;

// The fragment shaders': the scene's depth, the billows and the light.
const fragmentCommon = `
${common}
// The scene's surface along this pixel's ray, m from the camera.
float surfaceDistance() {
  vec2 uv = gl_FragCoord.xy / plumeTarget;
  vec4 view = plumeProjectionInverse * vec4(uv * 2.0 - 1.0, texture2D(plumeDepth, uv).x * 2.0 - 1.0, 1.0);
  return length(view.xyz / view.w);
}
// The last vapour's billow, 0 to 1: the light shades the billows' hollows a little.
float billows = 0.5;
// The vapour at v and w σ from the centreline (up and across) at s along, in the section sg,
// times the outlet's and the lid's mask: the Gaussian with its edge warped ragged by eddies of
// the plume's own size, thinned by the dilution and evaporation, shaped by billows riding
// downwind that grow with the plume and a slower set rolling through them, and broken along its
// length into puffs that drift off.
float vapour(float v, float w, float s, vec2 sg, float mask) {
  float r = plumeShape.z, L = plumeShape.w, turb = plumeLook.z;
  float scale = 3.0 * r + 0.2 * s, drift = s - plumeTime * plumeWind;
  vec3 at = vec3(drift, v * sg.y, w * sg.x);
  float billow = textureLod(plumeNoise, at / scale + plumeSeed, 0.0).g;
  vec2 roll = textureLod(plumeNoise, (at + vec3(0.4 * plumeTime * plumeWind, 0.0, 0.0)) / (2.0 * scale) + plumeSeed + 0.37, 0.0).rg;
  vec2 warp = (roll - vec2(0.5, 0.45)) * 2.0 * plumeBreak.z * (0.6 + turb) * smoothstep(0.0, 4.0 * r, s);
  float g = exp(-0.5 * ((v + warp.x) * (v + warp.x) + (w + warp.y) * (w + warp.y))) * mask;
  float d = g * pow(0.7 * r / (0.7 * r + plumeLook.x * s), 0.7) * (1.0 - smoothstep(0.3 * L, L, s));
  float puff = textureLod(plumeNoise, vec3(drift / (3.0 * scale), plumeSeed, 0.5 + 0.5 * plumeSeed), 0.0).r;
  d *= mix(1.0, smoothstep(0.4, 0.56, puff), min(1.0, plumeBreak.x * (0.8 + 0.4 * turb)) * smoothstep(0.1 * L, 0.4 * L, s));
  float n = clamp((mix(billow, roll.x, 0.35) - 0.29) / 0.4, 0.0, 1.0);
  billows = n;
  float c = clamp(plumeBreak.y * (0.4 + turb), 0.0, 1.0);
  float erosion = mix(0.2, 0.8, smoothstep(0.05 * L, 0.8 * L, s)) * (0.7 + 0.6 * turb) * (0.6 + 1.4 * (1.0 - g));
  // The billows shape the body too, not only its edges.
  return clamp(d * mix(mix(0.7, 0.2, c), mix(2.0, 3.0, c), n) - (1.0 - n) * erosion, 0.0, 1.0);
}
// Henyey-Greenstein, g = 0.6, over a flat part: brighter toward the sun.
float phaseOf(vec3 rd) {
  return 0.7 + 0.5 * 0.64 / pow(1.36 - 1.2 * dot(rd, plumeSun), 1.5);
}
// Extinction at full density, per metre: the core is opaque within about its radius.
float extinction() { return 2.5 * plumeLook.y / plumeShape.z; }`;

const marchVertex = `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const marchShader = `
${fragmentCommon}
varying vec3 vWorld;

float rise(float x) {
  return plumeShape.y * (1.0 - exp(-plumeShape.x * pow(max(x, 0.0), 0.6667) / plumeShape.y));
}
float riseSlope(float x) {
  x = max(x, 0.25);
  return exp(-plumeShape.x * pow(x, 0.6667) / plumeShape.y) * plumeShape.x * 0.6667 * pow(x, -0.3333);
}
// Where the centreline reaches the height y (below its final rise).
float riseInverse(float y) {
  y = clamp(y, 0.0, plumeShape.y * 0.98);
  return pow(-plumeShape.y * log(1.0 - y / plumeShape.y) / plumeShape.x, 1.5);
}

// The vapour's density at p (the plume's frame), 0 to 1; s the distance along it, v the height
// over its centreline in its section, over the section's σ.
float density(vec3 p, out float s, out float v) {
  // The nearest point of the centreline: from the guess of the point's own distance downwind or
  // the height it is at, three Newton steps on the squared distance.
  float x = max(max(p.x, riseInverse(p.y)), 0.0);
  for (int i = 0; i < 3; i++) {
    float h = rise(x), d = riseSlope(x);
    x = max(0.0, x - ((x - p.x) + (h - p.y) * d) / (1.0 + d * d));
  }
  float h = rise(x);
  s = length(vec2(x, h));
  float r = plumeShape.z;
  vec2 sg = section(s, h);
  v = sign(p.y - h) * length(vec2(p.x - x, p.y - h)) / sg.y;
  float w = p.z / sg.x;
  // Past 3.5 σ even the ragged edge holds nothing.
  if (v * v + w * w > 12.0 || s > plumeShape.w) return 0.0;
  // Nothing below the rim at the outlet, nor over the lid.
  float mask = mix(smoothstep(-0.3 * r, 0.2 * r, p.y), 1.0, smoothstep(r, 3.0 * r, s));
  if (plumeLook.w > 0.5) mask *= 1.0 - smoothstep(plumeShape.y - 0.2 * sg.y, plumeShape.y + sg.y, p.y);
  return vapour(v, w, s, sg, mask);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorld - ro);
  // The ray in the plume's frame, through its box, to the scene's surface.
  vec3 ex = vec3(plumeAxis.x, 0.0, plumeAxis.y), ez = vec3(-plumeAxis.y, 0.0, plumeAxis.x);
  vec3 o = ro - plumeOrigin;
  vec3 lo = vec3(dot(o, ex), o.y, dot(o, ez)), ld = vec3(dot(rd, ex), rd.y, dot(rd, ez));
  vec3 inv = 1.0 / (abs(ld) + 1e-6) * sign(ld + 1e-12);
  vec3 ta = (plumeMin - lo) * inv, tb = (plumeMax - lo) * inv;
  vec3 near = min(ta, tb), far = max(ta, tb);
  float t0 = max(max(max(near.x, near.y), near.z), 0.0);
  float t1 = min(min(min(far.x, far.y), far.z), surfaceDistance());
  if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = t0 + jitter * dt;
  vec3 sunL = vec3(dot(plumeSun, ex), plumeSun.y, dot(plumeSun, ez));
  float phase = phaseOf(rd);
  float sigmaE = extinction();
  float transmittance = 1.0;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    if (t >= t1 || transmittance < 0.02) break;
    vec3 p = lo + ld * t;
    float s, v;
    float d = density(p, s, v);
    if (d > 0.002) {
      float sigma = 0.7 * plumeShape.z + plumeLook.x * s;
      float s1, v1, s2, v2;
      float tau = (density(p + sunL * 0.5 * sigma, s1, v1) * 0.6
        + density(p + sunL * 1.5 * sigma, s2, v2)) * sigma * sigmaE * 0.3;
      // Light scattered many times carries far into the vapour: a white body, its shadow side
      // only a little darker.
      float sun = exp(-tau) * phase + 0.5 * exp(-0.2 * tau);
      // The sky's light from above: the top of the section brightest, its underside light grey.
      float sky = (0.85 + 0.45 * smoothstep(-1.2, 1.2, v)) * mix(0.8, 1.06, billows);
      float a = 1.0 - exp(-sigmaE * d * dt);
      sum += transmittance * a * vec3(sun, sky, t / 1000.0);
      transmittance *= 1.0 - a;
    }
    t += dt;
  }
  float alpha = (1.0 - transmittance) * plumeFade;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(sum * plumeFade, alpha);
}`;

// The ribbon: each vertex a point of the centreline (world), its direction, its distance along,
// its side and its rise; pushed out across, facing the camera, by 2.5 σ of the section.
const ribbonVertex = `
${common}
attribute vec3 tangent3;
attribute vec3 along;
varying vec3 vWorld;
varying vec3 vAlong;
void main() {
  vec3 t = normalize(tangent3);
  vec3 side = cross(t, normalize(position - cameraPosition));
  side = length(side) < 1e-4 ? vec3(-plumeAxis.y, 0.0, plumeAxis.x) : normalize(side);
  vec2 sg = section(along.x, along.z);
  // Seen from the side its height shows, from above its width.
  float sigma = mix(sg.x, sg.y, abs(side.y));
  vec3 p = position + side * along.y * 2.5 * sigma;
  vWorld = p;
  vAlong = vec3(along.x, along.y * 2.5, sigma);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const ribbonShader = `
${fragmentCommon}
varying vec3 vWorld;
varying vec3 vAlong;
void main() {
  float dist = length(vWorld - cameraPosition);
  if (dist > surfaceDistance()) discard;
  // u across in σ; the section's depth along the view, as the ribbon has none.
  float s = vAlong.x, u = vAlong.y, sigma = vAlong.z;
  float d = vapour(u, 0.0, s, vec2(sigma), 1.0);
  float a = (1.0 - exp(-extinction() * d * 1.2 * sigma * sqrt(max(0.0, 1.0 - u * u / 6.25)))) * plumeFade;
  if (a < 0.002) discard;
  float sun = (0.75 * phaseOf((vWorld - cameraPosition) / dist) + 0.45) * mix(0.85, 1.05, billows);
  gl_FragColor = vec4(a * vec3(sun, 1.1 * mix(0.8, 1.06, billows), dist / 1000.0), a);
}`;

/** Segments of a plume's ribbon. */
const ribbonSegments = 32;

const sphere = new Sphere(),
  frustum = new Frustum(),
  projScreen = new Matrix4(),
  outlet = new Vector3();

interface Plume {
  emitter: Emitter;
  shape?: PlumeShape;
  march: Mesh<BoxGeometry, ShaderMaterial>;
  ribbon: Mesh<BufferGeometry, ShaderMaterial>;
}

/** The plumes of a place's emitters, drawn in the model city. */
export class Plumes {
  private readonly scene = new Scene();
  private readonly plumes: Plume[];
  private readonly box = new BoxGeometry(1, 1, 1);
  private readonly target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
  });
  private readonly shared = {
    plumeNoise: { value: sharedNoise().texture },
    plumeDepth: { value: null as DepthTexture | null },
    plumeProjectionInverse: { value: new Matrix4() },
    plumeTarget: { value: new Vector2() },
    plumeSun: { value: new Vector3(0, 1, 0) },
    plumeTime: { value: 0 },
    plumeBreak: { value: new Vector3() },
  };
  /** The vapour's sunlight and skylight colours, linear. */
  readonly sun = new Vector3();
  readonly sky = new Vector3();
  private weatherKey = '';
  /** The plumes' clock, s: it runs while the simulation plays. */
  private clockS = 0;
  private frameMs = -Infinity;
  private readonly size = new Vector2();
  private readonly clearColor = new Color();
  /** How many plumes the last draw marched and drew as ribbons. */
  drawn = { marched: 0, ribbons: 0 };

  constructor(readonly emitters: readonly Emitter[]) {
    const blend = {
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
    } as const;
    const defines = { STEPS: 40, LID_THIN: plumeTuning.lidThin.toFixed(3) };
    this.plumes = emitters.map((emitter, i) => {
      const uniforms = {
        ...this.shared,
        plumeOrigin: { value: new Vector3(emitter.x, emitter.top, emitter.z) },
        plumeAxis: { value: new Vector2(1, 0) },
        plumeMin: { value: new Vector3() },
        plumeMax: { value: new Vector3() },
        plumeShape: { value: new Vector4() },
        plumeLook: { value: new Vector4() },
        plumeWind: { value: 1 },
        // Each plume its own stretch of the noise.
        plumeSeed: { value: emitter.seed ?? (i * 0.618034) % 1 },
      };
      const march = new Mesh(
        this.box,
        new ShaderMaterial({
          uniforms: { ...uniforms, plumeFade: { value: 1 } },
          defines,
          vertexShader: marchVertex,
          fragmentShader: marchShader,
          // The back faces: a camera in the box still marches it.
          side: BackSide,
          ...blend,
        }),
      );
      const ribbon = new Mesh(
        new BufferGeometry(),
        new ShaderMaterial({
          uniforms: { ...uniforms, plumeFade: { value: 1 } },
          defines,
          vertexShader: ribbonVertex,
          fragmentShader: ribbonShader,
          side: DoubleSide,
          ...blend,
        }),
      );
      for (const [mesh, name] of [
        [march, 'plume'],
        [ribbon, 'plume ribbon'],
      ] as const) {
        mesh.name = `${name} ${emitter.kind}`;
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        this.scene.add(mesh);
      }
      return { emitter, march, ribbon };
    });
  }

  /** Shapes the plumes for the weather and season, and colours them in `light`. */
  setWeather(weather: Weather, season: Season, light: SceneLight) {
    const c = cloudColors('model', light, weather);
    // The clouds' sunlight is the clear day's above the layer; a plume under it has the share of
    // the direct light the weather leaves. The vapour is white: the light keeps only a little of
    // its tint, the sky's a touch cool.
    const direct = Math.min(1, weatherBalance(weather).direct);
    const level = (v: readonly number[]) => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
    const sunLevel = level(c.sun),
      skyLevel = level(c.sky);
    const { sunTint, skyTint } = plumeTuning;
    const tinted = (k: number) => (sunLevel + (c.sun[k]! - sunLevel) * sunTint) * direct;
    this.sun.set(tinted(0), tinted(1), tinted(2));
    this.sky.set(skyLevel * skyTint[0], skyLevel * skyTint[1], skyLevel * skyTint[2]);
    this.shared.plumeSun.value.set(...light.sun).normalize();
    this.shared.plumeBreak.value.set(plumeTuning.breakup, plumeTuning.contrast, plumeTuning.ragged);
    const w = plumeWeather(weather, season);
    const key = JSON.stringify(w);
    if (key === this.weatherKey) return;
    this.weatherKey = key;
    const m = new Matrix4(),
      basis = new Matrix4();
    for (const plume of this.plumes) {
      const e = plume.emitter;
      const shape = (plume.shape = plumeShape(e, w));
      const u = plume.march.material.uniforms;
      const [ax, az] = shape.axis;
      (u.plumeAxis!.value as Vector2).set(ax, az);
      (u.plumeMin!.value as Vector3).set(...shape.min);
      (u.plumeMax!.value as Vector3).set(...shape.max);
      (u.plumeShape!.value as Vector4).set(shape.riseA, shape.riseM, shape.radiusM, shape.lengthM);
      (u.plumeLook!.value as Vector4).set(
        shape.spread,
        shape.density,
        shape.turbulence,
        shape.capped ? shape.lidWide : 0,
      );
      u.plumeWind!.value = Math.max(3, shape.windMs);
      // The unit box onto the plume's box, turned to the wind.
      const [x0, y0, z0] = shape.min,
        [x1, y1, z1] = shape.max;
      basis.makeBasis(new Vector3(ax, 0, az), new Vector3(0, 1, 0), new Vector3(-az, 0, ax));
      plume.march.matrix
        .makeTranslation(e.x, e.top, e.z)
        .multiply(basis)
        .multiply(m.makeTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
        .multiply(m.makeScale(x1 - x0, y1 - y0, z1 - z0));
      plume.march.matrixWorld.copy(plume.march.matrix);
      plume.ribbon.geometry.dispose();
      plume.ribbon.geometry = ribbonGeometry(e, shape);
    }
  }

  /** Each frame: runs the clock by `dtS` while `running`; true when a frame is wanted: a plume in
   * the frustum moves, as often as its billows move half a pixel (at most 30 frames a second). */
  update(
    nowMs: number,
    dtS: number,
    running: boolean,
    camera: PerspectiveCamera,
    heightPx: number,
  ) {
    if (running) this.clockS += dtS;
    this.shared.plumeTime.value = this.clockS;
    if (!running) return false;
    this.setFrustum(camera);
    const scale = pixelScale(camera, heightPx);
    let pxPerS = 0;
    for (const plume of this.plumes) {
      if (!plume.shape || !this.inView(plume)) continue;
      const distance = Math.max(1, sphere.distanceToPoint(camera.position));
      pxPerS = Math.max(pxPerS, Math.max(3, plume.shape.windMs) / (distance * scale));
    }
    if (pxPerS <= 0) return false;
    if (nowMs - this.frameMs < 1000 * Math.max(1 / 30, 0.5 / pxPerS)) return false;
    this.frameMs = nowMs;
    return true;
  }

  private setFrustum(camera: PerspectiveCamera) {
    camera.updateMatrixWorld();
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
  }

  /** Whether the plume's box is in the frustum (`setFrustum`); leaves its bounds in `sphere`. */
  private inView(plume: Plume) {
    if (!this.box.boundingSphere) this.box.computeBoundingSphere();
    sphere.copy(this.box.boundingSphere!).applyMatrix4(plume.march.matrix);
    return frustum.intersectsSphere(sphere);
  }

  /** Draws the plumes in view into the half-resolution target, clipped by the frame's `depth`:
   * the nearest few large enough on screen marched, the rest as ribbons (all of them with
   * `ribbonsOnly`, the Low preset), both cross-fading in a band of sizes round the switch.
   * Returns the target's texture, or null when none drew. */
  draw(
    renderer: WebGLRenderer,
    camera: PerspectiveCamera,
    depth: DepthTexture,
    ribbonsOnly: boolean,
  ) {
    this.setFrustum(camera);
    const scale = pixelScale(camera, renderer.domElement.clientHeight || 1);
    const shown: { plume: Plume; px: number; distance: number }[] = [];
    for (const plume of this.plumes) {
      plume.march.visible = plume.ribbon.visible = false;
      if (!plume.shape || !this.inView(plume)) continue;
      const e = plume.emitter;
      const distance = Math.max(1, outlet.set(e.x, e.top, e.z).distanceTo(camera.position));
      shown.push({ plume, px: (2 * e.radiusM) / (distance * scale), distance });
    }
    this.drawn = { marched: 0, ribbons: 0 };
    if (!shown.length) return null;
    shown.sort((a, b) => a.distance - b.distance);
    const { marchedPx, marchedMax, fadeBand } = plumeTuning;
    for (const { plume, px } of shown) {
      const marched =
        ribbonsOnly || this.drawn.marched >= marchedMax
          ? 0
          : smoothstep(marchedPx * (1 - fadeBand), marchedPx * (1 + fadeBand), px);
      plume.march.visible = marched > 0.002;
      plume.ribbon.visible = marched < 0.998;
      plume.march.material.uniforms.plumeFade!.value = marched;
      plume.ribbon.material.uniforms.plumeFade!.value = 1 - marched;
      if (plume.march.visible) this.drawn.marched++;
      if (plume.ribbon.visible) this.drawn.ribbons++;
    }
    renderer.getDrawingBufferSize(this.size);
    const width = Math.ceil(this.size.x / 2),
      height = Math.ceil(this.size.y / 2);
    if (this.target.width !== width || this.target.height !== height)
      this.target.setSize(width, height);
    this.shared.plumeTarget.value.set(width, height);
    this.shared.plumeDepth.value = depth;
    this.shared.plumeProjectionInverse.value.copy(camera.projectionMatrixInverse);
    const previous = renderer.getRenderTarget();
    const clear = renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.autoClear = false;
      renderer.render(this.scene, camera);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clear, clearAlpha);
    }
    return this.target.texture;
  }

  dispose() {
    for (const { march, ribbon } of this.plumes) {
      march.material.dispose();
      ribbon.material.dispose();
      ribbon.geometry.dispose();
    }
    this.box.dispose();
    this.target.dispose();
  }
}

/** A plume's ribbon: two vertices at each point of its centreline (`centreline`), in the world. */
function ribbonGeometry(e: Emitter, shape: PlumeShape) {
  const points = centreline(shape, ribbonSegments);
  const [ax, az] = shape.axis;
  const position: number[] = [],
    tangent: number[] = [],
    along: number[] = [];
  points.forEach(([x, h, s], k) => {
    const [x0, h0] = points[Math.max(0, k - 1)]!,
      [x1, h1] = points[Math.min(points.length - 1, k + 1)]!;
    // At the outlet the plume leaves straight up.
    const dx = k ? x1 - x0 : 0,
      dh = k ? h1 - h0 : 1;
    for (const side of [-1, 1]) {
      position.push(e.x + ax * x, e.top + h, e.z + az * x);
      tangent.push(ax * dx, dh, az * dx);
      along.push(s, side, h);
    }
  });
  const index: number[] = [];
  for (let k = 0; k < points.length - 1; k++) {
    const a = 2 * k;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('tangent3', new Float32BufferAttribute(tangent, 3));
  geometry.setAttribute('along', new Float32BufferAttribute(along, 3));
  geometry.setIndex(index);
  return geometry;
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
