import {
  BufferAttribute,
  BufferGeometry,
  Color,
  MeshDepthMaterial,
  MeshLambertMaterial,
  ShapeUtils,
  Vector2,
  Vector4,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { Focus } from '../render/focus';
import { buildingHeightM } from '../render/building-height';
import { buildingSeed } from '../render/lighting';
import { style, type MapPalette } from '../render/style';
import type { ContextFeature } from '../schema';
import {
  buildingColour,
  buildingMaterial,
  commercialLand,
  farHeadGlsl,
  farStandsGlsl,
  hasWindows,
  packedFacadeKind,
} from './context';
import { guessRoof } from './guessed-roofs';
import { buildingPieces, openRing, rectangle } from './roofs';
import type { Terrain } from './terrain';
import { groundTier, setGroundTier } from './ground-depth';
import { finish, type Steps } from './steps';
import { focusTilesGlsl, focusTilesUniforms } from './focus-tiles';

/**
 * TASK-523: the far layer of a place built round the camera (render/focus.ts). Beyond the focus,
 * the whole place's buildings stand as prisms and its main roads lie as flat ribbons, so the
 * territory shows from every camera position; the focus draws the full detail. Both are built
 * once per city and kept when the focus moves: only its box changes (`setFarFocus`).
 *
 * A far building is drawn by the near buildings' shader (context.ts `buildingMaterial`) and takes
 * their colours: its walls' colour by the same rules, the style's flat and pitched roof colours by
 * the face's slope, and in the drawn styles its finish by the same seed and facade kind. A building
 * whose outline is close to a box and whose roof is pitched has a ridge over the box (a gable or a
 * hip); the small untagged houses the model city gives guessed roofs (guessed-roofs.ts) have one
 * that rises only in that style. After dark its walls glow by the share of lit windows, evenly:
 * a window grid that far is below a pixel, and its program has no flat varyings (context.ts).
 *
 * Within the focus the far buildings sink into the ground over the band where the detailed ones
 * rise (`fadeToFocus` in context.ts), so the two cross-fade rather than meet at a wall; each
 * building fades as a whole, by its middle. A far road is cut away inside the focus's box, whose
 * roads are drawn in full, and lies under them beyond it (ground-depth.ts).
 */

/** Smallest footprint drawn far away, m²: garden sheds and garages add nothing at that range. */
const MIN_FOOTPRINT_M2 = 25;
/** Main roads only; the focus draws the rest. */
const FAR_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'ramp']);
/** Pitched shapes drawn with a ridge over the outline's box: with standing gable ends, or hipped. */
const GABLED = new Set(['gabled', 'gambrel', 'round', 'saltbox']);
const HIPPED = new Set(['hipped', 'half-hipped', 'pyramidal', 'mansard']);
/** How much of its box an outline fills to take a box roof (roofs.ts `buildRoof`'s test). */
const BOX_FILL = 0.85;

type Area = Extract<ContextFeature, { kind: 'area' }>;

export interface FarLayer {
  buildings: BufferGeometry;
  roads: BufferGeometry;
  /** The focus's box and the fade's width, shared by both materials' shaders; whether the
   * guessed ridges rise; the style's roof colours. */
  uniforms: {
    farFocus: { value: Vector4 };
    farFadeM: { value: number };
    farGuess: { value: number };
    farFlatRoof: { value: Color };
    farPitchedRoof: { value: Color };
  } & typeof focusTilesUniforms;
  /** Buildings, of which with a ridge (guessed ones apart). */
  counts: { buildings: number; ridges: number; guessed: number };
}

const area = (ring: readonly Vec2[]) => {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!,
      q = ring[(i + 1) % ring.length]!;
    sum += p.x * q.y - q.x * p.y;
  }
  return sum / 2;
};

/** A far building's ground height, and whether its walls have windows, in one float (`farCentre.w`;
 * context.ts `farStandsGlsl` reads both). */
export const farWindows = (baseM: number, windows: boolean) => baseM + (windows ? 1e5 : 0);

/** Typed arrays a mesh at a time; grown by doubling. `farCentre` is the building's middle (x, z),
 * the rise of a ridge vertex (negative: a guessed ridge), and its ground's height, plus 100 km
 * where its walls have windows (`farWindows`: one float, no attribute more). */
class Batch {
  positions = new Float32Array(1 << 16);
  centres = new Float32Array(1 << 16);
  colours = new Uint8Array(1 << 16);
  seeds = new Float32Array(1 << 14);
  facades = new Float32Array(1 << 14);
  indices = new Uint32Array(1 << 16);
  vertices = 0;
  index = 0;
  private readonly building: boolean;
  constructor(building: boolean) {
    this.building = building;
  }
  private grow<T extends Float32Array | Uint8Array | Uint32Array>(array: T, need: number): T {
    if (need <= array.length) return array;
    let size = array.length;
    while (size < need) size *= 2;
    const grown = new (array.constructor as new (n: number) => T)(size);
    grown.set(array);
    return grown;
  }
  vertex(
    x: number,
    y: number,
    z: number,
    centre: Vec2,
    colour: Color,
    rise = 0,
    windows = 0,
    seed = 0,
    facade = 0,
  ) {
    const v = this.vertices++;
    this.positions = this.grow(this.positions, (v + 1) * 3);
    this.colours = this.grow(this.colours, (v + 1) * 3);
    this.positions[v * 3] = x;
    this.positions[v * 3 + 1] = y;
    this.positions[v * 3 + 2] = z;
    this.colours[v * 3] = colour.r * 255;
    this.colours[v * 3 + 1] = colour.g * 255;
    this.colours[v * 3 + 2] = colour.b * 255;
    const stride = this.building ? 4 : 2;
    this.centres = this.grow(this.centres, (v + 1) * stride);
    this.centres[v * stride] = centre.x;
    this.centres[v * stride + 1] = centre.y;
    if (this.building) {
      this.centres[v * 4 + 2] = rise;
      this.centres[v * 4 + 3] = windows;
      this.seeds = this.grow(this.seeds, v + 1);
      this.facades = this.grow(this.facades, v + 1);
      this.seeds[v] = seed;
      this.facades[v] = facade;
    }
    return v;
  }
  triangle(a: number, b: number, c: number) {
    this.indices = this.grow(this.indices, this.index + 3);
    this.indices[this.index] = a;
    this.indices[this.index + 1] = b;
    this.indices[this.index + 2] = c;
    this.index += 3;
  }
  /** The triangle wound to face along (nx, ny, nz) (three's front faces). */
  facing(a: number, b: number, c: number, nx: number, ny: number, nz: number) {
    const p = this.positions;
    const [ux, uy, uz] = [
      p[b * 3]! - p[a * 3]!,
      p[b * 3 + 1]! - p[a * 3 + 1]!,
      p[b * 3 + 2]! - p[a * 3 + 2]!,
    ];
    const [vx, vy, vz] = [
      p[c * 3]! - p[a * 3]!,
      p[c * 3 + 1]! - p[a * 3 + 1]!,
      p[c * 3 + 2]! - p[a * 3 + 2]!,
    ];
    const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (dot < 0) this.triangle(a, c, b);
    else this.triangle(a, b, c);
  }
  geometry() {
    // Views, not copies: the full arrays go once uploaded.
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(this.positions.subarray(0, this.vertices * 3), 3),
    );
    const stride = this.building ? 4 : 2;
    geometry.setAttribute(
      'farCentre',
      new BufferAttribute(this.centres.subarray(0, this.vertices * stride), stride),
    );
    geometry.setAttribute(
      'color',
      new BufferAttribute(this.colours.subarray(0, this.vertices * 3), 3, true),
    );
    if (this.building) {
      geometry.setAttribute(
        'windowSeed',
        new BufferAttribute(this.seeds.subarray(0, this.vertices), 1),
      );
      // The model city's facade kind (context.ts `windowInfo`'s `facade.x`).
      geometry.setAttribute(
        'facade',
        new BufferAttribute(this.facades.subarray(0, this.vertices), 1),
      );
    }
    geometry.setIndex(new BufferAttribute(this.indices.subarray(0, this.index), 1));
    geometry.computeBoundingSphere();
    // Once on the GPU the arrays are dropped: nothing reads them back (the meshes are never
    // picked), and the whole place's buildings are tens of MB.
    for (const attribute of [
      ...Object.values(geometry.attributes),
      geometry.index!,
    ] as BufferAttribute[])
      attribute.onUpload(function (this: { array: unknown }) {
        this.array = null;
      });
    return geometry;
  }
}

/** Triangles of a simple ring (earcut), as indices into it. */
function cap(ring: readonly Vec2[]) {
  return ShapeUtils.triangulateShape(
    ring.map((p) => new Vector2(p.x, p.y)),
    [],
  );
}

/** The ridge over a piece's box, if it takes one: its box, the roof's height, whether hipped, and
 * whether guessed (the model city's, guessed-roofs.ts) rather than mapped. */
function ridgeOf(piece: Area, ring: Vec2[], total: number) {
  const shape = piece.roof?.shape;
  const guess = shape ? undefined : guessRoof(piece);
  if (piece.rings.length !== 1 || !(guess || GABLED.has(shape!) || HIPPED.has(shape!))) return;
  const box = rectangle(ring);
  if (Math.abs(area(ring)) / box.area < BOX_FILL) return;
  if (guess) return { box, roofM: guess.roofM, hipped: guess.shape === 'hipped', guessed: true };
  const half = (box.maxV - box.minV) / 2;
  // As roofs.ts `buildRoof` sizes a box roof: a 35° pitch over the half width, at most 8 m.
  const natural = Math.min(8, half * Math.tan((35 * Math.PI) / 180));
  const roofM = Math.min(
    Math.max(0, total - (piece.minHeightM ?? 0)),
    piece.roof?.heightM ??
      (piece.roof?.levels ? piece.roof.levels * 3 : Math.min(total / 2, natural)),
  );
  return roofM > 0.5 ? { box, roofM, hipped: HIPPED.has(shape!), guessed: false } : undefined;
}

export function buildFarLayer(...args: Parameters<typeof buildFarLayerSteps>): FarLayer {
  return finish(buildFarLayerSteps(...args));
}

/** `buildFarLayer` a piece at a time (steps.ts): 0.6 s of the 3D build in one task on a large
 * place (TASK-523). */
export function* buildFarLayerSteps(
  city: CompiledCity,
  features: readonly ContextFeature[],
  terrain: Terrain,
  palette: MapPalette,
): Steps<FarLayer> {
  const buildings = new Batch(true);
  const colour = new Color();
  const commercial = commercialLand(features);
  const counts = { buildings: 0, ridges: 0, guessed: 0 };
  let done = 0;
  yield;
  for (const feature of features) {
    if (++done % 512 === 0) yield;
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    const pieces = buildingPieces(feature as Area);
    const facade = packedFacadeKind(feature as Area, pieces, commercial);
    for (const piece of pieces) {
      const ring = openRing(piece.rings[0]!);
      const signed = area(ring);
      if (Math.abs(signed) < MIN_FOOTPRINT_M2 || ring.length < 3) continue;
      counts.buildings++;
      let cx = 0,
        cy = 0;
      for (const p of ring) [cx, cy] = [cx + p.x, cy + p.y];
      const centre = { x: cx / ring.length, y: cy / ring.length };
      const base = terrain.groundAt(centre.x, centre.y);
      // As the near buildings (context.ts): an outline from the ground, a part from its own
      // minimum height, up to its height or its storeys'.
      const total = buildingHeightM(piece);
      const low = piece === feature ? 0 : Math.min(piece.minHeightM ?? 0, total);
      const ridge = ridgeOf(piece, ring, total);
      const eave = ridge && !ridge.guessed ? total - ridge.roofM : total;
      colour.setHex(buildingColour(piece, palette, feature as Area));
      // TASK-706: the near walls' seed (context.ts `facade`), from the piece's ref.
      const seed = buildingSeed(piece);
      const windows = farWindows(base, hasWindows(piece, eave - low));
      const vertex = (p: Vec2, y: number, rise = 0) =>
        buildings.vertex(p.x, base + y, p.y, centre, colour, rise, windows, seed, facade);
      const first = buildings.vertices;
      for (const p of ring) {
        vertex(p, low);
        vertex(p, eave - 0.05);
      }
      const n = ring.length;
      // Walls face out: a ring of positive signed area has its inside on the left of each edge,
      // so its outward normal is (dy, -dx).
      const out = Math.sign(signed);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = first + 2 * i,
          b = first + 2 * j;
        const nx = (ring[j]!.y - ring[i]!.y) * out,
          nz = -(ring[j]!.x - ring[i]!.x) * out;
        buildings.facing(a, b, b + 1, nx, 0, nz);
        buildings.facing(a, b + 1, a + 1, nx, 0, nz);
      }
      if (!ridge) {
        for (const [a, b, c] of cap(ring))
          buildings.facing(first + 2 * a! + 1, first + 2 * b! + 1, first + 2 * c! + 1, 0, 1, 0);
        continue;
      }
      // The ridge over the box: its eaves at the box's corners, the ridge along its long axis
      // (`u`), pulled in by the half width at a hip; four slopes, two of them the gable ends.
      counts[ridge.guessed ? 'guessed' : 'ridges']++;
      const { box } = ridge;
      const at = (u: number, v: number) => ({
        x: u * box.u.x + v * box.v.x,
        y: u * box.u.y + v * box.v.y,
      });
      const midV = (box.minV + box.maxV) / 2;
      const inset = ridge.hipped
        ? Math.min((box.maxV - box.minV) / 2, (box.maxU - box.minU) / 2)
        : 0;
      const rise = ridge.guessed ? -ridge.roofM : ridge.roofM;
      const c = [
        vertex(at(box.minU, box.minV), eave - 0.05),
        vertex(at(box.maxU, box.minV), eave - 0.05),
        vertex(at(box.maxU, box.maxV), eave - 0.05),
        vertex(at(box.minU, box.maxV), eave - 0.05),
      ] as const;
      const r0 = vertex(at(box.minU + inset, midV), eave - 0.05, rise),
        r1 = vertex(at(box.maxU - inset, midV), eave - 0.05, rise);
      // Each face toward its side of the box, and up.
      const side = (u: number, v: number) => {
        const d = at(u, v);
        return [d.x, d.y] as const;
      };
      const [ax, az] = side(0, -1),
        [bx, bz] = side(0, 1),
        [ex, ez] = side(-1, 0),
        [fx, fz] = side(1, 0);
      buildings.facing(c[0], c[1], r1, ax, 1, az);
      buildings.facing(c[0], r1, r0, ax, 1, az);
      buildings.facing(c[2], c[3], r0, bx, 1, bz);
      buildings.facing(c[2], r0, r1, bx, 1, bz);
      buildings.facing(c[3], c[0], r0, ex, 0.01, ez);
      buildings.facing(c[1], c[2], r1, fx, 0.01, fz);
    }
  }
  // TASK-523 (Phase E): the parts named, for test builds' stage log.
  yield 'buildings';
  const roads = new Batch(false);
  colour.setHex(style.asphalt);
  for (const road of city.roads) {
    if (++done % 1024 === 0) yield;
    if (!FAR_ROADS.has(road.roadClass) || road.surface.length < 3) continue;
    const ring = road.surface;
    const mid = road.reference[road.reference.length >> 1] ?? ring[0]!;
    const first = roads.vertices;
    for (const p of ring) roads.vertex(p.x, terrain.groundAt(p.x, p.y) - 0.012, p.y, mid, colour);
    for (const [a, b, c] of cap(ring)) roads.facing(first + a!, first + b!, first + c!, 0, 1, 0);
  }
  yield 'roads';
  const buildingGeometry = buildings.geometry();
  yield 'geometry';
  return {
    buildings: buildingGeometry,
    roads: roads.geometry(),
    uniforms: {
      farFocus: { value: new Vector4() },
      farFadeM: { value: 500 },
      farGuess: { value: 0 },
      farFlatRoof: { value: new Color(palette.buildings.flatRoof) },
      farPitchedRoof: { value: new Color(palette.buildings.pitchedRoof) },
      ...focusTilesUniforms,
    },
    counts,
  };
}

/** The far layer's focus: its box, and the width of the band its buildings fade over. */
export function setFarFocus(far: FarLayer, focus: Focus, fadeM: number) {
  far.uniforms.farFocus.value.set(focus.minX, focus.minY, focus.maxX, focus.maxY);
  far.uniforms.farFadeM.value = fadeM;
}

/** The far buildings' material: the near buildings' shader (context.ts) on flat faces, which
 * gives way to the focus and raises the guessed ridges while `guessing()`. With `roofs` (the tiled
 * view), its roofs take the colours their geometry carries (tiled/far-roofs.ts). */
export function farBuildingMaterial(far: FarLayer, windowColour: number, roofs = false) {
  const material = buildingMaterial(windowColour);
  material.flatShading = true;
  material.defines = { ...material.defines, CF_FAR: '', ...(roofs ? { CF_FAR_ROOFS: '' } : {}) };
  material.userData.far = far.uniforms;
  return material;
}

/** The far buildings' shadow caster: as they stand, so those the focus draws cast no second shadow. */
export function farDepthMaterial(far: FarLayer) {
  const material = new MeshDepthMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, far.uniforms);
    shader.vertexShader =
      farHeadGlsl +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n${farStandsGlsl}`,
      );
  };
  material.customProgramCacheKey = () => 'cf-far-depth';
  return material;
}

/** The far roads' material: flat-shaded vertex colours, cut away inside the focus's box. */
export function farRoadMaterial(far: FarLayer) {
  const material = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  material.defines = { CF_FAR: '' };
  // Under the focus's road surfaces where a focus road runs on past the box.
  setGroundTier(material, groundTier.farRoad);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, far.uniforms);
    // Cut away inside the focus's box, where the focus draws every road in full: a long road
    // whose middle is outside would otherwise lie over the focus's surfaces.
    shader.vertexShader =
      'varying vec2 vFarGround;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvFarGround = (modelMatrix * vec4(transformed, 1.0)).xz;',
      );
    shader.fragmentShader =
      'uniform vec4 farFocus; varying vec2 vFarGround;\n' +
      focusTilesGlsl +
      shader.fragmentShader.replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
          if (all(greaterThan(vFarGround, farFocus.xy)) && all(lessThan(vFarGround, farFocus.zw)) &&
            cfTileIn(vFarGround) > 0.5)
            discard;`,
      );
  };
  material.customProgramCacheKey = () => 'cf-far-road';
  return material;
}
