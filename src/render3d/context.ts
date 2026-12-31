import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DataArrayTexture,
  type Material,
  MeshLambertMaterial,
  NearestFilter,
  NearestMipmapLinearFilter,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RepeatWrapping,
  RGBAFormat,
  SrcAlphaFactor,
  SRGBColorSpace,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Path,
  Shape,
  ShapeGeometry,
  ShapeUtils,
  Vector2,
  Vector4,
} from 'three';
import { finish } from './steps';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeVertexNormals, Floats, mergeVertices } from './buffers';
import { areaD, booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { parallelOffset } from '../geo/polyline';
import { BoxGrid, insideRing } from '../geo/box-grid';
import type { Vec2 } from '../geo/vec2';
import { focusTilesGlsl } from './focus-tiles';
import type { BuildingTheme, ContextFeature } from '../schema';
import { themedVerdict, themeOf, themeRow } from './themes';
import { groundSurface, surfaceGrain, type Surface } from '../render/vegetation';
import { grassGlsl, grassUniforms } from './grass';
import { COVER_SURFACE, coverGlsl, coverUniforms } from './land-cover';
import { coverEdgesSteps, MOST_GROUND_POINTS, terrainBands } from './cover-edges';
import { coverAxisAttribute, landCoverOf } from '../render/land-cover';
import {
  areaColour,
  contextDrawOrder,
  groundFeature,
  mapPalettes,
  style,
  waterwayWidthM,
  type MapPalette,
} from '../render/style';
import { featureSeed } from '../geo/seed';
import { buildingSeed, lampColors, windowLitGlsl } from '../render/lighting';
import { TERMINAL } from '../render/terminals';
import {
  cropRings,
  drape,
  lowestGround,
  prepareAreas,
  steep,
  triangulate,
  type Terrain,
} from './terrain';
import { finishFacade, roofFinish, terraceFinish, type RoofRegion } from './roof-finish';
import {
  buildingVerdict,
  builtShare,
  packStyleX,
  styleBits,
  wallMaterials,
  mappedRoofShape,
  penthouseOf,
  wallStyle,
  type ApartmentStyle,
  type BuildingVerdict,
  type Outline,
} from './facade-style';
import { buildingPieces, buildRoof, tagTopM } from './roofs';
import {
  CHURCH_FROM,
  CHURCH_GLASS,
  FLOOD_ATTRIBUTE,
  floodFragmentHead,
  floodLevel,
  floodlit,
  floodUniforms,
  floodVertex,
  floodVertexHead,
  STANDARD_FLOOD,
} from './church-lights';
import {
  elevatorLandings,
  elevatorPoints,
  elevatorShaft,
  elevatorTopM,
  isElevator,
} from './elevators';
import { footbridgeSize } from './footbridges';
import { buildingBase, plinthWalls } from './footing';
import { buildingIds, pieceRef } from './building-ids';
import { structureOutlines } from '../render/structures';
import type { WalkGraph } from '../network';
import { groundTier, setGroundTier } from './ground-depth';
import { slopeCover } from './slopes';
import { worksBuildings } from './water-barriers';
import {
  buildingPalette,
  OwnerRuns,
  paletteVertex,
  paletteVertexHead,
  type BuildingPalette,
  type PaletteUniform,
} from './building-palette';

type Building = Extract<ContextFeature, { kind: 'area' }>;

/** The model city's facade kinds (docs/decisions/2026-12-09-model-city-style.md), drawn by
 * its building shader; the other styles ignore them. `plain` keeps the style's own finishes. */
export const facadeKinds = {
  plain: 0,
  ribbon: 1,
  curtain: 2,
  stone: 3,
  church: 4,
  chapel: 5,
} as const;
export type FacadeKind = keyof typeof facadeKinds;

const churchKinds = new Set(['church', 'cathedral', 'basilica', 'chapel']);
/** TASK-546: retail and supermarkets left the office kinds: a retail box has its own walls and a
 * small shop its shopfronts (facade-style.ts). */
const officeKinds = new Set(['office', 'commercial', 'government', 'bank']);
const untagged = new Set(['yes', 'building']);

/** A building's facade kind from its OSM `building` value, its height and footprint, and whether
 * it stands on commercial or retail land. Churches by their tag; offices by theirs, and untagged
 * buildings that are tall, or big and on commercial land. `variant` (0 to 1, from the building's
 * seed) chooses among the office kinds: towers mostly curtain wall, the rest ribbon windows or
 * stone. Houses, flats and everything else stay `plain`. */
export function facadeKind(
  sub: string | undefined,
  heightM: number,
  areaM2: number,
  commercialLand: boolean,
  variant: number,
): FacadeKind {
  // TASK-588: an airport terminal (render/terminals.ts) is a curtain wall, its glazing floor to
  // ceiling (facade-style.ts `styleBits.terminal`).
  if (sub === TERMINAL) return 'curtain';
  if (churchKinds.has(sub ?? '')) return sub === 'chapel' || areaM2 < 180 ? 'chapel' : 'church';
  const office =
    officeKinds.has(sub ?? '') ||
    (untagged.has(sub ?? 'yes') &&
      (heightM >= 30 ||
        (areaM2 >= 1500 && heightM >= 14) ||
        (commercialLand && areaM2 >= 600 && heightM >= 12)));
  if (!office) return 'plain';
  if (heightM >= 28) return variant < 0.55 ? 'curtain' : variant < 0.82 ? 'ribbon' : 'stone';
  if (heightM <= 8) return variant < 0.5 ? 'ribbon' : 'stone';
  return variant < 0.42 ? 'ribbon' : variant < 0.62 ? 'curtain' : 'stone';
}

/** `facade`: the kind with the building's variant (kind + 0.9 × variant), the wall's height (0
 * on a wall without windows, where `facade.y` is a roof finish's place), and
 * where its wall run starts along the facade (`windowInfo.x`) and how long it is, so the model
 * city fits a whole number of bays to each run. Roofs and gables carry the kind alone. TASK-543:
 * `style`, the Model city's wall style (facade-style.ts) in `uv`, on walls and gables; every other
 * surface's `uv` is zero (no style's material maps a texture on the buildings). */
function windowInfo(
  geometry: BufferGeometry,
  values?: number[],
  seed = 0,
  facade?: number[],
  style?: readonly [number, number],
) {
  const count = geometry.getAttribute('position').count;
  const uv = new Float32Array(count * 2);
  if (style) for (let i = 0; i < count; i++) uv.set(style, i * 2);
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setAttribute(
    'windowInfo',
    new Float32BufferAttribute(values ?? new Float32Array(count * 3), 3),
  );
  // TASK-163: the building's window seed, for its lit-window pattern after dark.
  geometry.setAttribute(
    'windowSeed',
    new Float32BufferAttribute(new Float32Array(count).fill(seed), 1),
  );
  let walls = facade;
  // One to four values: the same on every vertex, the rest zero.
  if (facade && facade.length <= 4) {
    walls = new Array<number>(count * 4).fill(0);
    for (let i = 0; i < count; i++) facade.forEach((value, k) => (walls![i * 4 + k] = value));
  }
  geometry.setAttribute(
    'facade',
    new Float32BufferAttribute(walls ?? new Float32Array(count * 4), 4),
  );
  return geometry;
}

const variantOf = (seed: number) => (Math.imul(seed, 0x9e3779b1) >>> 0) / 4294967296;

/** TASK-543: the runs of a closed ring's walls: segments meeting at a corner shallower than 30
 * degrees share one, so the model city fits its bays to a whole curved or faceted wall rather than
 * to each facet. Per segment, the run's start in the ring's distance coordinate (`windowInfo.x`;
 * negative for a run through the ring's first vertex) and its length. */
export function wallRuns(ring: readonly Vec2[]) {
  const n = ring.length - 1;
  const lengths: number[] = [],
    starts: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    starts.push(total);
    lengths.push(Math.hypot(ring[i + 1]!.x - ring[i]!.x, ring[i + 1]!.y - ring[i]!.y));
    total += lengths[i]!;
  }
  const crease = Math.cos((30 * Math.PI) / 180);
  // A corner before segment i: against the last segment with any length.
  const corner = (i: number) => {
    if (!(lengths[i]! > 1e-6)) return false;
    for (let k = 1; k < n; k++) {
      const j = (i - k + n) % n;
      if (!(lengths[j]! > 1e-6)) continue;
      const dot =
        (ring[i + 1]!.x - ring[i]!.x) * (ring[j + 1]!.x - ring[j]!.x) +
        (ring[i + 1]!.y - ring[i]!.y) * (ring[j + 1]!.y - ring[j]!.y);
      return dot < crease * lengths[i]! * lengths[j]!;
    }
    return false;
  };
  const breaks = Array.from({ length: n }, (_, i) => i).filter(corner);
  const runs: [number, number][] = [];
  if (!breaks.length) {
    for (let i = 0; i < n; i++) runs.push([0, total]);
    return runs;
  }
  const first = breaks[0]!,
    last = breaks[breaks.length - 1]!;
  for (let i = 0; i < n; i++) {
    // The run this segment belongs to: from the last corner at or before it.
    let b = -1;
    for (const k of breaks) if (k <= i) b = k;
    if (b < 0 || b === last) {
      // The run through the ring's first vertex, from the last corner round to the first.
      const length = total - starts[last]! + starts[first]!;
      runs.push([b < 0 ? starts[last]! - total : starts[last]!, length]);
    } else {
      const next = breaks[breaks.indexOf(b) + 1]!;
      runs.push([starts[b]!, starts[next]! - starts[b]!]);
    }
  }
  return runs;
}

/** Kinds whose walls have no windows: canopies, garages, sheds and the like, carports, containers,
 * greenhouses (all glass), shelters, gazebos, pavilions, toilets and caravans (TASK-523). */
const windowless = new Set([
  'roof',
  'garage',
  'garages',
  'shed',
  'carport',
  'container',
  'greenhouse',
  'shelter',
  'gazebo',
  'pavilion',
  'toilets',
  'static_caravan',
  // A structure's building or part (importers/osm/structures.ts `plainSub`).
  'structure_chimney',
  'structure_chimney_idle',
  'structure_tower',
  'structure_water_tower',
  'structure_cooling',
  'structure_cooling_tower',
  'structure_cooling_tower_idle',
]);

/** Whether a building's walls `wallM` tall have windows: not one of the kinds above, nor a hall
 * with no storeys mapped. */
export const hasWindows = (feature: Building, wallM: number) =>
  !windowless.has(feature.sub ?? '') &&
  !(feature.sub === 'industrial' && feature.levels === undefined && wallM > 3);

function facade(
  feature: Building,
  low: number,
  high: number,
  kind = 0,
  style?: readonly [number, number],
) {
  const positions: number[] = [],
    bands: number[] = [],
    walls: number[] = [];
  const windows = hasWindows(feature, high - low);
  // TASK-554: building:levels=0 under a storey of wall (roofs.ts roofPlan) is one storey.
  const levels = Math.max(1, feature.levels ?? Math.floor((high - low) / 3));
  const pitch = windows ? (high - low) / levels : 0;
  // TASK-523: on a surface without windows `facade.y` is the model city's roof finish
  // (roof-finish.ts), so a wall without windows carries no height there; read as a finish, it
  // drew the wall in a colour decoded from `facade.z`, near black.
  const wallM = windows ? high - low : 0;
  for (let r = 0; r < feature.rings.length; r++) {
    const source = feature.rings[r]!;
    const ring = areaD(source) > 0 === (r === 0) ? source : [...source].reverse();
    const runs = wallRuns(ring);
    let distance = 0;
    for (let i = 1; i < ring.length; i++) {
      const [runStart, runLength] = runs[i - 1]!;
      const a = ring[i - 1]!,
        b = ring[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      for (const [p, h, u] of [
        [a, low, distance],
        [a, high, distance],
        [b, high, distance + length],
        [a, low, distance],
        [b, high, distance + length],
        [b, low, distance + length],
      ] as const) {
        positions.push(p.x, h, p.y);
        bands.push(u, h - low, pitch);
        walls.push(kind, wallM, runStart, runLength);
      }
      distance += length;
    }
  }
  const geometry = new BufferGeometry().setAttribute(
    'position',
    new Float32BufferAttribute(positions, 3),
  );
  computeVertexNormals(geometry);
  return windowInfo(geometry, bands, buildingSeed(feature), walls, style);
}

/** Commercial and retail land, for the facade kinds: its outlines and a grid of their bounds, so
 * a building tests only the land round it, without allocating (TASK-523). */
export function commercialLand(features: readonly ContextFeature[]) {
  const areas = features.filter(
    (f): f is Building =>
      f.kind === 'area' && f.class === 'landuse' && (f.sub === 'commercial' || f.sub === 'retail'),
  );
  const bounds = new Float64Array(areas.length * 4);
  areas.forEach((f, i) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const p of f.rings[0]!) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    bounds[4 * i] = x0;
    bounds[4 * i + 1] = y0;
    bounds[4 * i + 2] = x1;
    bounds[4 * i + 3] = y1;
  });
  const grid = new BoxGrid(bounds, 128);
  // The query's point, in a typed array (a closure's numbers would be boxed), and whether found.
  const at = new Float64Array(2),
    found = new Uint8Array(1);
  const holds = (i: number) => {
    found[0] = +insideRing(at[0]!, at[1]!, areas[i]!.rings[0]!, 1e-6);
    return found[0] === 1;
  };
  /** Whether (x, y) is on commercial or retail land, its outline included. */
  return (x: number, y: number) => {
    at[0] = x;
    at[1] = y;
    found[0] = 0;
    grid.forEach(x, y, x, y, holds);
    return found[0] === 1;
  };
}

/** A building outline's centre (the mean of its corners) and area. */
export function footprint(ring: readonly Vec2[]) {
  let area = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    area += a.x * b.y - b.x * a.y;
    x += a.x;
    y += a.y;
  }
  return { centre: { x: x / ring.length, y: y / ring.length }, areaM2: Math.abs(area) / 2 };
}

/** The building's facade kind and variant as `facade.x` carries them (`windowInfo`), and what
 * TASK-543's facade style reads about it (facade-style.ts). `onCommercialLand` is
 * `commercialLand`'s test (TASK-523: by a grid, not every area for every building). */
export function outlineFacts(
  feature: Building,
  pieces: Building[],
  onCommercialLand: (x: number, y: number) => boolean,
  built: (p: Vec2) => number,
): { kind: number; outline: Outline } {
  const ring = feature.rings[0]!;
  const { centre, areaM2 } = footprint(ring);
  let heightM = -Infinity;
  for (const p of pieces) heightM = Math.max(heightM, tagTopM(p));
  const land = onCommercialLand(centre.x, centre.y);
  const seed = buildingSeed(feature);
  const variant = variantOf(seed);
  const kind = facadeKind(feature.sub, heightM, areaM2, land, variant);
  return {
    kind: facadeKinds[kind] + 0.9 * variant,
    outline: {
      sub: feature.sub,
      heightM,
      areaM2,
      // TASK-546: as the map gives them (facade-style.ts mappedRoofShape).
      pitched: pieces.some((p) => (mappedRoofShape(p.roof) ?? 'flat') !== 'flat')
        ? true
        : pieces.some((p) => mappedRoofShape(p.roof) === 'flat')
          ? false
          : undefined,
      commercialLand: land,
      built: built(centre),
      seed,
    },
  };
}

/** The building's facade kind and variant as `facade.x` carries them (`windowInfo`); the far
 * layer's (far.ts), as `outlineFacts` gives the near building's. */
export function packedFacadeKind(
  feature: Building,
  pieces: Building[],
  onCommercialLand: (x: number, y: number) => boolean,
) {
  return outlineFacts(feature, pieces, onCommercialLand, () => 0).kind;
}

/** A wall's colour: its mapped colour or material, else the palette's tinted by the seed of the
 * building's outline (`outline`, the building a part belongs to; far.ts passes it too). */
export function buildingColour(
  feature: Building,
  palette: MapPalette,
  outline: Building = feature,
) {
  if (feature.colour) return mutedColour(feature.colour, palette.context.building);
  const material = Object.hasOwn(palette.buildings.walls, feature.material ?? '')
    ? palette.buildings.walls[feature.material!]
    : undefined;
  if (material !== undefined) return material;
  const hash = featureSeed(outline);
  return new Color(palette.context.building).multiplyScalar(0.96 + (hash % 9) / 100).getHex();
}

/** An exposed plinth (footing.ts): plain masonry, darker than the walls in either palette, with
 * no windows. The model city draws it as grey ashlar in its own finish (facade-style.ts); a run
 * length (`facade.w`) marks it a bare wall to the styles that would otherwise glaze it, and it
 * carries its building's seed, so the looks that pick a finish by it pick the building's. */
const plinthColour = (palette: MapPalette) =>
  new Color(palette.context.buildingEdge).multiplyScalar(0.55).getHex();
const plinthStyle: readonly [number, number] = [
  packStyleX(0x8d8981, 0, 0),
  styleBits.valid + styleBits.material * wallMaterials.stone + styleBits.mappedFinish,
];

function mutedColour(colour: string, base: number) {
  return new Color(base).lerp(new Color(colour), style.buildings.taggedColourStrength).getHex();
}

/** TASK-523: a far building's vertex (far.ts): a ridge's rise (a guessed one's only where the style
 * guesses roofs), then the building sinks as a whole, by its middle, where the focus draws it. */
export const farHeadGlsl =
  'uniform vec4 farFocus; uniform float farFadeM, farGuess; attribute vec4 farCentre;\n' +
  focusTilesGlsl;
export const farStandsGlsl = `{
  transformed.y += farCentre.z > 0.0 ? farCentre.z : -farCentre.z * farGuess;
  float edge = min(min(farCentre.x - farFocus.x, farFocus.z - farCentre.x),
    min(farCentre.y - farFocus.y, farFocus.w - farCentre.y));
  // TASK-523 (tiles): only where its tile is built (focus-tiles.ts).
  float stands = 1.0 - cfTileIn(farCentre.xy) * smoothstep(0.0, farFadeM, edge);
  if (stands < 0.001) transformed.y -= 1000.0;
  else transformed.y *= stands;
  // TASK-523: in the fade a sinking building's points near its ground (\`farCentre.w\`, far.ts) go
  // well under it, so no roof or wall lies within a depth step of the focus's roads and lots there
  // (a fight between them decided by fractions of a metre).
  float farBase = farCentre.w > 5.0e4 ? farCentre.w - 1.0e5 : farCentre.w;
  if (stands < 1.0 && transformed.y < farBase + 0.5) transformed.y = min(transformed.y, farBase - 5.0);
}`;

/** TASK-523: on a place built round the camera (render/focus.ts), its buildings sink into flat
 * ground over the last `fadeM` to the focus's edge, so the built area thins out there rather
 * than stopping at a wall. (Their shadows keep full height: the fade is far from the camera.) */
export function fadeToFocus(
  material: MeshLambertMaterial,
  focus: { minX: number; minY: number; maxX: number; maxY: number },
  fadeM: number,
) {
  material.defines = { ...material.defines, CF_FOCUS_FADE: '' };
  material.userData.focusFade = {
    focusBox: { value: new Vector4(focus.minX, focus.minY, focus.maxX, focus.maxY) },
    focusFadeM: { value: fadeM },
  };
  material.needsUpdate = true;
}

/** One facade shader for the whole batch; roof and canopy vertices carry a zero pitch. After
 * dark (`setBuildingLights`) the same window grid lights up cell by cell from each building's
 * seed, by the pattern of `windowLit` in `render/lighting.ts`. TASK-713: each vertex's colour is
 * its entry in `palette` (building-palette.ts), or its own where its index is 0. TASK-722: or a
 * palette uniform the app shares and points at a tile's texture as it draws; without a palette
 * the material reads its vertices' own colours (`CF_PALETTE`). TASK-735: `themed` where a
 * design theme may draw its walls (facade-style.ts `hasThemedWalls`): the model city's code for
 * them is compiled in only then (`CF_THEMES`, style-looks.ts). */
export function buildingMaterial(
  windowColour = style.buildings.window as number,
  palette?: BuildingPalette | PaletteUniform,
  themed = false,
) {
  const material = new MeshLambertMaterial({ vertexColors: true });
  // Not in userData, which a copy (style-pass.ts) clones through JSON.
  const entries: PaletteUniform =
    palette && 'owners' in palette ? { value: palette.texture } : (palette ?? { value: undefined });
  if (palette) material.defines = { ...material.defines, CF_PALETTE: '' };
  if (themed) material.defines = { ...material.defines, CF_THEMES: '' };
  material.userData.lights = {
    windowShare: { value: 0 },
    windowGlow: { value: 0 },
    litColour: { value: new Color(lampColors.window) },
    floodLevel: { value: 0 },
    floodColour: floodUniforms.floodColour,
  };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.windowColour = { value: new Color(windowColour) };
    shader.uniforms.buildingPalette = entries;
    Object.assign(shader.uniforms, material.userData.lights);
    if (material.userData.focusFade) Object.assign(shader.uniforms, material.userData.focusFade);
    if (material.userData.far) Object.assign(shader.uniforms, material.userData.far);
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef CF_FOCUS_FADE
      {
        vec2 ground = (modelMatrix * vec4(transformed, 1.0)).xz;
        float edge = min(min(ground.x - focusBox.x, focusBox.z - ground.x),
          min(ground.y - focusBox.y, focusBox.w - ground.y));
        transformed.y *= smoothstep(0.0, focusFadeM, edge);
      }
      #endif
      #ifdef CF_FAR
      ${farStandsGlsl}
      vFarWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vFarWindows = farCentre.w > 5.0e4 ? 1.0 : 0.0;
      #ifdef CF_FAR_ROOFS
      vFarRoof = farRoof;
      vFarRoofColour = farRoofColour;
      #endif
      #endif`,
    );
    shader.vertexShader =
      '#ifdef CF_FOCUS_FADE\nuniform vec4 focusBox; uniform float focusFadeM;\n#endif\n' +
      '#ifdef CF_FAR\n' +
      farHeadGlsl +
      'varying vec3 vFarWorld; varying float vFarWindows;\n' +
      '#ifdef CF_FAR_ROOFS\nattribute vec4 farRoof, farRoofColour; varying vec4 vFarRoof, vFarRoofColour;\n#endif\n' +
      '#endif\n' +
      'attribute vec3 windowInfo; varying vec3 vWindowInfo;\n' +
      // TASK-523: not on a far building (no window grid): a flat varying is a geometry shader's
      // work under ANGLE's Direct3D 11, which measured 0.6 ms a frame on the far layer at night.
      '#if defined(LIT_WINDOWS) && !defined(CF_FAR)\n' +
      'attribute float windowSeed; flat varying float vWindowSeed;\n#endif\n' +
      floodVertexHead +
      paletteVertexHead +
      shader.vertexShader
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvWindowInfo = windowInfo;\n' +
            '#if defined(LIT_WINDOWS) && !defined(CF_FAR)\nvWindowSeed = windowSeed;\n#endif\n' +
            floodVertex,
        )
        .replace('#include <color_vertex>', paletteVertex);
    // TASK-523: a far building (far.ts) has no window attributes: its walls' window grid is laid
    // from where the fragment is, along the wall its flat normal gives, a storey every 3 m.
    shader.fragmentShader =
      'uniform vec3 windowColour; varying vec3 vWindowInfo;\n' +
      '#ifdef CF_FAR\nvarying vec3 vFarWorld; varying float vFarWindows;\n' +
      '#ifdef CF_FAR_ROOFS\nvarying vec4 vFarRoof, vFarRoofColour;\n#endif\n' +
      'uniform vec3 farFlatRoof, farPitchedRoof;\n' +
      'vec3 cfFarN; float cfFarAverage;\n#define vWindowInfo vec3(0.0)\n#endif\n' +
      '#ifdef LIT_WINDOWS\n#ifdef CF_FAR\n#define vWindowSeed 0.0\n#else\nflat varying float vWindowSeed;\n#endif\n' +
      'uniform float windowShare; uniform float windowGlow; uniform vec3 litColour;\n' +
      windowLitGlsl +
      '\n#endif\n' +
      floodFragmentHead +
      shader.fragmentShader
        .replace(
          'void main() {',
          `void main() {
        #ifdef CF_FAR
        cfFarN = normalize(cross(dFdx(vFarWorld), dFdy(vFarWorld)));
        // A far wall's windows are a pixel or less (a focus's edge is a kilometre off or more):
        // no window grid, which the compiler drops (its blocks test vWindowInfo, a constant
        // here); its lit windows at their average glow (litWindowFadeM), added flat.
        cfFarAverage = abs(cfFarN.y) < 0.12 && vFarWindows > 0.5 ? 1.0 : 0.0;
        #endif`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
        #ifdef LIT_WINDOWS
        if (vWindowInfo.z > 0.0
        #ifdef CHURCH_LIGHTS
          && vChurch.x < ${CHURCH_FROM}
        #endif
        ) {
          float litLevel = fract(vWindowInfo.y / vWindowInfo.z);
          float litAlong = fract(vWindowInfo.x / 2.8);
          // TASK-717: a cell's size on screen (cells a pixel), for the panes' edges and the fade.
          float cellPx = max(fwidth(vWindowInfo.y) / vWindowInfo.z, fwidth(vWindowInfo.x) / 2.8);
          float pe = max(0.025, 0.75 * cellPx - 0.075);
          float pane = smoothstep(0.305 - pe, 0.305 + pe, litLevel) * (1.0 - smoothstep(0.745 - pe, 0.745 + pe, litLevel));
          pane *= smoothstep(0.185 - pe, 0.185 + pe, litAlong) * (1.0 - smoothstep(0.765 - pe, 0.765 + pe, litAlong));
          uint cell = cfWindowHash(
            uint(vWindowSeed + 0.5),
            uint(floor(vWindowInfo.y / vWindowInfo.z)),
            uint(floor(vWindowInfo.x / 2.8)));
          float lit = float(cell & 0xffffu) / 65536.0 < windowShare ? 1.0 : 0.0;
          float tone = float((cell >> 16u) & 0xffu) / 255.0;
          // Far off, or where cells shrink below a few pixels (a tower from a district pose): their
          // average glow, colour and tone included, without shimmer (TASK-717: by size as well).
          float far = max(smoothstep(${style.buildings.litWindowFadeM[0]}.0, ${style.buildings.litWindowFadeM[1]}.0, length(vViewPosition)),
            smoothstep(0.18, 0.42, cellPx));
          // The colour and tone fade over the second half (cells of 3.3 to 2.4 pixels and less).
          float farC = smoothstep(0.5, 1.0, far);
          vec3 light = mix(litColour, vec3(0.62, 0.72, 1.0), mix(step(0.82, tone), 0.18, farC)) * (0.65 + 0.35 * mix(tone, 0.5, farC));
          totalEmissiveRadiance += windowGlow * light * mix(pane * lit, 0.27 * windowShare, far);
        } else if (vWindowInfo.z < 0.0) {
          // TASK-263: an elevator shaft's glass, lit evenly from inside.
          totalEmissiveRadiance += windowGlow * vec3(0.18, 0.2, 0.23);
        }
        #ifdef CHURCH_LIGHTS
        // TASK-521: a church's lancets glow softly and warmly, every one, each a little apart;
        // their mean where they are under a few pixels.
        if (vWindowInfo.z > 0.0 && vChurch.x > ${CHURCH_FROM}) {
          float aa = max(max(fwidth(vWindowInfo.x), fwidth(vWindowInfo.y)), 0.004);
          float win = mix(cfChurchWindow(vWindowInfo.x, vWindowInfo.y, aa), 0.2, smoothstep(0.15, 0.5, aa));
          float tone = float(cfWindowHash(uint(vWindowSeed + 0.5), 7u, uint(floor(vWindowInfo.x / 5.6))) & 0xffu) / 255.0;
          totalEmissiveRadiance += windowGlow * ${CHURCH_GLASS} * (0.75 + 0.5 * tone) * win;
        }
        #endif
        #ifdef CF_FAR
        // The far walls' average: the cells' tones averaged (above), at the far mix.
        totalEmissiveRadiance += cfFarAverage * windowGlow * 0.27 * windowShare * 0.825
          * mix(litColour, vec3(0.62, 0.72, 1.0), 0.18);
        #endif
        #endif
        #if defined(CHURCH_LIGHTS) && !defined(CF_DRAWN)
        // TASK-521: the floodlight, on the albedo (the glass is dark: little of it).
        totalEmissiveRadiance += diffuseColor.rgb * ${STANDARD_FLOOD}
          * cfFloodLight(dot(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), vWindowInfo.x, vWindowInfo.z > 0.0);
        #endif`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
        #ifdef CF_FAR
        // The near roofs' colours (context.ts): flat and pitched, by the face's slope; with
        // CF_FAR_ROOFS (the tiled view, tiled/far-roofs.ts) the roof the near tier draws over the
        // building, where its tile found one.
        if (abs(cfFarN.y) >= 0.12) {
          diffuseColor.rgb = cfFarN.y > 0.97 ? farFlatRoof : farPitchedRoof;
          #ifdef CF_FAR_ROOFS
          if (vFarRoofColour.a < 0.5) diffuseColor.rgb = vFarRoofColour.rgb;
          #endif
        }
        #endif
        if (vWindowInfo.z > 0.0
        #ifdef CHURCH_LIGHTS
          && vChurch.x < ${CHURCH_FROM}
        #endif
        ) {
          float level = fract(vWindowInfo.y / vWindowInfo.z);
          float along = fract(vWindowInfo.x / 2.8);
          float band = smoothstep(0.28, 0.33, level) * (1.0 - smoothstep(0.72, 0.77, level));
          band *= smoothstep(0.16, 0.21, along) * (1.0 - smoothstep(0.74, 0.79, along));
          band *= 1.0 - smoothstep(${style.buildings.windowFadeM[0]}.0, ${style.buildings.windowFadeM[1]}.0, length(vViewPosition));
          diffuseColor.rgb = mix(diffuseColor.rgb, windowColour, band * ${style.buildings.windowStrength});
        }
        #ifdef CHURCH_LIGHTS
        // A church's lancets in dark glass, in place of the office grid.
        if (vWindowInfo.z > 0.0 && vChurch.x > ${CHURCH_FROM}) {
          float aa = max(max(fwidth(vWindowInfo.x), fwidth(vWindowInfo.y)), 0.004);
          float win = mix(cfChurchWindow(vWindowInfo.x, vWindowInfo.y, aa), 0.2, smoothstep(0.15, 0.5, aa));
          diffuseColor.rgb = mix(diffuseColor.rgb, windowColour, win * 0.85);
        }
        #endif`,
        );
  };
  return material;
}

/** TASK-163: `share` of the windows lit with `glow`; a zero glow restores the Day shader. TASK-521:
 * `flood`, the churches' floodlights (the street lamps' level), or undefined where they are
 * switched off; the churches' night shader while either light is on. */
export function setBuildingLights(
  material: MeshLambertMaterial,
  share: number,
  glow: number,
  flood?: number,
) {
  const defines = (material.defines ??= {});
  const set = (name: string, on: boolean) => {
    if (name in defines === on) return;
    if (on) defines[name] = '';
    else delete defines[name];
    material.needsUpdate = true;
  };
  set('LIT_WINDOWS', glow > 0);
  set('CHURCH_LIGHTS', flood !== undefined && (flood > 0 || glow > 0));
  const lights = material.userData.lights as Record<string, { value: number }>;
  lights.windowShare!.value = share;
  lights.windowGlow!.value = glow;
  lights.floodLevel!.value = flood ?? 0;
}

function shape(rings: Vec2[][]) {
  const points = (ring: Vec2[], clockwise: boolean) => {
    const result = ring.map((p) => new Vector2(p.x, -p.y));
    if (ShapeUtils.isClockWise(result) !== clockwise) result.reverse();
    return result;
  };
  const result = new Shape(points(rings[0]!, true));
  result.holes = rings.slice(1).map((ring) => new Path(points(ring, false)));
  return result;
}

function paint(geometry: BufferGeometry, fill: number, wall = fill) {
  const color = new Color(fill);
  const colors = new Float32BufferAttribute(
    new Float32Array(geometry.getAttribute('position').count * 3),
    3,
  );
  for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
  color.setHex(wall);
  for (const group of geometry.groups)
    if (group.materialIndex === 1)
      for (let i = group.start; i < group.start + group.count; i++)
        colors.setXYZ(i, color.r, color.g, color.b);
  geometry.setAttribute('color', colors);
  return geometry;
}

/** TASK-273: city walls and gate arches, in metres, where OSM tags none. */
export const wallSize = {
  heightM: 4,
  widthM: 2,
  /** A wall tagged `bridge` keeps this much above the opening it spans. */
  lintelM: 1.2,
  parapetM: 1,
  parapetWidthM: 0.3,
  gate: { heightM: 8, depthM: 3, pierM: 1.5, clearanceM: 4.5, haunchM: 0.8 },
};

type Wall = Extract<ContextFeature, { kind: 'line' }>;

/** The strip between two signed offsets of a line, as a closed ring. */
const strip = (line: Vec2[], from: number, to: number) => {
  const ring = [...parallelOffset(line, from), ...parallelOffset(line, to).reverse()];
  return [...ring, ring[0]!];
};

function prism(ring: Vec2[], low: number, high: number, top: number, side: number) {
  const geometry = new ExtrudeGeometry(shape([ring]), {
    depth: high - low,
    bevelEnabled: false,
    steps: 1,
    curveSegments: 1,
  })
    .rotateX(-Math.PI / 2)
    .translate(0, low, 0);
  return paint(geometry, top, side);
}

/** A wall's stone body, from the ground or (a `bridge`) its lintel to its top. A wall whose
 * walkway is on a raised `layer` is the walk's footbridge deck's support: its top meets the deck's
 * underside, and the deck with its handrails is the walkway. A walkway at grade gets a paved top
 * between two parapets. A gate arch is two piers and a lintel with haunches over the way. */
export function wallPieces(feature: Wall, palette: MapPalette): BufferGeometry[] {
  const stone = palette.context.wall,
    coping = palette.context.wallEdge;
  const { line } = feature;
  if (feature.class === 'city_gate') {
    const size = wallSize.gate;
    const depth = feature.widthM ?? size.depthM,
      high = feature.heightM ?? size.heightM;
    const clearance = Math.min(size.clearanceM, high - wallSize.lintelM);
    const [a, b] = [line[0]!, line.at(-1)!];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const at = (d: number) => ({
      x: a.x + ((b.x - a.x) * d) / length,
      y: a.y + ((b.y - a.y) * d) / length,
    });
    const pier = Math.min(size.pierM, length / 3);
    const haunch = Math.min(size.haunchM, (length - 2 * pier) / 4);
    const span = (from: number, to: number) => strip([at(from), at(to)], -depth / 2, depth / 2);
    return [
      prism(span(0, pier), 0, high, coping, stone),
      prism(span(length - pier, length), 0, high, coping, stone),
      prism(span(pier, length - pier), clearance, high, coping, stone),
      prism(span(pier, pier + haunch), clearance - haunch, clearance, stone, stone),
      prism(
        span(length - pier - haunch, length - pier),
        clearance - haunch,
        clearance,
        stone,
        stone,
      ),
    ];
  }
  const width = feature.widthM ?? wallSize.widthM;
  const raised = feature.walkway && (feature.layer ?? 0) > 0;
  // walk.ts lays the paving 0.14 m above its level (5 m a layer); the deck hangs below it.
  const top = raised
    ? feature.layer! * 5 + 0.14 - footbridgeSize.deckM
    : (feature.heightM ?? wallSize.heightM);
  const low = feature.bridge ? Math.max(0, top - wallSize.lintelM) : 0;
  const paved = feature.walkway && !raised;
  const pieces = [
    prism(
      strip(line, -width / 2, width / 2),
      low,
      top,
      paved ? palette.walk.footway : coping,
      stone,
    ),
  ];
  if (paved) {
    const inner = width / 2 - Math.min(wallSize.parapetWidthM, width / 4);
    for (const side of [-1, 1])
      pieces.push(
        prism(
          strip(line, side * inner, (side * width) / 2),
          top,
          top + wallSize.parapetM,
          coping,
          stone,
        ),
      );
  }
  return pieces;
}

/** TASK-524: a building piece's roof, for the snow on it (roof-snow.ts): the outline it belongs
 * to, the piece, the piece as its roof is built (a canopy's lifted), the ground under it and its
 * plain block's top over that. */
export interface RoofSource {
  outline: Building;
  piece: Building;
  roof: Building;
  base: number;
  topM: number;
  /** TASK-543: its walls' style in the model city (facade-style.ts), for a guessed roof's gables. */
  style?: readonly [number, number];
  /** TASK-544: a new apartment block's look (facade-style.ts `apartmentStyleOf`), for its
   * penthouse in the model city. */
  flats?: ApartmentStyle;
  /** TASK-544: where its walls stop (over the ground under it) and whether its facade is an
   * office's (context.ts facadeKind), for its balconies. */
  wallM?: number;
  office?: boolean;
  /** TASK-546: the verdict its walls were drawn by (facade-style.ts `buildingVerdict`), which its
   * guessed roof reads too. */
  verdict?: BuildingVerdict;
  /** TASK-570: its design theme (themes/index.ts), where the city draws themes. */
  theme?: BuildingTheme;
}

function merged(geometries: BufferGeometry[]) {
  // TASK-521: the churches' floodlight attribute, zero on every other piece, so they merge.
  if (geometries.some((g) => g.getAttribute(FLOOD_ATTRIBUTE)))
    for (const g of geometries)
      if (!g.getAttribute(FLOOD_ATTRIBUTE))
        g.setAttribute(
          FLOOD_ATTRIBUTE,
          new Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2),
        );
  const geometry = geometries.length
    ? mergeGeometries(geometries, false)!
    : new BufferGeometry().setAttribute('position', new Float32BufferAttribute([], 3));
  for (const part of geometries) part.dispose();
  return geometry;
}

/** `merged`, a batch of pieces at a time, then the batches: the same arrays (a merge copies its
 * pieces' arrays end to end), without one long task over a large place's thousands of pieces
 * (TASK-523). */
function* mergedSteps(geometries: BufferGeometry[]) {
  const batch = 512;
  if (geometries.length <= batch) return merged(geometries);
  const batches: BufferGeometry[] = [];
  for (let i = 0; i < geometries.length; i += batch) {
    batches.push(merged(geometries.slice(i, i + batch)));
    yield;
  }
  return merged(batches);
}

/** Display-only surroundings. Metric x/east, z/south, y/up; roofs retain courtyard holes. The
 * walk network gives the levels an elevator serves (TASK-263). */
export function buildContext(...args: Parameters<typeof buildContextSteps>) {
  return finish(buildContextSteps(...args));
}

/** `buildContext` a few features at a time (steps.ts, TASK-523). */
export function* buildContextSteps(
  features: readonly ContextFeature[],
  terrain?: Terrain,
  groundMeshes = true,
  palette: MapPalette = mapPalettes.light,
  walk?: WalkGraph,
  aerodrome = false,
  region: RoofRegion = 'neutral',
  themed = false,
  /** The land cover's soft edges (cover-edges.ts); a place's far ground, where they would be
   * finer than a pixel, goes without. */
  coverBands = true,
  /** TASK-523 (tiles): whether the build draws the building, wall or shaft round these points
   * (a tile's own, render/focus.ts `ownsFeature`); the rest of `features` is what they are built
   * beside. All, without it. */
  owns: (points: readonly Vec2[]) => boolean = () => true,
) {
  const start = performance.now();
  let stepped = 0;
  // The buildings of weirs, dams and lock gates take the works look (water-barriers.ts).
  features = worksBuildings(features);
  const buildings: BufferGeometry[] = [],
    detailed: BufferGeometry[] = [],
    ground: BufferGeometry[] = [];
  const roofs: RoofSource[] = [];
  // TASK-712: which building drew which triangles of the two building meshes.
  const ids = buildingIds(buildings, detailed);
  // TASK-713: whose each building vertex is, for its colour's entry in the palette.
  const owners: (ContextFeature | undefined)[] = [];
  const own = (feature?: ContextFeature) => owners.push(feature) - 1;
  const plainRuns = new OwnerRuns(),
    detailRuns = new OwnerRuns();
  const plain = (geometry: BufferGeometry, owner: number) => {
    buildings.push(geometry);
    plainRuns.add(geometry.getAttribute('position').count, owner);
  };
  const detail = (geometry: BufferGeometry, owner: number) => {
    detailed.push(geometry);
    detailRuns.add(geometry.getAttribute('position').count, owner);
  };
  const drawnAsStructure = structureOutlines(features);
  const plinths = { positions: [] as number[], seeds: [] as number[], runs: new OwnerRuns() };
  const roofStats = {
    shapes: {} as Record<string, number>,
    fallbacks: {} as Record<string, number>,
  };
  let groundCount = 0,
    buildingCount = 0;
  const surfaces = groundSurfaces();
  // TASK-274: elevators mapped only as nodes, a small shaft from the ground or their tower's.
  const { towers, shafts } = elevatorPoints(features, walk);
  const commercial = commercialLand(features);
  // TASK-543: how built up each building's neighbourhood is, for its street storey.
  const built = builtShare(
    features.flatMap((f) =>
      f.kind === 'area' && f.class === 'building' && f.rings[0] ? [footprint(f.rings[0])] : [],
    ),
  );
  for (const shaft of shafts) {
    if (!owns(shaft.rings[0]!)) continue;
    const base = terrain?.grid ? lowestGround(shaft.rings, terrain, true) : 0;
    const block = new ExtrudeGeometry(shape(shaft.rings), {
      depth: shaft.topM,
      bevelEnabled: false,
      steps: 1,
      curveSegments: 1,
    })
      .rotateX(-Math.PI / 2)
      .translate(0, base, 0);
    const owner = own();
    plain(paint(block, palette.context.building, palette.context.buildingEdge), owner);
    detail(
      elevatorShaft(shaft.rings, 0, shaft.topM, shaft.landings, palette).translate(0, base, 0),
      owner,
    );
  }
  const ordered = contextDrawOrder(features);
  // The land cover's edges (cover-edges.ts): each soft-edged area's band over its neighbours.
  const edges =
    groundMeshes && coverBands && !terrain?.grid ? yield* coverEdgesSteps(ordered) : undefined;
  yield 'cover edges';
  for (const feature of ordered) {
    // TASK-523 (Phase E): a few at a time, as the whole focus is built while the view draws.
    if (++stepped % 3 === 0) yield 'context';
    if (!groundFeature(feature)) continue;
    if (feature.class === 'city_wall' || feature.class === 'city_gate') {
      if (!owns(feature.line)) continue;
      const ring = strip(feature.line, -1, 1);
      const base = terrain?.grid ? lowestGround([ring], terrain, true) : 0;
      const owner = own(feature);
      for (const piece of wallPieces(feature, palette)) {
        piece.translate(0, base, 0);
        plain(piece.clone(), owner);
        detail(windowInfo(piece), owner);
      }
      continue;
    }
    if (feature.kind === 'area' && feature.class === 'building') {
      // A round outline its structure's shape draws (render/structures.ts).
      if (drawnAsStructure.has(feature)) continue;
      if (!owns(feature.rings[0]!)) continue;
      buildingCount++;
      // On terrain, the ground floor by the slope under the outline (footing.ts).
      const base = terrain?.grid ? buildingBase(feature.rings, terrain) : 0;
      const pieces = buildingPieces(feature);
      const { kind, outline } = outlineFacts(feature, pieces, commercial, built);
      const owner = own(feature);
      // TASK-521: its floodlight level (church-lights.ts).
      const flood = floodLevel(feature.sub, outline.heightM, outline.areaM2);
      // TASK-570: its design theme, where the city opts in (`context.themes`).
      const theme = themeOf(feature.architecture, themed);
      const facadeTheme = theme?.theme.facade && {
        row: themeRow(theme.id),
        facade: theme.theme.facade,
      };
      for (const piece of pieces) {
        ids.begin(pieceRef(feature, piece));
        const canopy = piece.sub === 'roof';
        const minimum = piece.minHeightM ?? (canopy ? 3 : 0);
        const landings =
          isElevator(piece) || towers.has(piece) ? elevatorLandings(piece.rings, walk) : undefined;
        const roofFeature = canopy
          ? {
              ...piece,
              minHeightM: minimum + 0.2,
              heightM: Math.max(
                piece.heightM ??
                  minimum +
                    0.2 +
                    (piece.roof?.heightM ??
                      (piece.roof?.levels !== undefined
                        ? piece.roof.levels * 3
                        : piece.roof && piece.roof.shape !== 'flat'
                          ? 2
                          : 0)),
                minimum + 0.2,
              ),
            }
          : piece;
        const roof = landings ? undefined : buildRoof(roofFeature);
        // TASK-554: a building's top is its roof's, the roof on its walls (roofs.ts roofPlan);
        // a canopy's block and an elevator's shaft keep their tagged tops.
        const total = !roof
          ? elevatorTopM(piece, landings!)
          : canopy
            ? tagTopM(piece)
            : roof.wallHeightM + roof.roofHeightM;
        // An outline extrudes from the ground; a part from its own minimum height.
        const low = piece === feature ? 0 : Math.min(minimum, total);
        const geometry = new ExtrudeGeometry(shape(piece.rings), {
          depth: total - low || 0.2,
          bevelEnabled: false,
          steps: 1,
          curveSegments: 1,
        }).rotateX(-Math.PI / 2);
        if (terrain?.grid || low) geometry.translate(0, base + low, 0);
        plain(paint(geometry, palette.context.building, palette.context.buildingEdge), owner);
        // Where the base stands over the ground, the walls of a piece standing on it go on down to
        // the ground as a plain plinth, all of them one geometry (`plinths`).
        if (terrain?.grid && !canopy && minimum <= 0) {
          const from = plinths.positions.length;
          plinthWalls(piece.rings, base, terrain, plinths.positions);
          ids.plinth(pieceRef(feature, piece), from, plinths.positions.length);
          plinths.seeds.length = plinths.positions.length / 3;
          plinths.seeds.fill(buildingSeed(feature), from / 3);
          plinths.runs.add((plinths.positions.length - from) / 3, owner);
        }
        if (!roof) {
          detail(
            elevatorShaft(piece.rings, low, total, landings!, palette).translate(0, base, 0),
            owner,
          );
          roofStats.shapes.flat = (roofStats.shapes.flat ?? 0) + 1;
          continue;
        }
        const wallColour = buildingColour(piece, palette, feature);
        const defaultRoof =
          roof.shape === 'flat' ? palette.buildings.flatRoof : palette.buildings.pitchedRoof;
        const roofColour = piece.roof?.colour
          ? mutedColour(piece.roof.colour, defaultRoof)
          : Object.hasOwn(palette.buildings.roofs, piece.roof?.material ?? '')
            ? palette.buildings.roofs[piece.roof!.material!]!
            : defaultRoof;
        // TASK-541: the roof's finish for the model city (roof-finish.ts), by the outline's seed;
        // churches and canopies keep the style's own roofs. Gables take the walls' seed.
        const seed = buildingSeed(feature);
        // TASK-544: its age guess, for a flat roof's greening and a new block's look. TASK-546: the
        // verdict the walls and the guessed roof share; a penthouse's roof terrace.
        const verdict = facadeTheme
          ? themedVerdict(buildingVerdict(outline, piece, region))
          : buildingVerdict(outline, piece, region);
        const terrace =
          piece === feature &&
          roof.shape === 'flat' &&
          penthouseOf(piece.rings, total, verdict.flats);
        const finish =
          canopy || Math.floor(kind) >= facadeKinds.church
            ? [kind]
            : finishFacade(
                kind,
                terrace
                  ? terraceFinish(piece.rings[0]!, seed)
                  : roofFinish(piece, roof.shape, region, seed, verdict.age, theme?.theme.roof),
              );
        const parts = [windowInfo(paint(roof.roof, roofColour), undefined, 0, finish)];
        const walls: BufferGeometry[] = [];
        // TASK-543: the walls' style; a part standing on another (raised off the ground) has no
        // street storey.
        const fk = Math.floor(kind);
        const style = wallStyle(
          outline,
          piece,
          piece !== feature && minimum > 1,
          region,
          fk >= facadeKinds.ribbon && fk <= facadeKinds.stone,
          verdict,
          facadeTheme,
        );
        if (canopy) roof.infill.dispose();
        else
          parts.push(
            windowInfo(
              paint(roof.infill, wallColour),
              undefined,
              buildingSeed(piece),
              [kind],
              style,
            ),
          );
        if (canopy) {
          // A thin slab, with a visible underside and no facade down to the ground.
          const slab = new ExtrudeGeometry(shape(piece.rings), {
            depth: 0.2,
            bevelEnabled: false,
            steps: 1,
            curveSegments: 1,
          })
            .rotateX(-Math.PI / 2)
            .translate(0, roof.wallHeightM - 0.2, 0);
          parts.push(windowInfo(paint(slab, roofColour), undefined, 0, [kind]));
        } else if (roof.wallHeightM > minimum)
          walls.push(paint(facade(piece, minimum, roof.wallHeightM, kind, style), wallColour));
        for (const part of parts) detail(floodlit(part, base, flood).translate(0, base, 0), owner);
        for (const wall of walls) detail(floodlit(wall, base, flood).translate(0, base, 0), owner);
        const flats = verdict.flats;
        roofs.push({
          outline: feature,
          piece,
          roof: roofFeature,
          base,
          topM: total,
          style,
          ...(flats && { flats }),
          wallM: roof.wallHeightM,
          office: fk >= facadeKinds.ribbon && fk <= facadeKinds.stone,
          verdict,
          ...(theme && { theme: theme.id }),
        });
        roofStats.shapes[roof.shape] = (roofStats.shapes[roof.shape] ?? 0) + 1;
        if (roof.fallbackReason)
          roofStats.fallbacks[roof.fallbackReason] =
            (roofStats.fallbacks[roof.fallbackReason] ?? 0) + 1;
      }
      ids.end();
      continue;
    }
    groundCount++;
    if (!groundMeshes) continue;
    let rings: Vec2[][], color: number;
    if (feature.kind === 'area') {
      rings = feature.rings;
      color = areaColour(feature, palette, true);
    } else {
      const width =
        feature.class === 'waterway'
          ? waterwayWidthM(feature)
          : feature.class === 'tram'
            ? 0.45
            : 0.7;
      rings = [
        [
          ...parallelOffset(feature.line, -width / 2),
          ...parallelOffset(feature.line, width / 2).reverse(),
        ],
      ];
      color = feature.class === 'waterway' ? palette.context.water : style.context[feature.class];
    }
    // Keep water above the aerodrome's place tint (-20 mm) and below airside paving.
    const lift =
      aerodrome && (feature.class === 'water' || feature.class === 'waterway') ? -0.018 : -0.025;
    let geometry: BufferGeometry = new ShapeGeometry(shape(rings), 1)
      .toNonIndexed()
      .rotateX(-Math.PI / 2)
      .translate(0, lift, 0);
    if (terrain?.grid) {
      if (feature.class === 'water') {
        geometry.translate(0, lowestGround(rings, terrain), 0);
      } else geometry = drape(geometry, terrain, lift);
    }
    const surfaceIndex = surfaceOf(feature);
    // TASK-523: the grain is laid by world position (`groundMaterial`), not by uv.
    if (geometry.getAttribute('uv')) geometry.deleteAttribute('uv');
    const axis = axisOf(feature);
    ground.push(paint(geometry, color));
    surfaces.add(geometry.getAttribute('position').count, surfaceIndex, axis);
    // Its band over its neighbours, right after it: over the areas drawn before, under those after.
    // Not on terrain, whose ground (`buildTerrainGround`) is one mesh cut by the areas.
    const band = edges?.bandsOf(feature);
    if (band) {
      const edge = band.getAttribute('coverEdge').array as Float32Array;
      band.deleteAttribute('coverEdge');
      ground.push(paint(band.translate(0, lift, 0), color));
      surfaces.add(edge.length, surfaceIndex, axis, edge);
    }
  }
  let plinth: BufferGeometry | null = null;
  if (plinths.positions.length) {
    plinth = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(plinths.positions, 3),
    );
    computeVertexNormals(plinth);
    paint(plinth, plinthColour(palette));
    const count = plinths.seeds.length;
    plinth.setAttribute('uv', new Float32BufferAttribute(new Float32Array(count * 2), 2));
    buildings.push(plinth.clone());
    plainRuns.append(plinths.runs);
    windowInfo(plinth, undefined, 0, [0, 0, 0, 1], plinthStyle);
    plinth.setAttribute('windowSeed', new Float32BufferAttribute(plinths.seeds, 1));
    detailed.push(plinth);
    detailRuns.append(plinths.runs);
  }
  yield 'context';
  const buildingRuns = ids.runs(plinth);
  const legacy = windowInfo(yield* mergedSteps(buildings));
  yield 'merge buildings';
  const details = yield* mergedSteps(detailed);
  yield 'merge details';
  const groundGeometry = surfaces.onto(yield* mergedSteps(ground));
  return {
    buildings: legacy,
    detailedBuildings: details,
    /** TASK-713: the colours both building geometries index (`colourIndex`). */
    palette: buildingPalette(
      [
        [legacy, plainRuns],
        [details, detailRuns],
      ],
      owners,
    ),
    roofs,
    roofStats,
    buildMs: performance.now() - start,
    buildingTriangles: {
      plain: legacy.getAttribute('position').count / 3,
      detailed: details.getAttribute('position').count / 3,
    },
    ground: groundGeometry,
    buildingCount,
    groundCount,
    /** TASK-712: the triangles of `buildings` and `detailedBuildings` each building drew. */
    buildingRuns,
  };
}

/** The ground pieces' per-vertex surface, land cover axis and band edge (`coverEdge`), set on the
 * merged ground rather than on each piece, which the merge would copy and drop (TASK-523). */
function groundSurfaces() {
  let runs = new Float64Array(3 * 256),
    count = 0,
    vertices = 0;
  const edges: { at: number; edge: Float32Array }[] = [];
  return {
    /** The next piece: its vertex count, surface index, axis, and band edge if a band. */
    add(n: number, surfaceIndex: number, axis: number, edge?: Float32Array) {
      if (3 * (count + 1) > runs.length) {
        const grown = new Float64Array(runs.length * 2);
        grown.set(runs);
        runs = grown;
      }
      runs[3 * count] = n;
      runs[3 * count + 1] = surfaceIndex;
      runs[3 * count + 2] = axis;
      count++;
      if (edge) edges.push({ at: vertices, edge });
      vertices += n;
    },
    onto(geometry: BufferGeometry) {
      const total = geometry.getAttribute('position').count;
      const surface = new Float32Array(total),
        axes = new Float32Array(total),
        edge = new Float32Array(total);
      for (let r = 0, at = 0; r < count; r++) {
        const n = runs[3 * r]!;
        surface.fill(runs[3 * r + 1]!, at, at + n);
        axes.fill(runs[3 * r + 2]!, at, at + n);
        at += n;
      }
      for (const band of edges) edge.set(band.edge, band.at);
      geometry.setAttribute('surfaceIndex', new Float32BufferAttribute(surface, 1));
      geometry.setAttribute('coverAxis', new Float32BufferAttribute(axes, 1));
      geometry.setAttribute('coverEdge', new Float32BufferAttribute(edge, 1));
      return geometry;
    },
  };
}

/** TASK-513: the context ground's surface index for open water: no grain (it draws as index 0),
 * and no snow lies on it (TASK-524's wet-snow.ts reads it with the colour): rivers, canals and
 * docks keep flowing or freeze dark, and snow on lake ice is beyond this view. 7, after the model
 * city's land use (5 and 6). */
const waterSurface = 7;
const isWater = (feature: ContextFeature) =>
  feature.class === 'water' || feature.class === 'waterway';
/** Residential land: the model city's lawn where open, paving where built up (style-looks.ts). */
export const residentialSurface = 5;
const hardLanduse = ['commercial', 'retail', 'industrial', 'railway', 'construction', 'substation'];

/** A context feature's `surfaceIndex`: its grain (`GRAIN_SURFACES`), 5 and 6 for residential and
 * hard land use (the model city's ground; Standard draws them plain), 7 for open water; from
 * `COVER_SURFACE` up, a land cover kind (land-cover.ts), drawn procedurally along its area's long
 * axis (`axisOf`). */
function surfaceOf(feature: ContextFeature) {
  if (isWater(feature)) return waterSurface;
  const cover = feature.kind === 'area' ? landCoverOf(feature) : undefined;
  if (cover) return COVER_SURFACE + cover.index;
  const surface = feature.kind === 'area' ? groundSurface(feature) : undefined;
  if (surface) return GRAIN_SURFACES.indexOf(surface) + 1;
  if (feature.kind !== 'area' || feature.class !== 'landuse') return 0;
  return hardLanduse.includes(feature.sub ?? '')
    ? 6
    : feature.sub === 'residential'
      ? residentialSurface
      : 0;
}

/** The `coverAxis` of a context feature: its land cover area's (`coverAxisAttribute`), else 0. */
const axisOf = (feature: ContextFeature) =>
  feature.kind === 'area' && landCoverOf(feature) ? coverAxisAttribute(feature) : 0;

/** The surfaces with a grain of their own, in their `surfaceIndex` order from 1 (0: none). A
 * surface added here gets a layer of `groundGrains` and its mipmaps with no other change; its
 * `surfaceIndex` must then be its place here, below the model city's land use (5 and 6) and open
 * water (7), which take no grain. */
const GRAIN_SURFACES: readonly Surface[] = ['grass', 'meadow', 'forest', 'pavement'];
const GRAIN_LAYERS = GRAIN_SURFACES.length + 1;

/** The context ground's grains, 64 x 64 texels a layer (none, then `GRAIN_SURFACES`), 2.56 m a
 * repeat. TASK-523: a texture array mipmapped layer by layer (no tile bleeds into the next, and
 * each repeats on its own), so far off a grain is its mean shade rather than a speckle that crawls
 * as the camera moves; close up it is sampled texel by texel as before. One for every ground. */
let grains: DataArrayTexture | undefined;
function groundGrains() {
  if (grains) return grains;
  const pixels = new Uint8Array(64 * 64 * 4 * GRAIN_LAYERS).fill(255);
  GRAIN_SURFACES.forEach((surface, i) => pixels.set(surfaceGrain(surface), (i + 1) * 64 * 64 * 4));
  grains = new DataArrayTexture(pixels, 64, 64, GRAIN_LAYERS);
  grains.format = RGBAFormat;
  grains.wrapS = grains.wrapT = RepeatWrapping;
  // Texel by texel within each level, as before, blended between levels.
  grains.magFilter = NearestFilter;
  grains.minFilter = NearestMipmapLinearFilter;
  grains.generateMipmaps = true;
  grains.colorSpace = SRGBColorSpace;
  grains.needsUpdate = true;
  return grains;
}

/** One ordered context mesh, with five repeatable grains (`groundGrains`) and one draw call.
 * `farGreen` (TASK-523, a place built round the camera): grass seen from kilometres away gives
 * way to the palette's own green, as on the 2D map; its lush green reads as lime there. */
export function groundMaterial(farGreen = false) {
  const material = new MeshLambertMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  setGroundTier(material, groundTier.context);
  // Its land cover bands blend in the drawn styles too (style-pass.ts `coverBlend`).
  material.userData.coverBands = true;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, grassUniforms, coverUniforms(), {
      groundGrains: { value: groundGrains() },
    });
    shader.vertexShader =
      'attribute float surfaceIndex, coverAxis, coverEdge; varying float vSurfaceIndex, vCoverEdge; flat varying float vCoverAxis; varying vec2 vGroundXZ;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvSurfaceIndex = surfaceIndex;\nvCoverAxis = coverAxis;\nvCoverEdge = coverEdge;\nvGroundXZ = (modelMatrix * vec4(transformed, 1.0)).xz;',
      );
    // Land cover, lawns and meadows: procedural (land-cover.ts, grass.ts) in their own colour, so
    // the map's light and dark palettes hold; the other surfaces their grain.
    shader.fragmentShader =
      '#define CF_SURFACES\nvarying float vSurfaceIndex, vCoverEdge; flat varying float vCoverAxis; varying vec2 vGroundXZ;\n' +
      'uniform sampler2DArray groundGrains;\n' +
      grassGlsl +
      coverGlsl +
      '\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        // The grain's gradients outside the branch, where neighbouring pixels may take the other;
        // halved, so up to two texels a pixel it is drawn texel by texel as before (the near
        // look) and the mipmaps take over beyond.
        `vec2 grainUv = vGroundXZ / 2.56, grainDx = 0.5 * dFdx(grainUv), grainDy = 0.5 * dFdy(grainUv);
        // A land cover band (cover-edges.ts) fades out over its neighbour.
        diffuseColor.a *= cfCoverFade(vCoverEdge, vGroundXZ);
        // Land cover (land-cover.ts): its colour, over the place's grass for a grassy kind, and its
        // pattern; a lawn or meadow of no kind, the grass in its colour.
        if (vSurfaceIndex > ${COVER_SURFACE - 0.5} || (vSurfaceIndex > 0.5 && vSurfaceIndex < 2.5)) {
          vec3 g = vSurfaceIndex > ${COVER_SURFACE - 0.5}
            ? cfCoverGround(diffuseColor.rgb, vSurfaceIndex, vGroundXZ, vCoverAxis)
            : grassTinted(diffuseColor.rgb, vGroundXZ, step(1.5, vSurfaceIndex));
          diffuseColor.rgb = ${
            farGreen
              ? 'mix(g, diffuseColor.rgb, smoothstep(3.0, 12.0, length(fwidth(vGroundXZ))))'
              : 'g'
          };
        } else
          // Across, 63 of the 64 texels as the atlas before (the same texels close up).
          diffuseColor *= textureGrad(groundGrains, vec3((fract(grainUv.x) * 63.0 + 0.5) / 64.0, fract(grainUv.y), vSurfaceIndex > ${GRAIN_LAYERS - 0.5} ? 0.0 : vSurfaceIndex), grainDx * vec2(63.0 / 64.0, 1.0), grainDy * vec2(63.0 / 64.0, 1.0));`,
      );
  };
  if (farGreen) material.customProgramCacheKey = () => 'far-green';
  return material;
}

/** The terrain ground's material (`groundMaterial`) blends its land cover bands (`terrainBands`)
 * over the ground under them when it is opaque too: NormalBlending's factors, which three drops for
 * an opaque material. The ground itself has alpha 1, so it draws as unblended; the drawn styles'
 * copies do not blend (style-pass.ts). */
export function blendBands(material: Material) {
  material.blending = CustomBlending;
  material.blendSrc = SrcAlphaFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = OneMinusSrcAlphaFactor;
}

/** The ground areas the terrain's ground is split by (`buildTerrainGround`), in draw order: each
 * ground feature but the buildings and city walls, a line as a ribbon of its width, its rings wound
 * outer positive, in its colour, surface (`surfaceOf`) and axis (`axisOf`), and whether steep
 * ground in it turns to wooded bank (residential land). */
export function terrainGroundAreas(
  features: readonly ContextFeature[],
  palette: MapPalette = mapPalettes.light,
) {
  return contextDrawOrder(features).flatMap((feature) => {
    if (!groundFeature(feature)) return [];
    if (
      feature.class === 'building' ||
      feature.class === 'city_wall' ||
      feature.class === 'city_gate'
    )
      return [];
    let rings: Vec2[][];
    if (feature.kind === 'area') rings = feature.rings;
    else {
      const width =
        feature.class === 'waterway'
          ? waterwayWidthM(feature)
          : feature.class === 'tram'
            ? 0.45
            : 0.7;
      rings = [
        [
          ...parallelOffset(feature.line, -width / 2),
          ...parallelOffset(feature.line, width / 2).reverse(),
        ],
      ];
    }
    rings = rings.map((ring, i) => (areaD(ring) > 0 === (i === 0) ? ring : [...ring].reverse()));
    const colour =
      feature.kind === 'area'
        ? areaColour(feature, palette, true)
        : feature.class === 'waterway'
          ? palette.context.water
          : style.context[feature.class];
    // As the flat ground's surfaces, so the lawns and grains are the same on terrain.
    const surface = surfaceOf(feature);
    const bank = surface === residentialSurface;
    return [{ feature, rings, color: new Color(colour), surface, axis: axisOf(feature), bank }];
  });
}

/** Split the shared terrain by context boundaries, keeping one colour pass and exact heights. */
export function buildTerrainGround(
  ground: BufferGeometry,
  features: readonly ContextFeature[],
  palette: MapPalette = mapPalettes.light,
  /** Steep open ground turns to wooded bank (`slopeCover`); not on an earthwork's slope (rail.ts),
   * which draws as the ground it borders. */
  banks = true,
) {
  const areas = terrainGroundAreas(features, palette);
  // The land cover's edges (cover-edges.ts), cut with the ground they lie over.
  const bands = terrainBands(areas.map((area) => area.feature));
  const ring = { array: new Float64Array(2 * MOST_GROUND_POINTS), size: 0 };
  // TASK-201/514: a ground triangle no edge of an area touches is wholly inside or outside it
  // and needs no clipping (Freiburg's 190,000 triangles took 14 s clipped each).
  const prepared = prepareAreas(areas.map((area) => area.rings));
  // TASK-523: typed lists, outside the JS heap (a city's ground is millions of vertices).
  // One list for both grounds, each vertex marked covered (by an area or a band) or not: the
  // transparent ground over the tiles is the covered triangles, sharing the opaque's vertices.
  const opaque = {
    positions: new Floats(),
    colors: new Floats(),
    normals: new Floats(),
    surfaces: new Floats(),
    axes: new Floats(),
    edges: new Floats(),
    covered: new Floats(),
  };
  const p = ground.getAttribute('position'),
    n = ground.getAttribute('normal');
  const count = ground.index?.count ?? p.count;
  const background = new Color(palette.background);
  const green = new Color(palette.context.green);
  for (let i = 0; i < count; i += 3) {
    const ids = [0, 1, 2].map((j) => ground.index?.getX(i + j) ?? i + j);
    const vertices = ids.map((j) => ({ x: p.getX(j), y: p.getZ(j), h: p.getY(j) }));
    const [a, b, c] = vertices as [
      (typeof vertices)[number],
      (typeof vertices)[number],
      (typeof vertices)[number],
    ];
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (steep(a, b, c, det)) {
      // Vertical excavation banks must survive the planar context overlay pass. TASK-514: so
      // must banks a few centimetres off the vertical, whose clipped pieces took their heights
      // from a near-singular plane (spikes hundreds of metres tall in Freiburg).
      const color = new Color(palette.context.buildingEdge);
      for (const j of ids) {
        opaque.positions.push(p.getX(j), p.getY(j), p.getZ(j));
        opaque.colors.push(color.r, color.g, color.b);
        opaque.normals.push(n.getX(j), n.getY(j), n.getZ(j));
        opaque.surfaces.push(0);
        opaque.axes.push(0);
        opaque.edges.push(0);
        opaque.covered.push(1);
      }
      continue;
    }
    const triangle = vertices.map(({ x, y }) => ({ x, y }));
    if (areaD(triangle) < 0) triangle.reverse();
    const whole = triangle;
    let pieces = [triangle];
    // Open ground and residential land on a steep slope turn to wooded bank (slopes.ts), by
    // each vertex's normal so the edge follows the ground rather than its triangles.
    const tint = new Color();
    // The corners' normals, for each point's (by its place in the triangle).
    const n0x = n.getX(ids[0]!),
      n0y = n.getY(ids[0]!),
      n0z = n.getZ(ids[0]!),
      n1x = n.getX(ids[1]!),
      n1y = n.getY(ids[1]!),
      n1z = n.getZ(ids[1]!),
      n2x = n.getX(ids[2]!),
      n2y = n.getY(ids[2]!),
      n2z = n.getZ(ids[2]!);
    const put = (
      x: number,
      y: number,
      color: Color,
      covered: boolean,
      surface: number,
      bank: boolean,
      axis: number,
      edge: number,
    ) => {
      const u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / det;
      const w = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / det;
      const h = a.h + u * (b.h - a.h) + w * (c.h - a.h);
      const nx = n0x * (1 - u - w) + n1x * u + n2x * w,
        ny = n0y * (1 - u - w) + n1y * u + n2y * w,
        nz = n0z * (1 - u - w) + n1z * u + n2z * w;
      tint.copy(color);
      if (bank && banks) tint.lerp(green, slopeCover(ny / Math.hypot(nx, ny, nz)));
      opaque.positions.push3(x, h, y);
      opaque.colors.push3(tint.r, tint.g, tint.b);
      opaque.surfaces.push1(surface);
      opaque.axes.push1(axis);
      opaque.normals.push3(nx, ny, nz);
      opaque.edges.push1(edge);
      opaque.covered.push1(covered ? 1 : 0);
    };
    const emit = (
      paths: Vec2[][],
      color: Color,
      covered: boolean,
      surface = 0,
      bank = false,
      axis = 0,
      level = -1,
    ) => {
      // Near a band (`terrainBands`): each convex part, and the bands of the areas drawn after
      // it over theirs, each band right after the ground it covers; the vertices keep this
      // order to the GPU. A convex piece is split whole, not by its triangles, so its band is
      // one part rather than one a triangle.
      const part = (
        points: Float64Array,
        m: number,
        edge: Float64Array | undefined,
        owner: number,
      ) => {
        const over = edge && areas[owner]!;
        for (let i = 1; i + 1 < m; i++)
          for (const v of [0, i, i + 1])
            if (over)
              put(
                points[2 * v]!,
                points[2 * v + 1]!,
                over.color,
                true,
                over.surface,
                false,
                over.axis,
                edge[v]!,
              );
            else put(points[2 * v]!, points[2 * v + 1]!, color, covered, surface, bank, axis, 0);
      };
      if (banded && paths.length === 1 && convexRing(paths[0]!, ring)) {
        bands.split(ring.array, ring.size, level, part);
        return;
      }
      // The whole triangle, wound as triangulating it would wind it.
      for (const triangle of paths.length === 1 && paths[0] === whole
        ? [[...whole]]
        : triangulate(paths)) {
        const [p, q, r] = triangle.reverse() as [Vec2, Vec2, Vec2];
        if (!banded) {
          for (const v of [p, q, r]) put(v.x, v.y, color, covered, surface, bank, axis, 0);
          continue;
        }
        ring.array.set([p.x, p.y, q.x, q.y, r.x, r.y]);
        bands.split(ring.array, 3, level, part);
      }
    };
    const minX = Math.min(a.x, b.x, c.x),
      minY = Math.min(a.y, b.y, c.y),
      maxX = Math.max(a.x, b.x, c.x),
      maxY = Math.max(a.y, b.y, c.y);
    const banded = bands.any && bands.gather(minX, minY, maxX, maxY);
    const nearby = prepared.near(minX, minY, maxX, maxY).reverse();
    const crossing = nearby.length ? prepared.crossing(triangle) : undefined;
    const centre = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
    for (const j of nearby) {
      const area = areas[j]!;
      if (!crossing!.has(j)) {
        if (!prepared.contains(j, centre)) continue;
        emit(pieces, area.color, true, area.surface, area.bank, area.axis, j);
        pieces = [];
        break;
      }
      const rings = cropRings(area.rings, minX, minY, maxX, maxY);
      emit(
        booleanOpD(ClipType.Intersection, pieces, rings, FillRule.NonZero, 5),
        area.color,
        true,
        area.surface,
        area.bank,
        area.axis,
        j,
      );
      pieces = booleanOpD(ClipType.Difference, pieces, rings, FillRule.NonZero, 5);
      if (!pieces.length) break;
    }
    // Open ground draws as residential land does: in the model city a lawn where it is not built
    // up, as the flat ground's base is (style-looks.ts `openGround`).
    emit(pieces, background, false, residentialSurface, true);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(opaque.positions.array(), 3));
  geometry.setAttribute('color', new BufferAttribute(opaque.colors.array(), 3));
  geometry.setAttribute('normal', new BufferAttribute(opaque.normals.array(), 3));
  // TASK-513: open water's surface index keeps snow off it (wet-snow.ts).
  geometry.setAttribute('surfaceIndex', new BufferAttribute(opaque.surfaces.array(), 1));
  // Land cover's patterns run along its area's long axis (`groundMaterial`).
  geometry.setAttribute('coverAxis', new BufferAttribute(opaque.axes.array(), 1));
  // The bands' fade over the ground they cover (`cfCoverFade`). mergeVertices keeps the
  // triangles' order, and so does the transparent ground's index: each band draws after its
  // ground.
  if (bands.any) geometry.setAttribute('coverEdge', new BufferAttribute(opaque.edges.array(), 1));
  const merged = mergeVertices(geometry);
  geometry.dispose();
  const covered = opaque.covered.array(),
    index = merged.index!.array;
  let kept = 0;
  for (let t = 0; t < covered.length; t += 3) if (covered[t]) kept += 3;
  const coveredIndex = new (index.constructor as Uint32ArrayConstructor)(kept);
  for (let t = 0, k = 0; t < covered.length; t += 3)
    if (covered[t]) {
      coveredIndex[k++] = index[t]!;
      coveredIndex[k++] = index[t + 1]!;
      coveredIndex[k++] = index[t + 2]!;
    }
  const transparent = new BufferGeometry();
  for (const [name, attribute] of Object.entries(merged.attributes))
    transparent.setAttribute(name, attribute);
  transparent.setIndex(new BufferAttribute(coveredIndex, 1));
  return { opaque: merged, transparent };
}

/** Whether `path` (a ring, closed or not) is convex, of at most `MOST_GROUND_POINTS` points; if so,
 * its points into `ring`, wound as the terrain ground's triangles (clockwise in x, y). */
function convexRing(path: Vec2[], ring: { array: Float64Array; size: number }) {
  let m = path.length;
  if (m > 1 && path[0]!.x === path[m - 1]!.x && path[0]!.y === path[m - 1]!.y) m--;
  if (m < 3 || m > MOST_GROUND_POINTS) return false;
  let sign = 0;
  for (let i = 0; i < m; i++) {
    const p = path[i]!,
      q = path[(i + 1) % m]!,
      r = path[(i + 2) % m]!;
    const turn = (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
    if (Math.abs(turn) < 1e-9) continue;
    if (sign && Math.sign(turn) !== sign) return false;
    sign = Math.sign(turn);
  }
  if (!sign) return false;
  for (let i = 0; i < m; i++) {
    const p = path[sign > 0 ? m - 1 - i : i]!;
    ring.array[2 * i] = p.x;
    ring.array[2 * i + 1] = p.y;
  }
  ring.size = m;
  return true;
}
