import { Color } from 'three';
import type { MapStyle } from '../render/lighting';
import { mapPalettes } from '../render/style';
import { CHURCH_FROM } from './church-lights';
import { grassGlsl } from './grass';
import { COVER_SURFACE } from './land-cover';
import { coverWeatherCall, surfaceCall, surfaceKinds, type SurfaceKind } from './wet-snow';

// The drawn styles (docs/decisions/2026-12-08-map-styles.md). Each of the scene's materials is
// sorted into an element and drawn by a variant whose colour code is the style's: `lowpoly` flat
// faces in a soft palette, `cartoon` stepped light in bright colours with ink outlines, `line` ink
// on paper with only the moving things coloured, `diorama` a muted model city at dusk: stone and
// dark glass, warm lit windows, red accents, soft light and haze. Every variant writes its element
// to alpha, for the frame pass's outlines (style-pass.ts).
//
// A new style: an id in `MapStyle`, an entry in `looks`, a label in the Visual quality panel.

/** The drawn styles, and the white model Standard draws in while All white is on. */
export type DrawnStyle = Exclude<MapStyle, 'standard'> | 'white';

export const element = {
  other: 1,
  ground: 2,
  surroundings: 3,
  road: 4,
  walk: 5,
  marking: 6,
  deck: 7,
  building: 8,
  tree: 9,
  vehicle: 10,
  rail: 11,
  aircraft: 12,
  airside: 13,
  furniture: 14,
  place: 15,
  water: 16,
} as const;
export type Element = keyof typeof element;

interface Palette {
  ground: number;
  grass: number;
  water: number;
  road: number;
  walk: number;
  marking: number;
  deck: number;
  buildings: [number, number, number, number, number, number];
  window: number;
  tree: number;
  horizon: number;
  zenith: number;
  ink: number;
  inkNight: number;
}

/** What a material's variant is drawn as. `coloured`: the colour comes per vertex or per area;
 * `windowed`: the building shader with its window grid (context.ts). */
export interface Part {
  e: Element;
  lambert: boolean;
  coloured: boolean;
  windowed: boolean;
  /** TASK-524: the surface kind its material weathers as (wet-snow.ts), for an element that is not
   * a surface itself (shrubs of the greenery, props). */
  weather?: SurfaceKind;
  /** Plan v2 step 7: a data overlay (overlays.ts): its vertex colour is its base colour, which the
   * style then shades as its element. */
  overlay?: boolean;
  /** Owner, 2026-12-19: a building's part that is not a building element (its rooftop props,
   * balconies, doors), coloured by the building use overlay with the buildings. */
  tinted?: boolean;
  /** TASK-582: the sunlight passes the tiled view's clouds (`cfCloudShade`, style-pass.ts
   * `cloudShade`). */
  cloudShade?: boolean;
  /** TASK-581: the tiled view's snow and wet on this element (style-pass.ts `surfaceCover`): its
   * code on `base` before the style's light and on `col` after it. */
  surfaceCover?: { before: string; after: string };
}
type Code = (p: Palette, part: Part) => string;

export interface Look {
  palette: Palette;
  /** Faces shade by their own flat normal rather than the mesh's. */
  flat?: boolean;
  /** Per-element base colour, over the shared ones (`sharedBase`). */
  base: Partial<Record<Element, Code>>;
  /** Sets `col` from `base`. */
  shade: Code;
  /** Darkens `col` by `styleNight`. */
  night: Code;
  /** Reflective water's colour (water-shader.ts's surface): sets `col` by itself, night and all.
   * A style without it keeps the flat water whatever the Water setting. */
  water?: Code;
  /** TASK-521: a church's floodlight on the building's albedo (`cfFloodLight`, church-lights.ts),
   * after the night and before `after`; it may also set its windows' glow. Compiled in only while
   * the churches' night shader is (CHURCH_LIGHTS). A style without it keeps its walls dark. */
  flood?: Code;
  /** After the night: lit windows and the like. */
  after?: Code;
  /** The materials' own glow (lamps, signals, lit windows) added back, times this. */
  emissive: number;
  /** Stations and stops are drawn as this element. */
  stations: Element;
  /** Parking lots and roadside bays are drawn as this element: their colour is the map palette's,
   * which differs between the light and dark appearances, so they are not told by it. */
  lots: Element;
  /** The building variant uses the facade's smoothed normals (`smoothNormal`). */
  smoothFacades?: boolean;
  /** The building variant takes each building's seed, for its finish and lit windows. */
  seeded?: boolean;
  frame: {
    /** Outline weight, times the ink setting. */
    outline: number;
    /** Distance haze and the print grade. */
    haze: boolean;
    /** Ink drawing: dashed soft boundaries, road edges, heavy outlines. */
    drawn: boolean;
    nightSky: number;
    /** Only what is brighter than this glows at night. */
    glowFloor: (night: number) => number;
    /** The style's night, from the scene's artificial light. */
    night: (artificial: number) => number;
    /** When the ink turns from dark to light. */
    flip: (night: number) => number;
    /** The sky goes blue at dusk rather than grey. */
    duskSky?: boolean;
    /** The grade: 'print' (firm, a little less colour) or 'warm' (lifted shade, warm light). */
    grade?: 'print' | 'warm';
    /** Takes the ambient occlusion and bloom settings. */
    occlusion?: boolean;
    bloom?: boolean;
    /** Takes TASK-510's sky, its tone curve and its haze setting (effects.ts). */
    effects?: boolean;
    /** Shadows sharp at contact, blurring with the blocker's distance (style-pass.ts). */
    contactShadows?: boolean;
    /** Keeps the shadow filter's soft edge rather than drawing it as a line. */
    softShade?: boolean;
    /** A mild focal blur with the tone curve on, when the focal blur setting is off. */
    tiltShift?: number;
    /** Airside lines under 1.5 pixels fade by coverage, as in Standard (markings.ts
     * `thinPaint`), and take the element of the ground under them. Without it they are widened
     * only: a faint line would still draw ink edges where the element changes. */
    thinPaintFade?: boolean;
  };
  /** Street lamps: the pools' size and brightness and the halos' brightness, over the map's. */
  lamps?: { poolScale: number; poolGlow: number; haloGlow: number };
  /** Scene extras while the style is shown (docs/decisions/2026-12-09-model-city-style.md). */
  extras?: {
    /** Roof props (rooftops.ts). */
    roofs: boolean;
    /** Rooftop billboards and blade signs with the props. */
    signs: boolean;
    /** Shrubs and flower beds (greenery.ts). */
    plants: boolean;
    /** Puffy crowns in place of the kit trees (crowns.ts). */
    crowns: boolean;
    /** Gabled and hipped roofs on small buildings the map leaves flat (guessed-roofs.ts). */
    guessedRoofs?: boolean;
    /** Mown stripes and white lines on sports pitches (pitches.ts). */
    pitches?: boolean;
    /** Grass tufts, wildflowers and low shrubs placed by a noise map (ground-cover.ts). */
    groundCover?: boolean;
    /** More trees on open ground, in groves and clearings by a noise map (groves.ts); with it,
     * shrubs in the style's seasonal colours, in thickets by the same map. */
    groves?: boolean;
    /** Vapour plumes over working chimneys and cooling towers (plumes.ts). */
    plumes?: boolean;
  };
}

export const vec = (hex: number) => {
  const c = new Color(hex);
  return `vec3(${c.r.toFixed(5)},${c.g.toFixed(5)},${c.b.toFixed(5)})`;
};

/** Declarations every variant's fragment shader gets. */
export const head = `
uniform float styleSun, styleNight, styleFlip, stylePx, styleLow, styleSunUp, styleShadowDepth;
// How deep into night the scene's light is (lighting.ts nightDepth): 0 by day and at dusk, while
// the sky is still the evening's, 1 under the Night light. styleNight is the lamps' and windows'.
uniform float styleDark;
// How grey the day is (style-pass.ts): 0 in sun, 1 under full overcast or in fog, by day.
uniform float styleOvercast;
// How thick the air is (style-pass.ts): 0 clear, 1 in fog. At night fog hides the sky and moon.
uniform float styleFog;
// 1 while the water's reflection draws: alpha is coverage there, not the element.
uniform float styleCoverage;
// The weather's cloud cover, 0 clear to 1 overcast.
uniform float styleCloud;
// The style's sky (the frame pass's): its horizon and zenith, and whether it takes TASK-510's CIE
// sky (skyColour, with the style's horizon) rather than a gradient between them.
uniform vec3 styleHorizon, styleZenith;
uniform float styleCieSky, styleSkyDusk;
// The scene's light, linear: the sun's colour times its intensity and the sky's, each relative to
// the Day light, so the Visual quality panel's sun, sky fill, colour and exposure reach the styles
// that light by them (the model city).
uniform vec3 styleSunColour, styleSkyFill;
// 1 where the frame goes through a filmic tone curve (AgX, ACES, Neutral): the model city then
// lights in high dynamic range, the sun several times the sky, and the curve brings it back.
uniform float styleHdr;
// The model city's building colours (the viewer's): saturation times styleBuildingSat, hue turned
// by styleBuildingHue radians about the grey axis, at the same luminance.
uniform float styleBuildingSat, styleBuildingHue;
// Plan v2 step 6: 1 while the city draws all white (whiteTone), in whichever style.
uniform float styleWhite;
// Plan v2 step 7: the buildings' uses from above (overlays.ts buildingUseMap), one byte a cell,
// over styleUseBox (the first cell's world x and z, then one over the map's width and depth in
// metres), its cell styleUseCell metres; styleUses the colours by use, styleUseOn whether shown.
uniform sampler2D styleUseMap;
uniform vec4 styleUseBox;
uniform float styleUseCell, styleUseOn;
uniform vec3 styleUses[8];
vec3 cfHueSat(vec3 c, float sat, float hue) {
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  vec2 iq = vec2(dot(c, vec3(0.596, -0.274, -0.322)), dot(c, vec3(0.211, -0.523, 0.312)));
  float cs = cos(hue), sn = sin(hue);
  iq = vec2(cs * iq.x - sn * iq.y, sn * iq.x + cs * iq.y) * sat;
  return max(vec3(y + 0.956 * iq.x + 0.621 * iq.y, y - 0.272 * iq.x - 0.647 * iq.y, y - 1.106 * iq.x + 1.703 * iq.y), 0.0);
}
// How built up the ground is (built-density.ts): a grid over the city, and where it lies.
uniform sampler2D styleDensity;
uniform vec4 styleDensityRect;
float cfBuilt(vec2 xz) {
  if (styleDensityRect.z <= 0.0) return 1.0;
  vec2 uv = (xz - styleDensityRect.xy) * styleDensityRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return texture2D(styleDensity, uv).r;
}
// The city's artificial light (light-grid.ts), for the model city's night: x the lamps' pools, y
// their light averaged along the street, z the built-up share, times the lamps' and the lit
// windows' levels (styleCityLight). styleGround: the ground's height under the camera's target.
uniform sampler2D styleLights;
uniform vec4 styleLightsRect;
uniform vec2 styleCityLight;
uniform float styleGround;
vec3 cfLights(vec2 xz) {
  if (styleLightsRect.z <= 0.0) return vec3(0.0);
  vec2 uv = (xz - styleLightsRect.xy) * styleLightsRect.zw;
  return texture2D(styleLights, uv).rgb * styleCityLight.xxy;
}
${grassGlsl}
uniform vec3 styleSunView;
uniform mat4 styleCamera;
// TASK-570: the design themes' table (themes/index.ts themeTexture): a row of vec4s per theme.
uniform sampler2D styleThemes;
vec4 cfTheme(float row, int k) { return texelFetch(styleThemes, ivec2(k, int(row + 0.5)), 0); }
// A colour packed as 0xRRGGBB in a float, sRGB, to linear.
vec3 cfRgb(float c) {
  vec3 v = vec3(floor(c / 65536.0), mod(floor(c / 256.0), 256.0), mod(c, 256.0)) / 255.0;
  return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
}
// Whether storey i (from 0) is in a mask of storeys.
bool cfBit(float mask, float i) { return i >= 0.0 && i < 8.0 && mod(floor(mask / exp2(i)), 2.0) > 0.5; }
// Lines a fixed distance apart on screen but anchored to the surface: u is a surface coordinate,
// period and width are in pixels. Each doubling of the distance drops every other line.
float lineAt(float u, float p, float fw, float w) {
  float d = abs(fract(u / p + 0.5) - 0.5) * p / fw;
  return 1.0 - smoothstep(w - 0.6, w + 0.6, d);
}
float hatch(float u, float period, float width) {
  float fw = max(fwidth(u), 1e-5);
  float l = log2(fw * period * stylePx), i = floor(l);
  float p = exp2(i + 1.0), w = width * stylePx * 0.5;
  return max(lineAt(u, p, fw, w), lineAt(u, p * 0.5, fw, w) * (1.0 - (l - i)));
}
float cfHash2(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
// Value noise, 0 to 1, smooth across cells.
float cfNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cfHash2(i), cfHash2(i + vec2(1.0, 0.0)), u.x),
             mix(cfHash2(i + vec2(0.0, 1.0)), cfHash2(i + vec2(1.0, 1.0)), u.x), u.y);
}
// Half way from paper to night the sheet is blue, not grey.
vec3 duskTint(float n) { return mix(vec3(1.0), vec3(0.72, 0.94, 1.30), 4.0 * n * (1.0 - n)); }
float dots(vec2 q, float period, float width) {
  return hatch(q.x, period, width) * hatch(q.y, period, width);
}
// Asphalt (the model city): aggregate grain, older and newer patches and the odd repaired strip;
// the grain fades out where a pixel spans more than a few centimetres. p in metres.
vec3 cfAsphalt(vec3 c, vec2 p) {
  float fw = length(fwidth(p));
  c *= 0.9 + 0.2 * (cfNoise(p / 14.0) * 0.6 + cfNoise(p / 4.1 + 3.7) * 0.4);
  vec2 cell = floor(p / vec2(11.0, 4.0));
  vec2 f = fract(p / vec2(11.0, 4.0));
  float strip = step(0.93, cfHash2(cell)) * step(0.15, f.x) * step(f.x, 0.85) * step(0.2, f.y) * step(f.y, 0.7);
  c *= 1.0 - 0.12 * strip;
  float grain = cfNoise(p * 9.0) * 0.5 + cfHash2(floor(p * 30.0)) * 0.5;
  return c * mix(1.0, 0.88 + 0.24 * grain, 1.0 - smoothstep(0.05, 0.45, fw));
}
// Pavers in stretcher bond, size metres each, every one a shade apart, with sunken joints; they
// blend to their mean where the joints would be finer than a pixel.
vec3 cfPavers(vec3 c, vec2 p, vec2 size, float warm) {
  float fw = length(fwidth(p));
  vec2 q = p / size;
  float row = floor(q.y);
  q.x += 0.5 * mod(row, 2.0);
  vec2 cell = floor(q), f = fract(q);
  float h = cfHash2(cell + row * 7.1);
  vec3 col = c * (0.9 + 0.18 * h) * mix(vec3(1.0), vec3(1.06, 0.97, 0.9), warm * cfHash2(cell + 3.3));
  vec2 edge = min(f, 1.0 - f) * size;
  float joint = 1.0 - smoothstep(0.0, 0.006 + fw * 0.6, min(edge.x, edge.y));
  col = mix(col, c * 0.7, joint * 0.75);
  return mix(col, c * 0.96, smoothstep(size.y * 0.12, size.y * 0.3, fw));
}
// Broken strokes: a hatch cut into dashes across it, each row offset.
float strokes(float u, float v, float period, float width) {
  float fw = max(fwidth(u), 1e-5);
  float p = exp2(floor(log2(fw * period * stylePx)) + 1.0);
  float row = floor(u / p + 0.5);
  return hatch(u, period, width) * step(0.45, fract(v / (p * 2.6) + fract(sin(row * 12.9898) * 43758.5)));
}
`;

const snap = ({ coloured }: Part) =>
  coloured
    ? `vec3 sv = diffuseColor.rgb;
       float sGreen = smoothstep(0.02, 0.06, sv.g - max(sv.r, sv.b));
       float sBlue = smoothstep(0.02, 0.07, sv.b - sv.r) * (1.0 - sGreen);`
    : 'float sGreen = 0.0, sBlue = 0.0;';

/** Buildings in the palette's six finishes by their colour hash, with windows and pale roofs. */
const paletteBuilding =
  (ink: boolean): Code =>
  (p, part) =>
    part.coloured
      ? `vec3 sv = vColor.rgb;
         sh = fract(sin(dot(floor(sv * 300.0 + 0.5), vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 6.0;
         base = sh < 1.0 ? ${vec(p.buildings[0])} : sh < 2.0 ? ${vec(p.buildings[1])} : sh < 3.0 ? ${vec(p.buildings[2])}
           : sh < 4.0 ? ${vec(p.buildings[3])} : sh < 5.0 ? ${vec(p.buildings[4])} : ${vec(p.buildings[5])};
         win = smoothstep(0.02, 0.10, length(diffuseColor.rgb - sv)) * (1.0 - smoothstep(0.4, 0.7, abs(sw.y)));
         ${ink ? '' : `base = mix(base, ${vec(p.window)}, win);`}
         base = mix(base, ${ink ? vec(p.buildings[0]) : 'vec3(0.93, 0.90, 0.85)'}, 0.6 * smoothstep(0.6, 0.9, sw.y));`
      : `base = ${vec(p.buildings[0])};`;

const sharedBase: Partial<Record<Element, Code>> = {
  ground: (p) => `base = ${vec(p.ground)};`,
  surroundings: (p, part) =>
    `${snap(part)} base = mix(mix(${vec(p.ground)}, ${vec(p.grass)}, sGreen), ${vec(p.water)}, sBlue);`,
  airside: (
    p,
    part,
  ) => `${snap(part)} base = mix(mix(${vec(p.road)}, ${vec(p.grass)}, sGreen), ${vec(p.water)}, sBlue);
      base = mix(base, ${vec(p.marking)}, smoothstep(0.72, 0.85, min(sv.r, min(sv.g, sv.b))));`,
  road: (p) => `base = ${vec(p.road)};`,
  // The place tints: the style's ground with a trace of the place's colour.
  place: (p) => `base = mix(${vec(p.ground)}, diffuseColor.rgb, 0.3);`,
  walk: (p) => `base = ${vec(p.walk)};`,
  marking: (p, { coloured }) =>
    coloured ? 'base = mix(base, vec3(1.0), 0.15);' : `base = ${vec(p.marking)};`,
  deck: (p) => `base = ${vec(p.deck)};`,
  tree: (p) =>
    `float sl = dot(diffuseColor.rgb, vec3(0.3333)); base = mix(${vec(p.tree)} * (0.75 + 1.6 * sl), diffuseColor.rgb, 0.25);`,
  building: paletteBuilding(false),
  vehicle: () => 'base = mix(vec3(dot(base, vec3(0.3333))), base, 1.15);',
};

/** TASK-523: a glass-clad shade (the model city's last, the diorama's dark glass) is its window
 * grid: on a wall without windows (a garage's, a shed's) it drew a dark slab. Such a wall takes
 * the style's grey concrete `hex` instead. Near, a wall without windows has no pitch
 * (`vWindowInfo.z`) and a run length (`vFacade.w`), which gables and roofs lack; far, its
 * building has no windows (`vFarWindows`). */
export const bareWall = (hex: number) => `#ifdef CF_FAR
  bool bareWall = abs(sw.y) < 0.12 && vFarWindows < 0.5;
  #else
  bool bareWall = abs(sw.y) < 0.12 && vWindowInfo.z == 0.0 && vFacade.w > 0.0;
  #endif
  if (glassy > 0.5 && bareWall) {
    glassy = 0.0;
    base = ${vec(hex)};
  }`;

/** The diorama's buildings: stone, render and dark glass by the building's seed, a window grid
 * from the facade's own storeys (vWindowInfo), and a share of its windows lit warm. */
const dioramaBuilding: Code = (_p, { windowed }) => `vec3 sv = vColor.rgb;
  ${
    windowed
      ? 'sh = fract(sin(vDioramaSeed * 0.01371 + 1.7) * 43758.5453) * 10.0;'
      : 'sh = fract(sin(dot(floor(sv * 300.0 + 0.5), vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 10.0;'
  }
  float glassy = step(4.6, sh) * (1.0 - step(7.9, sh));
  base = sh < 1.4 ? ${vec(0xe8dfcb)} : sh < 2.6 ? ${vec(0xd6d0c3)} : sh < 3.4 ? ${vec(0xf1eee7)}
    : sh < 4.6 ? ${vec(0xcbba9b)} : sh < 6.1 ? ${vec(0x1b1e23)} : sh < 7.0 ? ${vec(0x252a31)}
    : sh < 7.9 ? ${vec(0x56636f)} : sh < 9.6 ? ${vec(0xa9abaa)} : ${vec(0x9a382b)};
  ${windowed ? bareWall(0xa9abaa) : ''}
  // Roofs: concrete in a few tones, dark on the glass towers, never one flat sheet.
  if (sw.y > 0.97) base = glassy > 0.5 ? ${vec(0x3f4247)}
    : mix(base, mix(${vec(0x9a9b99)}, ${vec(0xbcbcb8)}, fract(sh * 3.7)), 0.8);
  // Pitched roofs: slate, a shade lighter or darker block by block; terracotta where the map
  // gives a roof a clearly red colour (the app's default pitched roof is a pale pink-beige).
  else if (sw.y > 0.12) {
    float rv = fract(sin(dot(floor(wp.xz / 12.0), vec2(12.9898, 78.233))) * 43758.5453);
    float warm = smoothstep(0.17, 0.3, vColor.r - vColor.b);
    base = mix(${vec(0x40454d)}, ${vec(0x86493a)}, warm) * (0.86 + 0.24 * rv);
  }
  ${
    windowed
      ? `#ifdef CF_FAR
  // TASK-523: a far wall (far.ts): the window grid's average and its lit share, as below at a
  // distance; no cladding, rooms or shopfronts.
  if (abs(sw.y) < 0.12 && vFarWindows > 0.5) {
    bool g = glassy > 0.5;
    pane = g ? 0.71 : 0.24;
    litw = mix(g ? 0.06 : 0.05, g ? 0.16 : 0.15, smoothstep(0.0, 0.5, styleNight));
    litCol = mix(${vec(0xeab66e)}, ${vec(0xdfe3e4)}, 0.05) * 0.85 * mix(0.85, 1.0, glassy);
    winCol = g ? mix(${vec(0x111418)}, ${vec(0x2b333c)}, 0.33) : mix(${vec(0x2a2e35)}, base * 0.42, 0.25);
  }
  #else
  if (vWindowInfo.z > 0.0 && abs(sw.y) < 0.12) {
    bool g = glassy > 0.5;
    float sh2 = fract(sh * 7.31);
    // Some stone and render facades read as piers: tall window strips between light columns.
    bool piers = !g && sh < 4.6 && sh2 < 0.3;
    float lv = vWindowInfo.y / vWindowInfo.z, al = vWindowInfo.x / (g ? 1.6 : piers ? 2.2 : 2.8);
    float fl = fract(lv), fa = fract(al);
    float rowPx = fwidth(lv), colPx = fwidth(al);
    float er = clamp(rowPx, 0.02, 0.2), ec = clamp(colPx, 0.02, 0.2);
    vec2 rb = g ? vec2(0.06, 0.89) : piers ? vec2(0.05, 0.95) : vec2(0.3, 0.76);
    vec2 cb = g ? vec2(0.07, 0.93) : piers ? vec2(0.3, 0.82) : vec2(0.24, 0.76);
    float rows = smoothstep(rb.x - er, rb.x + er, fl) * (1.0 - smoothstep(rb.y - er, rb.y + er, fl));
    float cols = smoothstep(cb.x - ec, cb.x + ec, fa) * (1.0 - smoothstep(cb.y - ec, cb.y + ec, fa));
    // Past a few pixels a window, the grid becomes its average so it never shimmers.
    rows = mix(rows, rb.y - rb.x, smoothstep(0.18, 0.42, rowPx));
    cols = mix(cols, cb.y - cb.x, smoothstep(0.18, 0.42, colPx));
    pane = rows * cols;
    float storey = floor(lv);
    float near = 1.0 - smoothstep(0.15, 0.4, max(rowPx, colPx));
    if (!g) {
      // Cladding: panel joints a storey-half by 1.4 m, each panel a shade off its neighbours.
      float pa = vWindowInfo.x / 1.4, pv = vWindowInfo.y / (vWindowInfo.z * 0.5);
      float ea = clamp(fwidth(pa), 0.01, 0.3), ev = clamp(fwidth(pv), 0.01, 0.3);
      float joint = max(1.0 - smoothstep(0.02, 0.02 + 1.5 * ea, abs(fract(pa + 0.5) - 0.5)),
                        1.0 - smoothstep(0.02, 0.02 + 1.5 * ev, abs(fract(pv + 0.5) - 0.5)));
      float panel = fract(sin(dot(vec3(floor(pa), floor(pv), sh), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      float clad = step(0.35, sh2) * (1.0 - smoothstep(0.2, 0.5, max(ea, ev)));
      base *= 1.0 + clad * (0.05 * (panel - 0.5) - 0.1 * joint);
    }
    float run = g ? floor(al / 2.0) : floor(al);
    float cell = fract(sin(dot(vec3(storey, run, sh * 37.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    float busy = 0.45 + 1.1 * fract(sin(storey * 91.7 + sh * 13.1) * 43758.5453);
    float far = smoothstep(0.18, 0.42, max(rowPx, colPx));
    // TASK-717: what is picked a window or a storey fades to its mean with the lit share, else
    // windows under a pixel draw each pixel a different window's colour, a crawling speckle.
    busy = mix(busy, 1.0, smoothstep(0.35, 0.8, rowPx));
    float farC = smoothstep(0.5, 1.0, far), tone0 = fract(cell * 97.13), tone = mix(tone0, 0.5, farC);
    float share = busy * mix(g ? 0.06 : 0.05, g ? 0.16 : 0.15, smoothstep(0.0, 0.5, styleNight));
    litw = mix(step(cell, share), share, far);
    litCol = mix(${vec(0xeab66e)}, ${vec(0xdfe3e4)}, mix(step(0.95, tone), 0.05, farC)) * (0.7 + 0.3 * tone) * mix(0.85, 1.0, glassy);
    winCol = g ? mix(${vec(0x111418)}, ${vec(0x2b333c)}, tone0 * tone0) : piers ? ${vec(0x1d2025)} : mix(${vec(0x2a2e35)}, base * 0.42, 0.25);
    if (g) {
      // Curtain wall: the sky caught higher up and in broad diagonal sheens on the dark glass...
      float sheen = smoothstep(0.55, 1.0, sin(vWindowInfo.x * 0.07 + vWindowInfo.y * 0.045 + sh * 3.0));
      winCol += ${vec(0x1d2630)} * (0.35 * smoothstep(0.0, 90.0, vWindowInfo.y) + 0.5 * sheen);
      // ...and, in the lit bays, the room: brighter under its ceiling lights, desks and people
      // as dark shapes from the floor up.
      float sub = floor(fa * 3.0);
      float fig = fract(sin(dot(vec3(storey, floor(al) * 3.0 + sub, sh), vec3(7.13, 3.77, 1.91))) * 43758.5453);
      float top = 0.28 + 0.3 * fig;
      float shape = step(0.45, fig) * (1.0 - smoothstep(top - er, top + er, fl));
      vec3 room = litCol * (0.72 + 0.42 * smoothstep(0.4, 0.86, fl));
      room = mix(room, litCol * 0.32, 0.85 * shape);
      litCol = mix(litCol * 0.92, room, near);
    } else {
      litCol *= mix(1.0, 0.8 + 0.3 * smoothstep(0.3, 0.75, fl), near);
    }
    // The street storey: shopfronts, a fascia band over some, lit warm after dark.
    if (storey < 0.5 && vWindowInfo.y < 5.5 && !g) {
      float sa = vWindowInfo.x / 6.0, sf = fract(sa), es = clamp(fwidth(sa), 0.02, 0.2);
      float shop = fract(sin(floor(sa) * 17.3 + sh * 5.7) * 43758.5453);
      float fr = smoothstep(0.08 - er, 0.08 + er, fl) * (1.0 - smoothstep(0.7 - er, 0.7 + er, fl));
      float fc = smoothstep(0.06 - es, 0.06 + es, sf) * (1.0 - smoothstep(0.94 - es, 0.94 + es, sf));
      pane = mix(fr * fc, 0.55, far);
      float band = step(0.74, fl) * (1.0 - step(0.9, fl)) * step(0.45, sh2);
      base = mix(base, sh2 < 0.62 ? ${vec(0xb3392c)} : sh2 < 0.8 ? ${vec(0x22304a)} : ${vec(0x2a2c30)}, band);
      litw = mix(0.15, 0.9, smoothstep(0.1, 0.6, styleNight)) * step(0.25, shop);
      litCol = mix(${vec(0xf0c07a)}, ${vec(0xf3e6cf)}, step(0.7, shop));
      winCol = ${vec(0x2a2f36)};
    }
  }
  #endif`
      : ''
  }`;

/** TASK-543: a styled plain wall's colour (vStyle.x, sRGB packed) and material, in `modelBuilding`
 * after the facade kinds: brick keeps its bond, glass is drawn as the glass buildings are. */
const modelWallColour = `
  sCode = vStyle.y;
  if (sCode > 0.5 && fk < 0.5) {
    wallMat = mod(floor(sCode / 2.0), 8.0);
    if (wallMat > 0.5) {
      // TASK-544: 5, 6 and 5 bits of red, green and blue (facade-style.ts packStyleX).
      float c16 = mod(vStyle.x, 65536.0);
      vec3 wc = vec3(floor(c16 / 2048.0) / 31.0, mod(floor(c16 / 32.0), 64.0) / 63.0, mod(c16, 32.0) / 31.0);
      wc = mix(wc / 12.92, pow((wc + 0.055) / 1.055, vec3(2.4)), step(0.04045, wc));
      base = wc * (0.96 + 0.08 * sh3);
      brick = 1.0 - step(1.5, wallMat);
      // The glass towers stay glass unless the map gives the walls a finish or they are new flats
      // (TASK-544), nor a retail box's cladding (TASK-546).
      // (TASK-570: nor a themed wall.)
      glassy = mod(floor(sCode / 8192.0), 2.0) > 0.5 || mod(floor(sCode / 16384.0), 2.0) > 0.5
        || mod(floor(sCode / 2097152.0), 2.0) > 0.5 || mod(floor(sCode / 4194304.0), 2.0) > 0.5
        ? step(6.5, wallMat) : max(glassy, step(6.5, wallMat));
      if (glassy > 0.5) { base = ${vec(0x2f3742)} * (0.94 + 0.12 * sh3); brick = 0.0; }
    }
  }`;

/** TASK-543: stone, concrete panels, metal and siding (wallMat 3 to 6) at the wall's point `wq`
 * (metres along and up), each joint fading to the mean where it would be finer than a pixel. */
const modelWallTexture = `
      if (wallMat < 3.5) {
        // Ashlar: courses 0.55 m, blocks 1.1 m, each course half a block over; each block a shade
        // off, the joints a little darker.
        float cv = wq.y / 0.55, cu = wq.x / 1.1 + 0.5 * mod(floor(cv), 2.0);
        float ej = max(fwidth(cv), fwidth(cu));
        float joint = 1.0 - smoothstep(0.02, 0.02 + 1.5 * ej, min(min(fract(cv), 1.0 - fract(cv)) * 0.55, min(fract(cu), 1.0 - fract(cu)) * 1.1) / 0.55);
        float block = cfHash2(vec2(floor(cu), floor(cv)) + sh);
        base *= mix(1.0, (0.95 + 0.08 * block) * (1.0 - 0.14 * joint), 1.0 - smoothstep(0.25, 0.6, ej));
      } else if (wallMat < 4.5) {
        // Concrete panels, 2.4 by 1.5 m, with dark joints, each panel a shade apart and stained.
        float pu = wq.x / 2.4, pv = wq.y / 1.5;
        float ej = max(fwidth(pu), fwidth(pv));
        float joint = max(1.0 - smoothstep(0.008, 0.008 + 1.5 * ej, min(fract(pu), 1.0 - fract(pu))),
                          1.0 - smoothstep(0.012, 0.012 + 1.5 * ej, min(fract(pv), 1.0 - fract(pv))));
        float panel = cfHash2(vec2(floor(pu), floor(pv)) + sh * 3.0);
        base *= mix(1.0, (0.95 + 0.07 * panel) * (1.0 - 0.25 * joint), 1.0 - smoothstep(0.2, 0.5, ej));
        base *= 0.96 + 0.08 * cfNoise(wq * vec2(0.6, 0.25));
      } else if (wallMat < 5.5) {
        float wAge = mod(floor(sCode / 16.0), 4.0);
        if (mod(floor(sCode / 2097152.0), 2.0) > 0.5 || (mod(floor(sCode / 512.0), 2.0) > 0.5 && wAge > 2.5)) {
          // TASK-546: sandwich panels (retail boxes, new sheds): a joint every metre up, a fainter
          // one every 6 m along, a fine profile in each panel.
          float pv = wq.y, pu = wq.x / 6.0;
          float ev = fwidth(pv), eu = fwidth(pu);
          float joint = max(1.0 - smoothstep(0.012, 0.012 + 1.5 * ev, min(fract(pv), 1.0 - fract(pv))),
                            0.5 * (1.0 - smoothstep(0.002, 0.002 + 1.5 * eu, min(fract(pu), 1.0 - fract(pu)))));
          float micro = 0.98 + 0.03 * smoothstep(0.3, 0.7, fract(wq.y / 0.125));
          base *= mix(1.0, (1.0 - 0.24 * joint) * micro, 1.0 - smoothstep(0.2, 0.5, max(ev, eu * 6.0)));
        } else {
        // Profiled metal: ribs every 0.2 m, a lit and a shaded flank.
        float ru = wq.x / 0.2;
        float er = fwidth(ru);
        float rib = smoothstep(0.0, 0.5, abs(fract(ru) - 0.5));
        base *= mix(1.0, 0.9 + 0.16 * rib, 1.0 - smoothstep(0.25, 0.6, er));
        }
      } else if (mod(floor(sCode / 16.0), 4.0) > 2.5) {
        // TASK-546: a new house's timber: upright boards 0.14 m wide, each a shade off, dark joints.
        float lu = wq.x / 0.14;
        float el = fwidth(lu);
        float board = cfHash2(vec2(floor(lu), sh));
        float joint = 1.0 - smoothstep(0.04, 0.04 + 1.5 * el, min(fract(lu), 1.0 - fract(lu)));
        base *= mix(0.97, (0.9 + 0.16 * board) * (1.0 - 0.3 * joint) * (0.96 + 0.08 * cfNoise(wq * vec2(2.0, 0.3))), 1.0 - smoothstep(0.25, 0.6, el));
      } else {
        // Siding: laps every 0.2 m, a shadow under each.
        float lu = wq.y / 0.2;
        float el = fwidth(lu);
        base *= mix(0.95, 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.35, fract(lu))), 1.0 - smoothstep(0.25, 0.6, el));
      }`;

/** TASK-543: a shed's or works' wall (facade-style.ts industrial), in the window block of
 * `modelBuilding`, over its cladding: a concrete plinth, a flashing along the top, a high strip of
 * windows on runs long enough, and loading doors (roller shutters) along some runs with a door for
 * people beside the first. Sets the pane and its light. */
const modelIndustrialWall = `
      float runU = wq.x - vFacade.z, runL = max(vFacade.w, 0.01), wallH = vFacade.y;
      float ax = max(fwidth(wq.x), 1e-4), ay = max(fwidth(wq.y), 1e-4);
      float far = smoothstep(0.08, 0.25, max(ax, ay));
      float rh = cfHash2(vec2(floor(vFacade.z * 0.37), sh));
      // TASK-546: its age (facade-style.ts shedAge): 1 an older brick works, 2 post-war concrete
      // or sheet, 3 a new hall in sandwich panels.
      float ia = mod(floor(sCode / 16.0), 4.0);
      bool oldW = ia > 0.5 && ia < 1.5, newW = ia > 2.5;
      // The plinth (a blue-brick course on older works) and the flashing.
      float plinth = 1.0 - smoothstep(0.6 - ay, 0.6 + ay, wq.y);
      float flash = smoothstep(wallH - 0.35 - ay, wallH - 0.35 + ay, wq.y) * (oldW ? 0.0 : 1.0);
      base = mix(base, oldW ? ${vec(0x5a4f49)} : ${vec(0x9b9892)}, plinth);
      base = mix(base, base * 1.12 + 0.03, flash);
      float dTop = 4.5;
      if (oldW) {
        // Tall windows of small panes in bays of about 4.5 m, iron glazing bars, a darker brick
        // arch over each and a stone sill under it.
        float nb = max(floor(runL / 4.5 + 0.5), 1.0), bw = runL / nb;
        float bx = (fract(runU / bw) - 0.5) * bw;
        float ww = min(1.9, bw - 1.2), wb = 1.1, wt = min(wallH - 1.0, 4.6);
        float inW = step(4.0, runL) * step(2.8, wallH) * step(0.6, ww)
          * (1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bx)))
          * smoothstep(wb - ay, wb + ay, wq.y) * (1.0 - smoothstep(wt - ay, wt + ay, wq.y));
        float cols = max(floor(ww / 0.32 + 0.5), 1.0);
        float gx = fract((bx + 0.5 * ww) / ww * cols), gy = fract((wq.y - wb) / 0.42);
        float bars = max(1.0 - smoothstep(0.05, 0.05 + 1.5 * ax * cols / ww, min(gx, 1.0 - gx)),
                         1.0 - smoothstep(0.05, 0.05 + 1.5 * ay / 0.42, min(gy, 1.0 - gy))) * (1.0 - far);
        pane = inW * mix(1.0 - bars, 0.7, far);
        base = mix(base, ${vec(0x3f4448)}, inW * bars);
        float around = step(4.0, runL) * step(0.6, ww) * (1.0 - smoothstep(0.5 * ww + 0.12 - ax, 0.5 * ww + 0.12 + ax, abs(bx)));
        float arch = around * smoothstep(wt - ay, wt + ay, wq.y) * (1.0 - smoothstep(wt + 0.38 - ay, wt + 0.38 + ay, wq.y));
        float sillW = around * smoothstep(wb - 0.14 - ay, wb - 0.14 + ay, wq.y) * (1.0 - smoothstep(wb - ay, wb + ay, wq.y));
        base = mix(base, base * 0.72, arch * (1.0 - far));
        base = mix(base, ${vec(0xd8d0c0)}, sillW * (1.0 - far));
        dTop = min(4.0, wb - 0.2 + 3.0);
      } else {
        // A strip of windows: high up on post-war walls (panes of 1.5 m); on new ones under the
        // coloured band along the top, its colour by the wall's seed.
        float bandH = newW ? min(1.4, max(0.8, 0.12 * wallH)) : 0.0;
        float bTop = wallH - 0.35, bBot = bTop - bandH;
        float band = newW ? smoothstep(bBot - ay, bBot + ay, wq.y) * (1.0 - smoothstep(bTop - ay, bTop + ay, wq.y)) : 0.0;
        float bc = fract(sh * 5.3);
        base = mix(base, bc < 0.2 ? ${vec(0x2d4f7a)} : bc < 0.4 ? ${vec(0xa8382f)} : bc < 0.55 ? ${vec(0x3f6e45)}
          : bc < 0.7 ? ${vec(0xc77a2e)} : bc < 0.85 ? ${vec(0x3a3d42)} : ${vec(0x2f6f6c)}, band);
        float sTop = newW ? bBot - 0.5 : wallH - 0.9, sBot = sTop - (newW ? 1.0 : 0.9);
        float inRun = smoothstep(1.0 - ax, 1.0 + ax, runU) * (1.0 - smoothstep(runL - 1.0 - ax, runL - 1.0 + ax, runU));
        float strip = step(8.0, runL) * step(newW ? 6.0 : 5.0, wallH) * inRun
          * smoothstep(sBot - ay, sBot + ay, wq.y) * (1.0 - smoothstep(sTop - ay, sTop + ay, wq.y));
        float pu = fract((runU - 1.0) / 1.5);
        float mull = 1.0 - smoothstep(0.03, 0.03 + ax / 1.5 * 1.5, min(pu, 1.0 - pu));
        pane = strip * mix(1.0 - mull, 0.9, far);
        base = mix(base, newW ? ${vec(0x3b4046)} : ${vec(0x5e6368)}, strip * mull * (1.0 - far));
        dTop = newW ? sBot - 0.4 : 4.5;
      }
      // Loading doors: 4 m wide, up to 4.5 m tall, every 12 m along a run over 14 m long, on two
      // runs in five (one door on one older run in four); a door for people to the side of the
      // first.
      float dh = min(dTop, wallH - 1.2);
      float doors = step(14.0, runL) * step(rh, oldW ? 0.25 : 0.4) * step(3.5, wallH);
      float nd = oldW ? 1.0 : max(floor((runL - 4.0) / 12.0), 1.0);
      float dp = (runL - (nd - 1.0) * 12.0) * 0.5;
      float dk = clamp(floor((runU - dp) / 12.0 + 0.5), 0.0, nd - 1.0);
      float dx = runU - dp - dk * 12.0;
      float door = doors * (1.0 - smoothstep(2.0 - ax, 2.0 + ax, abs(dx))) * (1.0 - smoothstep(dh - ay, dh + ay, wq.y));
      float dFrame = doors * (1.0 - smoothstep(2.18 - ax, 2.18 + ax, abs(dx))) * (1.0 - smoothstep(dh + 0.18 - ay, dh + 0.18 + ay, wq.y)) - door;
      float slats = 0.92 + 0.08 * smoothstep(0.3, 0.7, fract(wq.y / 0.12));
      vec3 shutter = (rh < 0.15 ? ${vec(0x5f7589)} : rh < 0.25 ? ${vec(0xb9b4a6)} : ${vec(0x8d939a)}) * mix(slats, 0.96, far);
      // An older works' doors: two timber leaves, painted.
      if (oldW) shutter = (rh < 0.12 ? ${vec(0x2f4a3a)} : ${vec(0x5a3a2a)}) * mix(0.9 + 0.1 * smoothstep(0.4, 0.6, fract(dx / 0.15)), 0.95, far)
        * (1.0 - 0.5 * (1.0 - smoothstep(0.03, 0.05 + ax, abs(dx))) * (1.0 - far));
      base = mix(base, shutter, door);
      pane *= 1.0 - door;
      base = mix(base, ${vec(0x3b4046)}, max(dFrame, 0.0) * (1.0 - far));
      // A bumper strip under each door, the dock's.
      base = mix(base, ${vec(0x26282b)}, (oldW ? 0.0 : 1.0) * doors * (1.0 - smoothstep(2.0, 2.0 + ax, abs(dx))) * (1.0 - smoothstep(0.25, 0.25 + ay, wq.y)) * (1.0 - far));
      float px = dx + 3.4;
      float person = doors * (1.0 - step(0.5, dk)) * (1.0 - smoothstep(0.5 - ax, 0.5 + ax, abs(px))) * (1.0 - smoothstep(2.1 - ay, 2.1 + ay, wq.y));
      base = mix(base, ${vec(0x4a5560)}, person);
      pane *= 1.0 - person;
      run = floor((runU - 1.0) / 1.5) + vFacade.z * 1.618;
      float cell = fract(sin(dot(vec2(run, sh * 37.0), vec2(12.9898, 78.233))) * 43758.5453);
      float share = mix(0.0, 0.45, smoothstep(0.0, 0.6, styleNight));
      litw = mix(step(cell, share), share, far);
      // TASK-717: cool or warm a window, faded to their share with the windows (no speckle).
      litCol = mix(${vec(0xe4ecf2)}, ${vec(0xffd9a0)}, mix(step(0.7, cell), 0.3, smoothstep(0.5, 1.0, far))) * (0.8 + 0.3 * mix(cell, 0.5, smoothstep(0.5, 1.0, far)));
      winCol = mix(${vec(0x2b333b)}, ${vec(0x6f8496)}, 0.3);`;

/** TASK-546: a retail box's wall (facade-style.ts bigBox), in the window block of `modelBuilding`,
 * over its sandwich cladding: a dark plinth, a fascia band in the brand's colour along the top under
 * a light coping, no windows but the entrance: glazing in the middle of the outline's first wall
 * run (`bigBoxEntrance`, the same numbers), mullions every 1.5 m, a transom, a pair of sliding
 * doors. rooftops.ts stands the canopy and the sign over it. Sets the pane and its light. */
const modelBigBox = `
      float runU = wq.x - vFacade.z, runL = max(vFacade.w, 0.01), wallH = vFacade.y;
      float ax = max(fwidth(wq.x), 1e-4), ay = max(fwidth(wq.y), 1e-4);
      float far = smoothstep(0.08, 0.25, max(ax, ay));
      float bandM = min(1.8, max(1.0, 0.2 * wallH));
      float eW = min(12.0, 0.4 * runL), eH = max(2.4, min(4.2, wallH - bandM - 0.8));
      float brand = mod(floor(sCode / 131072.0), 8.0);
      vec3 bc = brand < 0.5 ? ${vec(0xa8382f)} : brand < 1.5 ? ${vec(0x2d4f7a)} : brand < 2.5 ? ${vec(0x3f6e45)}
        : brand < 3.5 ? ${vec(0xc77a2e)} : brand < 4.5 ? ${vec(0xd2a93a)} : brand < 5.5 ? ${vec(0x5a3f6b)}
        : brand < 6.5 ? ${vec(0x2f6f6c)} : ${vec(0x3a3d42)};
      float plinth = 1.0 - smoothstep(0.5 - ay, 0.5 + ay, wq.y);
      base = mix(base, ${vec(0x7d7b77)}, plinth);
      float cTop = wallH - 0.2;
      float band = smoothstep(cTop - bandM - ay, cTop - bandM + ay, wq.y) * (1.0 - smoothstep(cTop - ay, cTop + ay, wq.y));
      base = mix(base, bc, band);
      base = mix(base, ${vec(0xc9cbcc)}, smoothstep(cTop - ay, cTop + ay, wq.y));
      float ex = runU - 0.5 * runL;
      float ent = step(abs(vFacade.z), 0.01) * step(eW + 1.0, runL)
        * (1.0 - smoothstep(0.5 * eW - ax, 0.5 * eW + ax, abs(ex))) * (1.0 - smoothstep(eH - ay, eH + ay, wq.y));
      float surround = step(abs(vFacade.z), 0.01) * step(eW + 1.0, runL)
        * (1.0 - smoothstep(0.5 * eW + 0.25 - ax, 0.5 * eW + 0.25 + ax, abs(ex))) * (1.0 - smoothstep(eH + 0.25 - ay, eH + 0.25 + ay, wq.y)) - ent;
      float mu = fract((ex + 0.5 * eW) / 1.5);
      float mull = 1.0 - smoothstep(0.035, 0.035 + 1.5 * ax / 1.5, min(mu, 1.0 - mu));
      float transom = 1.0 - smoothstep(0.03, 0.03 + ay, abs(wq.y - 2.5));
      float doors = (1.0 - smoothstep(1.2 - ax, 1.2 + ax, abs(ex))) * (1.0 - step(2.5, wq.y));
      float meet = (1.0 - smoothstep(0.02, 0.02 + ax, abs(ex))) * doors;
      float frame = max(max(mull * (1.0 - doors), transom), meet) * (1.0 - far);
      pane = ent * mix(1.0 - frame, 0.85, far);
      base = mix(base, ${vec(0x3b4046)}, ent * frame);
      base = mix(base, ${vec(0x4f5357)}, max(surround, 0.0) * (1.0 - far));
      run = floor(ex / 1.5);
      litw = ent * mix(0.05, 0.95, smoothstep(0.1, 0.6, styleNight));
      litCol = ${vec(0xf6ecda)};
      winCol = mix(${vec(0x29313a)}, ${vec(0x4d5862)}, 0.35 + 0.2 * smoothstep(0.5, 3.0, wq.y));`;

/** TASK-543: the model city's storeys at a real height, in the window block of `modelBuilding`.
 * The wall (vFacade.y tall) has a street storey `streetH` tall (none yet) and over it `storeys`
 * storeys `pz` apart, 2.8 to 4.2 m, and a band under the eaves for what is left. Mapped levels set
 * the count where they fit that range; where they would stretch the storeys there are more of them,
 * where they would squash them fewer. Unmapped walls take the building's own pitch. A wall without
 * a style (vStyle) keeps its mapped pitch, as before. */
const modelStoreys = `
    bool styled = sCode > 0.5;
    float pz = vWindowInfo.z, streetH = 0.0, storeys = 1e4;
    // TASK-544: the storey classes the walls' style carries (facade-style.ts storeyClass,
    // streetClass), so the balconies stand on the floors drawn here.
    float lay = floor(vStyle.x / 65536.0);
    // The street storey (facade-style.ts grounds): 1 shopfronts, 2 a stone base with doors.
    float gnd = styled && fk < 0.5 ? mod(floor(sCode / 64.0), 4.0) : 0.0;
    // How much of the window a blind covers (modelWindowDetails).
    float blind = 0.0;
    // Its age (facade-style.ts ages): 1 older, 2 post-war, 3 new.
    float age0 = styled && fk < 0.5 && !g ? mod(floor(sCode / 16.0), 4.0) : 0.0;
    // TASK-570: a design theme draws the walls (themes/index.ts); its row in the table. TASK-735:
    // only where a themed wall may draw (context.ts CF_THEMES): without it the themes' code
    // compiles out, which halves the program's compile under ANGLE's Direct3D 11.
    #ifdef CF_THEMES
    bool themed = styled && fk < 0.5 && mod(floor(sCode / 4194304.0), 2.0) > 0.5;
    #else
    const bool themed = false;
    #endif
    float tr = themed ? mod(floor(sCode / 16384.0), 64.0) : 0.0;
    vec4 t0 = themed ? cfTheme(tr, 0) : vec4(0.0);
    if (styled && fk < 3.5) {
      bool mapped = mod(floor(sCode / 2048.0), 2.0) > 0.5;
      // Shops take a taller street storey, 3.8 to 5 m; a building too low for a storey over it is
      // all shop. A theme's street storey is its own height (themes/index.ts themeLayout).
      if (themed) {
        streetH = mod(floor(sCode / 1024.0), 2.0) > 0.5 ? 0.0 : t0.z;
        if (vFacade.y - streetH < 3.1) streetH = max(vFacade.y - 0.4, 0.0);
      } else if (gnd > 0.5 && gnd < 1.5) {
        streetH = 4.1 + 0.3 * mod(floor(lay / 8.0), 4.0);
        if (vFacade.y - streetH < 3.1) streetH = max(vFacade.y - 0.4, 0.0);
      }
      float avail = max(vFacade.y - streetH - 0.3, 0.0);
      float target = mapped ? avail / max(1.0, floor(vFacade.y / vWindowInfo.z + 0.5) - step(0.5, streetH) * (themed ? t0.w : 1.0))
        : themed ? cfTheme(tr, 1).x : 2.8 + 0.2 * mod(lay, 8.0);
      float kMin = ceil(avail / 4.2 - 0.01), kMax = floor(avail / 2.8 + 0.01);
      storeys = kMin <= kMax ? clamp(floor(avail / target + 0.5), kMin, kMax) : kMax;
      pz = storeys > 0.5 ? min(avail / storeys, 4.2) : 4.2;
    }`;

/** TASK-543: the windows' details close up, in `modelBays` (whose bay, storey and window it reads):
 * a blind drawn down to its own height in some windows, a stone sill under the older and plain
 * ones with a planter on a few, and shutters beside them where the style says (central Europe's
 * homes and older blocks), a few closed. All fade into the wall's mean as the windows get small. */
const modelWindowDetails = `
      float nearD = (1.0 - smoothstep(0.05, 0.12, max(ax, ay))) * live;
      float wh = cfHash2(vec2(run, storey) + sh), wh2 = fract(wh * 53.7), wh3 = fract(wh * 91.3);
      // Blinds: none in half the windows, the rest down 10 to 60 % of the glazing.
      float drop = wh2 < 0.5 ? 0.0 : 0.1 + 0.5 * (wh2 - 0.5) / 0.5;
      float bTop = head - drop * (head - sill);
      blind = mix(smoothstep(bTop - ay, bTop + ay, sy) * step(0.001, drop), 0.15 * drop, far) * pane;
      if (!g && age < 1.5 && nearD > 0.001) {
        float wide = 0.5 * ww + fw;
        // A sill: a pale ledge under the window, its shadow on the wall below.
        float sx = 1.0 - smoothstep(wide + 0.06 - ax, wide + 0.06 + ax, abs(bx));
        float ledge = sx * smoothstep(sill - fw - 0.09 - ay, sill - fw - 0.09 + ay, sy) * (1.0 - smoothstep(sill - fw - ay, sill - fw + ay, sy));
        float under = sx * smoothstep(sill - fw - 0.2, sill - fw - 0.09 - ay, sy) * (1.0 - smoothstep(sill - fw - 0.09 - ay, sill - fw - 0.09, sy));
        base = mix(base, ${vec(0xe4ddcd)}, ledge * nearD);
        base *= 1.0 - 0.2 * under * nearD;
        // A planter on one window in ten above the street: a box, flowers along its top.
        if (wh3 < 0.1 && storey > 0.5) {
          float px = 1.0 - smoothstep(0.5 * ww - 0.08 - ax, 0.5 * ww - 0.08 + ax, abs(bx));
          float box = px * smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(sill + 0.18 - ay, sill + 0.18 + ay, sy));
          float leaves = px * smoothstep(sill + 0.18 - ay, sill + 0.18 + ay, sy) * (1.0 - smoothstep(sill + 0.34 - ay, sill + 0.34 + ay, sy));
          float bloom = step(0.55, cfNoise(vec2(bx, sy) * 14.0 + wh * 9.0));
          vec3 flower = wh < 0.03 ? ${vec(0xc8323a)} : wh < 0.06 ? ${vec(0xe07aa0)} : ${vec(0xe8e2d0)};
          base = mix(base, wh2 < 0.5 ? ${vec(0x9a5236)} : ${vec(0x3e4a40)}, box * nearD);
          base = mix(base, mix(${vec(0x40662f)}, flower, bloom), leaves * nearD);
          pane *= 1.0 - leaves * nearD;
        }
        // Shutters: a leaf each side as wide as half the window, slatted; one window in twelve shut.
        if (mod(floor(sCode / 256.0), 2.0) > 0.5) {
          vec3 sc = fh < 0.3 ? ${vec(0x4f6b4a)} : fh < 0.55 ? ${vec(0x5c6f7d)} : fh < 0.8 ? ${vec(0x6b4a33)} : ${vec(0xd6d0c2)};
          float shut = step(wh3, 0.18) * step(0.1, wh3);
          float leafX = shut > 0.5 ? 1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bx))
            : smoothstep(wide - ax, wide + ax, abs(bx)) * (1.0 - smoothstep(wide + 0.5 * ww - ax, wide + 0.5 * ww + ax, abs(bx)));
          float leaf = leafX * smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(head - ay, head + ay, sy));
          float slat = 0.85 + 0.15 * smoothstep(0.3, 0.6, fract(sy / 0.07));
          sc *= mix(1.0, slat, 1.0 - smoothstep(0.012, 0.03, ay));
          base = mix(base, sc, leaf * nearD);
          pane *= 1.0 - leaf * nearD * shut;
          blind *= 1.0 - leaf * nearD * shut;
        }
      }`;

/** TASK-543: a plain facade's bays, in the window block of `modelBuilding`: windows of a fixed
 * size in metres, a whole number of bays to each wall run (vFacade.z, .w; context.ts wallRuns),
 * evenly spaced, the first and last bay's window inset from the run's ends, so none is cut at a
 * corner; none in the band under the eaves. The building's age (facade-style.ts ages) sets the
 * windows: 1 older, narrow and tall in a stone surround under a cap, string courses at the floors
 * and a cornice; 2 post-war, ribbon windows with panel joints; 3 new, storey-high glazing between
 * fins. Sets the pane, its frame and the bay (`run`). */
const modelBays = `
      float age = g ? 0.0 : mod(floor(sCode / 16.0), 4.0);
      float runU = vWindowInfo.x - vFacade.z, runL = max(vFacade.w, 0.01);
      float ww = age < 0.5 ? 1.4 : age < 1.5 ? 1.1 : 1.4, bay = age < 1.5 ? 2.8 - 0.2 * age : age < 2.5 ? 1.45 : 1.8;
      float nb = g ? max(floor(runL / 1.6 + 0.5), 1.0) : min(floor(runL / bay + 0.5), floor(runL / (ww + 0.7)));
      if (age > 1.5) nb = floor((runL - 1.0) / bay + 0.5);
      float bw = runL / max(nb, 1.0);
      if (g) ww = bw - 0.1;
      if (age > 1.5) ww = bw - (age < 2.5 ? 0.08 : 0.3);
      float bu = runU / bw, bx = (fract(bu) - 0.5) * bw;
      if (age > 1.5) {
        // Ribbons and fins: bays over the run less half a metre at each end.
        bu = (runU - 0.5) / ((runL - 1.0) / max(nb, 1.0));
        bw = (runL - 1.0) / max(nb, 1.0);
        bx = (fract(bu) - 0.5) * bw;
      }
      // TASK-546: a new house: wide windows about 3 m apart, two in five floor to ceiling, in thin
      // dark frames, no fins.
      bool mhouse = age > 2.5 && mod(floor(sCode / 4096.0), 2.0) > 0.5;
      if (mhouse) {
        nb = runL >= 2.0 ? max(floor((runL - 1.0) / 3.0 + 0.5), 1.0) : 0.0;
        bw = (runL - 1.0) / max(nb, 1.0);
        bu = (runU - 0.5) / bw;
        bx = (fract(bu) - 0.5) * bw;
        ww = min(2.4, bw - 0.8);
      }
      float sy = (lv - storey) * pz;
      float sill = g ? 0.1 : age < 0.5 ? 0.85 : age < 1.5 ? 0.8 : age < 2.5 ? 1.0 : 0.15;
      float head = g ? pz - 0.12 : age < 0.5 ? pz - 0.6 : age < 1.5 ? pz - 0.45 : age < 2.5 ? pz - 0.55 : pz - 0.3;
      if (mhouse) sill = cfHash2(vec2(floor(bu), storey) + sh) < 0.4 ? 0.08 : 0.7;
      float ax = max(fwidth(runU), 1e-4), ay = max(fwidth(vWindowInfo.y), 1e-4);
      float bpx = ax / bw;
      far = smoothstep(0.18, 0.42, max(ay / pz, bpx));
      float live = step(0.5, nb) * (1.0 - step(storeys - 0.001, storey));
      if (age > 1.5) live *= step(0.5, runU) * step(runU, runL - 0.5) * step(1.5, runL);
      float inCol = 1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bx));
      float inRow = smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(head - ay, head + ay, sy));
      float fw = g ? 0.04 : mhouse ? 0.05 : age < 0.5 ? 0.1 : age < 1.5 ? 0.17 : 0.05;
      float outCol = 1.0 - smoothstep(0.5 * ww + fw - ax, 0.5 * ww + fw + ax, abs(bx));
      float outRow = smoothstep(sill - fw - ay, sill - fw + ay, sy) * (1.0 - smoothstep(head + fw - ay, head + fw + ay, sy));
      pane = mix(inRow * inCol, (head - sill) / pz * ww / bw, far) * live;
      float frameMask = max(outRow * outCol * live - pane, 0.0) * (1.0 - far) * (g ? 0.4 : 1.0);
      float detail = 1.0 - far;
      if (age > 0.5 && age < 1.5) {
        // A stone surround and a cap over each window; a string course at each floor; a cornice.
        vec3 stone = mix(base, ${vec(0xe9e1cf)}, 0.7);
        float cap = (1.0 - smoothstep(0.5 * ww + 0.25 - ax, 0.5 * ww + 0.25 + ax, abs(bx)))
          * smoothstep(head + fw - ay, head + fw + ay, sy) * (1.0 - smoothstep(head + 0.4 - ay, head + 0.4 + ay, sy)) * live;
        float course = (1.0 - smoothstep(0.16 - ay, 0.16 + ay, sy)) * step(0.5, storey);
        float shadow = smoothstep(0.16 + ay, 0.2 + ay, sy) * (1.0 - smoothstep(0.24, 0.24 + ay, sy)) * step(0.5, storey);
        float dTop = vFacade.y - vWindowInfo.y;
        float cornice = 1.0 - smoothstep(0.55 - ay, 0.55 + ay, dTop);
        float under = smoothstep(0.55 + ay, 0.6, dTop) * (1.0 - smoothstep(0.72, 0.72 + ay, dTop));
        base = mix(base, stone, max(max(frameMask, cap * detail), max(course, cornice) * mix(1.0, 0.6, far)));
        base *= 1.0 - 0.18 * max(shadow, under) * detail - 0.06 * cornice * step(0.3, dTop);
        frameMask = 0.0;
      } else if (age > 1.5 && age < 2.5) {
        // Post-war: aluminium frames; the spandrels in panels, a joint at each floor and each bay.
        float spandrel = 1.0 - inRow;
        float jh = 1.0 - smoothstep(0.02, 0.02 + ay, min(abs(sy - 0.02), abs(sy - (sill - fw - 0.06))));
        float jv = (1.0 - smoothstep(0.015, 0.015 + ax, abs(abs(bx) - 0.5 * bw))) * spandrel;
        base = mix(base, base * 0.7, max(jh, jv) * detail * 0.8);
        base = mix(base, ${vec(0x8d9196)}, frameMask);
        frameMask = 0.0;
      } else if (mhouse) {
        base = mix(base, ${vec(0x2f3236)}, frameMask);
        frameMask = 0.0;
      } else if (age > 2.5) {
        // New: a fin at each bay's edge, lit on one face, its shadow on the wall beside it; dark
        // glass spandrels between the storeys.
        float edge = abs(bx) - 0.5 * ww;
        float fin = 1.0 - smoothstep(0.12 - ax, 0.12 + ax, abs(abs(bx) - 0.5 * bw));
        float side = sign(bx) * sign(sw.x + sw.z + 1e-4);
        base = mix(base, ${vec(0x4a525b)}, (1.0 - inRow) * outCol * live * 0.85 * detail);
        base = mix(base, mix(${vec(0xdcdfe0)}, ${vec(0xa4a9ad)}, step(0.0, side)), fin * live * detail);
        base *= 1.0 - 0.2 * step(0.0, edge) * (1.0 - fin) * step(0.0, side) * live * detail;
        base = mix(base, ${vec(0x3b4046)}, frameMask);
        frameMask = 0.0;
      }
      base = mix(base, ${vec(0xefeae0)}, frameMask);
      run = floor(bu) + vFacade.z * 1.618;
      ${modelWindowDetails}`;

/** TASK-544: a new apartment block's bays (facade-style.ts apartmentStyleOf), in the window block
 * of `modelBuilding` in place of `modelBays`: bays of about 3.6 m, floor-to-ceiling windows with a
 * French balcony's rail in every other column (or all), the rest of the usual height; by its
 * variant the windows set in deep reveals lined in the accent, boxed out in accent frames, with
 * accent panels beside them in two tones, or under bands along the floors. A penthouse's walls
 * are glazed nearly all along. Sets what `modelBays` sets, then the window details. */
const modelApartment = `
      float age = 3.0;
      float av = mod(floor(sCode / 32768.0), 4.0), acc = mod(floor(sCode / 131072.0), 8.0);
      bool ph = mod(floor(sCode / 1048576.0), 2.0) > 0.5;
      float par = mod(floor(lay / 32.0), 2.0), allT = mod(floor(lay / 64.0), 2.0);
      vec3 accent = acc < 0.5 ? ${vec(0x3e4247)} : acc < 1.5 ? ${vec(0x8e8a83)} : acc < 2.5 ? ${vec(0xb5653f)}
        : acc < 3.5 ? ${vec(0xc9a25a)} : acc < 4.5 ? ${vec(0x8c9a80)} : acc < 5.5 ? ${vec(0xa77b52)}
        : acc < 6.5 ? ${vec(0x4f6f78)} : ${vec(0xe8e6e0)};
      float runU = vWindowInfo.x - vFacade.z, runL = max(vFacade.w, 0.01);
      float nb = runL >= 3.0 ? max(1.0, floor(runL / 3.6 + 0.5)) : 0.0;
      float bw = runL / max(nb, 1.0);
      float bu = runU / bw, bi = floor(bu), bx = (fract(bu) - 0.5) * bw;
      float tallCol = ph || allT > 0.5 || mod(bi + par, 2.0) < 0.5 ? 1.0 : 0.0;
      float ww = ph ? bw - 0.4 : tallCol > 0.5 ? min(2.2, bw - 0.9) : min(1.4, bw - 1.0);
      float sy = (lv - storey) * pz;
      float sill = tallCol > 0.5 ? 0.06 : 0.9, head = pz - 0.35;
      float ax = max(fwidth(runU), 1e-4), ay = max(fwidth(vWindowInfo.y), 1e-4);
      float bpx = ax / bw;
      far = smoothstep(0.18, 0.42, max(ay / pz, bpx));
      float live = step(0.5, nb) * (1.0 - step(storeys - 0.001, storey)) * step(0.3, ww);
      float fw = 0.06;
      float inCol = 1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bx));
      float inRow = smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(head - ay, head + ay, sy));
      float outCol = 1.0 - smoothstep(0.5 * ww + fw - ax, 0.5 * ww + fw + ax, abs(bx));
      float outRow = smoothstep(sill - fw - ay, sill - fw + ay, sy) * (1.0 - smoothstep(head + fw - ay, head + fw + ay, sy));
      pane = mix(inRow * inCol, (head - sill) / pz * ww / bw, far) * live;
      float frameMask = max(outRow * outCol * live - pane, 0.0) * (1.0 - far);
      float detail = 1.0 - far;
      if (av < 0.5) {
        // Recessed: a reveal 0.3 m round the window lined in the accent, its head in shade.
        float rc = 1.0 - smoothstep(0.5 * ww + 0.3 - ax, 0.5 * ww + 0.3 + ax, abs(bx));
        float rr = smoothstep(sill - 0.3 - ay, sill - 0.3 + ay, sy) * (1.0 - smoothstep(head + 0.3 - ay, head + 0.3 + ay, sy));
        float rv = rc * rr * live * (1.0 - inRow * inCol);
        base = mix(base, accent * 0.8, rv * mix(1.0, 0.5, far));
        base *= 1.0 - 0.3 * rv * smoothstep(head - 0.05, head + 0.3, sy) * detail;
      } else if (av < 1.5) {
        // Projecting: a box frame 0.22 m round the window in the accent, a shadow under it.
        float bc = 1.0 - smoothstep(0.5 * ww + 0.22 - ax, 0.5 * ww + 0.22 + ax, abs(bx));
        float br = smoothstep(sill - 0.22 - ay, sill - 0.22 + ay, sy) * (1.0 - smoothstep(head + 0.22 - ay, head + 0.22 + ay, sy));
        float bxm = max(bc * br * live - inRow * inCol * live, 0.0);
        base = mix(base, accent, bxm * mix(1.0, 0.6, far));
        float under = bc * live * smoothstep(sill - 0.55, sill - 0.24, sy) * (1.0 - step(sill - 0.22, sy));
        base *= 1.0 - 0.28 * under * detail;
      } else if (av < 2.5) {
        // Panels: a storey-high panel 0.9 m wide beside each window, in two tones of the accent,
        // with dark joints.
        float e0 = 0.5 * ww + 0.12, e1 = e0 + 0.9;
        float pn = smoothstep(e0 - ax, e0 + ax, abs(bx)) * (1.0 - smoothstep(e1 - ax, e1 + ax, abs(bx))) * live;
        float tone = cfHash2(vec2(bi * 2.0 + step(0.0, bx), storey) + sh);
        base = mix(base, mix(accent, accent * 1.18 + 0.03, step(0.5, tone)), pn * mix(1.0, 0.7, far));
        float joint = 1.0 - smoothstep(0.012, 0.012 + 1.5 * ay, min(sy, pz - sy));
        base *= 1.0 - 0.3 * joint * pn * detail;
      } else {
        // Banded: a slab band in the accent at each floor, its shadow under it.
        float band = (1.0 - smoothstep(0.3 - ay, 0.3 + ay, sy)) * step(0.5, storey + step(0.5, streetH));
        base = mix(base, accent, band * mix(1.0, 0.7, far));
        base *= 1.0 - 0.18 * smoothstep(pz - 0.12, pz, sy) * detail;
      }
      // A French balcony: a dark rail at 0.95 m across the tall windows, its glass below.
      float rail = (ph ? 0.0 : 1.0) * tallCol * inCol * live * smoothstep(0.92 - ay, 0.92 + ay, sy) * (1.0 - smoothstep(0.99 - ay, 0.99 + ay, sy)) * detail;
      pane *= 1.0 - rail;
      base = mix(base, ${vec(0x2f3236)}, rail);
      base = mix(base, ${vec(0x3b4046)}, frameMask);
      run = bi + vFacade.z * 1.618;
      ${modelWindowDetails}`;

/** TASK-543: a shop's street storey, in the window block of `modelBuilding` (after `modelStoreys`).
 * Shop units of about 6.5 m to each wall run, a pier at each end; in each a stall riser, the
 * window in a few panes, a glazed door at one side, and the fascia over it in the shop's own
 * colour with its lettering. Lit warm after dark. */
const modelShopfront = `
      float runU = vWindowInfo.x - vFacade.z, runL = max(vFacade.w, 0.01), uy = vWindowInfo.y;
      float nu = runL < 3.0 ? 0.0 : max(1.0, floor(runL / 6.5 + 0.5));
      float uw = runL / max(nu, 1.0);
      float ub = runU / uw, ui = floor(ub), ux = fract(ub) * uw;
      float ax = max(fwidth(runU), 1e-4), ay = max(fwidth(uy), 1e-4);
      float farS = smoothstep(0.06, 0.18, max(ax, ay));
      float uh = cfHash2(vec2(ui + vFacade.z * 1.618, fv * 23.0 + 0.5));
      float pier = min(0.35, 0.1 * uw), riser = 0.45;
      float glazTop = streetH - 1.0, fasB = streetH - 0.92, fasT = streetH - 0.22;
      float inX = smoothstep(pier - ax, pier + ax, ux) * (1.0 - smoothstep(uw - pier - ax, uw - pier + ax, ux)) * step(0.5, nu);
      float win = inX * smoothstep(riser - ay, riser + ay, uy) * (1.0 - smoothstep(glazTop - ay, glazTop + ay, uy));
      // The door, 1.1 m wide at one side, glazed down to the step.
      float d0 = uh < 0.5 ? pier + 0.12 : uw - pier - 1.22;
      float door = smoothstep(d0 - ax, d0 + ax, ux) * (1.0 - smoothstep(d0 + 1.1 - ax, d0 + 1.1 + ax, ux))
        * (1.0 - smoothstep(2.5 - ay, 2.5 + ay, uy)) * step(2.0, uw);
      win = max(win, door * inX);
      // Mullions about every 1.8 m, the door's frame and the transom over it.
      float gw = uw - 2.0 * pier, nm = max(1.0, floor(gw / 1.8 + 0.5));
      float mu = (ux - pier) / gw * nm;
      float mull = (1.0 - smoothstep(0.03, 0.03 + ax * nm / gw + 0.02, min(fract(mu), 1.0 - fract(mu)) * gw / nm));
      float dframe = door * (1.0 - smoothstep(0.05, 0.05 + ax, min(min(ux - d0, d0 + 1.1 - ux), 2.5 - uy)));
      float transom = inX * (1.0 - smoothstep(0.03, 0.03 + ay, abs(uy - 2.56))) * step(uy, glazTop);
      float bars = max(max(mull * step(riser, uy) * step(uy, glazTop), dframe), transom) * (1.0 - farS);
      pane = mix(win * (1.0 - bars), (glazTop - riser) / streetH * gw / uw * step(0.5, nu), farS);
      // Fascia over the unit, the shop's colour; its lettering, light blocks in the middle, close up.
      float fas = smoothstep(fasB - ay, fasB + ay, uy) * (1.0 - smoothstep(fasT - ay, fasT + ay, uy)) * step(0.5, nu);
      vec3 fasCol = uh < 0.22 ? ${vec(0x2f3a2e)} : uh < 0.4 ? ${vec(0x22304a)} : uh < 0.56 ? ${vec(0x6a2a22)}
        : uh < 0.72 ? ${vec(0x2a2c30)} : uh < 0.86 ? ${vec(0xd9cfb8)} : ${vec(0x8a2f26)};
      vec2 lq = vec2((ux - 0.5 * uw) / 0.22, (uy - 0.5 * (fasB + fasT)) / 0.3);
      float letters = step(abs(lq.x), 0.3 * uw / 0.22) * step(abs(lq.y), 0.5) * step(0.45, cfHash2(floor(lq) + uh * 41.0));
      fasCol = mix(fasCol, uh > 0.72 && uh < 0.86 ? ${vec(0x2a2c30)} : ${vec(0xefe6d2)}, letters * (1.0 - farS) * 0.9);
      base = mix(base * 0.82, fasCol, fas * mix(1.0, 0.7, farS));
      base = mix(base, ${vec(0x33363a)}, bars * win);
      // The stall riser and piers a darker stone.
      base = mix(base, ${vec(0x5e5850)}, (1.0 - step(riser, uy)) * inX * (1.0 - win) * 0.7);
      winCol = mix(${vec(0x29313a)}, ${vec(0x4d5862)}, 0.3 * smoothstep(0.5, 3.0, uy) + 0.2 * uh) * mix(1.0, 0.85, door);
      litw = mix(0.05, 0.92, smoothstep(0.1, 0.6, styleNight)) * step(0.15, uh) * (1.0 - bars);
      litCol = mix(${vec(0xffd08e)}, ${vec(0xf6ecda)}, step(0.68, uh)) * (0.85 + 0.2 * smoothstep(riser, glazTop, uy));
      far = farS;
      storey = -1.0;
      run = ui + vFacade.z * 1.618;`;

/** TASK-543: a residential street storey (after `modelBays`, in its bottom storey): a darker stone
 * base, the plinth darker still, and doors in some bays in place of their windows. */
const modelBase = `
      float bi = floor(bu);
      float dh = cfHash2(vec2(vFacade.z * 0.37 + vFacade.w, fv * 11.0));
      float doorBay = floor(dh * nb);
      bool house = mod(floor(sCode / 4096.0), 2.0) > 0.5;
      // A door on most runs of 4.5 m or more, and one in every six bays of a long one.
      bool door = runL > 4.5 && (house ? dh < 0.55 : dh < 0.8) && (bi == doorBay || (!house && runL > 30.0 && mod(bi - doorBay + 60.0, 6.0) < 0.5));
      // (TASK-546: a new house has none.)
      float stoneAll = step(0.4, fh) * (age > 2.5 && house ? 0.0 : 1.0);
      float plinth = 1.0 - smoothstep(0.55 - ay, 0.55 + ay, sy);
      vec3 stone = mix(${vec(0x8d867b)}, ${vec(0xa39a8b)}, fract(fh * 7.7));
      base = mix(base, stone * (0.95 + 0.1 * cfNoise(vec2(runU, sy) * 0.7)), stoneAll * (1.0 - pane));
      base = mix(base, ${vec(0x5f5a52)}, plinth * 0.85);
      if (door) {
        float dw = house ? 1.0 : 1.25, dtop = min(2.35, pz - 0.4);
        float dm = (1.0 - smoothstep(0.5 * dw - ax, 0.5 * dw + ax, abs(bx))) * (1.0 - smoothstep(dtop - ay, dtop + ay, sy));
        float dfr = (1.0 - smoothstep(0.5 * dw + 0.08 - ax, 0.5 * dw + 0.08 + ax, abs(bx))) * (1.0 - smoothstep(dtop + 0.08 - ay, dtop + 0.08 + ay, sy));
        float dc = fract(dh * 13.7);
        vec3 doorCol = dc < 0.3 ? ${vec(0x4a3426)} : dc < 0.45 ? ${vec(0x2f4a3a)} : dc < 0.6 ? ${vec(0x2b3a52)}
          : dc < 0.72 ? ${vec(0x6a2a22)} : dc < 0.86 ? ${vec(0x3a3d40)} : ${vec(0xe3ded3)};
        base = mix(base, ${vec(0xe6e1d6)}, max(dfr - dm, 0.0) * (1.0 - far));
        base = mix(base, doorCol, dm * (1.0 - far));
        pane *= 1.0 - dfr * (1.0 - far);
      }`;

/** The model city's offices and churches, in the window block of `modelBuilding` (lv, fl, er,
 * far and the rest are its). Bays are fitted to each wall segment (vFacade.z, .w): a whole number
 * of them, so a pier or mullion stands at every corner. Fine detail fades to its average where
 * it would be finer than a pixel or two, and lit panes to their share. */
const modelFacadeKinds = `
  float segU = vWindowInfo.x - vFacade.z, segL = max(vFacade.w, 0.01), wallH = vFacade.y;
  float y = vWindowInfo.y, storey = floor(lv);
  float lights = smoothstep(0.0, 0.6, styleNight);
  if (fk < 3.5) {
    // Offices: storeys from the facade's pitch; bays of about 1.35 m (ribbon), 1.5 m (curtain
    // wall) or 2.7 m (stone).
    float bayW = fk < 1.5 ? 1.35 : fk < 2.5 ? 1.5 : 2.7;
    // TASK-543: a stone office's windows are 1.6 m wide (2.2 m in its street storey) whatever the
    // bay, and a run too short for one keeps none.
    float nb = fk > 2.5 ? min(floor(segL / bayW + 0.5), floor(segL / 2.3)) : max(1.0, floor(segL / bayW + 0.5));
    float bu = segU / segL * max(nb, 1.0), bf = fract(bu), bw = segL / max(nb, 1.0);
    float bpx = fwidth(bu), eb = clamp(bpx, 0.01, 0.25);
    float farB = smoothstep(0.18, 0.42, max(rowPx, bpx));
    float cell = cfHash2(vec2(storey + 0.37, floor(bu) + vFacade.z * 1.618) + fv * 57.0);
    float ptone = mix(fract(cell * 97.13), 0.5, farB);
    // TASK-717: the busy and quiet floors fade to their mean under two pixels a storey.
    float floorU = fract(sin(storey * 91.7 + fv * 13.1) * 43758.5453), floorsFar = smoothstep(0.35, 0.8, rowPx);
    float busy = mix(0.5 + floorU, 1.0, floorsFar);
    if (fk < 1.5) {
      // Ribbon windows: a band of glass in every storey, between solid spandrels; the street
      // storey glazed nearly full height.
      vec2 gb = storey < 0.5 && pz > 3.2 ? vec2(0.05, 0.86) : vec2(0.36, 0.9);
      float rows = smoothstep(gb.x - er, gb.x + er, fl) * (1.0 - smoothstep(gb.y - er, gb.y + er, fl));
      float mw = 0.035 / bw;
      float cols = smoothstep(mw - 0.5 * eb, mw + 0.5 * eb, min(bf, 1.0 - bf));
      pane = mix(rows, gb.y - gb.x, far) * mix(cols, 1.0 - 2.0 * mw, farB);
      // Each spandrel a shade apart, a shadow under its sill.
      base *= 0.96 + 0.08 * cfHash2(vec2(storey, fv * 13.0));
      base *= 1.0 - 0.2 * (1.0 - far) * smoothstep(gb.x - 0.07, gb.x - 0.01, fl) * (1.0 - step(gb.x, fl));
      winCol = mix(${vec(0x3c4c5b)}, ${vec(0x8ea4b6)}, 0.2 + 0.3 * ptone * ptone + 0.25 * smoothstep(3.0, 40.0, y));
      winCol *= 1.0 - 0.35 * (1.0 - far) * smoothstep(gb.y - 0.12, gb.y, fl);
      float share = busy * 0.14 * lights;
      litw = mix(step(cell, share), share, farB);
      litCol = mix(${vec(0xffd49a)}, ${vec(0xeef2f4)}, step(0.55, ptone)) * (0.75 + 0.3 * ptone);
    } else if (fk < 2.5) {
      // Curtain wall: a transom at each floor slab and one over the spandrel glass, mullions
      // every bay; each pane a slightly different tone, some catching the sky. TASK-588: an
      // airport terminal's (facade-style.ts styleBits.terminal) is glazed floor to ceiling in a
      // paler glass, and lit nearly all through after dark.
      bool term = mod(floor(sCode / 8388608.0), 2.0) > 0.5;
      float split = term ? 0.0 : 0.24;
      float tw = 0.06 / pz, tw2 = 0.025 / pz, mw = 0.03 / bw;
      float tr = max(1.0 - smoothstep(tw - 0.5 * er, tw + 0.5 * er, min(fl, 1.0 - fl)),
                     1.0 - smoothstep(tw2 - 0.5 * er, tw2 + 0.5 * er, abs(fl - split)));
      float ml = 1.0 - smoothstep(mw - 0.5 * eb, mw + 0.5 * eb, min(bf, 1.0 - bf));
      pane = mix((1.0 - tr) * (1.0 - ml), (1.0 - 2.0 * (tw + tw2)) * (1.0 - 2.0 * mw), farB);
      float vision = mix(step(split, fl), 1.0 - split, far);
      float pt = mix(cfHash2(vec2(storey * 2.0 + step(split, fl), floor(bu) + vFacade.z * 1.618) + fv * 31.0), 0.45, farB);
      winCol = term ? mix(${vec(0x3e5163)}, ${vec(0x5d7385)}, pt) : mix(${vec(0x2b3845)}, ${vec(0x41566a)}, pt);
      winCol = mix(winCol, ${vec(0x9fb3c3)}, 0.4 * mix(step(0.9, pt), 0.1, farB));
      float sheen = smoothstep(0.5, 1.0, sin(vWindowInfo.x * 0.05 + y * 0.035 + fv * 6.0));
      winCol += ${vec(0x18222c)} * (0.4 * smoothstep(0.0, 80.0, y) + 0.5 * sheen);
      winCol *= mix(0.7, 1.0, vision);
      // TASK-717: on a high-rise (walls over 30 to 45 m), most floors quiet, one in seven lit nearly
      // all through (mean 1), so a tower reads as rows near and as a soft glow with a few brighter
      // floors from a district pose; lower curtain walls light as before.
      float floors = mix(1.0, mix(floorU < 0.86 ? 0.6 + 0.5 * floorU : 2.14, 1.0, floorsFar), smoothstep(30.0, 45.0, wallH));
      float share = (term ? 0.92 : (0.75 + 0.5 * fh) * 0.42 * floors) * lights;
      litw = vision * mix(step(cell, share), share, farB);
      // TASK-717: warm or cool a pane, faded to their share as the panes shrink (no speckle).
      litCol = mix(${vec(0xffcf8c)}, ${vec(0xe6edf2)}, mix(step(term ? 0.4 : 0.62, fract(cell * 31.7)), term ? 0.6 : 0.38, smoothstep(0.5, 1.0, farB))) * (0.7 + 0.35 * ptone);
    } else {
      // Stone office: large punched windows in a stone face, set back in a reveal (the head
      // and a jamb in shadow), a light sill under each; stone courses 0.6 m; a darker ground
      // storey with taller openings.
      bool ground = storey < 0.5 && pz > 3.2;
      vec2 rb = ground ? vec2(0.1, 0.86) : vec2(0.24, 0.84);
      vec2 cb = 0.5 + vec2(-1.0, 1.0) * min(ground ? 1.1 : 0.8, 0.4 * bw) / bw;
      float rows = smoothstep(rb.x - er, rb.x + er, fl) * (1.0 - smoothstep(rb.y - er, rb.y + er, fl));
      float cols = smoothstep(cb.x - eb, cb.x + eb, bf) * (1.0 - smoothstep(cb.y - eb, cb.y + eb, bf));
      pane = mix(rows, rb.y - rb.x, far) * mix(cols, cb.y - cb.x, farB) * step(0.5, nb);
      float reveal = max(smoothstep(rb.y - 0.1, rb.y, fl), 1.0 - smoothstep(cb.x, cb.x + 0.05, bf));
      winCol = mix(${vec(0x26303a)}, ${vec(0x7a91a3)}, 0.18 + 0.3 * ptone + 0.2 * smoothstep(3.0, 30.0, y));
      winCol *= 1.0 - 0.45 * reveal * (1.0 - farB);
      float sill = smoothstep(rb.x - 0.07, rb.x - 0.05, fl) * (1.0 - smoothstep(rb.x - 0.015, rb.x, fl)) * cols;
      base = mix(base, base * 1.12 + 0.03, sill * (1.0 - far));
      float cv = y / 0.6, ecv = fwidth(cv);
      base *= 1.0 - 0.07 * (1.0 - smoothstep(0.03, 0.03 + 1.5 * ecv, min(fract(cv), 1.0 - fract(cv)))) * (1.0 - smoothstep(0.2, 0.5, ecv));
      if (ground) base *= 0.9;
      float share = busy * mix(0.01, 0.3, lights);
      litw = mix(step(cell, share), share, farB);
      litCol = mix(${vec(0xffc27a)}, ${vec(0xe4ecf2)}, step(0.8, ptone)) * (0.75 + 0.35 * ptone);
    }
  } else {
    // Churches: bays of about 5.6 m (a chapel 3.6) between piers, each with a tall pointed
    // window (a chapel's round-headed and smaller) with leaded glass, stone tracery in the wide
    // ones; a stone plinth and a light band under the eaves. Tall walls get a tier of windows
    // every 15 m or so.
    bool chapel = fk > 4.5;
    float nb = floor(segL / (chapel ? 3.6 : 5.6) + 0.5);
    float bu = segU / segL * max(nb, 1.0), bf = fract(bu), bw = segL / max(nb, 1.0);
    float x = (bf - 0.5) * bw;
    float aa = max(max(fwidth(vWindowInfo.x), fwidth(y)), 0.004);
    float plinth = chapel ? 0.6 : 1.1, eaves = wallH - (chapel ? 0.45 : 0.9);
    // Piers, and their shadow on the wall beside them.
    float pw = chapel ? 0.28 : 0.45, edge = min(bf, 1.0 - bf) * bw;
    float pier = step(0.5, nb) * (1.0 - smoothstep(pw - aa, pw + aa, edge));
    float beside = step(0.5, nb) * (1.0 - smoothstep(pw, pw + 0.18 + aa, edge)) * (1.0 - pier);
    base *= (1.0 - 0.12 * pier) * (1.0 - 0.22 * beside * (1.0 - far));
    // The window: a rectangle up to the springing line, then the arch.
    float usable = max(eaves - plinth, 0.5);
    float tiers = max(1.0, floor(usable / 15.0 + 0.6)), th = usable / tiers;
    float ly = y - plinth - clamp(floor((y - plinth) / th), 0.0, tiers - 1.0) * th;
    float ww = chapel ? min(0.42 * bw, 1.0) : min(0.4 * bw, 2.4), hw = 0.5 * ww;
    float sill = chapel ? min(1.0, 0.25 * th) : min(2.2, 0.22 * th);
    float spring = th - (chapel ? 0.45 : 1.1) - (chapel ? hw : 0.866 * ww);
    float arch = chapel ? length(vec2(x, ly - spring)) - hw : length(vec2(abs(x) + hw, ly - spring)) - ww;
    float d = max(ly < spring ? abs(x) - hw : arch, sill - ly);
    float win = (1.0 - smoothstep(-aa, aa, d)) * step(0.5, nb) * step(3.0, wallH) * step(y, eaves) * step(plinth, y);
    // The splayed reveal round it, in shadow.
    base *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.22 + aa, d)) * (1.0 - win) * step(0.5, nb) * (1.0 - far);
    // Tracery: a mullion splits a wide window into two lights, each with its own arch, and a
    // ring in the head; light stone.
    float bars = 0.0;
    if (ww > 1.3 && !chapel) {
      float mullion = (1.0 - smoothstep(0.06, 0.06 + aa, abs(x))) * step(ly, spring);
      float sub = length(vec2(abs(abs(x) - 0.5 * hw) + 0.5 * hw, ly - spring)) - hw;
      float heads = (1.0 - smoothstep(0.05, 0.05 + aa, abs(sub))) * step(spring, ly) * step(ly, spring + 0.866 * hw);
      float ring = 1.0 - smoothstep(0.05, 0.05 + aa, abs(length(vec2(x, ly - spring - 1.25 * hw)) - 0.32 * hw));
      bars = max(max(mullion, heads), ring) * (1.0 - far);
    }
    // Leaded glass: diamond quarries of about 30 cm and a saddle bar every 0.9 m, dark on dark
    // glass, fading to a slightly darker glass where finer than a pixel.
    vec2 dq = vec2(x + ly, x - ly) / 0.3;
    float eq = max(fwidth(dq.x), 1e-4);
    vec2 gq = min(fract(dq), 1.0 - fract(dq));
    float lead = max(1.0 - smoothstep(0.04, 0.04 + 1.5 * eq, min(gq.x, gq.y)),
                     1.0 - smoothstep(0.02, 0.02 + 1.5 * fwidth(ly / 0.9), abs(fract(ly / 0.9 + 0.5) - 0.5)));
    lead = mix(lead, 0.22, smoothstep(0.15, 0.4, eq));
    base = mix(base, ${vec(0xcdc3b0)}, win * bars);
    pane = win * (1.0 - bars);
    float glass = cfHash2(vec2(floor(bu) + vFacade.z, floor(ly / 0.9)) + fv * 7.0);
    winCol = mix(${vec(0x1c232b)}, ${vec(0x3e4a57)}, 0.3 + 0.25 * mix(glass, 0.5, far) + 0.25 * smoothstep(4.0, 30.0, y));
    winCol *= mix(vec3(1.0), vec3(1.12, 0.96, 0.9), step(0.6, glass) * (1.0 - far)) * (1.0 - 0.5 * lead);
    // The stone plinth with a light weathering course on top, and the band under the eaves.
    float pl = 1.0 - smoothstep(plinth - aa, plinth + aa, y);
    float course = (1.0 - smoothstep(0.0, 0.08 + aa, abs(y - plinth - 0.04))) * (1.0 - far);
    base = mix(base, ${vec(0xaea594)} * (0.94 + 0.1 * cfNoise(vec2(vWindowInfo.x, y) * 0.9)), max(pl, course * 0.8));
    float band = smoothstep(eaves - aa, eaves + aa, y);
    base = mix(base, ${vec(0xd9d0bf)}, band * (1.0 - pier * 0.5));
    base *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.1 + aa, eaves - y)) * (1.0 - band) * (1.0 - far);
    #ifdef CHURCH_LIGHTS
    // TASK-521: every window glows softly and warmly from inside, each light a little apart, the
    // leading dark across it.
    litw = (0.2 + 0.1 * mix(glass, 0.5, far)) * lights;
    litCol = ${vec(0xe8a45c)} * (1.0 - 0.55 * lead);
    #else
    // Mostly dark at night; a faint warm glow in some.
    litw = (0.06 + 0.08 * fh) * smoothstep(0.25, 0.8, styleNight) * step(0.4, fh);
    litCol = ${vec(0xd99a55)} * (1.0 - 0.6 * lead);
    #endif
  }`;

/** TASK-541: the model city's roof finishes (roof-finish.ts), in the building variant: the colour
 * packed in facade.z (sRGB), a tone in facade.w. Sloped finishes run their courses and seams in the
 * slope's own frame (along the fall line, in metres on the roof); roof windows and panels carry
 * their own (windowInfo.xy, windowInfo.z < 0). Detail finer than a pixel or two fades to its
 * average, so it never shimmers far away. */
const modelRoofFinish = `vec3 rc = vec3(floor(vFacade.z / 65536.0), mod(floor(vFacade.z / 256.0), 256.0), mod(vFacade.z, 256.0)) / 255.0;
    rc = mix(rc / 12.92, pow((rc + 0.055) / 1.055, vec3(2.4)), step(0.04045, rc));
    float rt = vFacade.w;
    vec2 down = normalize(sw.xz + 1e-5), across = vec2(-down.y, down.x);
    float fa = dot(wp.xz, across), fd = dot(wp.xz, down) / max(sw.y, 0.3);
    bool own = vWindowInfo.z < -0.5;
    if (own) { fa = vWindowInfo.x; fd = vWindowInfo.y; }
    base = rc;
    // Weathering, patchy over several metres.
    float wpatch = cfNoise(wp.xz * 0.15 + rt * 17.0);
    if (fin < 3.5 || (fin > 4.5 && fin < 5.5)) {
      // Courses: clay tile, slate, concrete tile, shingle. Rows across the fall line, each half a
      // unit off the one below, the lower edge of each row in its own shadow. k: the unit across,
      // the row, the units' spread of tone, the lap's shadow.
      vec4 k = fin < 1.5 ? vec4(0.27, 0.32, 0.22, 0.18) : fin < 2.5 ? vec4(0.3, 0.22, 0.12, 0.12)
        : fin < 3.5 ? vec4(0.33, 0.34, 0.1, 0.22) : vec4(0.33, 0.14, 0.18, 0.24);
      float tv = fd / k.y, tu = fa / k.x + 0.5 * mod(floor(tv), 2.0);
      float et = max(fwidth(tv), fwidth(tu));
      float near = 1.0 - smoothstep(0.25, 0.6, et);
      float unit = cfHash2(vec2(floor(tu), floor(tv)) + rt * 91.0);
      float lap = 1.0 - k.w + k.w * smoothstep(0.0, 0.75, fract(tv));
      float joint = 1.0 - smoothstep(0.03, 0.03 + 1.5 * et, min(fract(tu), 1.0 - fract(tu)));
      float seam = 1.0 - joint * (fin > 1.5 && fin < 2.5 ? 0.45 : 0.3);
      // Asphalt shingles: mineral grain over each tab.
      float grain = fin > 4.5 ? 0.9 + 0.2 * cfNoise(vec2(fa, fd) * 11.0) : 1.0;
      base *= mix((1.0 - 0.375 * k.w) * 0.98, (1.0 - 0.5 * k.z + k.z * unit) * lap * seam * grain, near);
      // Clay tiles: a few weathered darker, browner.
      if (fin < 1.5) base = mix(base, base * vec3(0.8, 0.76, 0.74), step(0.86, fract(unit * 13.7)) * near);
      base *= 0.93 + 0.14 * wpatch;
    } else if (fin < 6.5) {
      // Standing seams down the fall line every half metre: a bright upstand, a shadow beside it,
      // each tray a shade off. Copper patina, mottled and streaked down the fall line.
      float su = fa / 0.5;
      float es = fwidth(su);
      float near = 1.0 - smoothstep(0.2, 0.5, es);
      float f = fract(su);
      float upstand = 1.0 - smoothstep(0.02, 0.02 + 1.5 * es, min(f, 1.0 - f));
      float lee = smoothstep(0.02, 0.05 + es, f) * (1.0 - smoothstep(0.08, 0.16 + es, f));
      float tray = cfHash2(vec2(floor(su), rt * 37.0));
      base *= mix(1.0, (0.96 + 0.08 * tray) * (1.0 + 0.2 * upstand - 0.1 * lee), near);
      if (fin > 5.5) {
        float streak = cfNoise(vec2(fa * 2.0, fd * 0.25) + rt * 5.0);
        base = mix(base, base * vec3(0.72, 0.86, 0.9), smoothstep(0.35, 0.75, 0.6 * wpatch + 0.4 * streak));
      } else base *= 0.96 + 0.08 * wpatch;
    } else if (fin < 10.5) {
      // Flat: gravel (a fine grain), bitumen (patched sheets), a pale membrane, sedum in two
      // greens with ochre patches.
      float g = cfNoise(wp.xz * 3.1) * 0.6 + cfNoise(wp.xz * 0.37 + rt) * 0.4;
      float near = 1.0 - smoothstep(0.08, 0.3, fwidth(wp.x * 3.1));
      if (fin < 7.5) base *= mix(1.0, 0.9 + 0.2 * g, near) * (0.95 + 0.1 * cfNoise(wp.xz * 0.21));
      else if (fin < 8.5) base *= mix(1.0, 0.94 + 0.12 * g, near) * (0.9 + 0.2 * cfNoise(wp.xz * 0.4 + rt * 7.0));
      else if (fin < 9.5) base *= 0.96 + 0.08 * cfNoise(wp.xz * 0.3 + rt * 3.0);
      else {
        // TASK-544: sedum: a muted green mat, olive and drier patches, the odd rust-red clump
        // where the sedum turns, mottled close up.
        float m = smoothstep(0.4, 0.75, cfNoise(wp.xz * 0.7 + rt * 13.0));
        float rust = smoothstep(0.68, 0.86, cfNoise(wp.xz * 1.9 + rt * 29.0));
        vec3 sedum = mix(rc, rc * vec3(1.04, 1.06, 0.86), m);
        sedum = mix(sedum, rc * vec3(1.45, 0.92, 0.82), rust * 0.55);
        base = sedum * mix(1.0, 0.8 + 0.4 * g, near);
      }
    } else if (fin < 11.5) {
      // A roof window: dark glass catching the sky, in a light frame (its own frame, 0 to 1).
      float e = max(fwidth(fa), fwidth(fd));
      // (TASK-543: a sawtooth's glazing counts its panes along it.)
      float pa = fract(fa);
      float frame = 1.0 - smoothstep(0.08, 0.08 + 1.5 * e, min(min(pa, 1.0 - pa) * 0.78, min(fd, 1.0 - fd) * 1.18) / 0.78);
      vec3 glass = mix(rc, ${vec(0x6f8496)}, 0.25 * smoothstep(0.3, 1.0, sw.y));
      base = mix(glass, ${vec(0xc9c6bf)}, frame * (1.0 - smoothstep(0.3, 0.6, e)));
    } else if (fin < 12.5) {
      // Solar panels (their frame counts panels): a silver frame round each, cells in a fine grid.
      float e = max(fwidth(fa), fwidth(fd));
      float pf = 1.0 - smoothstep(0.02, 0.02 + 1.5 * e, min(min(fract(fa), 1.0 - fract(fa)), min(fract(fd), 1.0 - fract(fd)) * 1.7));
      vec2 cell = vec2(fa * 6.0, fd * 10.0);
      float ec = max(fwidth(cell.x), fwidth(cell.y));
      float grid = 1.0 - smoothstep(0.04, 0.04 + 1.5 * ec, min(min(fract(cell.x), 1.0 - fract(cell.x)), min(fract(cell.y), 1.0 - fract(cell.y))));
      base = rc * (1.0 + 0.5 * grid * (1.0 - smoothstep(0.2, 0.5, ec)));
      base = mix(base, ${vec(0xa9adb2)}, pf * (1.0 - smoothstep(0.3, 0.6, e)) + 0.1 * smoothstep(0.3, 0.6, e));
      base = mix(base, ${vec(0x4f6a86)}, 0.2 * smoothstep(0.4, 1.0, sw.y));
    } else if (fin > 14.5) {
      // TASK-546: a roof terrace: concrete pavers 0.6 m square, each a shade off, with dark joints;
      // or timber decking, boards 0.145 m wide along the building (the tone) with gaps between.
      if (fin < 15.5) {
        vec2 pq = wp.xz / 0.6;
        float ep = max(fwidth(pq.x), fwidth(pq.y));
        float near = 1.0 - smoothstep(0.15, 0.4, ep);
        vec2 f2 = min(fract(pq), 1.0 - fract(pq));
        float joint = 1.0 - smoothstep(0.015, 0.015 + 1.5 * ep, min(f2.x, f2.y));
        float slabT = cfHash2(floor(pq) + rt * 53.0);
        base *= mix(0.97, (0.93 + 0.12 * slabT) * (1.0 - 0.3 * joint), near);
        base *= 0.95 + 0.1 * wpatch;
      } else {
        float ra = rt * 3.14159265;
        vec2 along = vec2(cos(ra), sin(ra));
        float bu = dot(wp.xz, vec2(-along.y, along.x)) / 0.145, bv = dot(wp.xz, along) / 2.4;
        float eb = fwidth(bu);
        float near = 1.0 - smoothstep(0.2, 0.5, eb);
        float gap = 1.0 - smoothstep(0.06, 0.06 + 1.5 * eb, min(fract(bu), 1.0 - fract(bu)));
        float boardT = cfHash2(vec2(floor(bu), floor(bv + 0.5 * mod(floor(bu), 2.0))) + rt * 29.0);
        float grain = 0.95 + 0.1 * cfNoise(vec2(bu * 0.5, bv * 8.0));
        base *= mix(0.92, (0.88 + 0.2 * boardT) * grain * (1.0 - 0.45 * gap), near);
      }
    } else if (fin > 13.5) {
      // TASK-543: trapezoidal metal sheet, ribs every 0.3 m: down the fall line on a slope; on a
      // flat roof along the building's long side (the tone, a fraction of a half turn). Each rib's
      // crown catches the light, its flank in shade; the sheets' end laps every 6 m.
      float ra = rt * 3.14159265;
      vec2 along = sw.y > 0.97 ? vec2(cos(ra), sin(ra)) : down;
      float ru = dot(wp.xz, vec2(-along.y, along.x)) / 0.3, rv = dot(wp.xz, along) / 6.0;
      float er = fwidth(ru);
      float near = 1.0 - smoothstep(0.2, 0.5, er);
      float f = fract(ru);
      float crown = 1.0 - smoothstep(0.08, 0.08 + 1.5 * er, abs(f - 0.5) * 2.0 - 0.75);
      float flank = smoothstep(0.62, 0.7 + er, f) * (1.0 - smoothstep(0.78, 0.86 + er, f));
      float lap = 1.0 - (1.0 - smoothstep(0.004, 0.004 + 1.5 * fwidth(rv), fract(rv))) * 0.25;
      float sheet = cfHash2(vec2(floor(rv), floor(ru / 3.5)) + rt * 41.0);
      base *= mix(0.98, (0.94 + 0.08 * crown - 0.14 * flank) * lap * (0.97 + 0.06 * sheet), near);
      base *= 0.94 + 0.1 * wpatch;
    }`;

/** TASK-570: a design theme's storeys over the street storey, in the window block of `modelBuilding`
 * in place of `modelBays` (themes/index.ts: the theme's row `tr` of the table, texels 1 to 7). A
 * window centred in each of a whole number of bays of about the theme's bay to each wall run, its
 * sill and head, a height by storey, French windows to the floor on the storeys the theme names;
 * a frame with glazing bars, a surround and a cap (lintel, pediment or arch) in the trim, string
 * courses at the floors, balconettes, shutters or lattices; blinds as the other windows'. Sets the
 * pane and the bay (`run`). */
const modelThemed = `
      vec4 t1 = cfTheme(tr, 1), t2 = cfTheme(tr, 2), t3 = cfTheme(tr, 3), t4 = cfTheme(tr, 4);
      vec4 t5 = cfTheme(tr, 5), t6 = cfTheme(tr, 6), t7 = cfTheme(tr, 7);
      float runU = vWindowInfo.x - vFacade.z, runL = max(vFacade.w, 0.01);
      float nb = runL >= 1.5 ? max(1.0, floor(runL / t1.z + 0.5)) : 0.0;
      float bw = runL / max(nb, 1.0);
      float bu = runU / bw, bi = floor(bu), bx = (fract(bu) - 0.5) * bw;
      float sy = (lv - storey) * pz;
      float si = min(storey, 3.0);
      float hs = si < 0.5 ? t3.x : si < 1.5 ? t3.y : si < 2.5 ? t3.z : t3.w;
      bool french = cfBit(t6.x, storey);
      float ww = min(t1.y, bw - 0.5);
      float sill = french ? 0.05 : t1.w;
      float head = sill + max(pz - t2.x - sill, 0.3) * hs;
      float ax = max(fwidth(runU), 1e-4), ay = max(fwidth(vWindowInfo.y), 1e-4);
      far = smoothstep(0.18, 0.42, max(ay / pz, ax / bw));
      float detail = 1.0 - far;
      float live = step(0.5, nb) * (1.0 - step(storeys - 0.001, storey)) * step(0.3, ww);
      float fw = t2.y;
      float inCol = 1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bx));
      float inRow = smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(head - ay, head + ay, sy));
      float outCol = 1.0 - smoothstep(0.5 * ww + fw - ax, 0.5 * ww + fw + ax, abs(bx));
      float outRow = smoothstep(sill - fw - ay, sill - fw + ay, sy) * (1.0 - smoothstep(head + fw - ay, head + fw + ay, sy));
      float glazed = inRow * inCol * live;
      // Glazing bars: panes across and up.
      float gx = fract((bx / ww + 0.5) * t2.z), gy = fract((sy - sill) / max(head - sill, 0.1) * t2.w);
      float bars = max(t2.z > 1.5 ? 1.0 - smoothstep(0.025, 0.025 + 1.5 * ax * t2.z / ww, min(gx, 1.0 - gx)) : 0.0,
                       t2.w > 1.5 ? 1.0 - smoothstep(0.02, 0.02 + 1.5 * ay * t2.w / max(head - sill, 0.1), min(gy, 1.0 - gy)) : 0.0) * detail;
      pane = mix(glazed * (1.0 - bars), (head - sill) / pz * ww / bw * live, far);
      float frameMask = max(outRow * outCol * live - glazed, 0.0) * detail + glazed * bars;
      vec3 trim = cfRgb(t4.y);
      if (t4.z > 0.0) {
        // The surround, and the cap over it.
        float sw0 = 0.5 * ww + fw + t4.z;
        float sc = 1.0 - smoothstep(sw0 - ax, sw0 + ax, abs(bx));
        float s0 = french ? 0.0 : sill - fw - t4.z, c0 = head + fw + t4.z;
        float sr = smoothstep(s0 - ay, s0 + ay, sy) * (1.0 - smoothstep(c0 - ay, c0 + ay, sy));
        float surround = max(sc * sr * live - outRow * outCol * live, 0.0);
        base = mix(base, trim, surround * mix(1.0, 0.5, far));
        float cw = sw0 + 0.1, cy = (sy - c0) / max(t4.w, 0.01);
        float edge = t5.x < 0.5 ? 1.0 : t5.x < 1.5 ? 1.0 - abs(bx) / cw : sqrt(max(1.0 - bx * bx / (cw * cw), 0.0));
        float cap = (1.0 - smoothstep(cw - ax, cw + ax, abs(bx))) * smoothstep(-ay / t4.w, ay / t4.w, cy)
          * (1.0 - smoothstep(edge - 2.0 * ay / t4.w, edge, cy)) * live * step(0.01, t4.w);
        base = mix(base, trim * 1.03, cap * mix(1.0, 0.5, far));
        // Its shadow on the wall just under it.
        base *= 1.0 - 0.22 * sc * live * smoothstep(c0 - 0.07, c0 - ay, sy) * (1.0 - step(c0, sy)) * detail * (1.0 - glazed);
      }
      base = mix(base, cfRgb(t4.x), frameMask);
      if (t5.y > 0.0) {
        // A string course at the floor, its shadow under it.
        float course = (1.0 - smoothstep(t5.y - ay, t5.y + ay, sy)) * step(0.5, storey + step(0.5, streetH));
        base = mix(base, trim, course * mix(1.0, 0.6, far));
        base *= 1.0 - 0.16 * step(0.5, storey + step(0.5, streetH)) * smoothstep(pz - 0.08, pz - ay, sy) * detail;
      }
      // Balconettes: an iron rail across the French windows (not on a balcony line's storeys).
      bool line = cfBit(t6.z, storey) || (t6.z >= 256.0 && storey > storeys - 1.5 && storeys > 1.5);
      if (french && cfBit(t6.y, storey) && !line) {
        float rr = (1.0 - smoothstep(0.5 * ww + 0.12 - ax, 0.5 * ww + 0.12 + ax, abs(bx)))
          * smoothstep(0.08 - ay, 0.08 + ay, sy) * (1.0 - smoothstep(1.0 - ay, 1.0 + ay, sy)) * live;
        float rb = fract(bx / 0.11);
        float bar = 1.0 - smoothstep(0.12, 0.12 + 1.5 * ax / 0.11, min(rb, 1.0 - rb));
        float rails = max(1.0 - smoothstep(0.03, 0.03 + ay, abs(sy - 0.97)), 1.0 - smoothstep(0.025, 0.025 + ay, abs(sy - 0.14)));
        float iron = rr * mix(max(0.85 * bar, rails), 0.4, far);
        base = mix(base, cfRgb(t6.w), iron);
        pane *= 1.0 - iron;
      }
      float wh = cfHash2(vec2(bi + vFacade.z * 1.618, storey) + sh), wh2 = fract(wh * 53.7);
      float nearD = (1.0 - smoothstep(0.05, 0.12, max(ax, ay))) * live;
      if (t7.x > 0.5 && fract(wh * 17.3) < t7.y && nearD > 0.001) {
        vec3 sc = mix(cfRgb(t7.z), cfRgb(t7.w), step(0.5, fract(sh * 3.7)));
        if (t7.x < 1.5) {
          // Louvred leaves each side, as wide as half the window.
          float wide = 0.5 * ww + fw;
          float leaf = smoothstep(wide - ax, wide + ax, abs(bx)) * (1.0 - smoothstep(wide + 0.5 * ww - ax, wide + 0.5 * ww + ax, abs(bx)))
            * smoothstep(sill - ay, sill + ay, sy) * (1.0 - smoothstep(head - ay, head + ay, sy));
          sc *= mix(1.0, 0.85 + 0.15 * smoothstep(0.3, 0.6, fract(sy / 0.07)), 1.0 - smoothstep(0.012, 0.03, ay));
          base = mix(base, sc, leaf * nearD);
        } else {
          // A lattice of thin uprights over the window (kÅshi).
          float lu = fract((bx + 0.5 * ww) / 0.06);
          float slat = (1.0 - smoothstep(0.35, 0.35 + 1.5 * ax / 0.06, min(lu, 1.0 - lu))) * glazed;
          base = mix(base, sc, mix(slat, 0.55 * glazed, far));
          pane *= 1.0 - mix(slat, 0.55, far) * glazed;
        }
      }
      // Blinds, as the other windows': none in half, the rest drawn down 10 to 60 %.
      float drop = wh2 < 0.5 ? 0.0 : 0.1 + 0.5 * (wh2 - 0.5) / 0.5;
      blind = mix(smoothstep(head - drop * (head - sill) - ay, head - drop * (head - sill) + ay, sy) * step(0.001, drop), 0.15 * drop, far) * pane * 0.7;
      run = bi + vFacade.z * 1.618;`;

/** TASK-570: a design theme's street storey (texels 0, 1, 8 to 10), in the window block of
 * `modelBuilding` (after `modelStoreys`): shops in units (glazing, a door at one side, a fascia in
 * one of two colours, arched openings where the theme says, an entresol's windows over them where
 * there is room) where the rules give a shop; elsewhere a stone base with windows on the bays of
 * the storeys over it and a carriage door on the first run, an open void deck, garage doors or
 * timber lattice fronts. Lit warm after dark. */
const modelThemedGround = `
      vec4 t1 = cfTheme(tr, 1), t8 = cfTheme(tr, 8), t9 = cfTheme(tr, 9), t10 = cfTheme(tr, 10);
      float runU = vWindowInfo.x - vFacade.z, runL = max(vFacade.w, 0.01), uy = vWindowInfo.y;
      float ax = max(fwidth(runU), 1e-4), ay = max(fwidth(uy), 1e-4);
      float farS = smoothstep(0.06, 0.18, max(ax, ay));
      // The bays of the storeys over it, for windows that line up with theirs.
      float nb = runL >= 1.5 ? max(1.0, floor(runL / t1.z + 0.5)) : 0.0;
      float bw = runL / max(nb, 1.0), bxx = (fract(runU / bw) - 0.5) * bw, bi = floor(runU / bw);
      float ww = min(t1.y, bw - 0.5);
      float open = 0.0, frameG = 0.0;
      litw = 0.0;
      litCol = ${vec(0xf6ecda)};
      winCol = mix(${vec(0x29313a)}, ${vec(0x4d5862)}, 0.3 * smoothstep(0.5, 3.0, uy));
      run = bi + vFacade.z * 1.618;
      if (gnd < 1.5) {
        // Shops, in units of about the theme's width.
        float nu = runL < 3.0 ? 0.0 : max(1.0, floor(runL / t8.x + 0.5));
        float uw = runL / max(nu, 1.0);
        float ub = runU / uw, ui = floor(ub), ux = fract(ub) * uw;
        float uh = cfHash2(vec2(ui + vFacade.z * 1.618, sh * 3.1 + 0.5));
        float pier = min(0.45, 0.12 * uw), riser = 0.4;
        float glazTop = min(t8.y, streetH - 0.6);
        float half_ = 0.5 * uw - pier, dx = ux - 0.5 * uw;
        float rise = t9.y > 0.5 ? min(half_, 0.6 * glazTop) : 0.0;
        float top = glazTop - rise + rise * sqrt(max(1.0 - dx * dx / max(half_ * half_, 0.01), 0.0));
        float inX = step(0.5, nu) * (1.0 - smoothstep(half_ - ax, half_ + ax, abs(dx)));
        open = inX * smoothstep(riser - ay, riser + ay, uy) * (1.0 - smoothstep(top - ay, top + ay, uy));
        float d0 = uh < 0.5 ? pier + 0.1 : uw - pier - 1.3;
        float door = step(2.2, uw) * smoothstep(d0 - ax, d0 + ax, ux) * (1.0 - smoothstep(d0 + 1.2 - ax, d0 + 1.2 + ax, ux))
          * (1.0 - smoothstep(min(2.6, top) - ay, min(2.6, top) + ay, uy));
        open = max(open, door * inX);
        float gw = 2.0 * half_, nm = max(1.0, floor(gw / 1.6 + 0.5));
        float mu = fract((ux - pier) / gw * nm);
        float mull = (1.0 - smoothstep(0.03, 0.03 + 1.5 * ax * nm / gw, min(mu, 1.0 - mu) * gw / nm)) * step(riser, uy);
        float transom = 1.0 - smoothstep(0.03, 0.03 + ay, abs(uy - 2.65));
        frameG = max(mull, transom * step(2.8, top)) * open * (1.0 - farS);
        // The fascia over the unit, in one of the theme's two colours, lettered close up.
        float fasB = glazTop + 0.12, fasT = min(glazTop + 0.8, streetH - 0.15);
        float fas = smoothstep(fasB - ay, fasB + ay, uy) * (1.0 - smoothstep(fasT - ay, fasT + ay, uy)) * inX;
        vec3 fasCol = cfRgb(uh < 0.5 ? t8.z : t8.w) * (0.85 + 0.3 * fract(uh * 7.1));
        vec2 lq = vec2(dx / 0.22, (uy - 0.5 * (fasB + fasT)) / 0.28);
        float letters = step(abs(lq.x), 0.3 * uw / 0.22) * step(abs(lq.y), 0.5) * step(0.45, cfHash2(floor(lq) + uh * 41.0));
        fasCol = mix(fasCol, ${vec(0xe9dfc8)}, letters * (1.0 - farS) * 0.85);
        base = mix(base, fasCol, fas * mix(1.0, 0.7, farS));
        // An entresol's windows over the fascia, on the bays of the storeys over it.
        float e0 = fasT + 0.35, e1 = streetH - 0.35;
        float ent = step(1.0, e1 - e0) * (1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bxx)))
          * smoothstep(e0 - ay, e0 + ay, uy) * (1.0 - smoothstep(e1 - ay, e1 + ay, uy)) * step(0.5, nb);
        base = mix(base, cfRgb(cfTheme(tr, 4).x), max((1.0 - smoothstep(0.5 * ww + 0.07 - ax, 0.5 * ww + 0.07 + ax, abs(bxx)))
          * smoothstep(e0 - 0.07 - ay, e0 - 0.07 + ay, uy) * (1.0 - smoothstep(e1 + 0.07 - ay, e1 + 0.07 + ay, uy)) * step(0.5, nb) * step(1.0, e1 - e0) - ent, 0.0) * (1.0 - farS));
        float glass = max(open * (1.0 - frameG), ent);
        pane = mix(glass, 0.45 * step(0.5, nu), farS);
        base = mix(base, cfRgb(t9.x), frameG);
        winCol = mix(${vec(0x29313a)}, ${vec(0x4d5862)}, 0.3 * smoothstep(0.5, 3.0, uy) + 0.2 * uh) * mix(1.0, 0.85, door);
        litw = mix(0.05, 0.92, smoothstep(0.1, 0.6, styleNight)) * step(0.15, uh) * (1.0 - frameG) * (1.0 - ent * 0.6);
        litCol = mix(${vec(0xffd08e)}, ${vec(0xf6ecda)}, step(0.68, uh));
        open = max(open, ent);
      } else if (t9.w < 0.5) {
        // A stone base: windows on the bays over it, a carriage door in the middle of the first run.
        base = mix(base, cfRgb(t10.x), 0.85) * (0.95 + 0.1 * cfNoise(vec2(runU, uy) * 0.7));
        float w0 = min(1.0, 0.25 * streetH), w1 = streetH - max(0.6, 0.2 * streetH);
        float win = (1.0 - smoothstep(0.5 * ww - ax, 0.5 * ww + ax, abs(bxx))) * smoothstep(w0 - ay, w0 + ay, uy)
          * (1.0 - smoothstep(w1 - ay, w1 + ay, uy)) * step(0.5, nb);
        float dw = min(2.6, 0.8 * runL), dh = min(4.2, streetH - 0.8), ex = runU - 0.5 * runL;
        float dTop = dh - 0.5 * dw + 0.5 * dw * sqrt(max(1.0 - 4.0 * ex * ex / (dw * dw), 0.0));
        float doorC = step(abs(vFacade.z), 0.01) * step(3.5, runL) * (1.0 - smoothstep(0.5 * dw - ax, 0.5 * dw + ax, abs(ex)))
          * (1.0 - smoothstep(dTop - ay, dTop + ay, uy));
        win *= 1.0 - doorC;
        float gx = fract((bxx / ww + 0.5) * 2.0), gy = fract((uy - w0) / max(w1 - w0, 0.1) * 3.0);
        float barsG = max(1.0 - smoothstep(0.03, 0.03 + 3.0 * ax / ww, min(gx, 1.0 - gx)), 1.0 - smoothstep(0.02, 0.02 + 3.0 * ay / (w1 - w0), min(gy, 1.0 - gy))) * win * (1.0 - farS);
        pane = mix(win * (1.0 - barsG), 0.3 * step(0.5, nb), farS);
        base = mix(base, cfRgb(cfTheme(tr, 4).x), barsG);
        vec3 doorCol = cfRgb(t10.y) * (0.9 + 0.1 * smoothstep(0.4, 0.6, fract(ex / 0.2)));
        base = mix(base, doorCol, doorC * mix(1.0, 0.9, farS));
        open = max(win, doorC);
        litw = win * mix(0.02, 0.5, smoothstep(0.1, 0.6, styleNight)) * step(0.4, cfHash2(vec2(bi, sh)));
      } else if (t9.w < 1.5) {
        // A void deck: columns about every two bays, the space behind in shadow.
        float cs = max(1.0, floor(runL / (2.0 * t1.z) + 0.5)), cw = runL / cs;
        float cx = fract(runU / cw) * cw;
        float col = max(1.0 - smoothstep(0.3 - ax, 0.3 + ax, cx), smoothstep(cw - 0.3 - ax, cw - 0.3 + ax, cx));
        float voidM = (1.0 - col) * (1.0 - smoothstep(streetH - 0.5 - ay, streetH - 0.5 + ay, uy));
        base = mix(base, base * mix(0.18, 0.3, smoothstep(0.0, streetH, uy)), voidM);
        litw = voidM * mix(0.0, 0.25, smoothstep(0.2, 0.6, styleNight));
        litCol = ${vec(0xe8eef2)};
        pane = 0.0;
      } else if (t9.w < 2.5) {
        // Garage doors, one in each unit, slatted, with a door beside.
        float nu = max(1.0, floor(runL / t8.x + 0.5)), uw = runL / nu;
        float ux = fract(runU / uw) * uw - 0.5 * uw;
        float gwid = min(2.5, uw - 1.6), gh = min(2.2, streetH - 0.5);
        float gd = (1.0 - smoothstep(0.5 * gwid - ax, 0.5 * gwid + ax, abs(ux))) * (1.0 - smoothstep(gh - ay, gh + ay, uy));
        base = mix(base, cfRgb(t10.y) * (0.92 + 0.08 * smoothstep(0.3, 0.7, fract(uy / 0.12))), gd);
        float pd = (1.0 - smoothstep(0.45 - ax, 0.45 + ax, abs(ux - 0.5 * gwid - 0.75))) * (1.0 - smoothstep(2.1 - ay, 2.1 + ay, uy)) * step(gwid + 1.6, uw);
        base = mix(base, cfRgb(t10.y) * 0.7, pd);
        pane = 0.0;
      } else {
        // Timber lattice fronts (kÅshi) over the openings, a door in each unit.
        float nu = max(1.0, floor(runL / t8.x + 0.5)), uw = runL / nu;
        float ux = fract(runU / uw) * uw;
        float inO = smoothstep(0.25 - ax, 0.25 + ax, ux) * (1.0 - smoothstep(uw - 0.25 - ax, uw - 0.25 + ax, ux))
          * smoothstep(0.35 - ay, 0.35 + ay, uy) * (1.0 - smoothstep(streetH - 0.5 - ay, streetH - 0.5 + ay, uy));
        float lu = fract(ux / 0.06);
        float slat = 1.0 - smoothstep(0.35, 0.35 + 1.5 * ax / 0.06, min(lu, 1.0 - lu));
        vec3 timber = cfRgb(t10.y);
        base = mix(base, mix(timber * 0.35, timber, mix(slat, 0.6, farS)), inO);
        litw = inO * (1.0 - mix(slat, 0.6, farS)) * mix(0.0, 0.7, smoothstep(0.1, 0.6, styleNight));
        litCol = ${vec(0xffcf8a)};
        pane = 0.0;
      }
      // Rustication: deep joints every 0.45 m across the stone round the openings.
      if (t9.z > 0.5) {
        float rj = fract(uy / 0.45);
        float joint = (1.0 - smoothstep(0.04, 0.04 + 1.5 * ay / 0.45, min(rj, 1.0 - rj))) * (1.0 - open) * step(0.5, uy);
        base *= 1.0 - 0.3 * joint * (1.0 - farS);
      }
      // The plinth.
      base = mix(base, base * 0.7, (1.0 - smoothstep(0.35 - ay, 0.35 + ay, uy)) * (1.0 - open) * 0.8);
      far = farS;
      storey = -1.0;`;

/** TASK-570: over a themed wall, whatever storey (texels 0, 4, 5): a cornice along the top, quoins
 * up the runs' ends, and a timber frame over the render of the storeys above the street storey. */
const modelThemedWall = `
      vec4 t4w = cfTheme(tr, 4), t5w = cfTheme(tr, 5);
      vec3 trimW = cfRgb(t4w.y);
      float ay2 = max(fwidth(vWindowInfo.y), 1e-4), ax2 = max(fwidth(vWindowInfo.x), 1e-4);
      float dTop = vFacade.y - vWindowInfo.y;
      if (t5w.z > 0.0) {
        float cornice = 1.0 - smoothstep(t5w.z - ay2, t5w.z + ay2, dTop);
        float under = smoothstep(t5w.z + ay2, t5w.z + 0.04, dTop) * (1.0 - smoothstep(t5w.z + 0.18, t5w.z + 0.18 + ay2, dTop));
        // Its mouldings: a lit upper band, a darker dentil course near its foot.
        float dent = step(0.62, fract(vWindowInfo.x / 0.22)) * smoothstep(0.7 * t5w.z, 0.72 * t5w.z, dTop) * (1.0 - step(0.85 * t5w.z, dTop));
        base = mix(base, trimW * (1.06 - 0.12 * smoothstep(0.0, t5w.z, dTop) - 0.1 * dent * (1.0 - smoothstep(0.05, 0.1, ay2))), cornice);
        base *= 1.0 - 0.25 * under;
        pane *= 1.0 - cornice;
      }
      float runUw = vWindowInfo.x - vFacade.z, runLw = max(vFacade.w, 0.01);
      if (t5w.w > 0.0) {
        float q = mod(floor(vWindowInfo.y / 0.3), 2.0);
        float qw = t5w.w * (q > 0.5 ? 1.0 : 0.6);
        float quoin = 1.0 - smoothstep(qw - ax2, qw + ax2, min(runUw, runLw - runUw));
        float qj = 1.0 - smoothstep(0.02, 0.02 + 1.5 * ay2, min(fract(vWindowInfo.y / 0.3), 1.0 - fract(vWindowInfo.y / 0.3)) * 0.3);
        base = mix(base, trimW * (1.0 - 0.2 * qj), quoin * (1.0 - pane));
      }
      if (t0.y > 0.5 && vWindowInfo.y >= streetH) {
        // Half-timbering: posts at the bays' edges and beside the windows, sill and head rails,
        // a brace in each pier; dark oak in the trim colour.
        float nbH = runLw >= 1.5 ? max(1.0, floor(runLw / cfTheme(tr, 1).z + 0.5)) : 1.0;
        float bwH = runLw / nbH, bxH = (fract(runUw / bwH) - 0.5) * bwH;
        float syH = fract((vWindowInfo.y - streetH) / pz) * pz;
        float hw = 0.5 * min(cfTheme(tr, 1).y, bwH - 0.5) + 0.12;
        float post = max(1.0 - smoothstep(0.09 - ax2, 0.09 + ax2, abs(abs(bxH) - 0.5 * bwH)), 1.0 - smoothstep(0.07 - ax2, 0.07 + ax2, abs(abs(bxH) - hw)));
        float rail = max(1.0 - smoothstep(0.1 - ay2, 0.1 + ay2, syH), 1.0 - smoothstep(0.08 - ay2, 0.08 + ay2, abs(syH - (pz - 0.1))));
        float px = (abs(bxH) - hw) / max(0.5 * bwH - hw, 0.05);
        float brace = step(0.0, px) * step(px, 1.0) * (1.0 - smoothstep(0.06, 0.06 + 2.0 * ay2, abs(syH / pz - px) * pz * 0.7));
        float frameT = max(max(post, rail), brace) * (1.0 - pane) * (1.0 - smoothstep(0.05, 0.15, max(ax2, ay2)) * 0.5);
        base = mix(base, trimW, frameT);
      }`;

/** The model city's buildings (docs/decisions/2026-12-09-model-city-style.md): brick in several
 * shades for most, buff brick, white render and grey concrete for the rest, by the building's
 * seed. Brick courses and tiles are drawn while they are a few pixels wide and fade to their
 * average beyond, so they never shimmer. Windows have white frames round dark glass. */
/** The model city's plain walls by a building's hash `sh` (0 to 10, `modelBuilding`): the colour of
 * those under each bound, brick reds and browns, render, stone grey and glass (TASK-728: the coarse
 * levels' boxes take theirs from it too, tiled/coarse-view.ts). */
export const MODEL_WALLS: readonly (readonly [number, number])[] = [
  [1.3, 0x9c4a33],
  [2.5, 0xa95a3d],
  [3.4, 0x8b4231],
  [4.3, 0xb76a4c],
  [5.2, 0x7f4734],
  [6.4, 0x5f3c2d],
  [7.6, 0xc6a27a],
  [8.7, 0xe8e1d2],
  [9.55, 0xaba79f],
  [10, 0x2f3742],
];

const modelBuilding: Code = (_p, { windowed }) => `vec3 sv = vColor.rgb;
  ${
    windowed
      ? 'sh = fract(sin(vDioramaSeed * 0.01371 + 1.7) * 43758.5453) * 10.0;'
      : 'sh = fract(sin(dot(floor(sv * 300.0 + 0.5), vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 10.0;'
  }
  float sh2 = fract(sh * 7.31), sh3 = fract(sh * 3.17);
  float brick = 1.0 - step(7.6, sh);
  float glassy = step(9.55, sh);
  base = ${MODEL_WALLS.map(([below, hex]) => (below < 10 ? `sh < ${below} ? ${vec(hex)} : ` : vec(hex))).join('')};
  ${windowed ? bareWall(0xaba79f) : ''}
  base *= 0.94 + 0.12 * sh3;
  // The facade kind (context.ts facadeKind): 0 the finishes above, 1 ribbon windows, 2 curtain
  // wall, 3 stone office, 4 church, 5 chapel; and the building's variant, 0 to 1.
  float fk = 0.0, fv = 0.0;
  ${windowed ? 'fk = floor(vFacade.x + 0.01); fv = (vFacade.x - fk) / 0.9;\n  #ifdef CF_FAR\n  fv = floor(fv * 256.0 + 0.5) / 256.0; // interpolated: rounded, so its hash holds still\n  #endif' : ''}
  float fh = cfHash2(vec2(fv * 17.0, 2.3));
  if (fk > 0.5) {
    brick = step(3.5, fk);
    glassy = 0.0;
    base = fk < 1.5 ? (fh < 0.6 ? mix(${vec(0xc4ab84)}, ${vec(0xd2bf9c)}, fh / 0.6) : fh < 0.82 ? ${vec(0xcbc6bb)} : ${vec(0xe2ddd1)})
      : fk < 2.5 ? (fh < 0.6 ? ${vec(0x3d434a)} : ${vec(0x9aa1a8)})
      : fk < 3.5 ? (fh < 0.45 ? ${vec(0xd6cdbb)} : fh < 0.75 ? ${vec(0xbab5ab)} : ${vec(0xc9ad88)})
      : (fh < 0.45 ? ${vec(0xa4553b)} : fh < 0.78 ? ${vec(0x925038)} : ${vec(0xb06644)});
  }
  // TASK-543: a plain building's walls and gables in their own finish and colour where their style
  // gives one (facade-style.ts): 1 brick, 2 render, 3 stone, 4 concrete panels, 5 metal, 6 siding,
  // 7 glass.
  float sCode = 0.0, wallMat = 0.0;
  ${windowed ? modelWallColour : ''}
  // TASK-541: a roof's finish (roof-finish.ts) where its surface carries one.
  float fin = 0.0;
  // (TASK-543: a styled wall without windows carries its height there, not a finish.)
  ${windowed ? 'if (vWindowInfo.z <= 0.0 && vStyle.y < 0.5) fin = floor(vFacade.y + 0.5);' : ''}
  if (fin > 0.5) {
    ${modelRoofFinish}
  } else if (sw.y > 0.97) {
    // Flat roofs: grey gravel and bitumen, a fine grain near, an even tone far.
    float g = cfNoise(wp.xz * 3.1) * 0.6 + cfNoise(wp.xz * 0.37 + sh) * 0.4;
    float near = 1.0 - smoothstep(0.08, 0.3, fwidth(wp.x * 3.1));
    base = glassy > 0.5 ? ${vec(0x41454b)} : fk > 1.5 && fk < 2.5 ? ${vec(0x6a6d72)} : mix(${vec(0xa9a6a0)}, ${vec(0xc8c4bc)}, sh2);
    base *= mix(1.0, 0.9 + 0.2 * g, near) * (0.95 + 0.1 * cfNoise(wp.xz * 0.21));
  } else if (sw.y > 0.12${windowed ? ' || (fk > 3.5 && sw.y > 0.025 && vWindowInfo.z <= 0.0)' : ''}) {
    // (A church's spire is steeper than a roof, and still roof rather than wall.)
    // Pitched roofs: tiles in rows across the slope, each row half a tile off the one below, the
    // lower edge of each row in its own shadow. Terracotta where the map's roof colour is warm
    // and on most of the rest; dark slate otherwise.
    vec2 down = normalize(sw.xz + 1e-5), across = vec2(-down.y, down.x);
    float tv = dot(wp.xz, down) / max(sw.y, 0.35) / 0.32;
    float tu = dot(wp.xz, across) / 0.27 + 0.5 * mod(floor(tv), 2.0);
    float et = max(fwidth(tv), fwidth(tu));
    float near = 1.0 - smoothstep(0.25, 0.6, et);
    float tile = cfHash2(vec2(floor(tu), floor(tv)) + sh);
    float lap = 0.82 + 0.18 * smoothstep(0.0, 0.75, fract(tv));
    float seam = 1.0 - (1.0 - smoothstep(0.03, 0.03 + 1.5 * et, min(fract(tu), 1.0 - fract(tu)))) * 0.35;
    float warm = max(smoothstep(0.17, 0.3, vColor.r - vColor.b), step(sh2, 0.62));
    vec3 tiles = sh3 < 0.3 ? ${vec(0x6e4536)} : mix(${vec(0x94503a)}, ${vec(0xa9603f)}, (sh3 - 0.3) / 0.7);
    base = mix(${vec(0x4b4e55)}, tiles, warm);
    // Churches: copper gone green, or slate.
    if (fk > 3.5) base = fh < 0.55 ? ${vec(0x6d9583)} : ${vec(0x4a4f57)};
    base *= mix(0.96, (0.88 + 0.22 * tile) * lap * seam, near);
  }
  ${
    windowed
      ? `#ifdef CF_FAR
  // TASK-523: a far wall (far.ts) is a few pixels: no bricks, frames or shopfronts, only their
  // average, the panes' share and the lit share of them as below at a distance.
  if (abs(sw.y) < 0.12 && vFarWindows > 0.5) {
    bool g = glassy > 0.5 || (fk > 1.5 && fk < 2.5);
    pane = fk > 3.5 ? 0.08 : g ? 0.72 : 0.22;
    litw = 1.1 * mix(0.06, 0.42, smoothstep(0.0, 0.6, styleNight));
    litCol = mix(${vec(0xffc27a)}, ${vec(0xe4ecf2)}, 0.14) * 0.93;
    winCol = mix(${vec(0x232b35)}, ${vec(0x6f8496)}, g ? 0.42 : 0.25);
  }
  #else
  if ((vWindowInfo.z > 0.0 || sCode > 0.5) && abs(sw.y) < 0.12) {
    bool g = glassy > 0.5;
    // Where along and up the wall (a gable, which carries no facade, by its own position).
    vec2 wq = vFacade.y > 0.0 ? vWindowInfo.xy : vec2(q.x, wp.y);
    if (brick > 0.5) {
      // Running bond: courses 7.5 cm, bricks 22 cm, light mortar, each brick a shade off. A
      // church's medieval bricks are bigger: 9.5 by 29 cm.
      vec2 bs = fk > 3.5 ? vec2(0.29, 0.095) : vec2(0.22, 0.075);
      float bv = wq.y / bs.y, bu = wq.x / bs.x + 0.5 * mod(floor(bv), 2.0);
      float eb = max(fwidth(bv), fwidth(bu));
      float jv = 1.0 - smoothstep(0.07, 0.07 + 1.5 * eb, min(fract(bv), 1.0 - fract(bv)));
      float ju = 1.0 - smoothstep(0.04, 0.04 + 1.5 * eb, min(fract(bu), 1.0 - fract(bu)));
      float detail = 1.0 - smoothstep(0.3, 0.7, eb);
      float tone = cfHash2(vec2(floor(bu), floor(bv)) + sh);
      vec3 bricked = mix(base * (0.86 + 0.28 * tone), base * 1.25 + 0.06, max(jv, ju) * 0.7);
      base = mix(base * 1.03, bricked, detail);
      // Weathering: a little darker toward the ground, patchy over a few metres.
      base *= 0.93 + 0.07 * smoothstep(0.0, 4.0, wq.y) + 0.05 * (cfNoise(wq * 0.4) - 0.5);
    } else if (wallMat > 2.5 && wallMat < 6.5) {
      ${modelWallTexture}
    } else if (!g) {
      base *= 1.0 + 0.04 * (cfNoise(wq * 0.8) - 0.5);
    }
    if (mod(floor(sCode / 2097152.0), 2.0) > 0.5) {
      float storey = 0.0, run = 0.0;
      ${modelBigBox}
    } else if (mod(floor(sCode / 512.0), 2.0) > 0.5) {
      float storey = 0.0, run = 0.0;
      ${modelIndustrialWall}
    } else if (vWindowInfo.z > 0.0) {
    ${modelStoreys}
    float lv = (vWindowInfo.y - streetH) / pz, al = vWindowInfo.x / (g ? 1.6 : 2.8);
    float fl = fract(lv), fa = fract(al);
    float rowPx = fwidth(lv), colPx = fwidth(al);
    float er = clamp(rowPx, 0.02, 0.2), ec = clamp(colPx, 0.02, 0.2);
    float far = smoothstep(0.18, 0.42, max(rowPx, colPx));
    float near = 1.0 - smoothstep(0.15, 0.4, max(rowPx, colPx));
    if (fk < 0.5) {
    float storey = floor(lv);
    float run;
    if (themed && vWindowInfo.y < streetH) {
      ${modelThemedGround}
    } else if (themed) {
      ${modelThemed}
    } else if (styled && vWindowInfo.y < streetH) {
      ${modelShopfront}
    } else if (styled && mod(floor(sCode / 16384.0), 2.0) > 0.5 && !g) {
      ${modelApartment}
      if (gnd > 1.5 && storey < 0.5) {
        ${modelBase}
      }
    } else if (styled) {
      ${modelBays}
      if (gnd > 1.5 && storey < 0.5) {
        ${modelBase}
      }
    } else {
    vec2 ro = g ? vec2(0.04, 0.92) : vec2(0.27, 0.8), ri = g ? vec2(0.06, 0.9) : vec2(0.31, 0.76);
    vec2 co = g ? vec2(0.05, 0.95) : vec2(0.2, 0.8), ci = g ? vec2(0.07, 0.93) : vec2(0.25, 0.75);
    float outer = smoothstep(ro.x - er, ro.x + er, fl) * (1.0 - smoothstep(ro.y - er, ro.y + er, fl))
      * smoothstep(co.x - ec, co.x + ec, fa) * (1.0 - smoothstep(co.y - ec, co.y + ec, fa));
    float rows = smoothstep(ri.x - er, ri.x + er, fl) * (1.0 - smoothstep(ri.y - er, ri.y + er, fl));
    float cols = smoothstep(ci.x - ec, ci.x + ec, fa) * (1.0 - smoothstep(ci.y - ec, ci.y + ec, fa));
    rows = mix(rows, ri.y - ri.x, far);
    cols = mix(cols, ci.y - ci.x, far);
    pane = rows * cols;
    float frameMask = max(outer - pane, 0.0) * (1.0 - far) * (g ? 0.4 : 1.0);
    base = mix(base, ${vec(0xefeae0)}, frameMask);
    run = g ? floor(al / 2.0) : floor(al);
    }
    if (themed) {
      ${modelThemedWall}
    }
    if (!styled || vWindowInfo.y >= streetH) {
    float cell = fract(sin(dot(vec3(storey, run, sh * 37.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    float busy = 0.55 + 1.1 * fract(sin(storey * 91.7 + sh * 13.1) * 43758.5453);
    // TASK-717: a window's tone and colour fade to their mean with its lit share, a storey's busy
    // share under two pixels a storey: no speckle from windows under a pixel.
    busy = mix(busy, 1.1, smoothstep(0.35, 0.8, rowPx));
    float farC = smoothstep(0.5, 1.0, far), tone0 = fract(cell * 97.13), tone = mix(tone0, 0.5, farC);
    float share = busy * mix(0.06, 0.42, smoothstep(0.0, 0.6, styleNight));
    litw = mix(step(cell, share), share, far);
    litCol = mix(${vec(0xffc27a)}, ${vec(0xe4ecf2)}, mix(step(0.86, tone), 0.14, farC)) * (0.75 + 0.35 * tone);
    // The glass: dark, catching more of the sky higher up and on curtain walls.
    winCol = mix(${vec(0x232b35)}, ${vec(0x6f8496)}, (g || age0 > 2.5 ? 0.35 : 0.18) + 0.25 * smoothstep(3.0, 30.0, vWindowInfo.y) * tone0);
    // TASK-543: a blind drawn down part of the window, pale by day, glowing softer at night.
    winCol = mix(winCol, ${vec(0xb3aa98)} * (0.92 + 0.08 * step(0.5, fract(vWindowInfo.y / 0.05))), 0.85 * blind);
    litCol *= 1.0 - 0.35 * blind;
    }
    if (!styled && storey < 0.5 && vWindowInfo.y < 5.5 && !g && vWindowInfo.z > 3.2) {
      // The street storey: shopfronts with a fascia over some, lit warm after dark.
      float sa = vWindowInfo.x / 6.0, sf = fract(sa), es = clamp(fwidth(sa), 0.02, 0.2);
      float shop = fract(sin(floor(sa) * 17.3 + sh * 5.7) * 43758.5453);
      float fr = smoothstep(0.08 - er, 0.08 + er, fl) * (1.0 - smoothstep(0.7 - er, 0.7 + er, fl));
      float fc = smoothstep(0.06 - es, 0.06 + es, sf) * (1.0 - smoothstep(0.94 - es, 0.94 + es, sf));
      pane = mix(fr * fc, 0.55, far);
      float band = step(0.74, fl) * (1.0 - step(0.9, fl)) * step(0.45, sh2);
      base = mix(base, sh2 < 0.62 ? ${vec(0x2f3a2e)} : sh2 < 0.8 ? ${vec(0x22304a)} : ${vec(0x6a2a22)}, band);
      litw = mix(0.12, 0.9, smoothstep(0.1, 0.6, styleNight)) * step(0.25, shop);
      litCol = mix(${vec(0xffcf8a)}, ${vec(0xf6ead6)}, step(0.7, shop));
      winCol = ${vec(0x2b333b)};
    }
    } else {
      ${modelFacadeKinds}
    }
    }
  }
  #endif`
      : ''
  }
  base = cfHueSat(base, styleBuildingSat, styleBuildingHue);`;

// The model city's night light, linear, before the tone curve: the sky's (times the scene's sky
// fill), the moon's (times the moon's level) and the city's warm light (times the light grid).
const NIGHT_SKY = '3.6',
  NIGHT_MOON = '0.3',
  NIGHT_LAMPS = '0.1',
  NIGHT_WINDOWS = '0.04',
  // How much of a surface's own colour the night and the dusk take away, and how much the dusk
  // lifts the shade.
  NIGHT_GREY = '0.7',
  DUSK_GREY = '0.55',
  DUSK_LIFT = '1.6',
  // Under overcast or in fog the sky's light lifts the shade (the sun gave most of the day's
  // light) and colours mute, as on a grey day.
  OVERCAST_LIFT = '1.1',
  OVERCAST_GREY = '0.35';

/** The model city's light, from the scene's (docs/decisions/2026-12-09-model-city-style.md): the
 * sun in its own colour, and a fill of two parts. The sky dome lights what faces up, cool; a wall
 * sees half the dome and half the street and the sunlit walls across it, whose bounce is warm. So
 * a shaded roof reads blue-grey and a shaded brick wall stays brick, with half its light. */
/** The model city's crop flowers in bloom (crops.ts): a tint against its warm sun and grade, which
 * would turn their yellow orange (linear red, green, blue), saturation over their own colour, value,
 * and how far the light wraps round them (0, as lit; 1, all lit). */
export const CROP_BLOOM = { tint: [0.8, 1.2, 0.2], saturation: 1.5, value: 0.75, wrap: 0.5 };
/** How far the light wraps round the model city's other crop plants, and how much of the sun gets
 * through the field's own shadow (a dense crop shades itself almost black). */
export const CROP_WRAP = 0.3,
  CROP_SHADOW_LIGHT = 0.45;

const modelShade: Code = (_p, { e, windowed }) => `float s = shade * clamp(ndl, 0.0, 1.0);
      float skyward = 0.5 + 0.5 * sw.y;
      float golden = 1.0 - smoothstep(0.12, 0.6, styleSunUp);
      // Dusk: from the sun 15° up (and the Evening light, and the lamps coming on) until the sky
      // darkens into night.
      float eve = max(1.0 - smoothstep(0.0, 0.26, styleSunUp), styleNight) * (1.0 - styleDark);
      vec3 sunC = styleSunColour;
      // A setting sun paints peach and gold, not the scene's saturated orange.
      sunC = mix(sunC, dot(sunC, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.3, 0.95, 0.68), 0.45 * eve);
      // The dome: the scene's sky, a little bluer overhead; at dusk lavender, the blue sky and the
      // pink glow opposite the sun.
      vec3 dome = styleSkyFill * vec3(0.8, 0.88, 1.0) * mix(vec3(1.0), vec3(1.35, 1.0, 1.2), eve);
      // Bounce: sunlight off pale ground and brick, warm, and more of it from walls at a low sun;
      // less once the sun is down to the horizon, when the shade is the sky's.
      vec3 bounce = sunC * vec3(0.95, 0.7, 0.52) * (0.2 + 0.12 * golden) * (1.0 - 0.6 * eve) + styleSkyFill * 0.06;
      vec3 amb = dome * mix(0.42, 1.0, skyward) + bounce * (1.0 - skyward) * 1.7;
      ${
        e === 'tree'
          ? `s = shade * clamp(ndl * 0.75 + 0.25, 0.0, 1.0); // light wraps a little round a crown
      amb = dome * mix(0.5, 0.9, skyward) * vec3(0.85, 1.0, 0.85) + bounce * 0.5;`
          : ''
      }
      ${
        e === 'building' && windowed
          ? `// The street canyon hides the sky from a wall's foot: its sky light falls to half at the
      // ground, full by the third storey. Sunlight is not touched.
      #ifdef CF_FAR
      if (sw.y < 0.6) amb *= 0.85;
      #else
      if (sw.y < 0.6) amb *= mix(0.52, 1.0, smoothstep(-1.0, 9.0, vWindowInfo.y));
      #endif`
          : ''
      }
      // A low sun lights little but the sky is still bright: the shade at dusk is lit, not black.
      amb *= 1.0 + ${DUSK_LIFT} * eve + ${OVERCAST_LIFT} * styleOvercast;
      // The eye loses colour as the light fails, as painted dusks and nights do: a surface's own
      // colour greys toward its brightness, a third at dusk and more at night.
      vec3 seen = mix(vec3(dot(base, vec3(0.2126, 0.7152, 0.0722))), base, 1.0 - ${DUSK_GREY} * eve - ${NIGHT_GREY} * styleDark - ${OVERCAST_GREY} * styleOvercast);
      // In high dynamic range the sun is about five times the shade's light, as outdoors; not once
      // it is at the horizon, where nothing casts a shadow and its light reaches everything.
      col = seen * (amb * mix(0.95, 0.42, styleHdr) + sunC * s * mix(1.12, 2.8, styleHdr * (1.0 - styleLow)));
      col = mix(col, winCol * (0.85 + 0.35 * s) * mix(1.0, 0.8, styleHdr), pane * (1.0 - litw));
      // Night: the day's light above fades as the sky darkens (styleDark), and this takes over. The
      // sky's light is the scene's, made blue (to the 0.8th power: the eye adapts a little), from
      // above; the moon lights what faces it, so crowns and roofs catch a cool light on top. The
      // city's light (the light grid) comes with the lamps (styleNight), dusk and night: it lifts
      // walls and ground near lamps and along lit streets, and walls across a built-up block with
      // lit windows; roofs keep the sky's blue.
      vec3 nightLight = vec3(0.0), cityLight = vec3(0.0);
      if (styleNight > 0.0) {
        float skyLum = dot(styleSkyFill, vec3(0.2126, 0.7152, 0.0722));
        vec3 nightSky = pow(skyLum, 0.8) * vec3(0.42, 0.62, 1.65);
        vec3 moonDir = normalize((vec4(styleSunView, 0.0) * viewMatrix).xyz);
        float moon = clamp(dot(sw, moonDir), 0.0, 1.0);
        vec3 city = cfLights(wp.xz);
        float above = wp.y - styleGround;
        float wall = 1.0 - step(0.6, sw.y);
        float lamps = city.x * (1.0 - smoothstep(3.0, 14.0, above)) * mix(0.25, 1.0, wall)
          + city.y * 0.2 * (1.0 - smoothstep(4.0, 20.0, above));
        float windows = city.z * mix(0.12, 0.4, wall);
        nightLight = nightSky * mix(0.35, 1.0, skyward) * ${NIGHT_SKY}
          + vec3(0.55, 0.75, 1.0) * dot(styleSunColour, vec3(0.2126, 0.7152, 0.0722)) * moon * ${NIGHT_MOON};
        cityLight = vec3(1.0, 0.6, 0.32) * (lamps * ${NIGHT_LAMPS} + windows * ${NIGHT_WINDOWS});
        // Fog hides the sky and the moon: what lights the city is the lamps and the fog's glow.
        nightLight *= mix(vec3(1.0), vec3(0.62, 0.6, 0.55), styleFog);
        ${
          e === 'tree'
            ? `// Leaves scatter the night sky and the moon: crowns read teal, not black.
        nightLight *= vec3(1.25, 1.5, 1.4);`
            : ''
        }
      }`;

/** The night of lowpoly and cartoon: blue dark with a warm dusk on the way. */
const blueNight: Code = () => `col *= mix(vec3(1.0), vec3(0.085, 0.12, 0.25), styleNight);
       float duskness = 4.0 * styleNight * (1.0 - styleNight);
       col *= mix(vec3(1.0), vec3(1.12, 0.94, 0.88), duskness);
       col = mix(vec3(dot(col, vec3(0.3333))), col, 1.0 + 0.08 * duskness);`;

/** The moving things, and unlit materials, keep their colour in every style. */
const keepsColour = ({ e, lambert }: Part) =>
  e === 'vehicle' || e === 'aircraft' || (e === 'other' && !lambert);

// The line style's surfaces, told apart by pattern rather than colour.
const linePattern: Partial<Record<Element, string>> = {
  surroundings: `pat = max(strokes(q.x * 0.8 + q.y * 0.6, q.y * 0.8 - q.x * 0.6, 11.0, 1.2) * 0.62 * sGreen,
      hatch(q.y + sin(q.x * 0.16) * 1.6 + sin(q.x * 0.051) * 2.3, 9.0, 1.1) * 0.6 * sBlue);`,
  airside: `float sMark = smoothstep(0.72, 0.85, min(sv.r, min(sv.g, sv.b)));
      bright = sMark * 0.8;
      pat = max(strokes(q.x * 0.8 + q.y * 0.6, q.y * 0.8 - q.x * 0.6, 11.0, 1.2) * 0.62 * sGreen,
        dots(q, 8.0, 2.0) * 0.5 * (1.0 - sGreen) * (1.0 - sBlue) * (1.0 - sMark));
      pat = max(pat, hatch(q.y + sin(q.x * 0.16) * 1.6, 9.0, 1.1) * 0.6 * sBlue);`,
  road: 'pat = dots(q, 8.0, 2.0) * 0.5;',
  deck: 'pat = sw.y > 0.7 ? 0.0 : hatch(q.y, 7.0, 1.0) * 0.35;',
  tree: `pat = strokes(q.x * 0.5 + q.y, q.x, 6.0, 1.2) * mix(0.75, 0.3, smoothstep(0.0, 0.6, ndl));`,
  building: `pat = win * max(hatch(q.x + q.y, 4.5, 1.1) * 0.75, 0.22);
      if (sw.y > 0.6) pat = sh < 1.2 ? 0.0 : sh < 2.4 ? hatch(q.x, 13.0, 0.9) * 0.34
        : sh < 3.6 ? hatch(q.y, 13.0, 0.9) * 0.34 : sh < 4.8 ? hatch(q.x * 0.7071 + q.y * 0.7071, 13.0, 0.9) * 0.34
        : dots(q, 11.0, 1.8) * 0.45;`,
};

/** The map's green's luminance (linear) in each appearance, which a grassy bank's colour is
 * measured by: every colour of the dark map is darker than `darkBelow`, the light map's green far
 * brighter. */
const [lightGreen, darkGreen] = [mapPalettes.light, mapPalettes.dark].map((palette) => {
  const c = new Color(palette.context.green);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}) as [number, number];
const darkBelow = 0.08;
/** The model city's leaves on the trees that carry their seed (crowns.ts `leafy`), after `tree`'s
 * `tl`, `rich` and `green`. Each tree takes a green on an axis from yellow-green through the
 * palette's leaf green to blue-green, by its own hash and by a stand-sized noise, so neighbours
 * differ and a wood has patches; conifers take a darker green band. The crown is lit as one
 * rounded volume, darker underneath and warm on top, with fine flakes of leaves painted over it,
 * lighter and yellower toward the sun. */
const modelLeaves = (p: Palette) => `{
  float axis = clamp(0.5 * vCfTree.w + 0.75 * cfNoise(vCfTree.xz / 140.0) - 0.12, 0.0, 1.0);
  vec3 leaf = CF_LEAF_NEEDLE == 1
    ? mix(vec3(0.14, 0.34, 0.19), vec3(0.2, 0.43, 0.3), axis)
    : axis < 0.5 ? mix(vec3(0.60, 0.70, 0.25), ${vec(p.tree)}, axis * 2.0)
                 : mix(${vec(p.tree)}, vec3(0.22, 0.47, 0.37), axis * 2.0 - 1.0);
  // The crown as one painted volume, as the references paint a tree: lit by the direction from
  // an egg round the crown's middle rather than by its lobes, so it reads as one rounded mass,
  // darker underneath and warm on top.
  float tall = max(vCfSize.y, 1.0), wide = max(vCfSize.x, 0.5);
  float hf = clamp((wp.y - vCfTree.y) / tall, 0.0, 1.0);
  vec3 rel = (wp - vCfTree.xyz - vec3(0.0, 0.62 * tall, 0.0)) / vec3(wide * 1.3, 0.38 * tall, wide * 1.3);
  vec3 form = normalize(0.45 * sw + normalize(rel + vec3(0.0, 0.2, 0.0)));
  // Over it, fine flakes of leaves (cells about a seventh of the crown's radius), each a dab of
  // its own tilt and tone; they fade where a cell is a pixel or less, so far crowns do not crawl.
  float cell = wide * 0.15;
  vec3 lp = (wp - vCfTree.xyz) / cell + vCfTree.w * 31.0;
  float gap;
  vec4 flake = cfLeafCell(lp, gap);
  vec3 bump = lp - flake.xyz;
  float rim = smoothstep(0.3, 0.8, length(bump));
  float detail = 1.0 - smoothstep(0.35, 0.9, length(fwidth(lp)));
  vec3 dab = normalize(form + (0.55 * normalize(bump + 1e-4) * rim + 0.5 * (flake.w - 0.5)) * detail);
  float formNdl = dot(normalize((viewMatrix * vec4(form, 0.0)).xyz), styleSunView);
  float dabNdl = dot(normalize((viewMatrix * vec4(dab, 0.0)).xyz), styleSunView);
  float paintNdl = mix(formNdl, dabNdl, detail);
  ndl = mix(ndl, paintNdl, 0.85);
  // A crown's own shadow is soft: the map's steps would stripe it.
  shade = mix(shade, 1.0, 0.3);
  // Sunlit leaves warm toward yellow, shaded ones cool toward blue-green, as painted foliage is.
  float lit = smoothstep(-0.3, 0.6, paintNdl);
  leaf *= mix(0.58, 1.12, smoothstep(0.15, 0.95, hf));
  leaf *= mix(1.0, 0.9 + 0.2 * flake.w, detail);
  leaf = mix(leaf * vec3(0.82, 0.95, 1.08), leaf * vec3(1.15, 1.08, 0.76), lit);
  vec3 tone = leaf * (0.62 + 0.7 * tl);
  base = mix(rich, mix(vec3(dot(tone, vec3(0.3333))), tone, 1.15), 0.85 * green);
  base *= 1.0 - 0.07 * detail * rim * rim;
}`;

/** The model city's lawn colour at wp: the place's grass (grass.ts) at the palette's brightness,
 * a little muted. Declares \`vec3 lawn\`. */
const modelLawn = (p: Palette, meadow = '0.0') =>
  `vec3 lawn = grassColour(wp.xz, ${meadow}) * dot(${vec(p.grass)}, vec3(0.2126, 0.7152, 0.0722))
     / max(dot(grassLush, vec3(0.2126, 0.7152, 0.0722)), 1e-3);
   lawn = mix(vec3(dot(lawn, vec3(0.2126, 0.7152, 0.0722))), lawn, 0.78);`;

/** How open the ground is at xz, 0 to 1: lawn where under about half of the neighbourhood is
 * built, paving where over about three fifths is, with a ragged edge between. */
const openGround = (xz: string) =>
  `(1.0 - smoothstep(0.45, 0.62, cfBuilt(${xz}) + (cfNoise(${xz} / 9.0) - 0.5) * 0.14))`;

const plainNight = (artificial: number) => artificial;

/** Declarations the reflective water's variant gets (style-pass.ts), besides water-shader.ts's. */
export const waterHead = `
uniform sampler2D waterShore;
uniform vec4 waterShoreRect;
// Metres to the nearest bank (water.ts shoreDistance); far where there is no grid, and beyond it
// (TASK-523: the far water of a place built round the camera).
float cfShore(vec2 xz) {
  if (waterShoreRect.z <= 0.0) return 48.0;
  vec2 uv = (xz - waterShoreRect.xy) * waterShoreRect.zw;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 48.0;
  return texture2D(waterShore, uv).r * 48.0;
}
`;

/** The water's own frame, for every style's water: toward the camera, the distance, a pixel's
 * size, the distance to the bank, the view's direction along the water, how calm it is. */
const waterFrame = `vec3 wv = normalize(cameraPosition - vWaterWorld);
    float wDist = distance(cameraPosition, vWaterWorld);
    float wPixel = max(length(fwidth(vWaterWorld.xz)), 1e-4);
    float wShore = cfShore(vWaterWorld.xz);
    vec2 wAway = normalize(vWaterWorld.xz - cameraPosition.xz + vec2(1e-4, 0.0));
    vec2 wWind = normalize(waterWind);
    // The blur and calm: a fifth of the waves' unresolved slope variance (water-shader.ts) over
    // calm water's, so a canal reads glassy where the physical surface would blur it as a lake's.
    float wS2 = mix(0.003, waterSigma2, 0.2);
    float wCalm = exp(-wS2 / 0.03);
    // TASK-522: the smoke field (water-shader.ts), 1 on a calm slick, 0 in a cat's-paw.
    float wSmoke = waterSmokeM;
    vec3 wEye = normalize(vViewPosition);`;
/** The style's sky toward the unit direction `r`: TASK-510's with the style's horizon, giving way
 * above to the dusk's blue as the frame pass's does, else the frame pass's gradient. */
const styleSky = (r: string) =>
  `(styleCieSky > 0.5 ? mix(skyColour(${r}), styleZenith, styleSkyDusk * smoothstep(0.0, 0.3, max(${r}.y, 0.0))) : mix(styleHorizon, styleZenith, smoothstep(0.0, 0.7, ${r}.y)))`;

/** The model city's water (docs/decisions/2026-12-09-model-city-style.md), after living-boston's
 * (MIT): a dark green body that deepens away from the banks, the sky and the scene mixed in by
 * Fresnel's law raised toward a mirror on calm water, soft ripples that bend the reflection, a
 * reflection drawn out toward the viewer in streaks, lamps and lit windows stretched into broken
 * columns after dark, and the sun's glint. TASK-522: slicks mirror the low sky brightly and
 * cat's-paws ripple more and mirror the sky higher up, duller, with the low sun glittering on
 * their ripples. In high dynamic range, as the rest of the style. */
const modelWater: Code = () => `${waterFrame}
    // Wind ripples over the physical waves (water-shader.ts): the baked ripple spectrum
    // (water-ripples.ts) in two layers drifting downwind, a 9 m tile and a 23 m one turned 22°
    // off the wind, over a slow swell of value noise. Gentle on a canal, more on a river (by the
    // waves' height), calmer by the quays, more in a cat's-paw; the mipmaps average them out where
    // they would be finer than a pixel, so far water is a mirror.
    float t = waterTime;
    float amp = clamp(vWave.x * 1.4, 0.012, 0.05) * mix(0.45, 1.0, smoothstep(1.0, 8.0, wShore)) * mix(1.6, 0.7, wSmoke);
    vec2 wDir = length(wWind) > 1e-3 ? normalize(wWind) : vec2(0.8, 0.6);
    vec2 wPerp = vec2(-wDir.y, wDir.x);
    vec2 wq = vec2(dot(vWaterWorld.xz, wDir), dot(vWaterWorld.xz, wPerp));
    const mat2 wTurn = mat2(0.927, 0.375, -0.375, 0.927);
    vec2 ra = waterRippleSlope(waterRippleAt(wq - vec2(t * 0.45, 0.0), 9.0, wPixel));
    vec2 rb = waterRippleSlope(waterRippleAt(wTurn * wq - vec2(t * 0.28, 0.0) + 7.3, 23.0, wPixel)) * wTurn;
    vec2 ripple = ra * 1.3 + rb * 0.9;
    vec2 rs = wDir * ripple.x + wPerp * ripple.y
      + waterNoiseGradient(vWaterWorld.xz / 21.0 + wWind * t * 0.03 + 1.3) * 0.25;
    vec3 n = normalize(waterN + vec3(-rs.x, 0.0, -rs.y) * amp);
    // Glassier than the other styles: a slick sharp but for its ripples, a cat's-paw rougher.
    float s2 = mix(0.0008, waterSigma2, 0.08) + amp * amp * 0.5 + 0.003 * (1.0 - wSmoke);
    float fresnel = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(n, wv), 0.0, 1.0), 5.0);
    vec3 r = reflect(-wv, n);
    r.y = abs(r.y) + 0.04 * (1.0 - wSmoke);
    r = normalize(r);
    vec3 sky = ${styleSky('r')};
    // The scene drawn out along the view in streaks (water-shader.ts waterStreaks).
    vec4 sc = vec4(0.0);
    // Where the ray meets only sky the blur would spread the whole picture's lights over the
    // water at night: a level and a half at most.
    waterLodCap = 1.5;
    if (reflectScene > 0.5) sc = waterStreaks(n, s2);
    // The quays darken the water at their foot: less sky reaches it.
    float edge = smoothstep(0.0, 4.0, wShore);
    vec3 env = (sc.rgb + (1.0 - sc.a) * sky) * mix(0.7, 1.0, edge);
    // The body: green-grey by the banks, a deeper blue-green in the middle; lit by the sky dome and
    // a little by the sun through the surface.
    vec3 body = mix(vec3(0.085, 0.14, 0.12), vec3(0.03, 0.07, 0.08), smoothstep(1.0, 14.0, wShore));
    vec3 dome = styleSkyFill * vec3(0.8, 0.88, 1.0);
    body *= dome * mix(0.95, 0.42, styleHdr) * 1.2
      + styleSunColour * shade * max(styleSunUp, 0.0) * mix(1.12, 2.8, styleHdr) * 0.5;
    body *= mix(0.55, 1.0, edge);
    // Night: the body dark blue, lit by the night sky as the ground is.
    body = mix(body, vec3(0.012, 0.02, 0.04) * pow(dot(styleSkyFill, vec3(0.2126, 0.7152, 0.0722)), 0.8) * ${NIGHT_SKY} * 6.0, styleDark);
    // Fresnel's law, raised toward a mirror on calm water (as water-shader.ts's WATER_MIRROR), more
    // where the scene stands over it and on a slick.
    // Under an overcast sky, as bright as the light it gives, a mirror would draw the water as a
    // sheet of white: there it keeps its dark body, the reflection at Fresnel's share and a little.
    float k = max(fresnel, min(mix(0.45, 0.75, wCalm) * mix(0.85, 1.0, sc.a) * mix(0.88, 1.04, wSmoke) * mix(1.0, 0.25, styleCloud), 0.85));
    col = mix(body, env, k);
    // Painted wavelets, as a diorama's water is painted: short crests across the wind in broken
    // strokes, lighter on the crest and a little darker between, drifting downwind; faint, under
    // the ripples' own texture. Fewer on a slick and by the quays, and gone where a crest would be
    // finer than a few pixels.
    float phase = wq.x / 2.6 - t * 0.35 + 2.4 * cfNoise(wq * vec2(0.11, 0.21));
    float crestBand = smoothstep(0.78, 0.97, sin(phase * 6.2832) * 0.5 + 0.5);
    float stroke = smoothstep(0.5, 0.8, cfNoise(wq * vec2(0.3, 0.95) + wWind * t * 0.04));
    float wavelets = clamp(2.6 / (6.0 * wPixel) - 0.5, 0.0, 1.0) * edge * mix(1.0, 0.4, wSmoke) * stroke * (1.0 - 0.7 * waterRain);
    col = mix(col, col * 1.3 + styleHorizon * 0.05 * (1.0 - styleDark), crestBand * wavelets * 0.2);
    col *= 1.0 - 0.03 * (1.0 - crestBand) * wavelets;
    // After dark, lamps and lit windows far up the water become broken columns toward the viewer:
    // only what is brighter than daylight surfaces would be carries.
    if (reflectScene > 0.5 && styleNight > 0.02) {
      vec3 streak = vec3(0.0);
      float thr = mix(3.0, 0.28, styleNight), reach = wDist * (0.06 + 1.5 * amp), tw = 0.0;
      vec2 across = vec2(-wAway.y, wAway.x);
      for (int i = 1; i <= 6; i++) {
        float f = float(i) / 6.0, w = exp(-f * 2.4);
        vec4 s = waterSceneAt(wAway * (f * f * reach) + across * (rs.x * amp * 1.2 * f * reach), 1.0);
        streak += max(s.rgb - thr, 0.0) * w;
        tw += w;
      }
      float broken = cfNoise(vec2(dot(vWaterWorld.xz, across) * 0.7, dot(vWaterWorld.xz, wAway) * 0.12) + wWind * t * 0.05);
      col += streak / tw * (0.35 + 1.6 * smoothstep(0.35, 0.72, broken + rs.y * amp * 4.0)) * 4.0;
    }
    // The sun's glint and a sparkle of the ripples' crests.
    vec3 nView = normalize((viewMatrix * vec4(n, 0.0)).xyz);
    float alpha = max(sqrt(2.0 * s2), 0.025);
    float glint = min(waterSpecular(nView, styleSunView, wEye, alpha) * clamp(dot(nView, styleSunView), 0.0, 1.0), 40.0);
    // The ripples' crests glitter in a cat's-paw: a sharper lobe, where the fine noise peaks.
    float crest = smoothstep(0.58, 0.9, cfNoise(vWaterWorld.xz * 0.8 + wWind * t * 0.35)) * (1.0 - wSmoke) * clamp(1.6 / (4.0 * wPixel) - 1.0, 0.0, 1.0);
    glint += crest * min(waterSpecular(nView, styleSunView, wEye, 0.06) * clamp(dot(nView, styleSunView), 0.0, 1.0), 40.0) * 0.6;
    col += styleSunColour * glint * shade * mix(0.5, 1.0, styleHdr) * (1.0 - styleLow * 0.6) * (1.0 - styleNight);`;

/** The diorama's water: dark slate, its reflection grey and soft, as a model under dusk light;
 * soft streaks, and the smoke field as a varnish rubbed thinner in patches (TASK-522). */
const dioramaWater: Code = (p) => `${waterFrame}
    base = ${vec(p.water)};
    vec3 r = reflect(-wv, waterN);
    r.y = abs(r.y) + 0.1 * (1.0 - wSmoke);
    r = normalize(r);
    float fresnel = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(waterN, wv), 0.0, 1.0), 5.0);
    vec4 sc = reflectScene > 0.5 ? waterStreaks(waterN, wS2 + 0.012) : vec4(0.0);
    vec3 env = sc.rgb + (1.0 - sc.a) * ${styleSky('r')};
    env = mix(vec3(dot(env, vec3(0.299, 0.587, 0.114))), env, 0.55) * 0.85;
    vec3 body = base * 0.55 * mix(vec3(0.6, 0.63, 0.7), vec3(1.1, 1.06, 0.98), 0.3 + 0.7 * shade);
    body *= mix(0.7, 1.0, smoothstep(0.0, 4.0, wShore)) * mix(0.9, 1.0, wSmoke);
    body *= mix(vec3(1.0), vec3(0.85, 0.83, 0.86), styleNight);
    col = mix(body, env, max(fresnel, 0.45 * wCalm * mix(0.55, 1.15, wSmoke)));`;

/** Low poly water: a sheet of flat triangles, each tilted its own way and turning slowly, so the
 * sky and the scene break into facets; the style's soft light on each. TASK-522: the smoke field
 * taken at each facet's centre, so slicks and cat's-paws are runs of facets, flat or tilted more. */
const lowpolyWater: Code = (p) => `${waterFrame}
    base = ${vec(p.water)};
    vec2 g = vWaterWorld.xz / 6.0;
    vec2 skew = vec2(g.x - g.y * 0.57735, g.y * 1.1547);
    vec2 cell = floor(skew), f = fract(skew);
    float id = cfHash2(cell + (f.x > f.y ? vec2(0.37, 0.0) : vec2(0.0, 0.61)));
    vec2 centre = cell + (f.x > f.y ? vec2(0.6667, 0.3333) : vec2(0.3333, 0.6667));
    float facetSmoke = waterSmokeHere(vec2(centre.x + centre.y * 0.5, centre.y * 0.866) * 6.0) * (1.0 - 0.8 * waterRain);
    float turn = id * 6.2832 + waterTime * 0.25 * (0.5 + id);
    vec2 tilt = vec2(cos(turn), sin(turn)) * (0.04 + 0.05 * fract(id * 7.31)) * mix(0.6, 1.0, smoothstep(0.0, 6.0, wShore)) * mix(1.5, 0.6, facetSmoke);
    vec3 n = normalize(vec3(-tilt.x, 1.0, -tilt.y));
    vec3 r = reflect(-wv, n);
    r.y = abs(r.y);
    r = normalize(r);
    float fresnel = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(n, wv), 0.0, 1.0), 5.0);
    vec4 sc = reflectScene > 0.5 ? waterScene(n, wS2 + 0.004, vec2(0.0)) : vec4(0.0);
    vec3 env = sc.rgb + (1.0 - sc.a) * ${styleSky('r')};
    float s = shade * smoothstep(0.0, 0.22, dot(normalize((viewMatrix * vec4(n, 0.0)).xyz), styleSunView));
    vec3 body = base * mix(vec3(0.46, 0.53, 0.72), vec3(1.03, 1.0, 0.96), s) * (0.92 + 0.16 * id);
    body *= mix(vec3(1.0), vec3(0.085, 0.12, 0.25), styleNight);
    col = mix(body, env, max(fresnel, 0.42 * wCalm * mix(0.5, 1.2, facetSmoke)));`;

/** Cartoon water: bright flat blue, the reflection reduced to two tones of it (dark under what
 * stands over the water, light where it shows something bright), its edges wobbling with the
 * ripples, a pale band at grazing angles, white wave strokes that drift with the wind, and a hard
 * glint. TASK-522: slicks are flat paler patches with a hard edge. */
const cartoonWater: Code = (p) => `${waterFrame}
    base = ${vec(p.water)};
    // Flat as the style's flat water: no shadow on it.
    vec3 body = base * mix(vec3(1.0), vec3(0.085, 0.12, 0.25), styleNight);
    float slickEdge = fwidth(wSmoke) + 1e-4;
    body = mix(body, mix(body, styleHorizon * (1.0 - 0.8 * styleNight), 0.28), smoothstep(0.6 - slickEdge, 0.6 + slickEdge, wSmoke));
    vec4 sc = reflectScene > 0.5 ? waterScene(waterN, wS2, vec2(0.0)) : vec4(0.0);
    float rl = dot(sc.rgb, vec3(0.3333)) / max(sc.a, 1e-3);
    vec3 refl = rl > 0.75 ? sc.rgb / max(sc.a, 1e-3) : body * 0.6;
    col = mix(body, refl, step(0.5, sc.a) * 0.8);
    float fresnel = 0.0201 + 0.9799 * pow(1.0 - clamp(dot(waterN, wv), 0.0, 1.0), 5.0);
    col = mix(col, styleHorizon * (1.0 - 0.8 * styleNight), step(0.3, fresnel) * 0.55 * (1.0 - step(0.5, sc.a)));
    vec2 along = vec2(dot(vWaterWorld.xz, wWind), dot(vWaterWorld.xz, vec2(-wWind.y, wWind.x)));
    float wave = cfNoise(along / vec2(2.8, 11.0) + vec2(waterTime * 0.08, 0.0));
    float fw = fwidth(wave);
    float stroke = (1.0 - smoothstep(0.0, fw * 1.5 + 0.004, abs(wave - 0.62))) * (1.0 - smoothstep(0.05, 0.12, fw));
    col = mix(col, vec3(1.0) * (1.0 - 0.75 * styleNight), stroke * 0.8 * (1.0 - 0.6 * step(0.5, sc.a)));
    vec3 nView = normalize((viewMatrix * vec4(waterN, 0.0)).xyz);
    float glint = waterSpecular(nView, styleSunView, wEye, 0.08) * clamp(dot(nView, styleSunView), 0.0, 1.0);
    col = mix(col, vec3(1.0), step(4.0, glint) * (1.0 - styleNight));`;

export const looks: Record<DrawnStyle, Look> = {
  lowpoly: {
    palette: {
      ground: 0xd5dcc6,
      grass: 0xa9cf8b,
      water: 0x7cc3df,
      road: 0x8e97a6,
      walk: 0xddd9ce,
      marking: 0xfdfbf4,
      deck: 0xb3bac6,
      buildings: [0xf5f0e7, 0xf0dac3, 0xe6c4b2, 0xcfdfe5, 0xe6e0ee, 0xf3e4b8],
      window: 0x7893a8,
      tree: 0x7fb069,
      horizon: 0xeaf3f5,
      zenith: 0xb7dcec,
      ink: 0x2b3440,
      inkNight: 0x0b1220,
    },
    flat: true,
    base: {},
    shade: () => `float s = shade * smoothstep(0.0, 0.22, ndl);
      col = base * mix(vec3(0.46, 0.53, 0.72) * (0.94 + 0.10 * sw.y), vec3(1.03, 1.0, 0.96) * (0.90 + 0.10 * sw.y), s);`,
    night: blueNight,
    // Smooth up the wall without the projectors' cones: the faces stay plain.
    flood: () => 'col += base * cfFloodLight(sw.y, 0.0, false) * 0.4;',
    water: lowpolyWater,
    emissive: 1.9,
    stations: 'furniture',
    lots: 'walk',
    frame: {
      outline: 0,
      haze: false,
      drawn: false,
      nightSky: 0x141f3d,
      glowFloor: () => 0.32,
      night: plainNight,
      flip: (night) => night,
    },
  },
  cartoon: {
    palette: {
      ground: 0xe3e0ae,
      grass: 0x86c867,
      water: 0x45aede,
      road: 0x59636f,
      walk: 0xf3ead8,
      marking: 0xffffff,
      deck: 0xc3ccd6,
      buildings: [0xffe9c7, 0xf6ad7b, 0xf4ca64, 0x8fcfc8, 0xe98a6b, 0xfdf6e6],
      window: 0x2f7ba8,
      tree: 0x4f9d4a,
      horizon: 0xdff3fb,
      zenith: 0x7cc9f0,
      ink: 0x1b2230,
      inkNight: 0x060a14,
    },
    base: {},
    shade: () => `float f = sw.y > 0.7 ? 1.0 : ndl > 0.32 ? 0.96 : ndl > 0.03 ? 0.74 : 0.0;
      vec3 shadowed = f > 0.0 ? vec3(0.23, 0.26, 0.48) : vec3(0.32, 0.35, 0.58);
      col = base * mix(shadowed, vec3(f), shade * step(0.001, f));
      col = mix(vec3(dot(col, vec3(0.3333))), col, 1.14);
      col = pow(max(col, 0.0), vec3(1.13)) * 1.05;`,
    night: blueNight,
    // In three steps, as the style's own light.
    flood:
      () => `float fl = dot(cfFloodLight(sw.y, vWindowInfo.x, vWindowInfo.z > 0.0), vec3(0.2126, 0.7152, 0.0722));
      float fs = fl > 0.36 ? 1.0 : fl > 0.17 ? 0.55 : fl > 0.07 ? 0.25 : 0.0;
      col += base * floodColour * fs * floodLevel * 0.45;`,
    water: cartoonWater,
    emissive: 1.9,
    stations: 'furniture',
    lots: 'walk',
    frame: {
      outline: 1,
      haze: false,
      drawn: false,
      nightSky: 0x141f3d,
      glowFloor: () => 0.32,
      night: plainNight,
      flip: (night) => night,
    },
  },
  line: {
    palette: {
      ground: 0xfdfcf8,
      grass: 0xfdfcf8,
      water: 0xfdfcf8,
      road: 0xf6f5f0,
      walk: 0xfdfcf8,
      marking: 0xffffff,
      deck: 0xfbfaf6,
      buildings: [0xfffefa, 0xfffefa, 0xfffefa, 0xfffefa, 0xfffefa, 0xfffefa],
      window: 0xfffefa,
      tree: 0xfdfcf8,
      horizon: 0xfdfcf8,
      zenith: 0xfdfcf8,
      ink: 0x0d1319,
      inkNight: 0xcfe2f7,
    },
    base: {
      marking: (p) => `base = ${vec(p.marking)};`,
      place: (p) => `base = ${vec(p.ground)};`,
      tree: (p) => `base = ${vec(p.tree)};`,
      building: paletteBuilding(true),
      rail: () =>
        'base = vec3(mix(0.06, 0.97, smoothstep(0.06, 0.16, dot(diffuseColor.rgb, vec3(0.3333)))));',
      other: (_p, { lambert }) =>
        lambert ? 'base = vec3(dot(diffuseColor.rgb, vec3(0.3333)) < 0.09 ? 0.05 : 0.97);' : '',
      furniture: () => 'base = vec3(0.16);',
      vehicle: () => '',
    },
    shade: (_p, part) => `float pat = 0.0, bright = ${part.e === 'marking' ? '0.7' : '0.0'};
      ${part.lambert ? (linePattern[part.e] ?? '') : ''}
      float away = 1.0 - smoothstep(0.0, 0.06, ndl);
      float thrown = (1.0 - shade) * (1.0 - away);
      float partial = (1.0 - smoothstep(0.26, 0.34, ndl)) * (1.0 - away) * shade;
      float tone = 1.0 - 0.30 * thrown - 0.22 * away - 0.05 * partial;
      ${
        part.lambert
          ? `float h1 = hatch(q.x * 0.7071 - q.y * 0.7071, 7.0, 1.7), h2 = hatch(q.x * 0.7071 + q.y * 0.7071, 7.0, 1.3);
      float dark = max(max(h1, h2 * 0.8) * thrown, h1 * 0.75 * away);
      dark = max(dark, hatch(q.x, 8.0, 0.9) * 0.45 * partial);`
          : 'float dark = 0.0;'
      }
      ${
        keepsColour(part)
          ? 'col = base * mix(0.55, 1.0, shade * (1.0 - away * 0.6));'
          : `vec3 blue = vec3(0.004, 0.014, 0.042) * (0.75 + 0.5 * sw.y) + vec3(0.30, 0.46, 0.66) * bright;
      col = mix(base * mix(tone, 1.0, styleNight), blue, styleNight) * duskTint(styleNight);
      vec3 inkedDark = mix(col, vec3(0.008, 0.012, 0.018), max(pat, dark));
      vec3 inkedLight = col + vec3(0.12, 0.24, 0.42) * pat * 0.6 * (1.0 + 4.0 * (1.0 - styleNight));
      col = mix(inkedDark, inkedLight, styleFlip);`
      }`,
    night: (_p, part) =>
      keepsColour(part)
        ? 'col = mix(col, base * 0.7 + vec3(0.004, 0.014, 0.042), styleNight);'
        : '',
    emissive: 1.2,
    stations: 'walk',
    lots: 'walk',
    frame: {
      outline: 1,
      haze: false,
      drawn: true,
      nightSky: 0x0a1a33,
      glowFloor: (night) => Math.max(0.32, 1.25 * (1 - night) + 0.1),
      // Ink on paper turns to light on blue quickly, and the ink itself changes over at once,
      // where the paper is dark enough for light lines and still light enough for dark ones.
      // Faded together they would cross at the same grey.
      night: (artificial) => 1 - (1 - Math.min(1, Math.max(0, (artificial - 0.35) / 0.3))) ** 4,
      flip: (night) => Math.min(1, Math.max(0, (night - 0.805) / 0.03)),
      duskSky: true,
    },
  },
  // Plan v2 step 6 (owner, 2026-12-19): the white model, an untextured architect's massing model
  // for the data overlays to colour. Everything but the moving things is white or very light
  // grey, the water too; form reads from soft sun and sky shading, ambient occlusion and a light
  // outline (docs/decisions/2026-12-08-map-styles.md).
  white: {
    palette: {
      ground: 0xf1f1ee,
      grass: 0xeceee8,
      water: 0xfafbfc,
      road: 0xdedfdc,
      walk: 0xe8e8e5,
      marking: 0xffffff,
      deck: 0xe4e4e1,
      buildings: [0xfbfbf9, 0xfbfbf9, 0xf8f8f6, 0xfbfbf9, 0xf6f6f4, 0xfbfbf9],
      window: 0xeeeeec,
      tree: 0xe9ebe5,
      horizon: 0xf6f7f8,
      zenith: 0xe4e9ee,
      ink: 0x5a626d,
      inkNight: 0x0b1220,
    },
    base: {
      // No place tints and no foliage colour: the model is one material.
      place: (p) => `base = ${vec(p.ground)};`,
      tree: (p) => `base = ${vec(p.tree)};`,
      surroundings: (p, part) =>
        `${snap(part)} base = mix(${vec(p.ground)}, ${vec(p.water)}, sBlue);`,
    },
    shade: () => `${whiteLight} col = whiteCol;`,
    night: blueNight,
    emissive: 1.0,
    stations: 'furniture',
    lots: 'walk',
    // The model city's geometry (owner, 2026-12-19): its smooth facades, guessed roofs, roof props,
    // puffy crowns, groves, shrubs, ground cover and pitches, all drawn white. No rooftop signs.
    smoothFacades: true,
    extras: {
      roofs: true,
      signs: false,
      plants: true,
      crowns: true,
      guessedRoofs: true,
      pitches: true,
      groundCover: true,
      groves: true,
    },
    frame: {
      outline: 0.35,
      haze: false,
      drawn: false,
      nightSky: 0x141f3d,
      glowFloor: () => 0.32,
      night: plainNight,
      flip: (night) => night,
      occlusion: true,
      softShade: true,
    },
  },
  // Brick, tile, soft lumpy trees, a warm low sun and a carpet of lights at night
  // (docs/decisions/2026-12-09-model-city-style.md).
  model: {
    palette: {
      ground: 0xb1afa8,
      grass: 0x7ea24f,
      water: 0x587a88,
      road: 0x8d8b86,
      walk: 0xc4bdb0,
      marking: 0xf3f0e7,
      deck: 0xb9b3a8,
      buildings: [0xa95a3d, 0xa95a3d, 0xa95a3d, 0xa95a3d, 0xa95a3d, 0xa95a3d],
      window: 0x2b333b,
      tree: 0x5e9a38,
      horizon: 0xeadcc2,
      zenith: 0xb6c5cf,
      ink: 0x2b2621,
      inkNight: 0x0a0c10,
    },
    base: {
      // Bare ground: stone dust, a fine grain that fades with distance.
      ground: (p) => `base = ${vec(p.ground)} * (0.95 + 0.08 * cfNoise(wp.xz * 0.05));
         base *= mix(1.0, 0.93 + 0.12 * cfNoise(wp.xz * 6.0), 1.0 - smoothstep(0.04, 0.3, length(fwidth(wp.xz))));
         ${modelLawn(p)}
         base = mix(base, lawn, ${openGround('wp.xz')});`,
      surroundings: (p, part) =>
        `${snap(part)} float gv = cfNoise(wp.xz / 28.0) * 0.6 + cfNoise(wp.xz / 7.0) * 0.4;
         vec3 grass = ${vec(p.grass)} * (0.84 + 0.3 * gv);
         #ifdef CF_SURFACES
         // The place's grass (grass.ts), at the palette's brightness.
         ${modelLawn(p, 'step(1.5, vSurfaceIndex) * step(vSurfaceIndex, 2.5)')}
         grass = lawn;
         // A lawn is grass however dry: its surface says so, not its colour.
         sGreen = max(sGreen, step(0.5, vSurfaceIndex) * step(vSurfaceIndex, 2.5));
         #elif defined(USE_INSTANCING)
         // Ground cover tufts (ground-cover.ts): the lawn's colour, lighter or darker by their own.
         grass *= 0.95 + 1.8 * dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
         #else
         // The water's grassy banks (water.ts): the lawn they come down from, darker as their
         // colour is darker than the map's green.
         ${modelLawn(p)}
         float own = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
         grass = lawn * clamp(own / (own < ${darkBelow.toFixed(2)} ? ${darkGreen.toFixed(5)} : ${lightGreen.toFixed(5)}), 0.5, 1.1);
         #endif
         base = mix(mix(${vec(p.ground)}, grass, sGreen), ${vec(p.water)}, sBlue);
         #ifdef CF_SURFACES
         // Paved squares and car parks: concrete slabs.
         if (vSurfaceIndex > 3.5 && vSurfaceIndex < 4.5) base = cfPavers(base, wp.xz, vec2(0.5, 0.5), 0.15);
         // Residential land: lawn and gardens where it is open, paving where it is built up.
         if (vSurfaceIndex > 4.5 && vSurfaceIndex < 5.5) base = mix(base, lawn, ${openGround('wp.xz')});
         // Land cover (land-cover.ts): fields, woods, heath and the rest in their model colours,
         // grassy kinds over the place's grass.
         if (vSurfaceIndex > ${(COVER_SURFACE - 0.5).toFixed(1)}) {
           base = cfCoverGround(cfCoverModel(vSurfaceIndex), vSurfaceIndex, wp.xz, vCoverAxis);
           sGreen = max(sGreen, step(0.5, cfCoverGrass(vSurfaceIndex)));
         }
         #endif`,
      place: (p) => `base = mix(${vec(p.ground)}, diffuseColor.rgb, 0.55);`,
      // Bare rock (render3d/landforms.ts): cooler and darker than the walks' stone dust, which the
      // warm sun would otherwise wash it into; its scree, flat in the full sun, more so.
      furniture: () => `
#ifdef CF_ROCK
         base = mix(vec3(dot(base, vec3(0.2126, 0.7152, 0.0722))), base, 0.2) * vec3(0.44, 0.49, 0.58);
#endif
#ifdef CF_SCREE
         base *= vec3(0.74, 0.78, 0.86);
#endif
`,
      // Crop plants (crops.ts) keep their colour. Flowers in bloom stay the landscape's most vivid
      // yellow under the warm sun and the filmic curve, which wash a plain yellow out to beige and
      // its shaded side to olive: more colour, less value, and light that wraps round them.
      marking: (p, { coloured }) =>
        coloured
          ? `
#ifdef CF_CROP_BLOOM
          base *= vec3(${CROP_BLOOM.tint.map((t) => t.toFixed(2)).join(', ')});
          base = mix(vec3(dot(base, vec3(0.2126, 0.7152, 0.0722))), base, ${CROP_BLOOM.saturation.toFixed(2)})
            * ${CROP_BLOOM.value.toFixed(2)};
          ndl = ndl * ${(1 - CROP_BLOOM.wrap).toFixed(2)} + ${CROP_BLOOM.wrap.toFixed(2)};
#elif defined(CF_CROP)
          ndl = ndl * ${(1 - CROP_WRAP).toFixed(2)} + ${CROP_WRAP.toFixed(2)};
#endif
#ifdef CF_CROP
          shade = mix(shade, 1.0, ${CROP_SHADOW_LIGHT.toFixed(2)});
#else
          base = mix(base, vec3(1.0), 0.1);
#endif
`
          : `base = ${vec(p.marking)};`,
      // Asphalt on the roads, small pavers on the walks, as in the reference's streets.
      road: (p) => `base = cfAsphalt(${vec(p.road)}, wp.xz);`,
      walk: (p) => `base = cfPavers(${vec(p.walk)}, wp.xz, vec2(0.3, 0.15), 0.6);`,
      deck: (p) => `base = cfPavers(${vec(p.deck)}, wp.xz, vec2(0.3, 0.3), 0.0);`,
      // A tram's grass bed and grassed earthworks (the rail meshes' green): one even lawn green,
      // no mottle, lit by the sun's height as the lawns are rather than full on (rail paint is
      // unlit).
      rail: (
        p,
      ) => `if (diffuseColor.g > diffuseColor.r + 0.06 && diffuseColor.g > diffuseColor.b + 0.15) {
           vec3 bed = grassLush * dot(${vec(p.grass)}, vec3(0.2126, 0.7152, 0.0722))
             / max(dot(grassLush, vec3(0.2126, 0.7152, 0.0722)), 1e-3);
           base = mix(vec3(dot(bed, vec3(0.2126, 0.7152, 0.0722))), bed, 0.78) * 0.97;
           ndl = clamp(dot(normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), styleSunView), 0.0, 1.0);
         }`,
      // The season's own colours, a little richer.
      tree: (p) =>
        `float tl = dot(diffuseColor.rgb, vec3(0.3333));
         vec3 rich = mix(vec3(tl), diffuseColor.rgb, 1.45);
         // Greens lean to the palette's leaf green; autumn and blossom keep their own colour.
         float green = smoothstep(0.0, 0.06, diffuseColor.g - max(diffuseColor.r, diffuseColor.b));
         #ifdef CF_LEAFY
         ${modelLeaves(p)}
         #else
         base = mix(rich, ${vec(p.tree)} * (0.55 + 0.9 * tl), 0.6 * green) * 0.92;
         #endif`,
      building: modelBuilding,
    },
    shade: modelShade,
    // Night: the day's light fades as the sky darkens and the night's blue takes its place; the
    // lamps' and windows' warm light comes with the lamps, at dusk too.
    night: () =>
      `col = col * (1.0 - 0.94 * styleDark) + seen * nightLight * styleDark + base * cityLight * styleNight;`,
    // The projectors light the stone, not the glass, and catch the sheen of a slate or copper
    // spire (a little light whatever its colour). The style's saturated brick is eased a third
    // toward its grey under them, as warm light over red brick reads in a night photograph.
    // The night above and the light grid stay.
    flood: () =>
      `col += (mix(base, vec3(dot(base, vec3(0.2126, 0.7152, 0.0722))), 0.33) + (vWindowInfo.z > 0.0 ? 0.04 : 0.15))
        * cfFloodLight(sw.y, vWindowInfo.x, vWindowInfo.z > 0.0) * 0.35 * (1.0 - 0.85 * pane);`,
    after: () => 'col = mix(col, litCol * mix(0.9, 1.6, styleNight), pane * litw);',
    water: modelWater,
    emissive: 2.4,
    stations: 'furniture',
    // Car parks are asphalt, as the streets are.
    lots: 'road',
    smoothFacades: true,
    seeded: true,
    lamps: { poolScale: 1.3, poolGlow: 1.2, haloGlow: 1.4 },
    extras: {
      roofs: true,
      signs: false,
      plants: true,
      crowns: true,
      guessedRoofs: true,
      pitches: true,
      groundCover: true,
      groves: true,
      plumes: true,
    },
    frame: {
      outline: 0.06,
      haze: true,
      thinPaintFade: true,
      drawn: false,
      nightSky: 0x0d1420,
      glowFloor: (night) => 1.0 - 0.45 * night,
      night: plainNight,
      flip: (night) => night,
      duskSky: true,
      grade: 'warm',
      occlusion: true,
      bloom: true,
      effects: true,
      contactShadows: true,
      softShade: true,
      tiltShift: 0.45,
    },
  },
  // Buildings and windows are chosen in the shader (dioramaBuilding); the palette is the rest.
  diorama: {
    palette: {
      ground: 0x6e6c67,
      grass: 0x56614a,
      water: 0x46545c,
      road: 0x2c2e31,
      walk: 0x8f8b84,
      marking: 0xefede6,
      deck: 0xaeaaa1,
      buildings: [0xded5c3, 0xded5c3, 0xded5c3, 0xded5c3, 0xded5c3, 0xded5c3],
      window: 0x2b3139,
      tree: 0x4b4a3c,
      horizon: 0xcfc8bb,
      zenith: 0x9aa3a8,
      ink: 0x1a1c1f,
      inkNight: 0x07090c,
    },
    base: {
      // Yellow paint is red here; crop plants (crops.ts) keep their own colour.
      marking: (p, { coloured }) =>
        coloured
          ? `
#ifndef CF_CROP
          float yellow = smoothstep(0.08, 0.2, base.r - base.b);
          base = mix(${vec(p.marking)}, ${vec(0xb3392c)}, yellow);
#endif
`
          : `base = ${vec(p.marking)};`,
      // The season's own colours, muted.
      tree: () => 'base = diffuseColor.rgb * vec3(0.74, 0.78, 0.7);',
      building: dioramaBuilding,
      vehicle: () => 'base = mix(vec3(dot(base, vec3(0.3333))), base, 0.9);',
    },
    shade: (_p, { e }) => `float s = shade * smoothstep(-0.05, 0.4, ndl);
      float face = 0.88 + 0.12 * sw.y + 0.04 * sw.x;
      ${e === 'building' ? 'face *= 0.62 + 0.6 * clamp(nv.z, 0.0, 1.0); // walls darken as they turn away: curves read round' : ''}
      col = base * mix(vec3(0.6, 0.63, 0.7), vec3(1.1, 1.06, 0.98), 0.3 + 0.7 * s) * face;
      col = mix(col, winCol * (0.8 + 0.3 * s), pane * (1.0 - litw));`,
    // Dusk, not night: the finishes still read.
    night: () => 'col *= mix(vec3(1.0), vec3(0.85, 0.83, 0.86), styleNight);',
    // Its dusk is light: the projectors show as a warm wash at the foot; a church's windows glow
    // softly, every one.
    flood:
      () => `col += base * cfFloodLight(sw.y, vWindowInfo.x, vWindowInfo.z > 0.0) * 0.35 * (1.0 - pane);
      if (vChurch.x > ${CHURCH_FROM}) {
        litw = 0.3 * smoothstep(0.0, 0.5, styleNight);
        litCol = ${vec(0xe8a45c)};
      }`,
    after: () => 'col = mix(col, litCol * mix(0.9, 1.1, styleNight), pane * litw);',
    water: dioramaWater,
    emissive: 1.9,
    stations: 'furniture',
    lots: 'walk',
    smoothFacades: true,
    seeded: true,
    extras: { roofs: true, signs: true, plants: true, crowns: false },
    frame: {
      outline: 0.4,
      haze: true,
      drawn: false,
      // The dusk 'sky' is mostly the ground past the model's edge: keep it a muted ground.
      nightSky: 0x4a4844,
      glowFloor: () => 0.9,
      night: plainNight,
      flip: (night) => night,
    },
  },
};

/** TASK-524's wet and snowy surfaces in a drawn style (wet-snow.ts), compiled in while the
 * material's CF_WEATHER is set: the albedo wet, under water or snow before the style's light
 * (`before`), the style's sky in the puddles and the wet paving's sheen and the sun's glint after it
 * (`after`). The line style stays ink on paper: snow on white paper is nothing, and a reflection
 * would be a third, photographic layer, as with its water. Cartoon puddles have a hard edge; the
 * diorama's reflection is grey and soft, as its water's. */
function surfaceWeather(style: DrawnStyle, e: Element, other?: SurfaceKind) {
  const kind = surfaceKinds.find((k) => k === e) ?? other;
  if (style === 'line' || !kind) return undefined;
  const surroundings = kind === 'surroundings';
  const call = surroundings
    ? surfaceCall(
        kind,
        'cfwAlbedo',
        'wp',
        'sw',
        'cfwPaved',
        '(1.0 - max(sBlue, cfwOpenWater)) * cfwCoverHold',
      )
    : surfaceCall(kind, 'base', 'wp', 'sw');
  const before = `#ifdef CF_WEATHER
    ${
      surroundings
        ? `#ifdef CF_SURFACES
    float cfwPaved = abs(vSurfaceIndex - 4.0) < 0.5 || abs(vSurfaceIndex - 6.0) < 0.5 ? 1.0 : 0.0;
    // TASK-513's open water (context.ts's waterSurface): no snow lies on it.
    float cfwOpenWater = step(6.5, vSurfaceIndex) * step(vSurfaceIndex, 7.5);
    #else
    float cfwPaved = 0.0;
    float cfwOpenWater = 0.0;
    #endif
    ${coverWeatherCall('base', 'wp')}`
        : ''
    }
    base = ${call};
    ${style === 'cartoon' ? 'cfwPuddle = step(0.5, cfwPuddle);' : ''}
    vec3 cfwN = cfwNormal(wp, sw);
    #endif`;
  const after = `#ifdef CF_WEATHER
    {
      vec3 cfwV = normalize(cameraPosition - wp);
      float cfwK = cfwReflectance(cfwN, cfwV);
      if (cfwK > 0.0) {
        vec3 cfwR = reflect(-cfwV, cfwN);
        cfwR.y = abs(cfwR.y);
        cfwR = normalize(cfwR);
        vec3 cfwEnv = ${styleSky('cfwR')};
        ${style === 'diorama' ? 'cfwEnv = mix(vec3(dot(cfwEnv, vec3(0.299, 0.587, 0.114))), cfwEnv, 0.55) * 0.85;' : ''}
        col = mix(col, cfwEnv * mix(1.0, 0.85, cfwPuddle), cfwK);
      }
      vec3 cfwNv = normalize((viewMatrix * vec4(cfwN, 0.0)).xyz);
      col += styleSunColour * shade * (1.0 - styleNight) * cfwShine()
        * clamp(dot(cfwNv, styleSunView), 0.0, 1.0)
        * min(cfwSpecular(cfwNv, styleSunView, normalize(vViewPosition), cfwRoughness()), 40.0)
        * ${style === 'model' ? 'mix(0.5, 1.0, styleHdr)' : '0.5'};
    }
    #endif`;
  return { before, after };
}

/** Plan v2 step 6 (owner, 2026-12-19): All white, a switch over every style rather than a style
 * of its own. Each element's base colour goes to its tone here, before the style shades it, so
 * each style keeps its own light, outlines and frame; vehicles, people and aircraft keep theirs.
 * The tones are the white model's (`looks.white`), which Standard draws in while it is on. */
export const whiteTone: Partial<Record<Element, number>> = {
  other: 0xf4f4f2,
  ground: 0xf1f1ee,
  surroundings: 0xf1f1ee,
  place: 0xf1f1ee,
  road: 0xdedfdc,
  airside: 0xdedfdc,
  walk: 0xe8e8e5,
  marking: 0xffffff,
  deck: 0xe4e4e1,
  rail: 0xe4e4e1,
  building: 0xfbfbf9,
  tree: 0xe9ebe5,
  furniture: 0xeeeeec,
  water: 0xfafbfc,
};

/** The white model's light (owner, 2026-12-19): an architectural model's, the same in every style
 * while All white is on, so the colours on it (the data overlays) read alike. A sky light, cooler
 * and dimmer on the faces turned from it, and a warm sun by the face's angle to it: roofs in the sun
 * near full, walls in the sun a little under, walls in shade a cool grey near two thirds. It sets
 * `whiteCol` from `base`. */
const whiteLight = `float whiteSun = shade * max(ndl, 0.0);
    vec3 whiteSky = mix(vec3(0.50, 0.54, 0.61), vec3(0.66, 0.69, 0.74), 0.5 + 0.5 * sw.y);
    vec3 whiteCol = base * (whiteSky + vec3(0.50, 0.47, 0.42) * whiteSun);`;

/** The building use overlay (owner, 2026-12-19): a building, with its roofs, props and facades as
 * the style builds them, takes the colour of its use from the map under it, read a cell and a half
 * inside a wall (a wall shared by two buildings, or one on the map's cell edge, then takes its own
 * building's). An untagged building, and anything off the map, keeps its own. */
const useTint = `if (styleUseOn > 0.5) {
      vec2 at = (wp.xz - normalize(sw.xz + 1e-5) * (1.0 - abs(sw.y)) * styleUseCell * 1.5 - styleUseBox.xy) * styleUseBox.zw;
      if (all(greaterThanEqual(at, vec2(0.0))) && all(lessThan(at, vec2(1.0)))) {
        int use = int(texture2D(styleUseMap, at).r * 255.0 + 0.5);
        if (use > 0 && use < 8) base = styleUses[use];
      }
    }`;

/** The surroundings' base colour (`base`, the style's code for them) where the tiled raster
 * ground (tiled/layers/ground/raster-view.ts, `CFR_BANDS`) has a land cover band over the point:
 * the code run first for the band's area (its surface, axis and colour, set by the raster's own
 * code), then for the point's, and the two blended by the band's coverage, as the mesh ground's
 * band draws over the ground under it. Without `CFR_BANDS`, `base` as it is. */
function rasterBandBase(base: string) {
  return `#ifdef CFR_BANDS
    vec3 cfrUpperBase = vec3(0.0);
    float cfrUpperGreen = 0.0, cfrUpperBlue = 0.0;
    if (cfrBandA > 0.0) {
      float cfrKeepS = vSurfaceIndex, cfrKeepA = vCoverAxis;
      vec3 cfrKeepD = diffuseColor.rgb;
      vSurfaceIndex = cfrUpperS;
      vCoverAxis = cfrUpperA;
      diffuseColor.rgb = cfrUpperRgb;
      {
        ${base}
        cfrUpperBase = base;
        cfrUpperGreen = sGreen;
        cfrUpperBlue = sBlue;
      }
      vSurfaceIndex = cfrKeepS;
      vCoverAxis = cfrKeepA;
      diffuseColor.rgb = cfrKeepD;
      base = diffuseColor.rgb;
    }
    #endif
    ${base}
    #ifdef CFR_BANDS
    base = mix(base, cfrUpperBase, cfrBandA);
    sGreen = mix(sGreen, cfrUpperGreen, cfrBandA);
    sBlue = mix(sBlue, cfrUpperBlue, cfrBandA);
    #endif`;
}

/** Appended to a material's main: replaces its colour by the style's, and writes the element. */
export function fragmentTail(style: DrawnStyle, given: Part) {
  const look = looks[style];
  const p = look.palette;
  // Plan v2 step 7: an overlay takes the style's plain shading (its element's own code may read
  // what only the model's own meshes carry, such as the facades), and writes its element.
  const part: Part = given.overlay ? { ...given, e: 'other' } : given;
  const { e, lambert } = part;
  const base = (look.base[e] ?? sharedBase[e])?.(p, part) ?? '';
  // The diorama's buildings draw their own lit windows; the rest add the material's glow back.
  const glow = lambert && !(look.after && e === 'building');
  const water = e === 'water' ? look.water : undefined;
  const weather = lambert && !water ? surfaceWeather(style, e, part.weather) : undefined;
  return `
  {
    vec3 sw = vec3(0.0, 1.0, 0.0);
    float ndl = 1.0, shade = 1.0, sh = 0.0, win = 0.0, pane = 0.0, litw = 0.0;
    vec3 litCol = vec3(1.0), winCol = vec3(0.2);
    vec2 q = vec2(0.0);
    vec3 wp = vec3(0.0);
    ${
      lambert
        ? `vec3 sf = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
    ${water ? 'vec3 nv = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);' : `vec3 nv = ${look.flat ? 'sf' : 'normal'};`}
    sw = normalize((vec4(nv, 0.0) * viewMatrix).xyz);
    ndl = dot(nv, styleSunView);
    float smoothNdl = dot(${water ? 'nv' : 'normal'}, styleSunView);
    float raw = styleSun * dot(reflectedLight.directDiffuse, vec3(1.0)) / max(dot(diffuseColor.rgb, vec3(1.0)), 0.004);
    shade = smoothNdl > 0.02 ? ${
      look.frame.softShade
        ? 'smoothstep(0.03, 0.97, raw / smoothNdl)'
        : 'smoothstep(0.40, 0.60, raw / smoothNdl)'
    } : 0.0;
    shade = mix(shade, 1.0, styleLow);
    // At night light comes from above, not along the sun's (the moon's) line; the model city's
    // dusk keeps its low sun.
    ndl = mix(ndl, 0.25 + 0.75 * max(sw.y, 0.0), ${look.frame.effects ? 'styleDark' : 'styleNight'});
    wp = (styleCamera * vec4(-vViewPosition, 1.0)).xyz;
    q = abs(sw.y) > 0.6 ? wp.xz : vec2(dot(wp.xz, normalize(vec2(-sw.z, sw.x) + 1e-5)), wp.y);${
      part.cloudShade ? '\n    shade *= cfCloudShade(wp);' : ''
    }`
        : ''
    }
    vec3 base = diffuseColor.rgb;
    vec3 col;
    ${
      water
        ? `${water(p, part)}
    col = mix(col, ${vec(whiteTone.water!)} * (0.9 + 0.1 * shade), styleWhite);`
        : `${e === 'surroundings' && !part.overlay ? rasterBandBase(base) : base}
    ${
      // TASK-580: the tiled view's season on a material that defines it (tiled/season.ts).
      part.overlay
        ? ''
        : `#ifdef CF_SEASON
    base = cfSeasonGround(base, sw.y, wp.xz);
    #endif`
    }
    ${part.overlay ? 'base = diffuseColor.rgb;' : whiteTone[e] === undefined ? '' : `base = mix(base, ${vec(whiteTone[e])}, styleWhite);`}
    ${lambert && !part.overlay && (e === 'building' || part.tinted) ? useTint : ''}
    ${weather?.before ?? ''}
    ${part.surfaceCover?.before ?? ''}
    ${look.shade(p, part)}
    ${style === 'white' ? '' : `{ ${whiteLight} col = mix(col, whiteCol, styleWhite); }`}
    ${look.night(p, part)}
    ${
      e === 'building' && look.flood
        ? `#ifdef CHURCH_LIGHTS
    ${look.flood(p, part)}
    #endif`
        : ''
    }
    ${look.after?.(p, part) ?? ''}
    ${glow ? `col += min(totalEmissiveRadiance * ${look.emissive.toFixed(2)}, vec3(1.7));` : ''}
    ${weather?.after ?? ''}
    ${part.surfaceCover?.after ?? ''}`
    }
    if (any(isnan(col)) || any(isinf(col))) col = base;
    // Light is never negative (TASK-536). The saturation the vehicles and the model city's crowns
    // take (a mix past 1) pushes a vivid colour's weakest channel below zero, and the focal blur
    // and tilt-shift average square roots (effects.ts): a negative channel there was NaN, spread
    // over the gather, which drew vehicles near the camera black.
    gl_FragColor = vec4(max(col, 0.0), max(styleCoverage, ${(element[given.e] / 16).toFixed(4)}));
    ${
      given.e === 'surroundings'
        ? `#ifdef CF_SURFACES
    // A land cover band (cover-edges.ts) fades over the ground under it by its alpha, which the
    // blend (style-pass.ts \`coverBlend\`) keeps out of the element; none in a reflection.
    if (styleCoverage > 0.5) { if (vCoverEdge > 0.5) discard; }
    else gl_FragColor.a = cfCoverFade(vCoverEdge, wp.xz);
    #endif`
        : ''
    }
  }
}`;
}
