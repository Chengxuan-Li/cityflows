import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshLambertMaterial,
  PlaneGeometry,
  ShaderMaterial,
  type Material,
  type Object3D,
} from 'three';
import { pixelScale } from '../../../render3d/airfield-lights';
import { style } from '../../../render/style';
import { LiveTiles } from '../levels';
import type { LayerTile, LayerViewModule } from '../types';
import { AIRFIELD, slotAt, taxiwaysOf, type AirfieldExtra, type AirfieldRunway } from './tile';
import { replayRunways } from '../aircraft/flight-words';

/**
 * TASK-589 (docs/decisions/2026-12-26-airfield-far.md): the `airfield` layer drawn at every level
 * of detail (`everyLevel`: the coarse levels' too), so an airport's runways and lights read from
 * as far as the camera goes. A tile's objects (tile.ts):
 * - its runways as ribbons on the ground, their paint drawn in the shader (`RUNWAY_PAINT`, the
 *   layout of render/airside-markings.ts `runwayEndPaint`: threshold bars, designators, aiming
 *   point and touchdown zone marks, side stripes, centreline dashes), each mark box-filtered by
 *   the pixel's footprint along and across the runway, so with distance it greys into the surface
 *   (and the surface into the ground) rather than break up or vanish;
 * - its taxiways as ribbons, unpainted;
 * - its lights as camera-facing glows (as airfield-lights.ts `pointHalos`), never under
 *   `MIN_PX` across their radius, after dark at the light's level (`SceneLight.airfieldLights`,
 *   which follows the day clock), in the colours of the runway configuration in use at the day's
 *   time (FRA: westerly 05:00 to 23:00, the runway lights off in the curfew).
 * The ribbons stand in for the airport layer's paving and paint beyond `FADE_M` (its 15 cm lines
 * are gone at a few hundred metres), fading in over `FADE_M` by a screen door, and every
 * piece is lifted toward the camera by `LIFT` of its distance: the coarse levels' ground (cells
 * of 150 to 600 m) and the far tier's paving would otherwise bury them in places.
 */

/** The ribbons fade in over this band of distance from the camera, metres. */
export const FADE_M = [600, 1000] as const;
/** Each piece is lifted toward the camera by this share of its distance (0.8 m at 1 km). */
export const LIFT = 0.0008;
/** The lights' least radius on the screen, px (as the airport layer's halos). */
export const MIN_PX = 1.8;

const PAINT = new Color(0xf8f7ef);
/** The designators' glyphs: render/airside-lettering.ts's strokes for these characters. */
const GLYPHS = '0123456789LCR';
const STROKES: Record<string, string> = {
  '0': '10-30-41-45-36-16-05-01-10',
  '1': '12-20-26 06-46',
  '2': '01-10-30-41-42-05-06-46',
  '3': '00-30-41-42-23-43-45-36-06',
  '4': '30-04-44 30-36',
  '5': '40-00-03-33-44-45-36-06',
  '6': '40-20-02-05-16-36-45-44-33-03',
  '7': '00-40-16',
  '8': '10-30-41-42-33-13-02-01-10 13-04-05-16-36-45-44-33',
  '9': '43-13-02-01-10-30-41-44-26-06',
  L: '00-06-46',
  C: '41-30-10-01-05-16-36-45',
  R: '06-00-30-41-42-33-03 23-46',
};
/** The atlas: a glyph a cell of 6 by 7 lettering cells (its advance, and its 6 rows with half a
 * cell either side), `CELL_PX` a lettering cell. */
const CELL_PX = 16;

/** The designators' atlas (white strokes, a lettering cell wide, on transparent), mipmapped. */
export function glyphAtlas(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = GLYPHS.length * 6 * CELL_PX;
  canvas.height = 7 * CELL_PX;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.strokeStyle = '#fff';
  g.lineWidth = CELL_PX;
  g.lineCap = 'square';
  g.lineJoin = 'miter';
  [...GLYPHS].forEach((char, i) => {
    for (const stroke of STROKES[char]!.split(' ')) {
      g.beginPath();
      stroke.split('-').forEach(([col, row], k) => {
        const x = (i * 6 + 1 + Number(col)) * CELL_PX,
          y = (Number(row) + 0.5) * CELL_PX;
        if (k) g.lineTo(x, y);
        else g.moveTo(x, y);
      });
      g.stroke();
    }
  });
  const texture = new CanvasTexture(canvas);
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 8;
  return texture;
}

/** A designator's glyphs (`GLYPHS` indices, -1 none): its number's two digits and its letter. */
export function designatorGlyphs(designator: string): [number, number, number] {
  const [, number, suffix] = designator.toUpperCase().match(/^(\d{1,2})([LCR])?$/) ?? [];
  if (!number) return [-1, -1, -1];
  const digits = number.padStart(2, '0');
  return [
    GLYPHS.indexOf(digits[0]!),
    GLYPHS.indexOf(digits[1]!),
    suffix ? GLYPHS.indexOf(suffix) : -1,
  ];
}

/** Lifted toward the camera and faded in with distance (GLSL, after `project_vertex`). */
const LIFT_GLSL = (extra: number) => `
  vAfDist = length(mvPosition.xyz);
  mvPosition.xyz += normalize(-mvPosition.xyz) * (vAfDist * ${(LIFT * extra).toFixed(6)} + ${(0.05 * (extra - 1)).toFixed(3)});
  gl_Position = projectionMatrix * mvPosition;`;

/**
 * The runway's paint at a fragment, 0 to 1: `rwSt` its station from `ends[0]` and its offset right
 * of the way to `ends[1]`, metres; `rwA` its width, its thresholds' stations and its length;
 * `rwG0`, `rwG1` the ends' designators' glyphs. Each mark a box (the pixel's footprint along and
 * across, `fwidth`) over its rectangle or stripes.
 */
const RUNWAY_PAINT = `
uniform sampler2D glyphs;
varying vec2 vRwSt;
varying vec4 vRwA;
varying vec3 vRwG0;
varying vec3 vRwG1;
float afBox(float x, float w, float a, float b) {
  return clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0);
}
// The integral from 0 of a square wave of period p, on where mod(x, p) is in [a, b).
float afWave(float x, float p, float a, float b) {
  return floor(x / p) * (b - a) + clamp(mod(x, p) - a, 0.0, b - a);
}
// Stripes of period p (on in [a, b) of each) within [lo, hi], seen through a box w wide at x.
float afStripes(float x, float w, float p, float a, float b, float lo, float hi) {
  float x0 = clamp(x - 0.5 * w, lo, hi), x1 = clamp(x + 0.5 * w, lo, hi);
  return (afWave(x1 - lo, p, a, b) - afWave(x0 - lo, p, a, b)) / w;
}
float afRect(vec2 fr, vec2 w, float f0, float f1, float r0, float r1) {
  return afBox(fr.x, w.x, f0, f1) * afBox(fr.y, w.y, r0, r1);
}
// One glyph of a designator: char k of n centred across at 0, its rows from fc + 3 cells (row 0)
// to fc - 3 cells (row 6), a lettering cell being h / 6.
float afGlyph(vec2 fr, vec2 dfx, vec2 dfy, float g, float k, float n, float fc, float h) {
  if (g < 0.0) return 0.0;
  float cell = h / 6.0;
  float first = -((n - 1.0) * 6.0 + 4.0) * cell / 2.0;
  float col = (fr.y - first) / cell - k * 6.0;
  float row = 3.0 - (fr.x - fc) / cell;
  if (col < -1.0 || col >= 5.0 || row < -0.5 || row >= 6.5) return 0.0;
  vec2 scale = vec2(1.0 / (${GLYPHS.length.toFixed(1)} * 6.0 * cell), 1.0 / (7.0 * cell));
  vec2 uv = vec2((g * 6.0 + 1.0 + col) / (${GLYPHS.length.toFixed(1)} * 6.0), 1.0 - (row + 0.5) / 7.0);
  vec2 gx = vec2(dfx.y, dfx.x) * scale, gy = vec2(dfy.y, dfy.x) * scale;
  return textureGrad(glyphs, uv, gx, gy).a;
}
float afEnd(vec2 fr, vec2 w, vec2 dfx, vec2 dfy, float width, float between, float lda, vec3 g) {
  float sc = min(1.0, between / 700.0);
  float paint = 0.0;
  // Threshold bars.
  float bars = width >= 60.0 ? 16.0 : width >= 45.0 ? 12.0 : width >= 30.0 ? 8.0 : width >= 23.0 ? 6.0 : 4.0;
  float halfW = min(27.0, width / 2.0 - min(3.0, width / 6.0));
  float bar = halfW / bars;
  paint = max(paint, afBox(fr.x, w.x, 6.0 * sc, 36.0 * sc) *
    afStripes(abs(fr.y), w.y, 2.0 * bar, bar, 2.0 * bar, 0.0, halfW));
  // Designator.
  float h = min(9.0 * sc, width / 3.0);
  if (fr.x > 30.0 * sc && fr.x < 55.0 * sc + 2.0 * h) {
    float fc = 43.0 * sc + h / 2.0;
    paint = max(paint, afGlyph(fr, dfx, dfy, g.x, 0.0, 2.0, fc, h));
    paint = max(paint, afGlyph(fr, dfx, dfy, g.y, 1.0, 2.0, fc, h));
    paint = max(paint, afGlyph(fr, dfx, dfy, g.z, 0.0, 1.0, 55.0 * sc + h / 2.0, h));
  }
  // Aiming point and touchdown zone marks.
  vec4 a = lda < 800.0 ? vec4(150.0, 30.0, 6.0, 4.0) : lda < 1200.0 ? vec4(250.0, 30.0, 9.0, 6.0) :
    lda < 2400.0 ? vec4(300.0, 45.0, 18.0, 6.0) : vec4(400.0, 45.0, 18.0, 8.0);
  float lateral = min(1.0, (width / 2.0 - min(1.5, width / 8.0)) / (a.z / 2.0 + a.w));
  float inner = a.z / 2.0 * lateral;
  vec2 fa = vec2(fr.x, abs(fr.y));
  paint = max(paint, afRect(fa, w, a.x * sc, (a.x + a.y) * sc, inner, inner + a.w * lateral));
  float pairs = between < 900.0 ? 1.0 : between < 1200.0 ? 2.0 : between < 1500.0 ? 3.0 : between < 2400.0 ? 4.0 : 6.0;
  bool anyPair = false;
  for (int i = 1; i <= 6; i++) {
    float at = 150.0 * float(i);
    if (float(i) > pairs) break;
    if (abs(at - a.x) <= 50.0) continue;
    anyPair = true;
    if ((at + 22.5) * sc < between / 2.0)
      paint = max(paint, afRect(fa, w, at * sc, (at + 22.5) * sc, inner, inner + 3.0 * lateral));
  }
  if (!anyPair) {
    float at = a.x + 150.0;
    if ((at + 22.5) * sc < between / 2.0)
      paint = max(paint, afRect(fa, w, at * sc, (at + 22.5) * sc, inner, inner + 3.0 * lateral));
  }
  return paint;
}
float runwayPaint() {
  vec2 st = vRwSt;
  vec2 dfx = dFdx(st), dfy = dFdy(st);
  vec2 w = max(abs(dfx) + abs(dfy), vec2(1e-3));
  float width = vRwA.x, t0 = vRwA.y, t1 = vRwA.z, len = vRwA.w;
  float between = t1 - t0;
  float paint = 0.0;
  // Side stripes, the runway's length.
  float edge = width >= 30.0 ? 0.9 : 0.45;
  float off = min(30.0, width / 2.0) - edge / 2.0;
  paint = max(paint, afBox(abs(st.y), w.y, off - edge / 2.0, off + edge / 2.0));
  if (between > 0.0) {
    // Centreline dashes.
    float sc = min(1.0, between / 700.0);
    float margin = 66.0 * sc, span = between - 2.0 * margin;
    float n = max(1.0, floor((span + 25.0) / 55.0 + 0.5));
    float period = span / (n - 0.4);
    paint = max(paint, afBox(st.y, w.y, -0.225, 0.225) *
      afStripes(st.x - t0 - margin, w.x, period, 0.0, 0.6 * period, 0.0, span));
    // Each end, as its landing aircraft sees it: forward from its threshold, right of its way.
    paint = max(paint, afEnd(vec2(st.x - t0, st.y), w, dfx, dfy, width, between, len - t0, vRwG0));
    paint = max(paint, afEnd(vec2(t1 - st.x, -st.y), w, -dfx, -dfy, width, between, t1, vRwG1));
  }
  // Brighter with distance, up to four times its share of the pixel, so the marks still read as
  // light threshold blocks and light edges when each is a fraction of a pixel.
  return min(1.0, paint * clamp(max(w.x, w.y) / 3.0, 1.0, 4.0));
}
`;

/** Lambert as the airport layer's paving, lifted and faded in; with `paint`, the runways' paint. */
function ribbonMaterial(paint: CanvasTexture | null, extraLift: number) {
  // White, the ribbons' colours in their vertices: as the airport layer's paving, which the drawn
  // styles read by its vertex colours (style-looks.ts `airside`).
  const m = new MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.paintColor = { value: PAINT };
    shader.uniforms.glyphs = { value: paint };
    const runway = !!paint;
    shader.vertexShader =
      `varying float vAfDist;\n${
        runway
          ? 'attribute vec2 rwSt; attribute vec4 rwA; attribute vec3 rwG0; attribute vec3 rwG1;\n' +
            'varying vec2 vRwSt; varying vec4 vRwA; varying vec3 vRwG0; varying vec3 vRwG1;\n'
          : ''
      }` +
      shader.vertexShader
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\n${runway ? 'vRwSt = rwSt; vRwA = rwA; vRwG0 = rwG0; vRwG1 = rwG1;' : ''}`,
        )
        .replace('#include <project_vertex>', `#include <project_vertex>\n${LIFT_GLSL(extraLift)}`);
    shader.fragmentShader =
      `varying float vAfDist;\nuniform vec3 paintColor;\n${runway ? RUNWAY_PAINT : ''}` +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        ${runway ? 'diffuseColor.rgb = mix(diffuseColor.rgb, paintColor, runwayPaint());' : ''}
        // Faded in by a screen-door pattern: the drawn styles' alpha carries the element.
        if (smoothstep(${FADE_M[0].toFixed(1)}, ${FADE_M[1].toFixed(1)}, vAfDist) <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;`,
      );
  };
  m.customProgramCacheKey = () => `airfield-ribbon-${paint ? 'runway' : 'taxiway'}`;
  return m;
}

/** The runways' ribbons: each centreline's points widened either side, with the paint's inputs. */
export function runwayGeometry(runways: readonly AirfieldRunway[]): BufferGeometry | null {
  const position: number[] = [],
    st: number[] = [],
    a: number[] = [],
    g0: number[] = [],
    g1: number[] = [],
    index: number[] = [];
  for (const rw of runways) {
    const p = rw.points;
    const n = p.length / 3;
    if (n < 2) continue;
    const at = (i: number) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!] as const;
    let s = 0;
    const stations = [0];
    for (let i = 1; i < n; i++) {
      const [x0, , z0] = at(i - 1),
        [x1, , z1] = at(i);
      stations.push((s += Math.hypot(x1 - x0, z1 - z0)));
    }
    const glyphs0 = designatorGlyphs(rw.ends[0].designator),
      glyphs1 = designatorGlyphs(rw.ends[1].designator);
    const half = rw.widthM / 2;
    const base = position.length / 3;
    for (let i = 0; i < n; i++) {
      const [xa, , za] = at(Math.max(0, i - 1)),
        [xb, , zb] = at(Math.min(n - 1, i + 1));
      const d = Math.hypot(xb - xa, zb - za) || 1;
      // Right of the way from `ends[0]` (x east, z south: clockwise).
      const rx = -(zb - za) / d,
        rz = (xb - xa) / d;
      const [x, y, z] = at(i);
      for (const side of [-1, 1]) {
        position.push(x + rx * half * side, y, z + rz * half * side);
        st.push(stations[i]!, half * side);
        a.push(rw.widthM, rw.ends[0].thresholdM, rw.ends[1].thresholdM, s);
        g0.push(...glyphs0);
        g1.push(...glyphs1);
      }
      if (i) {
        const k = base + (i - 1) * 2;
        index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
  }
  if (!index.length) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', upNormals(position.length / 3));
  geometry.setAttribute('color', colours(position.length / 3, style.airside.runway));
  geometry.setAttribute('rwSt', new BufferAttribute(new Float32Array(st), 2));
  geometry.setAttribute('rwA', new BufferAttribute(new Float32Array(a), 4));
  geometry.setAttribute('rwG0', new BufferAttribute(new Float32Array(g0), 3));
  geometry.setAttribute('rwG1', new BufferAttribute(new Float32Array(g1), 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** The taxiways' ribbons: a quad a segment, each reaching half the width past its ends so the
 * joins are covered. */
export function taxiwayGeometry(
  taxiways: readonly { widthM: number; points: ArrayLike<number> }[],
): BufferGeometry | null {
  const position: number[] = [],
    index: number[] = [];
  for (const { widthM, points: p } of taxiways) {
    const half = widthM / 2;
    for (let i = 3; i + 2 < p.length; i += 3) {
      const x0 = p[i - 3]!,
        y0 = p[i - 2]!,
        z0 = p[i - 1]!,
        x1 = p[i]!,
        y1 = p[i + 1]!,
        z1 = p[i + 2]!;
      const d = Math.hypot(x1 - x0, z1 - z0);
      if (d < 1e-3) continue;
      const ux = (x1 - x0) / d,
        uz = (z1 - z0) / d;
      const rx = -uz * half,
        rz = ux * half;
      const ex = ux * half,
        ez = uz * half;
      const k = position.length / 3;
      position.push(
        x0 - ex - rx,
        y0,
        z0 - ez - rz,
        x0 - ex + rx,
        y0,
        z0 - ez + rz,
        x1 + ex - rx,
        y1,
        z1 + ez - rz,
        x1 + ex + rx,
        y1,
        z1 + ez + rz,
      );
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  if (!index.length) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', upNormals(position.length / 3));
  geometry.setAttribute('color', colours(position.length / 3, style.airside.taxiway));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** One colour for every vertex (linear, as geometry.ts `buildAirside` gives the paving's). */
function colours(count: number, hex: number) {
  const { r, g, b } = new Color(hex);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < out.length; i += 3) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
  return new BufferAttribute(out, 3);
}

function upNormals(count: number) {
  const normals = new Float32Array(count * 3);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  return new BufferAttribute(normals, 3);
}

/** The lights' glows (airfield-lights.ts `pointHalos`, lifted by `LIFT` of their distance). */
export function lightGlows(cs: ArrayLike<number>) {
  const count = cs.length / 4;
  const material = new ShaderMaterial({
    uniforms: {
      intensity: { value: 0 },
      pixelScale: { value: 0.001 },
      minPx: { value: MIN_PX },
    },
    vertexShader: `
      uniform float pixelScale;
      uniform float minPx;
      attribute vec4 centreSize;
      attribute vec3 tint;
      varying vec2 vUv;
      varying vec3 vTint;
      void main() {
        vUv = uv;
        vTint = tint;
        if (dot(tint, tint) == 0.0) {
          gl_Position = vec4(2.0, 0.0, 0.0, 1.0);
          return;
        }
        vec4 centre = modelViewMatrix * vec4(centreSize.xyz, 1.0);
        float d = length(centre.xyz);
        centre.xyz += normalize(-centre.xyz) * (0.3 + d * ${(LIFT * 1.1).toFixed(6)});
        float size = max(centreSize.w, 2.0 * minPx * pixelScale * -centre.z);
        centre.xy += position.xy * size;
        gl_Position = projectionMatrix * centre;
      }`,
    fragmentShader: `
      uniform float intensity;
      varying vec2 vUv;
      varying vec3 vTint;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float glow = pow(max(0.0, 1.0 - d), 2.5) + 0.8 * pow(max(0.0, 1.0 - d * 2.5), 2.0);
        gl_FragColor = vec4(vTint * glow * intensity, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.userData.lit = true;
  const plane = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(plane.index);
  geometry.setAttribute('position', plane.getAttribute('position'));
  geometry.setAttribute('uv', plane.getAttribute('uv'));
  geometry.setAttribute('centreSize', new InstancedBufferAttribute(Float32Array.from(cs), 4));
  const tints = new InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(
    DynamicDrawUsage,
  );
  geometry.setAttribute('tint', tints);
  geometry.instanceCount = count;
  plane.dispose();
  const mesh = new Mesh(geometry, material);
  mesh.name = 'airfield-lights';
  mesh.renderOrder = 6;
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  return { mesh, material, tints };
}

/** Linear light of the tile's sRGB bytes for slot `slot` of `slots`, into `out`. */
export function tintsOf(t: ArrayLike<number>, slots: number, slot: number, out: Float32Array) {
  const c = new Color();
  const n = out.length / 3;
  for (let i = 0; i < n; i++) {
    const o = (i * slots + slot) * 3;
    c.setRGB(t[o]! / 255, t[o + 1]! / 255, t[o + 2]! / 255, 'srgb');
    // The halos' shader takes the tints as given (airfield-lights.ts: `Color.setHex`, linear).
    out[i * 3] = c.r;
    out[i * 3 + 1] = c.g;
    out[i * 3 + 2] = c.b;
  }
  return out;
}

interface AirfieldTileState {
  root: Group;
  lights: ReturnType<typeof lightGlows> | null;
  t: ArrayLike<number> | null;
  slots: number;
  timeline: [number, number][];
  /** The slot shown (-1 before the first frame). */
  slot: number;
}

export const airfieldView: LayerViewModule = {
  name: AIRFIELD,
  grid: 'ground',
  everyLevel: true,
  create(ctx) {
    const glyphs = glyphAtlas();
    const runwayMaterial = ribbonMaterial(glyphs, 1.05);
    const taxiwayMaterial = ribbonMaterial(null, 1);
    const live = new LiveTiles<AirfieldTileState>((tile) => {
      tile.lights?.material.dispose();
      tile.lights?.mesh.geometry.dispose();
    });
    const place = (o: Object3D, tile: LayerTile) => {
      o.position.set(tile.origin.x, 0, tile.origin.z);
      o.matrixAutoUpdate = false;
      o.updateMatrix();
      return o;
    };
    return {
      objects(tile) {
        const extra = (tile.extra ?? {}) as Partial<AirfieldExtra>;
        const root = new Group();
        root.name = 'airfield';
        root.userData.styleRole = 'airside';
        const ribbon = (geometry: BufferGeometry | null, material: Material, name: string) => {
          if (!geometry) return;
          const mesh = new Mesh(geometry, material);
          mesh.name = name;
          mesh.receiveShadow = true;
          mesh.raycast = () => {};
          root.add(place(mesh, tile));
        };
        const taxi = tile.instances.taxiways;
        const points = tile.instances.taxiPoints?.p;
        if (taxi?.first && taxi.w && points)
          ribbon(
            taxiwayGeometry(taxiwaysOf({ first: taxi.first.array, w: taxi.w.array }, points.array)),
            taxiwayMaterial,
            'airfield-taxiways',
          );
        ribbon(runwayGeometry(extra.runways ?? []), runwayMaterial, 'airfield-runways');
        // TASK-711: each runway's centreline in world metres, for the aircraft labels' runway.
        for (const rw of extra.runways ?? []) {
          const n = rw.points.length;
          if (n < 6) continue;
          const runway = {
            ax: tile.origin.x + rw.points[0]!,
            ay: tile.origin.z + rw.points[2]!,
            bx: tile.origin.x + rw.points[n - 3]!,
            by: tile.origin.z + rw.points[n - 1]!,
            widthM: rw.widthM,
            ends: [rw.ends[0].designator, rw.ends[1].designator] as [string, string],
          };
          replayRunways.set(`${rw.ref}|${Math.round(runway.ax)}|${Math.round(runway.ay)}`, runway);
        }
        const set = tile.instances.lights;
        let lights: ReturnType<typeof lightGlows> | null = null;
        const slots = Math.max(1, extra.slots?.length ?? 1);
        if (set?.cs && set.t) {
          lights = lightGlows(set.cs.array);
          const group = new Group();
          group.name = 'airfield-lights';
          group.userData.styleRole = 'other';
          group.visible = false;
          group.add(place(lights.mesh, tile));
          root.add(group);
        }
        live.add({
          root,
          lights,
          t: set?.t?.array ?? null,
          slots,
          timeline: extra.timeline ?? [[0, 0]],
          slot: -1,
        });
        return [root];
      },
      frame(frame) {
        const scale = pixelScale(ctx.camera, ctx.renderer.domElement.clientHeight);
        const on = ctx.look.light?.airfieldLights ?? 0;
        const day = frame.dayTimeS ?? 12 * 3600;
        for (const tile of live.shown()) {
          const lights = tile.lights;
          if (!lights || !tile.t) continue;
          lights.mesh.parent!.visible = on > 0;
          lights.material.uniforms.intensity!.value = 1.1 * on;
          lights.material.uniforms.pixelScale!.value = scale;
          const slot = slotAt(tile.timeline, day);
          if (slot !== tile.slot) {
            tile.slot = slot;
            tintsOf(tile.t, tile.slots, slot, lights.tints.array as Float32Array);
            lights.tints.needsUpdate = true;
          }
        }
      },
      dispose() {
        for (const tile of live.all()) {
          tile.lights?.material.dispose();
          tile.lights?.mesh.geometry.dispose();
        }
        runwayMaterial.dispose();
        taxiwayMaterial.dispose();
        glyphs?.dispose();
      },
    };
  },
};

/** TASK-589: the airfield layer's views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [airfieldView];
