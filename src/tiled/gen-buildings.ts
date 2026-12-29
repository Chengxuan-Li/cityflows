import {
  Color,
  MeshBasicMaterial,
  type BufferGeometry,
  type InstancedMesh,
  type Mesh,
} from 'three';
import type { Vec2 } from '../geo/vec2';
import { inFocus, type Focus } from '../render/focus';
import { mapPalettes } from '../render/style';
import { withoutStructureOutlines } from '../render/structures';
import { buildContextSteps } from '../render3d/context';
import { smoothFacadeNormals } from '../render3d/facade-normals';
import { guessedRoofs } from '../render3d/guessed-roofs';
import type { RoofRegion } from '../render3d/roof-finish';
import { rooftopProps } from '../render3d/rooftops';
import { finish } from '../render3d/steps';
import { createTerrain, type Terrain } from '../render3d/terrain';
import type { BuildingPart, ContextAreaFeature, ContextFeature } from '../schema/city';
import {
  decodeFacts,
  decodeFootprints,
  type BuildingFacts,
  type FactsFile,
  type FootprintsFile,
} from './facts';
import { decodeTiled, encodeTiled, gunzip, type TiledArray } from './format';
import { decodeTile3d, encodeTile3d, TILE3D_KIND } from './geometry3d';
import { decodeLayerTile, encodeLayerTile } from './layers/format';
import { withoutCanvas } from './layers/roofs/build';
import { PROP_SETS, propSetOf } from './layers/roofs/props';
import type { HeightsExtra } from './layers/terrain/heights';
import type { LayerTile, LayerTileContent } from './layers/tile';
import type { DecodedTile3d } from './tile-protocol';

/**
 * TASK-714 (a test; docs/decisions/2026-12-29-split-variant.md): a near block's buildings made in
 * the browser from TASK-712's facts and footprints, as the bake makes them (bench/tiles-build-3d.ts
 * `buildTile3d` for the near tile's `detailedBuildings` and its ref table, layers/roofs/build.ts
 * `roofsTile` for the `roofs` layer's guessed roofs and props), on the pack's own terrain (its
 * `terrain-heights` tiles). Pure: the worker (gen-worker.ts) runs it, and so do the tests.
 *
 * What the bake had and the facts do not carry (the note lists what differs because of it): the
 * other context features (land use for the facade kinds, structure points for the round outlines
 * they draw, weirs for the works buildings, elevator nodes and the walk graph, footbridge
 * canopies), buildings and parts without a ref, and the ground graded for the roads (the heights
 * tiles hold the survey's grid).
 */

export const GEN_REQUEST_KIND = 'cityflows-gen-request';

/** What a block's generation is given besides its files. */
export interface GenHeader {
  /** The block's place on the release's z15 grid, and its corner and side, scene metres. */
  block: { x: number; y: number };
  corner: { x: number; z: number };
  sizeM: number;
  region: RoofRegion;
  sun: 1 | -1;
  /** The z16 keys (`<x>-<y>`) whose facts and footprints come with it, and the heights tiles. */
  facts: string[];
  heights: string[];
}

/** A block's input: the facts and footprints of its z16 tiles and those round it, and the heights
 * blocks under its focus. */
export interface GenInput extends Omit<GenHeader, 'facts' | 'heights'> {
  facts: FactsFile[];
  footprints: FootprintsFile[];
  heights: (HeightsExtra & { h: Int16Array })[];
  /** Other context features the buildings are built beside (land use, structure points, weirs,
   * elevator nodes), where a caller has them; the page has none (the note measures what they
   * change). */
  context?: ContextFeature[];
}

/** What a block's generation gives: the near tile's `detailedBuildings` with its ref table, and
 * the roofs layer's tile, decoded as the shipped ones are; the counts and the stages' ms. */
export interface GenResult {
  near: DecodedTile3d | null;
  roofs: LayerTile | null;
  counts: { buildings: number; features: number; triangles: number; roofs: number };
  ms: Record<string, number>;
}

const now = () => globalThis.performance?.now() ?? Date.now();
/** How far beyond its block a block's build looks (render/focus.ts `TILE_MARGIN_M`). */
const MARGIN_M = 250;

/** The building outlines (with their parts) the facts and footprints describe, as the City
 * stores them: the values, sources and others the facts copied, the rings from the footprints.
 * In ref order, the parts of an outline in theirs. Objects without a footprint are left out. */
export function featuresOf(
  facts: readonly FactsFile[],
  footprints: readonly FootprintsFile[],
): ContextAreaFeature[] {
  const rings = new Map<string, Vec2[][]>();
  for (const file of footprints)
    for (const f of file.footprints)
      rings.set(
        f.ref,
        f.rings.map((r) => {
          const ring: Vec2[] = [];
          for (let i = 0; i < r.length; i += 2) ring.push({ x: r[i]!, y: r[i + 1]! });
          return ring;
        }),
      );
  const fields = (o: BuildingFacts) => {
    const values = structuredClone(o.values);
    // `name` has no slot in the schema's areas (facts.ts).
    delete values.name;
    return {
      ...values,
      ...(o.sources && { sources: structuredClone(o.sources) }),
      ...(o.others && { others: structuredClone(o.others) }),
      ref: o.ref,
    };
  };
  const outlines = new Map<string, ContextAreaFeature>();
  const parts: BuildingFacts[] = [];
  for (const file of facts)
    for (const o of file.objects) {
      if (o.class !== 'building') continue;
      if (o.parent !== undefined) parts.push(o);
      else if (rings.has(o.ref) && !outlines.has(o.ref))
        outlines.set(o.ref, {
          kind: 'area',
          class: 'building',
          rings: rings.get(o.ref)!,
          ...fields(o),
        });
    }
  for (const o of parts.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))) {
    const outline = outlines.get(o.parent!);
    const own = rings.get(o.ref);
    if (!outline || !own) continue;
    const part: BuildingPart = { rings: own, ...fields(o) };
    (outline.parts ??= []).push(part);
  }
  return [...outlines.values()].sort((a, b) => (a.ref! < b.ref! ? -1 : 1));
}

/**
 * The terrain the heights blocks describe (layers/terrain/heights.ts: blocks of one grid's nodes,
 * Int16 decimetres over its `baseM`): one grid over their union, sampled as render3d/terrain.ts
 * `createTerrain` samples the whole grid. Blocks of another lattice or base (another pack's grid)
 * are left out; a node no block holds takes the nearest held node of its row, else of its column.
 * Null without blocks.
 */
export function terrainOf(blocks: readonly (HeightsExtra & { h: Int16Array })[]): Terrain | null {
  const first = blocks[0];
  if (!first) return null;
  const { cellM, baseM } = first;
  const steps = (v: number) => Math.round(v / cellM);
  const aligned = (v: number) => Math.abs(v / cellM - Math.round(v / cellM)) < 1e-6;
  const mine = blocks.filter(
    (b) =>
      b.cellM === cellM &&
      b.baseM === baseM &&
      aligned(b.originM.x - first.originM.x) &&
      aligned(b.originM.y - first.originM.y),
  );
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const b of mine) {
    x0 = Math.min(x0, b.originM.x);
    y0 = Math.min(y0, b.originM.y);
    x1 = Math.max(x1, b.originM.x + (b.cols - 1) * cellM);
    y1 = Math.max(y1, b.originM.y + (b.rows - 1) * cellM);
  }
  // The union's corner is one of the blocks' own corners (no arithmetic on it).
  const origin = {
    x: mine.find((b) => b.originM.x === x0)!.originM.x,
    y: mine.find((b) => b.originM.y === y0)!.originM.y,
  };
  const cols = steps(x1 - x0) + 1,
    rows = steps(y1 - y0) + 1;
  const heights = new Float64Array(cols * rows).fill(NaN);
  for (const b of mine) {
    const c0 = steps(b.originM.x - x0),
      r0 = steps(b.originM.y - y0);
    for (let r = 0; r < b.rows; r++)
      for (let c = 0; c < b.cols; c++)
        heights[(r0 + r) * cols + c0 + c] = b.h[r * b.cols + c]! / 10;
  }
  fillGaps(heights, cols, rows);
  // The grid's fields createTerrain reads (its heights given decoded; no source named).
  const grid = {
    source: 'terrain-heights',
    originM: origin,
    cellM,
    cols,
    rows,
    baseM,
    heights: '',
  };
  return createTerrain(grid, [], heights);
}

/** The nodes no block held (NaN): the nearest held one along the row, then along the column. */
function fillGaps(h: Float64Array, cols: number, rows: number) {
  const along = (start: number, count: number, step: number) => {
    let last = NaN;
    const gaps: number[] = [];
    for (let k = 0; k < count; k++) {
      const i = start + k * step;
      if (Number.isNaN(h[i]!)) {
        if (Number.isNaN(last)) gaps.push(i);
        else h[i] = last;
      } else {
        last = h[i]!;
        for (const g of gaps) h[g] = last;
        gaps.length = 0;
      }
    }
  };
  for (let r = 0; r < rows; r++) along(r * cols, cols, 1);
  for (let c = 0; c < cols; c++) along(c, rows, cols);
  for (let i = 0; i < h.length; i++) if (Number.isNaN(h[i]!)) h[i] = 0;
}

/** The middle of a ring's box. */
const boxOf = (ring: readonly Vec2[]) => {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
};

/** The roof props' instances (layers/roofs/build.ts `propInstances`, which the layer keeps to
 * itself): per shape, each instance's matrix (three columns and its translation from the tile's
 * corner) and its colour (sRGB bytes). */
function propInstances(meshes: InstancedMesh[], origin: { x: number; z: number }) {
  const out: NonNullable<LayerTileContent['instances']> = {};
  const colour = new Color();
  for (const mesh of meshes) {
    const set = propSetOf(mesh.geometry);
    if (!set) throw new Error('gen: a rooftop prop of an unknown shape');
    const n = mesh.count;
    if (!n) continue;
    const matrix = new Float32Array(n * 12),
      colours = new Uint8Array(n * 3);
    const m = mesh.instanceMatrix.array,
      c = mesh.instanceColor?.array;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 9; k++) matrix[i * 12 + k] = m[i * 16 + k + Math.floor(k / 3)]!;
      matrix[i * 12 + 9] = m[i * 16 + 12]! - origin.x;
      matrix[i * 12 + 10] = m[i * 16 + 13]!;
      matrix[i * 12 + 11] = m[i * 16 + 14]! - origin.z;
      if (c) colour.fromArray(c, i * 3);
      else colour.set(0xffffff);
      const hex = colour.getHex();
      colours[i * 3] = (hex >> 16) & 255;
      colours[i * 3 + 1] = (hex >> 8) & 255;
      colours[i * 3 + 2] = hex & 255;
    }
    out[set] = { matrix: { array: matrix, itemSize: 12 }, colour: { array: colours, itemSize: 3 } };
  }
  return out;
}

/** The block's buildings (`detailedBuildings` and its ref table) and its roofs layer tile, as
 * encoded files (before gzip), from its input. */
export function generateBlock(
  input: GenInput,
  ms: Record<string, number> = {},
  /** The ground the buildings stand on; by default the heights blocks' (`terrainOf`). */
  ground?: Terrain,
) {
  let t = now();
  const lap = (name: string) => {
    const t1 = now();
    ms[name] = (ms[name] ?? 0) + t1 - t;
    t = t1;
  };
  const { corner, sizeM } = input;
  const own = { minX: corner.x, minY: corner.z, maxX: corner.x + sizeM, maxY: corner.z + sizeM };
  const focus: Focus = {
    minX: own.minX - MARGIN_M,
    minY: own.minY - MARGIN_M,
    maxX: own.maxX + MARGIN_M,
    maxY: own.maxY + MARGIN_M,
    centre: { x: (own.minX + own.maxX) / 2, y: (own.minY + own.maxY) / 2 },
    own,
  };
  // What the block's buildings are built beside: the outlines meeting its focus (focus.ts
  // `focusSource`, by the box of the first ring).
  const features: ContextFeature[] = [
    ...featuresOf(input.facts, input.footprints).filter((f) => {
      const b = boxOf(f.rings[0]!);
      return (
        b.minX <= focus.maxX && b.maxX >= focus.minX && b.minY <= focus.maxY && b.maxY >= focus.minY
      );
    }),
    ...(input.context ?? []),
  ];
  const terrain = ground ?? terrainOf(input.heights) ?? undefined;
  lap('features');
  const owns = (points: readonly Vec2[]) => inFocus(focus, points);
  // As the near build makes them (geometry.ts `buildMapContextSteps` with the tile's focus).
  const context = finish(
    buildContextSteps(
      features,
      terrain,
      false,
      mapPalettes.light,
      undefined,
      false,
      input.region,
      false,
      true,
      owns,
    ),
  );
  lap('context');
  const detailed = context.detailedBuildings;
  context.buildings.dispose();
  context.ground.dispose();
  let near: Uint8Array | null = null;
  if (detailed.getAttribute('position')?.count) {
    smoothFacadeNormals(detailed);
    near = encodeTile3d(
      TILE3D_KIND,
      [input.block.x, input.block.y],
      corner,
      { detailedBuildings: detailed },
      [],
      context.buildingRuns,
    ).bytes;
  }
  const triangles = (detailed.getAttribute('position')?.count ?? 0) / 3;
  detailed.dispose();
  lap('encode near');
  // As the roofs layer makes them (layers/roofs/build.ts `roofsTile`).
  const outlines = features.filter(
    (f) => f.kind === 'area' && f.class === 'building' && owns(f.rings[0]!),
  );
  const material = new MeshBasicMaterial();
  const guessed = guessedRoofs(
    context.roofs,
    outlines,
    focus.centre,
    Infinity,
    material,
    input.region,
    input.sun,
  );
  lap('roofs');
  const props = withoutCanvas(() =>
    rooftopProps(
      withoutStructureOutlines(guessed.kept, features),
      (rings) => {
        let base = Infinity;
        for (const p of rings[0] ?? []) base = Math.min(base, terrain?.groundAt(p.x, p.y) ?? 0);
        return Number.isFinite(base) ? base : 0;
      },
      focus.centre,
      Infinity,
      false,
      { region: input.region, sun: input.sun, roofs: guessed.roofInfo },
    ),
  );
  lap('props');
  const roofMesh = guessed.group.children[0] as Mesh | undefined;
  if (roofMesh) smoothFacadeNormals(roofMesh.geometry as BufferGeometry);
  const instances = propInstances(props.group.children as InstancedMesh[], corner);
  const content: LayerTileContent = {
    ...(roofMesh && { meshes: { roofs: roofMesh.geometry } }),
    instances,
    extra: {
      roofs: guessed.count,
      accessories: guessed.accessories,
      props: Object.fromEntries(
        PROP_SETS.map((s) => [s, (instances[s]?.matrix?.array.length ?? 0) / 12]),
      ),
    },
  };
  const roofs =
    content.meshes || Object.keys(instances).length
      ? (encodeLayerTile('roofs', `${input.block.x}_${input.block.y}`, corner, content)?.bytes ??
        null)
      : null;
  props.dispose();
  guessed.dispose();
  material.dispose();
  lap('encode roofs');
  return {
    near,
    roofs,
    counts: {
      buildings: outlines.length,
      features: features.length,
      triangles,
      roofs: guessed.count,
    },
  };
}

/** A block's request as one file of the container (format.ts): the header, and each facts,
 * footprints and heights file as its gzipped bytes. */
export function encodeGenRequest(
  header: Omit<GenHeader, 'facts' | 'heights'>,
  files: {
    facts: Record<string, { facts: Uint8Array; footprints: Uint8Array }>;
    heights: Record<string, Uint8Array>;
  },
): Uint8Array {
  const arrays: Record<string, TiledArray> = {};
  for (const [key, f] of Object.entries(files.facts)) {
    arrays[`facts:${key}`] = f.facts;
    arrays[`footprints:${key}`] = f.footprints;
  }
  for (const [key, gz] of Object.entries(files.heights)) arrays[`heights:${key}`] = gz;
  const meta: GenHeader = {
    ...header,
    facts: Object.keys(files.facts),
    heights: Object.keys(files.heights),
  };
  return encodeTiled(GEN_REQUEST_KIND, meta, arrays);
}

/** A request's input, its files gunzipped and checked (facts.ts, layers/format.ts). */
export async function decodeGenRequest(bytes: Uint8Array): Promise<GenInput> {
  const file = decodeTiled<GenHeader>(bytes);
  if (file.kind !== GEN_REQUEST_KIND) throw new Error(`Not a ${GEN_REQUEST_KIND}: ${file.kind}`);
  const { facts: keys, heights: heightKeys, ...header } = file.meta;
  const blob = (name: string) => file.arrays[name] as Uint8Array;
  const facts = await Promise.all(keys.map((k) => decodeFacts(blob(`facts:${k}`))));
  const footprints = await Promise.all(
    keys.map((k, i) => decodeFootprints(blob(`footprints:${k}`), facts[i])),
  );
  const heights = await Promise.all(
    heightKeys.map(async (k) => {
      const tile = decodeLayerTile(await gunzip(blob(`heights:${k}`)));
      const h = tile.instances.heights?.h?.array;
      if (!(h instanceof Int16Array)) throw new Error(`heights ${k}: no heights`);
      return { ...(tile.extra as HeightsExtra), h };
    }),
  );
  return { ...header, facts, footprints, heights };
}

/** A request answered (the worker's work): decoded, generated, and the files decoded as the
 * shipped tiles are, with each stage's ms. */
export async function runGenRequest(bytes: Uint8Array): Promise<GenResult> {
  const ms: Record<string, number> = {};
  const t0 = now();
  const input = await decodeGenRequest(bytes);
  ms.decode = now() - t0;
  const built = generateBlock(input, ms);
  const t1 = now();
  const near = built.near ? decodeTile3d(built.near) : null;
  const roofs = built.roofs ? decodeLayerTile(built.roofs) : null;
  ms['decode out'] = now() - t1;
  ms.total = now() - t0;
  return { near, roofs, counts: built.counts, ms };
}
