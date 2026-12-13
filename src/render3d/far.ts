import {
  BufferAttribute,
  BufferGeometry,
  Color,
  MeshLambertMaterial,
  ShapeUtils,
  Vector2,
  Vector4,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { Focus } from '../render/focus';
import { style, type MapPalette } from '../render/style';
import type { ContextFeature } from '../schema';
import { buildingPieces } from './roofs';
import type { Terrain } from './terrain';
import { groundTier, setGroundTier } from './ground-depth';
import { finish, type Steps } from './steps';

/**
 * TASK-523: the far layer of a place built round the camera (render/focus.ts). Beyond the focus,
 * the whole place's buildings stand as plain prisms and its main roads lie as flat ribbons, so the
 * territory shows from every camera position; the focus draws the full detail. Both are built
 * once per city and kept when the focus moves: only its box changes (`setFarFocus`).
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

type Area = Extract<ContextFeature, { kind: 'area' }>;

export interface FarLayer {
  buildings: BufferGeometry;
  roads: BufferGeometry;
  /** The focus's box and the fade's width, shared by both materials' shaders. */
  uniforms: { farFocus: { value: Vector4 }; farFadeM: { value: number } };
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

/** Typed arrays a mesh at a time; grown by doubling. */
class Batch {
  positions = new Float32Array(1 << 16);
  centres = new Float32Array(1 << 15);
  colours = new Uint8Array(1 << 16);
  indices = new Uint32Array(1 << 16);
  vertices = 0;
  index = 0;
  private grow<T extends Float32Array | Uint8Array | Uint32Array>(array: T, need: number): T {
    if (need <= array.length) return array;
    let size = array.length;
    while (size < need) size *= 2;
    const grown = new (array.constructor as new (n: number) => T)(size);
    grown.set(array);
    return grown;
  }
  vertex(x: number, y: number, z: number, centre: Vec2, colour: Color) {
    const v = this.vertices++;
    this.positions = this.grow(this.positions, (v + 1) * 3);
    this.centres = this.grow(this.centres, (v + 1) * 2);
    this.colours = this.grow(this.colours, (v + 1) * 3);
    this.positions.set([x, y, z], v * 3);
    this.centres.set([centre.x, centre.y], v * 2);
    this.colours.set([colour.r * 255, colour.g * 255, colour.b * 255], v * 3);
    return v;
  }
  triangle(a: number, b: number, c: number) {
    this.indices = this.grow(this.indices, this.index + 3);
    this.indices.set([a, b, c], this.index);
    this.index += 3;
  }
  geometry() {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(this.positions.slice(0, this.vertices * 3), 3),
    );
    geometry.setAttribute(
      'farCentre',
      new BufferAttribute(this.centres.slice(0, this.vertices * 2), 2),
    );
    geometry.setAttribute(
      'color',
      new BufferAttribute(this.colours.slice(0, this.vertices * 3), 3, true),
    );
    geometry.setIndex(new BufferAttribute(this.indices.slice(0, this.index), 1));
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

/** Triangles of a simple ring (earcut), as indices into it, wound to face the sky (+y). */
function cap(ring: readonly Vec2[]) {
  return ShapeUtils.triangulateShape(
    ring.map((p) => new Vector2(p.x, p.y)),
    [],
  );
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
  const buildings = new Batch();
  const colour = new Color();
  let done = 0;
  for (const feature of features) {
    if (++done % 1024 === 0) yield;
    if (feature.kind !== 'area' || feature.class !== 'building') continue;
    for (const piece of buildingPieces(feature as Area)) {
      const ring = piece.rings[0]!;
      const signed = area(ring);
      if (Math.abs(signed) < MIN_FOOTPRINT_M2 || ring.length < 3) continue;
      // Counter-clockwise in x east, y south is clockwise from above: walls face out either way
      // with the shader's flat normals, so only the roof's winding matters (triangulateShape).
      let cx = 0,
        cy = 0;
      for (const p of ring) [cx, cy] = [cx + p.x, cy + p.y];
      const centre = { x: cx / ring.length, y: cy / ring.length };
      const base = terrain.groundAt(centre.x, centre.y);
      const top =
        base + (piece.heightM ?? (piece.levels === undefined ? 10 : piece.levels * 3 + 1)) - 0.05;
      const low = base + (piece === feature ? 0 : (piece.minHeightM ?? 0));
      colour.setHex(palette.context.building);
      const first = buildings.vertices;
      for (const p of ring) {
        buildings.vertex(p.x, low, p.y, centre, colour);
        buildings.vertex(p.x, top, p.y, centre, colour);
      }
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = first + 2 * i,
          b = first + 2 * j;
        buildings.triangle(a, b, b + 1);
        buildings.triangle(a, b + 1, a + 1);
      }
      for (const [a, b, c] of cap(ring))
        buildings.triangle(first + 2 * c! + 1, first + 2 * b! + 1, first + 2 * a! + 1);
    }
  }
  const roads = new Batch();
  colour.setHex(style.asphalt);
  for (const road of city.roads) {
    if (++done % 1024 === 0) yield;
    if (!FAR_ROADS.has(road.roadClass) || road.surface.length < 3) continue;
    const ring = road.surface;
    const mid = road.reference[road.reference.length >> 1] ?? ring[0]!;
    const first = roads.vertices;
    for (const p of ring) roads.vertex(p.x, terrain.groundAt(p.x, p.y) - 0.012, p.y, mid, colour);
    for (const [a, b, c] of cap(ring)) roads.triangle(first + c!, first + b!, first + a!);
  }
  yield;
  const buildingGeometry = buildings.geometry();
  yield;
  return {
    buildings: buildingGeometry,
    roads: roads.geometry(),
    uniforms: { farFocus: { value: new Vector4() }, farFadeM: { value: 500 } },
  };
}

/** The far layer's focus: its box, and the width of the band its buildings fade over. */
export function setFarFocus(far: FarLayer, focus: Focus, fadeM: number) {
  far.uniforms.farFocus.value.set(focus.minX, focus.minY, focus.maxX, focus.maxY);
  far.uniforms.farFadeM.value = fadeM;
}

/** The far layer's material: flat-shaded vertex colours; `kind` says how it gives way to the
 * focus. */
export function farMaterial(far: FarLayer, kind: 'building' | 'road') {
  const material = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  material.defines = { CF_FAR: '' };
  // Under the focus's road surfaces where a focus road runs on past the box.
  if (kind === 'road') setGroundTier(material, groundTier.farRoad);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, far.uniforms);
    if (kind === 'road') {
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
        shader.fragmentShader.replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          if (all(greaterThan(vFarGround, farFocus.xy)) && all(lessThan(vFarGround, farFocus.zw)))
            discard;`,
        );
      return;
    }
    shader.vertexShader =
      'uniform vec4 farFocus; uniform float farFadeM; attribute vec2 farCentre;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float edge = min(min(farCentre.x - farFocus.x, farFocus.z - farCentre.x),
            min(farCentre.y - farFocus.y, farFocus.w - farCentre.y));
          float stands = 1.0 - smoothstep(0.0, farFadeM, edge);
          if (stands < 0.001) transformed.y -= 1000.0;
          else transformed.y *= stands;
        }`,
      );
  };
  material.customProgramCacheKey = () => `cf-far-${kind}`;
  return material;
}
