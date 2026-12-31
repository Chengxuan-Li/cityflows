import {
  BufferGeometry,
  Color,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  type Group,
} from 'three';
import type { Vec2 } from '../../../geo/vec2';
import type { FurnitureBox } from '../../../render/station-furniture';
import { flatOrder } from '../../../render3d/ground-depth';
import { markTrench } from '../../../render3d/tunnels';
import { NEAR_STEP_M } from '../../geometry3d';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { addParts, TileSet } from './parts-build';
import type { ChunkDesc, Hook, SleeperLook, TransitExtra } from './parts';
import { transitOf, type Transit } from './prepare';

/**
 * Tiled region, phase D: the transit layers' builders (bench/tiles-build-layers.ts runs them).
 * The place's rail and airport are built once as the app's 3D view builds them (prepare.ts) and
 * cut by tile:
 * - `rail` (ground grid, 2 km: shown near and far): the rail paint, the tram paving and grass
 *   beds, the structures (bridges, embankments, cutting walls), the tunnels' and trenches' walls
 *   and mouths, and the footprints that open the ground over cuttings;
 * - `rail-near` (near grid, 500 m): the close-up track (track-detail.ts, every 100 m chunk built
 *   here), the catenary, the level crossings, the stations' and tram stops' furniture (as data: the
 *   page makes them with their boards' canvases);
 * - `airport` (ground grid): the airside paving, the apron (masts, boards, glazing; no jet bridges
 *   since TASK-586: the airport replay, layers/aircraft, draws them docking) and the stands'
 *   floodlight pools (since TASK-589 the lights are the `airfield` layer's).
 */

interface Cut {
  rail: TileSet;
  near: TileSet;
  airport: TileSet;
  /** The track detail's chunks by near tile. */
  chunks: Map<string, unknown[]>;
}

const cuts = new WeakMap<LayerBuildContext, Cut>();

function cutOf(ctx: LayerBuildContext): Cut {
  let cut = cuts.get(ctx);
  if (!cut) cuts.set(ctx, (cut = makeCut(ctx, transitOf(ctx))));
  return cut;
}

/** The middle of some furniture boxes and points (none: null). */
function middle(points: readonly Vec2[]): Vec2 | null {
  if (!points.length) return null;
  let x = 0,
    y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

function makeCut(ctx: LayerBuildContext, t: Transit): Cut {
  const origin = { x: ctx.origin.x, z: ctx.origin.y };
  const rail = new TileSet(origin, ctx.farM, '-');
  const near = new TileSet(origin, ctx.tileM, '_');
  const airport = new TileSet(origin, ctx.farM, '-');

  // The rail: its paint fades where the detail stands; the cutting's footprint marks the trench
  // as the scene marks it.
  const cutting = t.rail.group.getObjectByName('rail cutting footprint');
  if (cutting) markTrench(cutting as Mesh);
  addParts(rail, t.rail.group, 'rail', 'r', {
    hook: (o) =>
      o === t.rail.paint ? 'paint-fade' : o.name === 'tram-paving' ? 'asphalt' : undefined,
    skip: (o) => o.name === 'rail-paint-cache',
  });
  addParts(rail, t.tunnels.group, 'deck', 't', { skip: (o) => o === t.tunnels.mouths });
  addParts(rail, t.tunnels.mouths, 'other', 'u');

  // Near: the catenary, the crossings and the furniture.
  addParts(near, t.catenary.group, 'rail', 'c');
  if (t.crossings) addParts(near, t.crossings, 'other', 'x');
  const keyOf = (p: Vec2) => near.keyOf(p.x, p.y);
  if (t.stations) {
    const slabs = new Map(t.stations.slabs?.map((s) => [s.platform, s]));
    for (const p of t.stations.platforms) {
      const boxes: FurnitureBox[] = [
        ...p.boards,
        ...p.shelters.map((s) => s.box),
        ...p.benches,
        ...p.bins,
        ...(p.display ? [p.display] : []),
      ];
      const slab = slabs.get(p.platform);
      const at = middle(boxes) ?? middle(slab?.rings.flat() ?? []);
      if (!at) continue;
      const extra = near.get(keyOf(at)).extra;
      extra.stations ??= { furniture: { platforms: [], entrances: [] }, boards: {} };
      extra.stations.furniture.platforms.push(p);
      if (slab) {
        (extra.stations.furniture.slabs ??= []).push(slab);
        slabs.delete(p.platform);
      }
      const board = t.boards[p.platform];
      if (board) extra.stations.boards[p.platform] = board;
    }
    // Orphan platforms and narrow line platforms may have no furniture at all.
    for (const slab of slabs.values()) {
      const at = middle(slab.rings.flat());
      if (!at) continue;
      const extra = near.get(keyOf(at)).extra;
      extra.stations ??= { furniture: { platforms: [], entrances: [] }, boards: {} };
      (extra.stations.furniture.slabs ??= []).push(slab);
    }
    for (const e of t.stations.entrances) {
      const extra = near.get(keyOf(e)).extra;
      extra.stations ??= { furniture: { platforms: [], entrances: [] }, boards: {} };
      extra.stations.furniture.entrances.push(e);
    }
  }
  for (const s of t.tramStops) {
    const at = middle(s.ring.length ? s.ring : [...s.shelters, ...s.boards, ...s.marks]);
    if (!at) continue;
    (near.get(keyOf(at)).extra.tramStops ??= []).push(s);
  }
  const chunks = new Map<string, unknown[]>();
  if (t.trackDetail) {
    const detail = t.trackDetail as unknown as {
      chunks: { min: { x: number; z: number }; max: { x: number; z: number } }[];
    };
    for (const chunk of detail.chunks) {
      const key = near.keyOf((chunk.min.x + chunk.max.x) / 2, (chunk.min.z + chunk.max.z) / 2);
      let list = chunks.get(key);
      if (!list) chunks.set(key, (list = []));
      list.push(chunk);
    }
  }

  // The airport: the paving as the scene adds it (scene.ts `addGround`), the apron, the lights.
  for (const { kind, geometry } of t.airside) {
    const mesh = new Mesh(
      geometry,
      new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide, vertexColors: true }),
    );
    mesh.receiveShadow = true;
    mesh.name = `airside-${kind}`;
    addParts(airport, mesh, 'airside', `a${kind[0]}`, { hook: () => `tier-${kind}` as Hook });
  }
  if (t.airsideMarkings?.getAttribute('position').count) {
    // As the near tiles' markings (view3d.ts): lit, vertex coloured, thin lines kept a pixel wide.
    const mesh = new Mesh(
      t.airsideMarkings,
      new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide, vertexColors: true }),
    );
    mesh.name = 'airside-markings';
    mesh.renderOrder = flatOrder.markings;
    mesh.receiveShadow = true;
    addParts(airport, mesh, 'marking', 'm', { hook: () => 'thin-paint' });
  }
  if (t.apron) addParts(airport, t.apron, 'other', 'p');
  if (t.airfieldLights) addLights(airport, t.airfieldLights);
  return { rail, near, airport, chunks };
}

/** The stands' floodlight pools (airfield-lights.ts), by tile. TASK-589 (format 3): the lights
 * themselves are the `airfield` layer's (layers/airfield), coloured by the runways in use, drawn at
 * every level; before, each tile held its halos (instance set `halos`), runway lights unlit. */
function addLights(tiles: TileSet, lights: NonNullable<Transit['airfieldLights']>) {
  const pools = (lights as unknown as { pools: InstancedMesh }).pools;
  const matrix = new Matrix4(),
    color = new Color();
  for (let i = 0; i < pools.count; i++) {
    pools.getMatrixAt(i, matrix);
    const e = matrix.elements;
    pools.getColorAt(i, color);
    const extra = tiles.get(tiles.keyOf(e[12]!, e[14]!)).extra;
    (extra.pools ??= []).push({
      x: e[12]!,
      y: e[14]!,
      z: e[13]!,
      radiusM: e[0]! / 2,
      color: color.getHex(),
    });
  }
}

/** The track detail's chunks of near tile `key`, built (track-detail.ts) and added to `content`. */
function addChunks(
  ctx: LayerBuildContext,
  cut: Cut,
  key: string,
  content: LayerTileContent & { extra: TransitExtra },
) {
  const list = cut.chunks.get(key);
  const detail = transitOf(ctx).trackDetail as unknown as
    { build(chunk: unknown): void; group: Group } | undefined;
  if (!list || !detail) return;
  const corner = cut.near.cornerOf(key);
  const mid = { x: corner.x + ctx.tileM / 2, z: corner.z + ctx.tileM / 2 };
  const looks: SleeperLook[] = [];
  const lookOf = new Map<string, number>();
  const chunks: ChunkDesc[] = [];
  const matrix = new Matrix4(),
    color = new Color();
  // In 2 cm steps: 655 m either way of the tile's middle (a release's near blocks are 721 to 784 m).
  const cm = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 50)));
  for (const chunk of list as {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    group?: Group;
    sleepers?: InstancedMesh;
  }[]) {
    detail.build(chunk);
    const group = chunk.group!;
    const mesh = group.children[0] as Mesh<BufferGeometry>;
    const sleepers = chunk.sleepers!;
    const n = chunks.length;
    if (mesh.geometry.getAttribute('position').count) {
      const g = mesh.geometry;
      const gravel = g.getAttribute('gravel').array as Float32Array;
      content.meshes![`d${n}`] = {
        attributes: {
          position: { array: g.getAttribute('position').array, itemSize: 3, normalized: false },
          normal: { array: g.getAttribute('normal').array, itemSize: 3, normalized: false },
          color: { array: g.getAttribute('color').array, itemSize: 3, normalized: false },
          gravel: {
            array: Uint8Array.from(gravel, (v) => Math.round(Math.max(0, Math.min(1, v)) * 255)),
            itemSize: 1,
            normalized: true,
          },
        },
        index: null,
      };
    }
    const count = sleepers.count;
    if (count) {
      const p = new Int16Array(count * 3),
        a = new Int16Array(count),
        k = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        sleepers.getMatrixAt(i, matrix);
        sleepers.getColorAt(i, color);
        const e = matrix.elements;
        const look: SleeperLook = [
          Math.round(Math.hypot(e[0]!, e[1]!, e[2]!) * 1000) / 1000,
          Math.round(e[5]! * 1000) / 1000,
          Math.round(Math.hypot(e[8]!, e[9]!, e[10]!) * 1000) / 1000,
          color.getHex(),
        ];
        const id = look.join();
        let at = lookOf.get(id);
        if (at === undefined) {
          lookOf.set(id, (at = looks.length));
          looks.push(look);
        }
        p[i * 3] = cm(e[12]! - mid.x);
        p[i * 3 + 1] = cm(e[13]!);
        p[i * 3 + 2] = cm(e[14]! - mid.z);
        a[i] = Math.round(Math.atan2(-e[2]!, e[0]!) * 10_000);
        k[i] = at;
      }
      content.instances![`s${n}`] = {
        p: { array: p, itemSize: 3 },
        a: { array: a, itemSize: 1 },
        k: { array: k, itemSize: 1 },
      };
    }
    chunks.push({
      n,
      min: [chunk.min.x, chunk.min.y, chunk.min.z],
      max: [chunk.max.x, chunk.max.y, chunk.max.z],
      sleepers: count,
    });
    // Built, taken and let go: the whole place's chunks would not fit at once.
    detail.group.remove(group);
    mesh.geometry.dispose();
    sleepers.dispose();
    chunk.group = undefined;
    chunk.sleepers = undefined;
  }
  if (chunks.length) {
    content.extra.chunks = chunks;
    content.extra.sleepers = looks;
  }
}

const grid = (set: (cut: Cut) => TileSet, name: string, near: boolean): LayerBuilder => ({
  name,
  grid: near ? 'near' : 'ground',
  // TASK-731: stored by steps (geometry3d.ts `NEAR_STEP_M`, format 3 files).
  format: 2,
  stepM: NEAR_STEP_M,
  prepare: (ctx) => void cutOf(ctx),
  tile(ctx, i, j) {
    const cut = cutOf(ctx);
    const key = near ? `${i}_${j}` : `${i}-${j}`;
    const base = set(cut).content(key);
    if (!near) return base;
    const content = {
      meshes: { ...base?.meshes },
      instances: { ...base?.instances },
      extra: { ...(base?.extra as TransitExtra | undefined) },
    };
    addChunks(ctx, cut, key, content);
    return Object.keys(content.meshes).length ||
      Object.keys(content.instances).length ||
      Object.keys(content.extra).length
      ? content
      : null;
  },
});

export const builders: LayerBuilder[] = [
  grid((c) => c.rail, 'rail', false),
  grid((c) => c.near, 'rail-near', true),
  // TASK-586: format 2 has no jet bridges (prepare.ts); the airport replay draws them. TASK-589:
  // format 3 has its markings on the ground and no lights (the `airfield` layer has them).
  // TASK-731: 4, stored by steps.
  { ...grid((c) => c.airport, 'airport', false), format: 4 },
];
