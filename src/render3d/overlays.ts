import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
  ShapeUtils,
  Vector2,
} from 'three';
import { cumulativeLengths, pointAtDistance } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import { busLineShapes } from '../render/bus-lines';
import { buildingUse, buildingUses, speedColour } from '../render/overlays';
import type { CityGeometry } from '../render/types';
import { heightAt, type cityHeights } from './heights';
import type { Element } from './style-looks';

/**
 * Plan v2, step 7: the overlays drawn into the 3D scene: road speeds on the road surfaces and the
 * bus lines along their streets, each one Lambert mesh with a colour per vertex, marked
 * `userData.overlay`: a drawn style (style-pass.ts) takes the vertex colour as the element's base
 * colour and shades it as its own roads or markings, on that style's white model. The buildings'
 * uses are a map from above (`buildingUseMap`) the style colours its own buildings by. Each is
 * built the first time it shows.
 */

type Heights = ReturnType<typeof cityHeights>;

/** The element each overlay draws as in a drawn style (outlines, occlusion and shading). */
const elementOf: Record<MeshKey, Element> = {
  speedOverlay: 'road',
  lineOverlay: 'marking',
};

/** An overlay's material: vertex colours with alpha (a road with no speed to show has alpha 0 and
 * is not drawn), just in front of the surface it colours. */
const material = () => {
  const m = new MeshLambertMaterial({
    vertexColors: true,
    alphaTest: 0.5,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  m.userData.overlay = true;
  return m;
};

const scratch = new Color();
/** A colour's linear components, as vertex colours take them. */
const rgb = (hex: number): [number, number, number] => {
  scratch.setHex(hex);
  return [scratch.r, scratch.g, scratch.b];
};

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
export class Builder {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly colour: number[] = [];
  get count() {
    return this.position.length / 3;
  }
  vertex(x: number, h: number, y: number, n: [number, number, number], c: readonly number[]) {
    this.position.push(x, h, y);
    this.normal.push(...n);
    this.colour.push(c[0]!, c[1]!, c[2]!, c[3]!);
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
    geometry.setAttribute('color', new Float32BufferAttribute(this.colour, 4));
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

/** A ribbon `halfM` either side of `path`, in one piece: each corner mitred (the miter capped at
 * `maxMiter` times the half width), long spans cut every `stepM` so the ribbon follows the surface
 * across a junction, and every point lifted to `heightAt`. */
export function ribbon(
  path: readonly Vec2[],
  halfM: number,
  heightAt: (p: Vec2) => number,
  colour: readonly number[],
  b: Builder,
  stepM = 4,
  maxMiter = 3,
) {
  // Points closer than 5 cm are one.
  const pts: Vec2[] = [];
  for (const p of path) {
    const q = pts.at(-1);
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 0.05) pts.push(p);
  }
  if (pts.length < 2) return;
  const dense: Vec2[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!,
      c = pts[i]!;
    const n = Math.ceil(Math.hypot(c.x - a.x, c.y - a.y) / stepM);
    for (let k = 1; k <= n; k++)
      dense.push({ x: a.x + ((c.x - a.x) * k) / n, y: a.y + ((c.y - a.y) * k) / n });
  }
  const normalOf = (a: Vec2, c: Vec2) => {
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    return { x: -(c.y - a.y) / len, y: (c.x - a.x) / len };
  };
  const sides = dense.map((p, i) => {
    const before = i > 0 ? normalOf(dense[i - 1]!, p) : undefined;
    const after = i + 1 < dense.length ? normalOf(p, dense[i + 1]!) : undefined;
    const n1 = before ?? after!,
      n2 = after ?? before!;
    let mx = n1.x + n2.x,
      my = n1.y + n2.y;
    const ml = Math.hypot(mx, my);
    // A full turn back: square across the end rather than a spike.
    if (ml < 1e-6) {
      mx = n1.x;
      my = n1.y;
    } else {
      mx /= ml;
      my /= ml;
    }
    const scale = halfM / Math.max(mx * n1.x + my * n1.y, 1 / maxMiter);
    const h = heightAt(p);
    return {
      left: [p.x + mx * scale, h, p.y + my * scale] as [number, number, number],
      right: [p.x - mx * scale, h, p.y - my * scale] as [number, number, number],
    };
  });
  for (let i = 0; i + 1 < sides.length; i++) {
    const quad = [sides[i]!.left, sides[i]!.right, sides[i + 1]!.left, sides[i + 1]!.right];
    for (const k of [0, 1, 2, 2, 1, 3]) b.vertex(...quad[k]!, [0, 1, 0], colour);
  }
}

/** The bus lines as ribbons along their streets, each direction in one piece, lines that share a
 * street side by side. */
export function lineMesh(city: CompiledCity, source: CityGeometry, surfaceAt: (p: Vec2) => number) {
  const b = new Builder();
  const halfM = 1.2,
    spacingM = 2.6;
  for (const shape of busLineShapes(city, source)) {
    const [r, g, bl] = rgb(Number.parseInt(shape.color.slice(1), 16) || 0x1f5fa8);
    // Each line its own way off the kerb lane's centre, towards the middle of the street.
    const path = shape.points.map(({ pos, kerb, order }) => ({
      x: pos.x - kerb.x * order * spacingM,
      y: pos.y - kerb.y * order * spacingM,
    }));
    ribbon(path, halfM, (p) => surfaceAt(p) + 0.3, [r, g, bl, 1], b);
  }
  return b.build();
}

/** The buildings' uses as a map seen from above, one byte a cell (owner, 2026-12-19): 0 for no
 * building, `k + 1` for a building of `buildingUses[k]`, `untagged` for one the map leaves
 * untagged. The drawn styles colour their own buildings by it (style-pass.ts `setUseMap`), so the
 * colour keeps every roof, tower, prop and facade the style builds. The tagged footprints then
 * grow by `growCells` into empty cells, for the balconies and eaves that stand out past them. */
export interface UseMap {
  cells: Uint8Array;
  width: number;
  height: number;
  /** World x and z of the first cell's corner, and the metres a cell spans. */
  minX: number;
  minZ: number;
  cellM: number;
  /** Tagged buildings drawn. */
  buildings: number;
}

export const useMapRules = { untagged: 255, maxCells: 4096, minCellM: 0.5, growCells: 2 };

export function buildingUseMap(source: CityGeometry): UseMap | undefined {
  const { untagged, maxCells, minCellM, growCells } = useMapRules;
  const buildings = (source.context?.features ?? []).flatMap((f) =>
    f.kind === 'area' && f.class === 'building' && f.rings[0]?.length ? [f] : [],
  );
  if (!buildings.length) return undefined;
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const f of buildings)
    for (const p of f.rings[0]!) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.y);
      maxZ = Math.max(maxZ, p.y);
    }
  // A margin for the grown cells.
  const margin = 4;
  minX -= margin;
  minZ -= margin;
  const cellM = Math.max(minCellM, (Math.max(maxX - minX, maxZ - minZ) + margin) / maxCells);
  const width = Math.ceil((maxX + margin - minX) / cellM);
  const height = Math.ceil((maxZ + margin - minZ) / cellM);
  const cells = new Uint8Array(width * height);
  let tagged = 0;
  for (const f of buildings) {
    const use = buildingUse(f.sub);
    const value = use === 'other' ? untagged : buildingUses.findIndex((u) => u.use === use) + 1;
    if (value !== untagged) tagged++;
    fill(f.rings, value, { cells, width, height, minX, minZ, cellM });
  }
  for (let n = 0; n < growCells; n++) grow(cells, width, height);
  return { cells, width, height, minX, minZ, cellM, buildings: tagged };
}

/** Sets the cells whose centres lie inside `rings` (even-odd, the holes left out) to `value`. */
function fill(
  rings: readonly (readonly Vec2[])[],
  value: number,
  map: Pick<UseMap, 'cells' | 'width' | 'height' | 'minX' | 'minZ' | 'cellM'>,
) {
  const { cells, width, height, minX, minZ, cellM } = map;
  let low = Infinity,
    high = -Infinity;
  for (const p of rings[0]!) {
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
  }
  const first = Math.max(0, Math.floor((low - minZ) / cellM));
  const last = Math.min(height - 1, Math.ceil((high - minZ) / cellM));
  const xs: number[] = [];
  for (let row = first; row <= last; row++) {
    const z = minZ + (row + 0.5) * cellM;
    xs.length = 0;
    for (const ring of rings)
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        if (a.y <= z !== b.y <= z) xs.push(a.x + ((z - a.y) / (b.y - a.y)) * (b.x - a.x));
      });
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil((xs[k]! - minX) / cellM - 0.5));
      const to = Math.min(width - 1, Math.floor((xs[k + 1]! - minX) / cellM - 0.5));
      for (let col = from; col <= to; col++) cells[row * width + col] = value;
    }
  }
}

/** Grows the tagged cells by one into empty ones. */
function grow(cells: Uint8Array, width: number, height: number) {
  const { untagged } = useMapRules;
  const before = cells.slice();
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const at = row * width + col;
      if (before[at]) continue;
      for (const [dc, dr] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const c = col + dc,
          r = row + dr;
        if (c < 0 || r < 0 || c >= width || r >= height) continue;
        const v = before[r * width + c]!;
        if (v && v !== untagged) {
          cells[at] = v;
          break;
        }
      }
    }
}

type MeshKey = 'lineOverlay' | 'speedOverlay';

export interface OverlayShown {
  lineOverlay: boolean;
  speedOverlay: boolean;
  useOverlay: boolean;
}

const overlayKeys = ['lineOverlay', 'speedOverlay', 'useOverlay'] as const;
const meshKeys = ['lineOverlay', 'speedOverlay'] as const;

export class Overlays3D {
  readonly group = new Group();
  private city: CompiledCity | undefined;
  private source: CityGeometry | undefined;
  private heights: Heights | undefined;
  private surfaceAt: ((p: Vec2) => number) | undefined;
  private shown: OverlayShown = { lineOverlay: false, speedOverlay: false, useOverlay: false };
  private meshes: Partial<Record<MeshKey, Mesh<BufferGeometry, MeshLambertMaterial>>> = {};
  /** The use map once built: null where the city has no buildings. */
  private uses: UseMap | null | undefined;
  private speedRanges: [number, number][] = [];
  private ratios: ArrayLike<number> | null = null;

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

  /** The overlay meshes and the element each draws as, for the drawn styles. */
  styleRoots(): [Mesh, Element][] {
    return meshKeys.flatMap((k) => (this.meshes[k] ? [[this.meshes[k], elementOf[k]]] : []));
  }

  /** The buildings' use map while the building use overlay shows. */
  useMap(): UseMap | undefined {
    return (this.shown.useOverlay && this.uses) || undefined;
  }

  /** Each road's mean speed over its limit (the simulation's `roadSpeedRatio`), NaN where none. */
  setSpeeds(ratios: ArrayLike<number> | null) {
    this.ratios = ratios;
    this.paintSpeeds();
  }

  /** Counts of what is drawn, for tests. */
  get counts() {
    const vertices = (k: MeshKey) =>
      this.meshes[k]?.visible ? this.meshes[k].geometry.getAttribute('position').count : 0;
    return {
      lines: vertices('lineOverlay'),
      speeds: vertices('speedOverlay'),
      uses: this.useMap()?.buildings ?? 0,
    };
  }

  private apply() {
    if (this.shown.useOverlay && this.uses === undefined && this.source)
      this.uses = buildingUseMap(this.source) ?? null;
    for (const key of meshKeys) {
      if (this.shown[key] && !this.meshes[key]) this.build(key);
      const mesh = this.meshes[key];
      if (mesh) mesh.visible = this.shown[key];
    }
  }

  private build(key: MeshKey) {
    const { city, source, heights } = this;
    if (!city || !source || !heights) return;
    this.surfaceAt ??= roadSurfaceHeights(city, heights);
    let geometry: BufferGeometry;
    if (key === 'speedOverlay') {
      const built = speedMesh(city, this.surfaceAt);
      geometry = built.geometry;
      this.speedRanges = built.ranges;
    } else geometry = lineMesh(city, source, this.surfaceAt);
    const mesh = new Mesh(geometry, material());
    mesh.name = key;
    mesh.receiveShadow = true;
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
    const tint = mesh.geometry.getAttribute('color') as Float32BufferAttribute;
    this.speedRanges.forEach(([start, count], road) => {
      const colour = this.ratios ? speedColour(this.ratios[road] ?? NaN) : null;
      const [r, g, b] = colour === null ? [0, 0, 0] : rgb(colour);
      const a = colour === null ? 0 : 1;
      for (let k = start; k < start + count; k++) tint.setXYZW(k, r, g, b, a);
    });
    tint.needsUpdate = true;
  }

  /** Without a city, as before the first. */
  clearCity() {
    this.clear();
    this.city = this.source = this.heights = this.surfaceAt = undefined;
  }

  private clear() {
    for (const mesh of Object.values(this.meshes)) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.removeFromParent();
    }
    this.meshes = {};
    this.uses = undefined;
    this.speedRanges = [];
  }

  destroy() {
    this.clear();
  }
}
