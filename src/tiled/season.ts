import {
  Color,
  LinearSRGBColorSpace,
  SRGBColorSpace,
  Material,
  Vector4,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { LonLat } from '../geo/projection';
import { foliageSeason, type Season, type VisualSettings } from '../render/lighting';
import { modelShrub, wildflowers } from '../render3d/ground-cover';
import { SEASON } from './layers/vegetation/look';

/**
 * TASK-580 (docs/decisions/2026-12-26-tiled-seasons.md): the tiled view's season at run time. The
 * tiles were built in one season (`SEASON`, D43); the Look settings' season (`foliageSeason` of the
 * visual settings at the release's origin: the chosen one, or the date's) is drawn instead, and a
 * change crossfades over `FADE_MS` through the shared uniforms below. Nothing is rebuilt and no
 * program changes: each seasonal material's shader reads the season's weights from uniforms, so its
 * program key is the same in every season.
 *
 * - Trees: each tree's instance colour packs its tone in all four seasons (`packTones`); the
 *   shader blends them (`seasonalTrees`). Broadleaves are built leafed, their bare trees beside
 *   them: to and from winter the crowns shrink away tree by tree over the bare branches.
 * - Shrubs: the baked colour is the build season's (winter); the others take the model city's shrub
 *   colours by a hash of where each stands (`seasonalShrubs`).
 * - Flowers: by season, none in winter (`seasonalBlooms`).
 * - Grass, fields and the ground, near to coarse: greens remapped by season (`seasonalGround`; the
 *   drawn styles' tail calls `cfSeasonGround` where a material defines `CF_SEASON`).
 *
 * The weather's hook: `seasonUniforms.cfSnow` (snow cover, 0 to 1) and `cfWet` (wetness, 0 to 1)
 * are read by the same shaders: snow whitens the faces turned up (ground, crowns, shrubs), wetness
 * darkens. Both are 0 by default; the weather sets their `value` each frame (or on change) as its
 * own state eases, and they take effect at once (no fade of their own).
 */

export const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];
/** A season change's crossfade, ms. */
export const FADE_MS = 2000;

/** One-hot weights of a season, in `SEASONS` order. */
export const weightsOf = (season: Season): [number, number, number, number] => {
  const w: [number, number, number, number] = [0, 0, 0, 0];
  w[SEASONS.indexOf(season)] = 1;
  return w;
};

/** The shared uniforms every seasonal shader reads. */
export const seasonUniforms = {
  /** Each season's weight now (spring, summer, autumn, winter), summing to 1. */
  cfSeasonW: { value: new Vector4(...weightsOf(SEASON)) },
  /** The same among the seasons in leaf (no winter), for the leafed broadleaves' tone. */
  cfLeafW: { value: new Vector4(0, 0, 1, 0) },
  /** How much of their leaves the broadleaves carry: 1 - winter's weight. */
  cfLeaf: { value: SEASON === 'winter' ? 0 : 1 },
  /** The weather's hook: snow cover and wetness, 0 to 1 (0 by default). */
  cfSnow: { value: 0 },
  cfWet: { value: 0 },
  /** The coarse levels' woods by season, over their colour (winter's): `woodRatios` blended. */
  cfWoods: { value: new Color(1, 1, 1) },
};

/** A season's crossfade: from the weights it stood at to a season's, eased over `FADE_MS`. */
export function createSeasonBlend(initial: Season, fadeMs = FADE_MS) {
  let from = weightsOf(initial),
    to = from,
    start = -Infinity,
    season = initial;
  const at = (nowMs: number): [number, number, number, number] => {
    const t = Math.min(1, Math.max(0, (nowMs - start) / fadeMs));
    const k = t * t * (3 - 2 * t);
    return [0, 1, 2, 3].map((i) => from[i]! + (to[i]! - from[i]!) * k) as [
      number,
      number,
      number,
      number,
    ];
  };
  return {
    /** The season shown, or faded to. */
    get season() {
      return season;
    },
    /** Fades to `next` from where the blend stands at `nowMs` (at once with `snap`). */
    set(next: Season, nowMs: number, snap = false) {
      if (next === season && !snap) return;
      from = snap ? weightsOf(next) : at(nowMs);
      to = weightsOf(next);
      start = nowMs;
      season = next;
    },
    at,
    /** Whether the fade is still under way at `nowMs`. */
    fading: (nowMs: number) => nowMs - start < fadeMs,
  };
}

/** The tiled view's season (one a page), as the look sets it and the layers read it. */
export const seasons = (() => {
  const blend = createSeasonBlend(SEASON);
  let set = false;
  const state = {
    /** The season shown, or faded to (the crops grow in it). */
    get season() {
      return blend.season;
    },
    /** Whether the broadleaves show any leaves, or any bare branches. */
    leafed: SEASON !== 'winter',
    bare: SEASON === 'winter',
    /** The Look settings' season at `origin` (the release's): the first one at once, later ones
     * faded to. */
    setVisual(visual: VisualSettings, origin: LonLat | undefined, nowMs = performance.now()) {
      blend.set(foliageSeason(visual, origin), nowMs, !set);
      set = true;
    },
    /** Once a frame: the uniforms at `nowMs`. */
    tick(nowMs = performance.now()) {
      const w = blend.at(nowMs);
      setUniforms(w);
      state.leafed = w[3] < 1;
      state.bare = w[3] > 0;
    },
    /** The blend itself (for the tests). */
    blend,
  };
  return state;
})();

/** The uniforms for weights `w`. */
export function setUniforms(w: readonly [number, number, number, number]) {
  seasonUniforms.cfSeasonW.value.set(...w);
  const leafed = w[0] + w[1] + w[2];
  if (leafed > 1e-6)
    seasonUniforms.cfLeafW.value.set(w[0] / leafed, w[1] / leafed, w[2] / leafed, 0);
  seasonUniforms.cfLeaf.value = 1 - w[3];
  const woods = seasonUniforms.cfWoods.value.setRGB(0, 0, 0);
  woodRatios.forEach((r, s) => {
    woods.r += r.r * w[s]!;
    woods.g += r.g * w[s]!;
    woods.b += r.b * w[s]!;
  });
}

/** The coarse levels' woods in each season over winter's, linear, by channel: the far clumps'
 * as the Model style draws them (their tones lit and graded), measured on pictures of the Taunus
 * woods above Oberursel at 0.3 px a metre (three blocks each, within 2 % of each other). The
 * coarse woods' colour was fitted to the far clumps in winter (coarse-ground.ts `FOREST_GAIN`,
 * from the winter build), so they take this ratio. */
export const woodRatios: readonly Color[] = [
  new Color(0.91, 1.66, 0.56),
  new Color(0.69, 1.3, 0.55),
  new Color(2.02, 1.08, 0.76),
  new Color(1, 1, 1),
];

// --- Tones -----------------------------------------------------------------------------------

const LEVELS = 63;
const srgb = new Color();
/** Four colours (linear, `SEASONS` order) packed in one: each channel holds the four seasons'
 * values of that channel in sRGB at 6 bits (spring in the top bits), 24 bits, exact in a float. */
export function packTones(tones: readonly Color[], out = new Color()): Color {
  const channels = [0, 0, 0];
  for (let s = 0; s < 4; s++) {
    srgb.copy(tones[s]!).convertLinearToSRGB();
    const v = [srgb.r, srgb.g, srgb.b];
    for (let c = 0; c < 3; c++)
      channels[c] = channels[c]! * 64 + Math.round(Math.min(1, Math.max(0, v[c]!)) * LEVELS);
  }
  return out.setRGB(channels[0]!, channels[1]!, channels[2]!, LinearSRGBColorSpace);
}

/** `packTones`' colour in season `s` (linear), as the shader reads it. */
export function unpackTone(packed: Color, s: number, out = new Color()): Color {
  const shift = 64 ** (3 - s);
  const of = (v: number) => (Math.floor(v / shift) % 64) / LEVELS;
  return out.setRGB(of(packed.r), of(packed.g), of(packed.b), SRGBColorSpace);
}

/** GLSL: the four seasons' values of a packed channel, and a packed colour by weights (linear). */
const toneGlsl = `
vec4 cfChannels(float v) {
  vec4 s;
  s.x = floor(v / 262144.0); v -= s.x * 262144.0;
  s.y = floor(v / 4096.0); v -= s.y * 4096.0;
  s.z = floor(v / 64.0);
  s.w = v - s.z * 64.0;
  return s / 63.0;
}
vec3 cfToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 cfTone(vec3 packed, vec4 w) {
  return cfToLinear(vec3(dot(cfChannels(packed.r), w), dot(cfChannels(packed.g), w), dot(cfChannels(packed.b), w)));
}
float cfHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;

const uniformsGlsl =
  'uniform vec4 cfSeasonW, cfLeafW;\nuniform float cfLeaf, cfSnow, cfWet;\nuniform vec3 cfWoods;\n';

/** The colour of snow on vegetation and the ground (linear). */
const SNOW = 'vec3(0.80, 0.82, 0.86)';

type Shader = WebGLProgramParametersWithUniforms;

/** Chains `patch` after `material`'s own `onBeforeCompile`, with the shared uniforms, and its
 * program key extended by `key` (the same in every season). */
function chain<M extends Material>(material: M, key: string, patch: (shader: Shader) => void): M {
  const previous = material.onBeforeCompile.bind(material);
  // A material's own key asked anew each time (it may follow its defines: raster-view.ts); the
  // default (its `onBeforeCompile`'s source) taken now, before that is replaced.
  const own = material.customProgramCacheKey;
  const fixed = own === Material.prototype.customProgramCacheKey ? own.call(material) : null;
  const original = () => fixed ?? own.call(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    Object.assign(shader.uniforms, seasonUniforms);
    patch(shader);
  };
  material.customProgramCacheKey = () => `${original()}-cf-season-${key}`;
  material.userData.season = key;
  return material;
}

/** Replaces the instance colour's tint (three's `color_vertex`) by `tone`, a vec3 expression. */
const toneVertex = (tone: string) => `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
  vColor.xyz = vec3(1.0);
  #ifdef USE_COLOR
  vColor.xyz *= color.xyz;
  #endif
  vColor.xyz *= ${tone};
#endif`;

/** Snow on the faces turned up, in the vertex stage (before three's `project_vertex`). */
const snowVertex = `#if defined(USE_INSTANCING_COLOR) || defined(USE_COLOR)
  {
    #ifdef USE_INSTANCING
    vec3 cfUp = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
    #else
    vec3 cfUp = normalize(mat3(modelMatrix) * objectNormal);
    #endif
    vColor.xyz = mix(vColor.xyz, ${SNOW}, cfSnow * smoothstep(0.2, 0.8, cfUp.y)) * (1.0 - 0.25 * cfWet);
  }
#endif`;

/** A tree material's kind: a broadleaf's leafed crown (tone among the leafed seasons, shrinking
 * away as its leaves go), an evergreen's crown or a far blob (tone by season), or a bare tree
 * (its winter tone). */
export type TreeKind = 'leafy' | 'evergreen' | 'bare';

/**
 * A tree material (or, with `depth`, its shadow's depth material) drawn in the season: its
 * instance colour unpacked (`packTones`) by the season's weights, and a leafy crown shrunk toward
 * the crown's middle by its leaves (each tree a little before or after the next, by a hash of where
 * it stands). A crown's vertices are those coloured grey (the kits' white crowns, the puffy and
 * branched crowns' shading); the trunks and limbs are bark. A bare tree folds away while every
 * tree is in leaf.
 */
export function seasonalTrees<M extends Material>(material: M, kind: TreeKind, depth = false): M {
  return chain(material, `tree-${kind}${depth ? '-depth' : ''}`, (shader) => {
    const weights =
      kind === 'leafy' ? 'cfLeafW' : kind === 'bare' ? 'vec4(0.0, 0.0, 0.0, 1.0)' : 'cfSeasonW';
    const shrink =
      kind === 'leafy'
        ? `#ifdef USE_INSTANCING
  {
    float cfH = cfHash((modelMatrix * instanceMatrix[3]).xz);
    float cfF = smoothstep(cfH * 0.6, cfH * 0.6 + 0.4, cfLeaf);
    if (abs(color.r - color.g) + abs(color.g - color.b) < 0.02)
      transformed = mix(vec3(0.0, 0.66, 0.0), transformed, cfF);
  }
#endif
`
        : kind === 'bare'
          ? // Folded away while every tree is in leaf (drawn so only in a tile's first frames).
            'transformed *= step(cfLeaf, 0.999);\n'
          : '';
    shader.vertexShader =
      (depth
        ? '#if !defined(USE_COLOR) && !defined(USE_COLOR_ALPHA)\nattribute vec3 color;\n#endif\n'
        : '') +
      uniformsGlsl +
      toneGlsl +
      shader.vertexShader
        .replace(
          '#include <color_vertex>',
          depth ? '#include <color_vertex>' : toneVertex(`cfTone(instanceColor.xyz, ${weights})`),
        )
        .replace(
          '#include <project_vertex>',
          `${shrink}${depth ? '' : snowVertex}\n#include <project_vertex>`,
        );
  });
}

// --- Shrubs and flowers ------------------------------------------------------------------------

const glslColour = (c: Color) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
/** A table of `n` colours a season for the seasons in leaf, by a uniform value (linear). */
function table(name: string, n: number, colour: (season: Season, u: number) => number | null) {
  const out: string[] = [];
  for (const s of SEASONS.slice(0, 3))
    for (let k = 0; k < n; k++) {
      const hex = colour(s, (k + 0.5) / n);
      out.push(glslColour(new Color(hex ?? 0)));
    }
  return `const vec3 ${name}[${3 * n}] = vec3[${3 * n}](${out.join(', ')});`;
}

/** The model city's shrub colours (ground-cover.ts `modelShrub`) in spring, summer and autumn. */
const SHRUB_N = 16;
const shrubGlsl = `${table('cfShrubs', SHRUB_N, (s, u) => modelShrub(s, u).colour)}
vec3 cfShrub(float u, vec4 w, vec3 winter) {
  int k = int(min(u, 0.999) * ${SHRUB_N}.0);
  return w.x * cfShrubs[k] + w.y * cfShrubs[${SHRUB_N} + k] + w.z * cfShrubs[${2 * SHRUB_N} + k] + w.w * winter;
}
`;

/** A shrub's kind: a leafy shrub (its baked colour in the build season, the model city's by season
 * otherwise), the leafy shrub that stands in for winter twigs out of winter (growing in and out by
 * the leaves), or the twigs (as baked, folded away while no shrub is bare). */
export type ShrubKind = 'leaves' | 'twin' | 'twigs';

/** A shrub material (or its shadow's depth material) in the season. Shrubs stand from y = 0, so
 * the twin grows from the ground. */
export function seasonalShrubs<M extends Material>(material: M, kind: ShrubKind, depth = false): M {
  return chain(material, `shrub-${kind}${depth ? '-depth' : ''}`, (shader) => {
    // By where it stands in the world (an instance pool places its instances from a corner).
    const at = '(modelMatrix * instanceMatrix[3]).xz';
    const u = `cfHash(${at} * 0.73 + 5.1)`;
    const tone =
      kind === 'leaves'
        ? `cfShrub(${u}, cfSeasonW, instanceColor.xyz)`
        : kind === 'twin'
          ? `cfShrub(${u}, cfLeafW, instanceColor.xyz)`
          : 'instanceColor.xyz';
    const grow =
      kind === 'twin'
        ? `#ifdef USE_INSTANCING
  transformed *= smoothstep(cfHash(${at}) * 0.6, cfHash(${at}) * 0.6 + 0.4, cfLeaf);
#endif
`
        : kind === 'twigs'
          ? // Folded away while every shrub is in leaf.
            'transformed *= step(cfLeaf, 0.999);\n'
          : '';
    shader.vertexShader =
      uniformsGlsl +
      toneGlsl +
      (kind === 'twigs' ? '' : shrubGlsl) +
      shader.vertexShader
        .replace('#include <color_vertex>', depth ? '#include <color_vertex>' : toneVertex(tone))
        .replace(
          '#include <project_vertex>',
          `${grow}${depth ? '' : snowVertex}\n#include <project_vertex>`,
        );
  });
}

/** The wildflowers' colours (ground-cover.ts) a season, and how many bloom (none in winter). */
const BLOOM_N = 8;
export const BLOOMING: Record<Season, number> = { spring: 1, summer: 1, autumn: 0.5, winter: 0 };
const bloomGlsl = `${table('cfBlooms', BLOOM_N, (s, u) => {
  const list = wildflowers[s];
  return list.length ? list[Math.min(list.length - 1, Math.floor(u * list.length))]! : null;
})}
vec3 cfBloom(float u, vec4 w) {
  int k = int(min(u, 0.999) * ${BLOOM_N}.0);
  vec3 c = w.x * cfBlooms[k] + w.y * cfBlooms[${BLOOM_N} + k] + w.z * cfBlooms[${2 * BLOOM_N} + k];
  return c / max(w.x + w.y + w.z, 1e-3);
}
`;

/** The share of flowers in bloom by the season's weights. */
export const blooming = (w: readonly number[]) =>
  SEASONS.reduce((sum, s, i) => sum + w[i]! * BLOOMING[s], 0);

/**
 * The wildflowers grown from the tufts' cells (tufts.ts `bloomMesh`): an instance colour of (its
 * patch's colour index, a hash, 0). Each flower shows while the season's share in bloom is over its
 * hash, in its patch's colour of the season.
 */
export function seasonalBlooms<M extends Material>(material: M): M {
  return chain(material, 'blooms', (shader) => {
    shader.vertexShader =
      uniformsGlsl +
      toneGlsl +
      bloomGlsl +
      shader.vertexShader
        .replace('#include <color_vertex>', toneVertex('cfBloom(instanceColor.x, cfSeasonW)'))
        .replace(
          '#include <project_vertex>',
          `#ifdef USE_INSTANCING_COLOR
  transformed *= step(instanceColor.y, dot(cfSeasonW, vec4(${SEASONS.map((s) => BLOOMING[s].toFixed(2)).join(', ')})));
#endif
#include <project_vertex>`,
        );
  });
}

// --- Ground ----------------------------------------------------------------------------------

/**
 * GLSL: a colour of the ground by season (linear): its greens (grass, meadows, fields in growth,
 * woods seen from far) remapped, other colours as they are. The tiles' greens are summer's; spring
 * is fresher and yellower, autumn a little toward olive, winter duller and greyer (a winter lawn
 * in the Rhine-Main is still green, under bare trees). `up` is how much the face turns up, for the weather's snow.
 */
export const groundGlsl = `
vec3 cfSeasonGround(vec3 c, float up) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float g = smoothstep(0.04, 0.2, (c.g - max(c.r, c.b)) / max(c.g, 1e-4));
  vec3 spring = c * vec3(1.04, 1.08, 0.82);
  vec3 autumn = mix(c, l * vec3(1.3, 1.08, 0.5), 0.3);
  vec3 winter = mix(c, l * vec3(1.08, 1.0, 0.74), 0.3) * 0.96;
  vec3 s = cfSeasonW.x * spring + cfSeasonW.y * c + cfSeasonW.z * autumn + cfSeasonW.w * winter;
  #ifdef CF_SEASON_WOODS
  // The coarse levels' woods (green with little blue: coarse-ground.ts FOREST_GAIN), fitted in
  // winter: by the season's ratio over winter's.
  float wood = (1.0 - smoothstep(0.18, 0.26, c.b / max(c.g, 1e-4))) * step(max(c.r, c.b), c.g);
  c = mix(mix(c, s, g), c * cfWoods, wood);
  #else
  c = mix(c, s, g);
  #endif
  // TASK-581: snow keeps water open, half a wood's canopy (the coarse levels') and some of the
  // built land's grey (a town's streets and walls), so the region under snow is not one white.
  float keep = smoothstep(0.02, 0.06, c.b - max(c.r, c.g)) + 0.3 * (1.0 - smoothstep(0.02, 0.06, max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b))));
  #ifdef CF_SEASON_WOODS
  keep = max(keep, 0.5 * wood);
  #endif
  vec3 cfSnowColour = ${SNOW};
  #ifdef CF_DRAWN
  // At night under the snow's cloud the city's sodium glow, not the moon's blue, lights it.
  cfSnowColour *= mix(vec3(1.0), vec3(0.78, 0.66, 0.56), styleDark);
  #endif
  c = mix(c, cfSnowColour, cfSnow * smoothstep(0.35, 0.85, up) * (1.0 - min(keep, 1.0)));
  return c * (1.0 - 0.3 * cfWet);
}
`;

/** The ground's colour by season (JS twin of `groundGlsl`, for the tests; `woods` as the coarse
 * levels' with `CF_SEASON_WOODS`). */
export function seasonGround(
  c: Color,
  w: readonly number[],
  up = 1,
  snow = 0,
  wet = 0,
  woods = false,
): Color {
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const g = smooth(0.04, 0.2, (c.g - Math.max(c.r, c.b)) / Math.max(c.g, 1e-4));
  const mix = (a: number[], b: number[], k: number) => a.map((v, i) => v + (b[i]! - v) * k);
  const v = [c.r, c.g, c.b];
  const spring = [v[0]! * 1.04, v[1]! * 1.08, v[2]! * 0.82];
  const autumn = mix(v, [l * 1.3, l * 1.08, l * 0.5], 0.3);
  const winter = mix(v, [l * 1.08, l, l * 0.74], 0.3).map((x) => x * 0.96);
  const s = [0, 1, 2].map(
    (i) => w[0]! * spring[i]! + w[1]! * v[i]! + w[2]! * autumn[i]! + w[3]! * winter[i]!,
  );
  const wood = woods
    ? (1 - smooth(0.18, 0.26, c.b / Math.max(c.g, 1e-4))) * (Math.max(c.r, c.b) <= c.g ? 1 : 0)
    : 0;
  const ratio = [0, 1, 2].map((i) =>
    woodRatios.reduce((sum, r, s) => sum + [r.r, r.g, r.b][i]! * w[s]!, 0),
  );
  const seasoned = mix(
    mix(v, s, g),
    v.map((x, i) => x * ratio[i]!),
    wood,
  );
  const [sr, sg, sb] = seasoned as [number, number, number];
  const chroma = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
  let keep = smooth(0.02, 0.06, sb - Math.max(sr, sg)) + 0.3 * (1 - smooth(0.02, 0.06, chroma));
  if (woods) keep = Math.max(keep, 0.5 * wood);
  const snowed = mix(
    seasoned,
    [0.8, 0.82, 0.86],
    snow * smooth(0.35, 0.85, up) * (1 - Math.min(keep, 1)),
  );
  const [r, gr, b] = snowed.map((x) => x * (1 - 0.3 * wet)) as [number, number, number];
  return new Color().setRGB(r, gr, b, LinearSRGBColorSpace);
}

/**
 * A ground material in the season (and the weather's snow and wet): in Standard its albedo after
 * its texture and colours; in a drawn style the style's own colour (style-looks.ts `fragmentTail`
 * calls `cfSeasonGround` where `CF_SEASON` is defined). With `woods`, the coarse levels' woods by
 * the season's ratio over winter's (`woodRatios`).
 */
export function seasonalGround<M extends Material>(material: M, woods = false): M {
  return chain(material, woods ? 'ground-woods' : 'ground', (shader) => {
    shader.fragmentShader =
      `#define CF_SEASON\n${woods ? '#define CF_SEASON_WOODS\n' : ''}${uniformsGlsl}${groundGlsl}` +
      shader.fragmentShader.replace(
        '#include <alphamap_fragment>',
        `#ifndef CF_DRAWN
  {
    #ifdef FLAT_SHADED
    float cfUp = 1.0;
    #else
    float cfUp = dot(normalize(vNormal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
    #endif
    diffuseColor.rgb = cfSeasonGround(diffuseColor.rgb, cfUp);
  }
#endif
#include <alphamap_fragment>`,
      );
  });
}
