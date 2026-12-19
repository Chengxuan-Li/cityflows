import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  ShaderMaterial,
  ShapeUtils,
  Vector2,
  Vector3,
} from 'three';
import { cumulativeLengths, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { busLineShapes } from '../render/bus-lines';
import { buildingUse, speedColour, colourOfUse } from '../render/overlays';
import type { CityGeometry } from '../render/types';
import { heightAt, type cityHeights } from './heights';
import { buildingPrisms } from './labels';

/**
 * Plan v2, step 7: the overlays drawn into the 3D scene: road speeds on the road surfaces, the bus
 * lines along their streets, and the buildings coloured by use. Each is one mesh with a colour per
 * vertex in its own small shader, which the drawn styles leave as it is (style-pass.ts swaps only
 * the Lambert and basic materials), so the colours read the same on the white model and in every
 * other style. Each is built the first time it shows.
 */

type Heights = ReturnType<typeof cityHeights>;

const vertexShader = /* glsl */ `
attribute vec4 tint;
varying vec4 vTint;
varying vec3 vNormalW;
void main() {
  vTint = tint;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}`;
const fragmentShader = /* glsl */ `
uniform vec3 light;
uniform float form;
varying vec4 vTint;
varying vec3 vNormalW;
void main() {
  if (vTint.a < 0.01) discard;
  // Form from the sun's side, so walls and roofs part: roofs full, sunlit walls a little less,
  // walls in shade darkest (the reference's solid blocks); form 0 keeps the colour flat.
  vec3 n = normalize(vNormalW);
  float lit = n.y > 0.9 ? 1.0 : 0.7 + 0.26 * max(dot(n, light), 0.0);
  gl_FragColor = vec4(vTint.rgb * mix(0.9, lit, form), vTint.a);
}`;

/** A see-through overlay laid over the surface it colours, or (`solid`) opaque bodies drawn in
 * place of the model's own (the buildings by use). */
const material = (solid: boolean) =>
  new ShaderMaterial({
    uniforms: {
      light: { value: new Vector3(0.45, 0.8, 0.4).normalize() },
      form: { value: solid ? 1 : 0.3 },
    },
    vertexShader,
    fragmentShader,
    transparent: !solid,
    depthWrite: solid,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

/** sRGB components of a colour, as the overlay shader writes them. */
const rgb = (colour: number): [number, number, number] => [
  ((colour >> 16) & 255) / 255,
  ((colour >> 8) & 255) / 255,
  (colour & 255) / 255,
];

/** The height of the road surface near a point (its deck on a bridge), else of the ground. */
export function roadSurfaceHeights(city: CompiledCity, heights: Heights) {
  const cellM = 16,
    stepM = 4,
    reachM = 12;
  const cells = new Map<number, { x: number; y: number; h: number }[]>();
  const key = (i: number, j: number) => i * 1048576 + j;
  for (const road of city.roads) {
    const lengths = cumulativeLengths(road.reference);
    const total = lengths[lengths.length - 1]!;
    const profile = heights.roads[road.idx]!;
    for (let s = 0; s <= total; s += Math.min(stepM, Math.max(total, 0.01))) {
      const p = pointAtDistance(road.reference, lengths, s);
      const h = heightAt(profile, Math.min(profile.lengthM, Math.max(0, s - road.stations[0]!)));
      const k = key(Math.floor(p.x / cellM), Math.floor(p.y / cellM));
      const list = cells.get(k);
      if (list) list.push({ x: p.x, y: p.y, h });
      else cells.set(k, [{ x: p.x, y: p.y, h }]);
      if (total === 0) break;
    }
  }
  return (p: Vec2) => {
    const i = Math.floor(p.x / cellM),
      j = Math.floor(p.y / cellM);
    let best = reachM * reachM,
      h = NaN;
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        for (const q of cells.get(key(i + di, j + dj)) ?? []) {
          const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
          if (d < best) {
            best = d;
            h = q.h;
          }
        }
    return Number.isNaN(h) ? heights.terrain.groundAt(p.x, p.y) : h;
  };
}

/** Accumulates triangles with a colour per vertex. */
class Builder {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly tint: number[] = [];
  get count() {
    return this.position.length / 3;
  }
  vertex(x: number, h: number, y: number, n: [number, number, number], c: readonly number[]) {
    this.position.push(x, h, y);
    this.normal.push(...n);
    this.tint.push(c[0]!, c[1]!, c[2]!, c[3]!);
  }
  /** A polygon with holes, flat at heights `at` gives, facing up. */
  flat(
    outer: readonly Vec2[],
    holes: readonly (readonly Vec2[])[],
    at: (p: Vec2) => number,
    c: readonly number[],
  ) {
    const contour = outer.map((p) => new Vector2(p.x, p.y));
    const holeVectors = holes.map((ring) => ring.map((p) => new Vector2(p.x, p.y)));
    const all = [...outer, ...holes.flat()];
    for (const tri of ShapeUtils.triangulateShape(contour, holeVectors))
      for (const k of tri) {
        const p = all[k]!;
        this.vertex(p.x, at(p), p.y, [0, 1, 0], c);
      }
  }
  build() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('tint', new Float32BufferAttribute(this.tint, 4));
    return geometry;
  }
}

/** Each road's surface, its vertices' range in the mesh, coloured later by its speed. */
export function speedMesh(city: CompiledCity, surfaceAt: (p: Vec2) => number) {
  const b = new Builder();
  const ranges: [number, number][] = [];
  for (const road of city.roads) {
    const start = b.count;
    const ring = road.surface;
    if (ring.length >= 3) b.flat(ring, [], (p) => surfaceAt(p) + 0.12, [0, 0, 0, 0]);
    ranges.push([start, b.count - start]);
  }
  return { geometry: b.build(), ranges };
}

/** The bus lines as ribbons along their streets, lines that share a street side by side. */
export function lineMesh(city: CompiledCity, source: CityGeometry, surfaceAt: (p: Vec2) => number) {
  const b = new Builder();
  const halfM = 1.2,
    spacingM = 2.6;
  for (const shape of busLineShapes(city, source)) {
    const [r, g, bl] = rgb(Number.parseInt(shape.color.slice(1), 16) || 0x1f5fa8);
    const c = [r, g, bl, 1];
    // Each line its own way off the kerb lane's centre, towards the middle of the street.
    const at = shape.points.map(({ pos, kerb, order }) => ({
      x: pos.x - kerb.x * order * spacingM,
      y: pos.y - kerb.y * order * spacingM,
    }));
    for (let i = 0; i + 1 < at.length; i++) {
      const p = at[i]!,
        q = at[i + 1]!;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 0.05) continue;
      const nx = (-(q.y - p.y) / len) * halfM,
        ny = ((q.x - p.x) / len) * halfM;
      const hp = surfaceAt(p) + 0.3,
        hq = surfaceAt(q) + 0.3;
      const quad: [number, number, number][] = [
        [p.x + nx, hp, p.y + ny],
        [p.x - nx, hp, p.y - ny],
        [q.x + nx, hq, q.y + ny],
        [q.x - nx, hq, q.y - ny],
      ];
      for (const k of [0, 1, 2, 2, 1, 3]) b.vertex(...quad[k]!, [0, 1, 0], c);
    }
  }
  return b.build();
}

/** The buildings as drawn, each in its use's colour: walls and roof, the walls darker towards the
 * ground. Buildings of no known use are left out, so the white model shows them. */
export function buildingUseMesh(
  source: CityGeometry,
  heights: Heights,
  walk?: CompiledCity['walk'],
) {
  const b = new Builder();
  for (const f of source.context?.features ?? []) {
    if (f.kind !== 'area' || f.class !== 'building') continue;
    const use = buildingUse(f.sub);
    if (use === 'other') continue;
    const [r, g, bl] = rgb(colourOfUse(use));
    const c = [r, g, bl, 1];
    const foot = [r * 0.82, g * 0.82, bl * 0.82, 1];
    for (const prism of buildingPrisms([f], heights.terrain, walk)) {
      const [outer, ...holes] = prism.rings;
      if (!outer || outer.length < 3) continue;
      b.flat(outer, holes, () => prism.top, c);
      for (const ring of prism.rings)
        ring.forEach((p, i) => {
          const q = ring[(i + 1) % ring.length]!;
          const len = Math.hypot(q.x - p.x, q.y - p.y);
          if (len < 0.01) return;
          const n: [number, number, number] = [(q.y - p.y) / len, 0, -(q.x - p.x) / len];
          const quad: [number, number, number][] = [
            [p.x, prism.bottom, p.y],
            [q.x, prism.bottom, q.y],
            [p.x, prism.top, p.y],
            [q.x, prism.top, q.y],
          ];
          for (const k of [0, 1, 2, 2, 1, 3]) b.vertex(...quad[k]!, n, k < 2 ? foot : c);
        });
    }
  }
  return b.build();
}

export interface OverlayShown {
  lineOverlay: boolean;
  speedOverlay: boolean;
  useOverlay: boolean;
}

const overlayKeys = ['lineOverlay', 'speedOverlay', 'useOverlay'] as const;

export class Overlays3D {
  readonly group = new Group();
  private city: CompiledCity | undefined;
  private source: CityGeometry | undefined;
  private heights: Heights | undefined;
  private surfaceAt: ((p: Vec2) => number) | undefined;
  private shown: OverlayShown = { lineOverlay: false, speedOverlay: false, useOverlay: false };
  private meshes: Partial<Record<keyof OverlayShown, Mesh<BufferGeometry, ShaderMaterial>>> = {};
  private speedRanges: [number, number][] = [];
  private ratios: ArrayLike<number> | null = null;
  private readonly light = new Vector3(0.45, 0.8, 0.4).normalize();

  constructor() {
    this.group.name = 'overlays';
  }

  setCity(city: CompiledCity, source: CityGeometry, heights: Heights) {
    if (city === this.city && source === this.source && heights === this.heights) return;
    this.clear();
    this.city = city;
    this.source = source;
    this.heights = heights;
    this.surfaceAt = undefined;
    this.apply();
  }

  /** Which overlays show; true when that changed what is drawn. */
  setShown(shown: OverlayShown) {
    const next: OverlayShown = {
      lineOverlay: shown.lineOverlay,
      speedOverlay: shown.speedOverlay,
      useOverlay: shown.useOverlay,
    };
    if (overlayKeys.every((k) => next[k] === this.shown[k])) return false;
    this.shown = next;
    this.apply();
    return true;
  }

  /** The direction towards the sun (world, y up), for the overlays' form. */
  setLight(direction: Vector3) {
    this.light.copy(direction).normalize();
    for (const mesh of Object.values(this.meshes))
      mesh.material.uniforms.light!.value.copy(this.light);
  }

  /** Each road's mean speed over its limit (the simulation's `roadSpeedRatio`), NaN where none. */
  setSpeeds(ratios: ArrayLike<number> | null) {
    this.ratios = ratios;
    this.paintSpeeds();
  }

  /** Counts of what is drawn, for tests. */
  get counts() {
    const vertices = (k: keyof OverlayShown) =>
      this.meshes[k]?.visible ? this.meshes[k].geometry.getAttribute('position').count : 0;
    return {
      lines: vertices('lineOverlay'),
      speeds: vertices('speedOverlay'),
      uses: vertices('useOverlay'),
    };
  }

  private apply() {
    for (const key of overlayKeys) {
      if (this.shown[key] && !this.meshes[key]) this.build(key);
      const mesh = this.meshes[key];
      if (mesh) mesh.visible = this.shown[key];
    }
  }

  private build(key: keyof OverlayShown) {
    const { city, source, heights } = this;
    if (!city || !source || !heights) return;
    this.surfaceAt ??= roadSurfaceHeights(city, heights);
    let geometry: BufferGeometry;
    if (key === 'speedOverlay') {
      const built = speedMesh(city, this.surfaceAt);
      geometry = built.geometry;
      this.speedRanges = built.ranges;
    } else if (key === 'lineOverlay') geometry = lineMesh(city, source, this.surfaceAt);
    else geometry = buildingUseMesh(source, heights, city.walk);
    const mesh = new Mesh(geometry, material(key === 'useOverlay'));
    mesh.material.uniforms.light!.value.copy(this.light);
    mesh.name = key;
    mesh.frustumCulled = false;
    // Over the roads and buildings they colour; the bus lines over the road speeds.
    mesh.renderOrder = key === 'lineOverlay' ? 6 : 5;
    this.meshes[key] = mesh;
    this.group.add(mesh);
    if (key === 'speedOverlay') this.paintSpeeds();
  }

  private paintSpeeds() {
    const mesh = this.meshes.speedOverlay;
    if (!mesh) return;
    const tint = mesh.geometry.getAttribute('tint') as Float32BufferAttribute;
    this.speedRanges.forEach(([start, count], road) => {
      const colour = this.ratios ? speedColour(this.ratios[road] ?? NaN) : null;
      const [r, g, b] = colour === null ? [0, 0, 0] : rgb(colour);
      const a = colour === null ? 0 : 0.88;
      for (let k = start; k < start + count; k++) tint.setXYZW(k, r, g, b, a);
    });
    tint.needsUpdate = true;
  }

  private clear() {
    for (const mesh of Object.values(this.meshes)) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.removeFromParent();
    }
    this.meshes = {};
    this.speedRanges = [];
  }

  destroy() {
    this.clear();
  }
}
