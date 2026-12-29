import {
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Object3D,
} from 'three';
import { decodeFacts, type BuildingFacts, type BuildingValues, type FactsFile } from './facts';
import { rangesOf, refAt, type MeshKind, type PlainMesh } from './geometry3d';
import { BLOCK_ZOOM, NEAR_ZOOM, sizeAt, tileAt, type GlobalGrid } from './grid';
import { toBufferGeometry } from './three-adapter';
import type { DecodedTile3d } from './tile-protocol';

/**
 * TASK-712: what a building of the 3D view is, from a click (docs/decisions/2026-12-28-ids-facts.md).
 * A ray from the camera through the point meets the near tiles' building meshes; the triangle it
 * meets first is a building's by the tile's ref table (geometry3d.ts `Tile3dMeta.ids`), and the
 * building's facts are in the facts file of the z16 tile that owns it (facts.ts, the release's
 * `facts` extension). The view keeps no arrays of its tiles once they are on the GPU, so a pick
 * reads the tile's file again (the source keeps or re-fetches it) and decodes it in the decode
 * workers; the last few stay decoded here for the next clicks.
 */

/** The building meshes a pick meets (the plain set only where a release draws it). */
const PICKED: readonly MeshKind[] = ['detailedBuildings', 'buildings'];
/** Near tiles kept decoded, and facts files kept, for the next picks. */
const KEEP_TILES = 8;
const KEEP_FACTS = 16;

/** Where a value came from: a source of `City.sources` (by its key) or the city's import. */
export interface ValueSource {
  /** The source's key in the facts file, or `import`. */
  key: string;
  name: string;
  how?: string;
  date?: string;
  licence?: string;
  attribution: string;
  confidence?: number;
}

export interface BuildingPick {
  ref: string;
  /** The z16 tile whose facts hold it (`16/<x>/<y>`), or null where no facts file does. */
  tile: string | null;
  /** The near block it is drawn in (`15/<x>/<y>`, the release's grid), or null without one. */
  block: string | null;
  /** The view's key of that near tile (`n:<i>_<j>`, from the view's first block). */
  key: string;
  /** Its values as the City stores them (the schema's fields and `name`); none filled in. */
  values: BuildingValues;
  /** Each value's source, by field (`roof.colour` and `roof.material` apart where named). */
  sources: Record<string, ValueSource>;
  /** A building part's outline (its ref and values), when the picked piece is a part. */
  parent?: { ref: string; values: BuildingValues };
  /** Where the ray met it, world metres (x east, y up, z south). */
  point: { x: number; y: number; z: number };
  /** Why no values: the release has no facts, or no facts file names the ref. */
  missing?: 'no-facts' | 'not-found';
}

export interface PickContext {
  camera: Camera;
  canvas: { clientWidth: number; clientHeight: number };
  /** The near tiles in the scene: their key (`n:<i>_<j>`, counted from the view's first block,
   * not the grid's) and meshes (named by kind, placed at the tile's corner). */
  tiles(): Iterable<{ key: string; meshes: readonly Object3D[] }>;
  /** A near tile's file, gzipped (`3d/<i>_<j>.bin.gz`). */
  tileBytes(name: string): Promise<Uint8Array>;
  /** The release's grid, in the scene's metres (Frankfurt's local frame is its scene), or null
   * (a place's folder): the facts files are keyed by its z16 tiles. */
  grid(): GlobalGrid | null;
  decode(gz: Uint8Array): Promise<DecodedTile3d>;
  /** The ground's height under a point (layers/terrain), to tell a building behind a hill. */
  groundAt(x: number, z: number): number;
  /** Whether the release ships the facts, and a file of them (`facts/...`), gzipped or JSON. */
  hasFacts(): boolean;
  factsBytes(path: string): Promise<Uint8Array>;
  factsJson<T>(path: string): Promise<T | null>;
  /** Adds the highlight to the scene (null: takes it out). */
  setHighlight(object: Object3D | null): void;
}

/** The value fields a panel shows, in order. */
export const VALUE_FIELDS = [
  'name',
  'sub',
  'heightM',
  'levels',
  'minHeightM',
  'roof',
  'colour',
  'material',
] as const;

function importSource(file: FactsFile): ValueSource {
  const imp = file.import;
  return {
    key: 'import',
    name: imp.kind === 'osm' ? 'OpenStreetMap' : imp.kind === 'generated' ? 'Generated' : 'File',
    // An OSM import's values are mapped by its contributors (DataSource `how`); a generated city's
    // are generated; a file's are not known.
    ...(imp.kind === 'osm'
      ? { how: 'mapped' }
      : imp.kind === 'generated'
        ? { how: 'generated' }
        : {}),
    ...(imp.snapshotDate && { date: imp.snapshotDate }),
    attribution: imp.attribution,
  };
}

/** The source of each value the object has (`import` for a field its `sources` do not name). */
export function sourcesOf(file: FactsFile, object: BuildingFacts): Record<string, ValueSource> {
  const out: Record<string, ValueSource> = {};
  const fallback = importSource(file);
  const named = (field: string) => {
    const ref = (
      object.sources as Record<string, { source: string; confidence?: number }> | undefined
    )?.[field];
    const source = ref && file.sources[ref.source];
    if (!ref || !source) return fallback;
    return {
      key: ref.source,
      name: source.name,
      ...(source.how && { how: source.how }),
      ...(source.date && { date: source.date }),
      licence: source.licence,
      attribution: source.attribution,
      ...(ref.confidence !== undefined && { confidence: ref.confidence }),
    };
  };
  for (const field of VALUE_FIELDS) {
    if (object.values[field] === undefined) continue;
    // `name` has no source slot in the schema: the import's.
    out[field] = field === 'name' ? fallback : named(field);
  }
  if (object.values.roof?.colour !== undefined) out['roof.colour'] = named('roof.colour');
  if (object.values.roof?.material !== undefined) out['roof.material'] = named('roof.material');
  return out;
}

interface Decoded {
  name: string;
  meshes: Partial<Record<MeshKind, PlainMesh>>;
  ids: DecodedTile3d['ids'];
}

export function createBuildingPicker(ctx: PickContext) {
  const tiles = new Map<string, Promise<Decoded>>();
  const facts = new Map<string, Promise<FactsFile | null>>();
  const indices = new Map<string, Promise<Set<string> | null>>();
  const raycaster = new Raycaster();
  let highlight: Mesh | null = null;

  const keep = <T>(map: Map<string, T>, key: string, make: () => T, size: number) => {
    let value = map.get(key);
    if (value !== undefined) {
      map.delete(key);
      map.set(key, value);
      return value;
    }
    value = make();
    map.set(key, value);
    while (map.size > size) map.delete(map.keys().next().value!);
    return value;
  };

  const decoded = (name: string) =>
    keep(
      tiles,
      name,
      () =>
        ctx
          .tileBytes(name)
          .then((gz) => ctx.decode(gz))
          .then((tile) => {
            const meshes: Decoded['meshes'] = {};
            for (const kind of PICKED) if (tile.meshes[kind]) meshes[kind] = tile.meshes[kind];
            return { name, meshes, ids: tile.ids };
          })
          .catch((e: unknown) => {
            tiles.delete(name);
            throw e;
          }),
      KEEP_TILES,
    );

  /** The z16 keys of a z12 tile that hold facts (the extension's index), or null. */
  const index = (x12: number, y12: number) =>
    keep(
      indices,
      `${x12}-${y12}`,
      () =>
        ctx
          .factsJson<{ facts: string[] }>(`facts/index/12-${x12}-${y12}.json`)
          .then((i) => (i ? new Set(i.facts) : null))
          .catch(() => null),
      KEEP_FACTS,
    );
  const factsFile = (key: string) =>
    keep(
      facts,
      key,
      () =>
        ctx
          .factsBytes(`facts/16/${key}.facts.json.gz`)
          .then((bytes) => decodeFacts(bytes))
          .catch((e: unknown) => {
            facts.delete(key);
            throw e;
          }),
      KEEP_FACTS,
    );

  /** The ref drawn first under canvas point (x, y), its tile and the point. */
  async function hit(x: number, y: number) {
    const ndc = new Vector2(
      (x / ctx.canvas.clientWidth) * 2 - 1,
      1 - (y / ctx.canvas.clientHeight) * 2,
    );
    raycaster.setFromCamera(ndc, ctx.camera);
    const ray = raycaster.ray;
    // The near tiles whose building meshes' boxes the ray meets, nearest first.
    const candidates: { name: string; distance: number; matrix: Matrix4; kinds: MeshKind[] }[] = [];
    const at = new Vector3();
    for (const { key, meshes } of ctx.tiles()) {
      if (!key.startsWith('n:')) continue;
      let best = Infinity;
      let matrix: Matrix4 | null = null;
      const kinds: MeshKind[] = [];
      for (const mesh of meshes) {
        if (!PICKED.includes(mesh.name as MeshKind) || !mesh.visible) continue;
        const box = (mesh as Mesh).geometry?.boundingBox;
        if (!box) continue;
        const world = box.clone().applyMatrix4(mesh.matrixWorld);
        if (!ray.intersectBox(world, at)) continue;
        best = Math.min(best, at.distanceTo(ray.origin));
        matrix = mesh.matrixWorld;
        kinds.push(mesh.name as MeshKind);
      }
      if (matrix) candidates.push({ name: key.slice(2), distance: best, matrix, kinds });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    let found: {
      name: string;
      ref: string;
      distance: number;
      point: Vector3;
      matrix: Matrix4;
    } | null = null;
    for (const c of candidates) {
      // A hit nearer than this tile's box is final.
      if (found && found.distance <= c.distance) break;
      const tile = await decoded(c.name);
      for (const kind of c.kinds) {
        const plain = tile.meshes[kind];
        if (!plain) continue;
        const mesh = new Mesh(toBufferGeometry(plain));
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(c.matrix);
        mesh.matrixWorld.copy(c.matrix);
        const hits = raycaster.intersectObject(mesh, false);
        mesh.geometry.dispose();
        const first = hits[0];
        if (!first || first.faceIndex == null) continue;
        if (found && found.distance <= first.distance) continue;
        const ref = refAt(tile.ids, kind, first.faceIndex);
        // A triangle of no building (a city wall, a shaft): nothing picked behind it.
        found = {
          name: c.name,
          ref: ref ?? '',
          distance: first.distance,
          point: first.point.clone(),
          matrix: c.matrix,
        };
      }
    }
    if (!found?.ref) return null;
    // Behind the ground (a hill between): not seen.
    const steps = 24;
    for (let k = 1; k < steps; k++) {
      ray.at((found.distance * k) / steps, at);
      if (at.y < ctx.groundAt(at.x, at.z) - 0.5) return null;
    }
    return found;
  }

  /** The building drawn first under canvas point (x, y) (CSS px), with its facts, or null. */
  async function pick(x: number, y: number): Promise<BuildingPick | null> {
    const found = await hit(x, y);
    if (!found) return null;
    const grid = ctx.grid();
    // The block in the release's grid: the tile's corner (where its meshes stand) and its middle.
    const s = grid ? sizeAt(grid, BLOCK_ZOOM) : 0;
    const block =
      grid &&
      tileAt(
        grid,
        BLOCK_ZOOM,
        found.matrix.elements[12]! + s / 2,
        found.matrix.elements[14]! + s / 2,
      );
    const base: BuildingPick = {
      ref: found.ref,
      tile: null,
      block: block && `15/${block.x}/${block.y}`,
      key: `n:${found.name}`,
      values: {},
      sources: {},
      point: { x: found.point.x, y: found.point.y, z: found.point.z },
    };
    if (!ctx.hasFacts() || !grid || !block) return { ...base, missing: 'no-facts' };
    // The block's z16 tiles holding facts, the one under the point first.
    const { x: bx, y: by } = block;
    const held = await index(bx >> 3, by >> 3);
    const under = tileAt(grid, NEAR_ZOOM, found.point.x, found.point.z);
    const children = [0, 1, 2, 3]
      .map((k) => ({ x: 2 * bx + (k & 1), y: 2 * by + (k >> 1) }))
      .sort(
        (a, b) =>
          Number(b.x === under.x && b.y === under.y) - Number(a.x === under.x && a.y === under.y),
      )
      .map((t) => `${t.x}-${t.y}`)
      .filter((key) => held?.has(key));
    for (const key of children) {
      const file = await factsFile(key).catch(() => null);
      const object = file?.objects.find((o) => o.ref === found.ref);
      if (!file || !object || object.class !== 'building') continue;
      const parent =
        object.parent !== undefined
          ? file.objects.find((o) => o.ref === object.parent && o.class === 'building')
          : undefined;
      return {
        ...base,
        tile: `16/${key.replace('-', '/')}`,
        values: object.values,
        sources: sourcesOf(file, object),
        ...(parent && { parent: { ref: parent.ref, values: parent.values as BuildingValues } }),
      };
    }
    return { ...base, missing: 'not-found' };
  }

  /** Outlines the picked building lightly (its triangles in the tile, a pale overlay), or none. */
  let shown = 0;
  async function show(picked: Pick<BuildingPick, 'ref' | 'key'> | null) {
    const mine = ++shown;
    if (highlight) {
      ctx.setHighlight(null);
      highlight.geometry.dispose();
      highlight = null;
    }
    if (!picked) return;
    const name = picked.key.slice(2);
    const tile = await decoded(name).catch(() => null);
    // Another show since (a later click, or closed).
    if (!tile || mine !== shown) return;
    const positions: number[] = [];
    const runs = rangesOf(tile.ids, picked.ref);
    for (const kind of PICKED) {
      const plain = tile.meshes[kind];
      if (!plain || !runs[kind]) continue;
      // Only the drawn set: the plain buildings are drawn instead where the release draws them.
      if (kind === 'buildings' && positions.length) continue;
      const p = plain.attributes.position!.array;
      for (const [first, count] of runs[kind]!)
        for (let t = first; t < first + count; t++)
          for (let k = 0; k < 3; k++) {
            const v = plain.index[3 * t + k]!;
            positions.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!);
          }
    }
    const placed = [...ctx.tiles()]
      .find((t) => t.key === `n:${name}`)
      ?.meshes.find((m) => PICKED.includes(m.name as MeshKind));
    if (!positions.length || !placed) return;
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new Float32BufferAttribute(positions, 3),
    );
    const mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({
        color: 0xffd34d,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    mesh.name = 'building-pick';
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(placed.matrixWorld);
    mesh.matrixWorld.copy(placed.matrixWorld);
    mesh.matrixWorldAutoUpdate = false;
    mesh.renderOrder = 6;
    mesh.raycast = () => {};
    highlight = mesh;
    ctx.setHighlight(mesh);
  }

  return { pick, show };
}
export type BuildingPicker = ReturnType<typeof createBuildingPicker>;
