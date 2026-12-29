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
  type Intersection,
  type Object3D,
} from 'three';
import {
  decodeFacts,
  decodeFootprints,
  type BuildingFacts,
  type BuildingValues,
  type FactsFile,
  type FootprintsFile,
} from './facts';
import { paletteOf, rangesOf, refAt, type MeshKind, type PlainMesh } from './geometry3d';
import { BLOCK_ZOOM, NEAR_ZOOM, sizeAt, tileAt, tileSquare, type GlobalGrid } from './grid';
import { toBufferGeometry } from './three-adapter';
import type { DecodedTile3d } from './tile-protocol';
import type { TilePalette } from './tile-palette';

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
/** A far tile's buildings (no table: resolved by the footprint under the hit). */
const FAR_PICKED: readonly MeshKind[] = ['farBuildings'];
/** How far the far buildings' ridges may rise over their box in their shader, metres (view3d.ts
 * pads their bounds by as much). */
const FAR_RISE_M = 30;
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
  /** Why no values: the release has no facts, or no facts file names the ref (`ref` is empty
   * where a surface was met but no building found for it). */
  missing?: 'no-facts' | 'not-found';
  /** What the ray met first: a near tile's building mesh (by its ref table), a far tile's
   * building, a guessed roof or roof prop of the roofs layer, or a structure (the last three by
   * the footprint under the point). */
  surface: 'near' | 'far' | 'roofs' | 'structures';
}

/** The layers whose objects stand on buildings and hide the near meshes (their arrays stay on the
 * CPU): a hit on one is a hit on the building under it. */
const OVER_LAYERS = ['roofs', 'structures'] as const;
/** How far outside a footprint a hit on a roof's eaves may be, metres (the trial's guessed roofs
 * overhang their walls by up to 2.8 m). */
const EDGE_M = 3;

export interface PickContext {
  camera: Camera;
  canvas: { clientWidth: number; clientHeight: number };
  /** The tiles in the scene: their key (near `n:<i>_<j>` and far `f:<c>-<r>`, counted from the
   * view's first block, not the grid's; a layer's `L:<layer>:<key>`) and objects (a 3D tile's
   * meshes named by kind, placed at the tile's corner). */
  tiles(): Iterable<{ key: string; meshes: readonly Object3D[] }>;
  /** A near or far tile's file by its key, gzipped (`3d/<i>_<j>.bin.gz`, `far/<c>-<r>.bin.gz`). */
  tileBytes(key: string): Promise<Uint8Array>;
  /** The release's grid, in the scene's metres (Frankfurt's local frame is its scene), or null
   * (a place's folder): the facts files are keyed by its z16 tiles. */
  grid(): GlobalGrid | null;
  decode(gz: Uint8Array, far: boolean): Promise<DecodedTile3d>;
  /** The ground's height under a point (layers/terrain), to tell a building behind a hill. */
  groundAt(x: number, z: number): number;
  /** Whether the release ships the facts, and a file of them (`facts/...`), gzipped or JSON. */
  hasFacts(): boolean;
  factsBytes(path: string): Promise<Uint8Array>;
  factsJson<T>(path: string): Promise<T | null>;
  /** Adds the highlight to the scene (null: takes it out). */
  setHighlight(object: Object3D | null): void;
  /** TASK-722: a near tile's building palette as the view draws it, by the tile's key (null: the
   * tile has none, or is not in the scene). */
  palette?(key: string): TilePalette | null;
  /** TASK-722: whether the drawn style shows the buildings' palette colours (the Standard look;
   * the Model style colours walls by their finish and seed). Absent: it does. */
  drawsPalette?(): boolean;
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

type Surface = BuildingPick['surface'];
interface Found {
  /** The near tile's key in the view (`n:<i>_<j>`), or '' (a far tile, a layer's object). */
  key: string;
  ref: string;
  distance: number;
  point: Vector3;
  matrix: Matrix4 | null;
  surface: Surface;
}

/** Whether (x, y) lies in the rings (`[x0, y0, x1, y1, ...]`, closed; even-odd, holes out). */
export function inRings(rings: readonly number[][], x: number, y: number) {
  let inside = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i]!,
        yi = r[i + 1]!,
        xj = r[j]!,
        yj = r[j + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** The distance from (x, y) to the rings' nearest edge. */
export function ringsDistance(rings: readonly number[][], x: number, y: number) {
  let best = Infinity;
  for (const r of rings)
    for (let i = 2; i < r.length; i += 2) {
      const ax = r[i - 2]!,
        ay = r[i - 1]!,
        dx = r[i]! - ax,
        dy = r[i + 1]! - ay;
      const l = dx * dx + dy * dy;
      const t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
  return best;
}

interface Decoded {
  key: string;
  meshes: Partial<Record<MeshKind, PlainMesh>>;
  ids: DecodedTile3d['ids'];
}

export function createBuildingPicker(ctx: PickContext) {
  const tiles = new Map<string, Promise<Decoded>>();
  const facts = new Map<string, Promise<FactsFile | null>>();
  const indices = new Map<string, Promise<Set<string> | null>>();
  const footprints = new Map<string, Promise<FootprintsFile>>();
  const raycaster = new Raycaster();
  let highlight: Mesh | null = null;
  /** TASK-722: puts back the palette entries the highlight wrote. */
  let restore: (() => void) | null = null;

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

  const decoded = (key: string) =>
    keep(
      tiles,
      key,
      () =>
        ctx
          .tileBytes(key)
          .then((gz) => ctx.decode(gz, key.startsWith('f:')))
          .then((tile) => {
            const meshes: Decoded['meshes'] = {};
            for (const kind of [...PICKED, ...FAR_PICKED])
              if (tile.meshes[kind]) meshes[kind] = tile.meshes[kind];
            return { key, meshes, ids: tile.ids };
          })
          .catch((e: unknown) => {
            tiles.delete(key);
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
  const footprintsFile = (key: string) =>
    keep(
      footprints,
      key,
      () =>
        ctx
          .factsBytes(`facts/16/${key}.footprints.json.gz`)
          .then((bytes) => decodeFootprints(bytes))
          .catch((e: unknown) => {
            footprints.delete(key);
            throw e;
          }),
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

  /** The building surface the ray through canvas point (x, y) meets first: a near tile's
   * building mesh (with the ref its table gives the triangle, or none), a far tile's building
   * outside the near tiles shown (the far layer's buildings are drawn only there), or a guessed
   * roof, roof prop or structure; null where it meets none, or one behind the ground. */
  async function hit(x: number, y: number): Promise<Found | null> {
    const ndc = new Vector2(
      (x / ctx.canvas.clientWidth) * 2 - 1,
      1 - (y / ctx.canvas.clientHeight) * 2,
    );
    raycaster.setFromCamera(ndc, ctx.camera);
    const ray = raycaster.ray;
    const grid = ctx.grid();
    // The near and far tiles whose building meshes' boxes the ray meets, nearest first; the
    // squares of the near tiles shown.
    const candidates: { key: string; distance: number; matrix: Matrix4; kinds: MeshKind[] }[] = [];
    const nearSquares: [number, number, number, number][] = [];
    const at = new Vector3();
    for (const { key, meshes } of ctx.tiles()) {
      const far = key.startsWith('f:');
      if (!far && !key.startsWith('n:')) continue;
      let best = Infinity;
      let matrix: Matrix4 | null = null;
      const kinds: MeshKind[] = [];
      for (const mesh of meshes) {
        if (!mesh.visible || !(far ? FAR_PICKED : PICKED).includes(mesh.name as MeshKind)) continue;
        const box = (mesh as Mesh).geometry?.boundingBox;
        if (!box) continue;
        const world = box.clone().applyMatrix4(mesh.matrixWorld);
        if (!far) nearSquares.push([world.min.x, world.min.z, world.max.x, world.max.z]);
        if (far) world.max.y += FAR_RISE_M;
        if (!ray.intersectBox(world, at)) continue;
        best = Math.min(best, at.distanceTo(ray.origin));
        matrix = mesh.matrixWorld;
        kinds.push(mesh.name as MeshKind);
      }
      if (matrix) candidates.push({ key, distance: best, matrix, kinds });
    }
    if (grid) {
      // A near tile's square, not its meshes' box (a building's eaves may pass it).
      const s = sizeAt(grid, BLOCK_ZOOM);
      for (const q of nearSquares) {
        const t = tileAt(grid, BLOCK_ZOOM, (q[0] + q[2]) / 2, (q[1] + q[3]) / 2);
        const sq = tileSquare(grid, BLOCK_ZOOM, t.x, t.y);
        q.splice(0, 4, sq.minX, sq.minY, sq.minX + s, sq.minY + s);
      }
    }
    const inNear = (p: Vector3) =>
      nearSquares.some(([x0, z0, x1, z1]) => p.x >= x0 && p.x < x1 && p.z >= z0 && p.z < z1);
    candidates.sort((a, b) => a.distance - b.distance);
    let found = null as Found | null;
    for (const c of candidates) {
      // A hit nearer than this tile's box is final.
      if (found && found.distance <= c.distance) break;
      const tile = await decoded(c.key);
      for (const kind of c.kinds) {
        const plain = tile.meshes[kind];
        if (!plain) continue;
        const mesh = new Mesh(toBufferGeometry(plain));
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(c.matrix);
        mesh.matrixWorld.copy(c.matrix);
        const hits = raycaster.intersectObject(mesh, false);
        mesh.geometry.dispose();
        const far = c.key.startsWith('f:');
        // A far building where a near tile is shown is not drawn.
        const first = hits.find((h) => !far || !inNear(h.point));
        if (!first || first.faceIndex == null) continue;
        if (found && found.distance <= first.distance) continue;
        found = {
          key: far ? '' : c.key,
          // A triangle of no building's in a near tile (a city wall, a shaft): none.
          ref: far ? '' : (refAt(tile.ids, kind, first.faceIndex) ?? ''),
          distance: first.distance,
          point: first.point.clone(),
          matrix: far ? null : c.matrix,
          surface: far ? 'far' : 'near',
        };
      }
    }
    // The guessed roofs, roof props and structures over the buildings (their own raycast is off:
    // the prototype's, on the arrays they keep).
    const hits: Intersection[] = [];
    for (const { key, meshes } of ctx.tiles()) {
      const layer = OVER_LAYERS.find((l) => key.startsWith(`L:${l}:`));
      if (!layer) continue;
      for (const root of meshes)
        root.traverseVisible((o) => {
          const mesh = o as Mesh;
          if (!(mesh as { isMesh?: boolean }).isMesh) return;
          if (!mesh.geometry?.getAttribute('position')?.array.length) return;
          hits.length = 0;
          (Object.getPrototypeOf(mesh) as Mesh).raycast.call(mesh, raycaster, hits);
          const first = hits[0];
          if (first && first.distance < (found?.distance ?? Infinity))
            found = {
              key: '',
              ref: '',
              distance: first.distance,
              point: first.point.clone(),
              matrix: null,
              surface: layer,
            };
        });
    }
    if (!found) return null;
    // Behind the ground (a hill between): not seen.
    const steps = 24;
    for (let k = 1; k < steps; k++) {
      ray.at((found.distance * k) / steps, at);
      if (at.y < ctx.groundAt(at.x, at.z) - 0.5) return null;
    }
    return found;
  }

  /** The building or part whose footprint holds (x, z) (a part before its outline, the smaller
   * first), or whose edge passes within `EDGE_M`; searched in the z16 tile under the point, then
   * its neighbours, those the index lists. */
  async function underFootprint(grid: GlobalGrid, x: number, z: number) {
    const under = tileAt(grid, NEAR_ZOOM, x, z);
    const keys: { x: number; y: number }[] = [{ x: under.x, y: under.y }];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        if (dx || dy) keys.push({ x: under.x + dx, y: under.y + dy });
    let near: { key: string; ref: string; d: number } | null = null;
    for (const t of keys) {
      const held = await index(t.x >> 4, t.y >> 4);
      const key = `${t.x}-${t.y}`;
      if (!held?.has(key)) continue;
      const [file, prints] = await Promise.all([
        factsFile(key).catch(() => null),
        footprintsFile(key).catch(() => null),
      ]);
      if (!file || !prints) continue;
      const boxes = new Map(file.objects.map((o) => [o.ref, o]));
      const inside: { ref: string; part: boolean; area: number }[] = [];
      for (const { ref, rings } of prints.footprints) {
        const o = boxes.get(ref);
        if (!o || o.class !== 'building') continue;
        const [x0, y0, x1, y1] = o.box;
        if (x < x0 - EDGE_M || x > x1 + EDGE_M || z < y0 - EDGE_M || z > y1 + EDGE_M) continue;
        if (inRings(rings, x, z))
          inside.push({ ref, part: o.parent !== undefined, area: (x1 - x0) * (y1 - y0) });
        else {
          const d = ringsDistance(rings, x, z);
          if (d <= EDGE_M && d < (near?.d ?? Infinity)) near = { key, ref, d };
        }
      }
      inside.sort((a, b) => Number(b.part) - Number(a.part) || a.area - b.area);
      if (inside[0]) return { key, ref: inside[0].ref };
    }
    const edge = near as { key: string; ref: string; d: number } | null;
    return edge && { key: edge.key, ref: edge.ref };
  }

  /** The view's key of near block `block` (its tiles count from the view's first block). */
  function keyOf(grid: GlobalGrid, block: { x: number; y: number }) {
    const s = sizeAt(grid, BLOCK_ZOOM);
    for (const { key, meshes } of ctx.tiles()) {
      if (!key.startsWith('n:')) continue;
      const m = meshes[0]?.matrixWorld.elements;
      if (!m) continue;
      const t = tileAt(grid, BLOCK_ZOOM, m[12]! + s / 2, m[14]! + s / 2);
      if (t.x === block.x && t.y === block.y) return key;
    }
    return '';
  }

  /** The building drawn first under canvas point (x, y) (CSS px), with its facts, or null where
   * the ray meets no building surface (`ref` empty where it met one but found no building). */
  async function pick(x: number, y: number): Promise<BuildingPick | null> {
    const found = await hit(x, y);
    if (!found) return null;
    const grid = ctx.grid();
    const point = { x: found.point.x, y: found.point.y, z: found.point.z };
    const base = (ref: string, block: { x: number; y: number } | null, key: string) =>
      ({
        ref,
        tile: null,
        block: block && `15/${block.x}/${block.y}`,
        key,
        values: {},
        sources: {},
        point,
        surface: found.surface,
      }) satisfies BuildingPick;
    let ref = found.ref,
      block: { x: number; y: number } | null = null,
      key = found.key;
    if (grid && found.matrix) {
      // The block in the release's grid: the tile's corner (where its meshes stand) and middle.
      const s = sizeAt(grid, BLOCK_ZOOM);
      const m = found.matrix.elements;
      block = tileAt(grid, BLOCK_ZOOM, m[12]! + s / 2, m[14]! + s / 2);
    }
    if (!ctx.hasFacts() || !grid) return { ...base(ref, block, key), missing: 'no-facts' };
    // A roof, a prop or a structure (or a near triangle no building's): the footprint under it.
    let only: string | null = null;
    if (!ref) {
      const under = await underFootprint(grid, found.point.x, found.point.z);
      if (!under) return { ...base('', block, key), missing: 'not-found' };
      ref = under.ref;
      only = under.key;
      const [ux, uy] = under.key.split('-').map(Number) as [number, number];
      block = { x: ux >> 1, y: uy >> 1 };
      key = keyOf(grid, block);
    }
    if (!block) return { ...base(ref, block, key), missing: 'not-found' };
    // The block's z16 tiles holding facts, the one under the point first.
    const { x: bx, y: by } = block;
    const held = await index(bx >> 3, by >> 3);
    const under = tileAt(grid, NEAR_ZOOM, found.point.x, found.point.z);
    const children = (
      only
        ? [only]
        : [0, 1, 2, 3]
            .map((k) => ({ x: 2 * bx + (k & 1), y: 2 * by + (k >> 1) }))
            .sort(
              (a, b) =>
                Number(b.x === under.x && b.y === under.y) -
                Number(a.x === under.x && a.y === under.y),
            )
            .map((t) => `${t.x}-${t.y}`)
    ).filter((k) => held?.has(k));
    for (const k of children) {
      const file = await factsFile(k).catch(() => null);
      const object = file?.objects.find((o) => o.ref === ref);
      if (!file || !object || object.class !== 'building') continue;
      const parent =
        object.parent !== undefined
          ? file.objects.find((o) => o.ref === object.parent && o.class === 'building')
          : undefined;
      return {
        ...base(ref, block, key),
        tile: `16/${k.replace('-', '/')}`,
        values: object.values,
        sources: sourcesOf(file, object),
        ...(parent && { parent: { ref: parent.ref, values: parent.values as BuildingValues } }),
      };
    }
    return { ...base(ref, block, key), missing: 'not-found' };
  }

  /** Highlights the picked building lightly, or none. TASK-722: in a tile with a palette, by
   * writing its owner's entries (the outline's, a part's building's) lighter, put back when another
   * is shown; by its triangles drawn again as a pale overlay where the drawn style does not show
   * the palette's colours (the Model style), or the tile has none (a tile from before the palette,
   * an object of no owner there). */
  let shown = 0;
  async function show(
    picked: (Pick<BuildingPick, 'ref' | 'key'> & { parent?: { ref: string } }) | null,
  ) {
    const mine = ++shown;
    if (highlight) {
      ctx.setHighlight(null);
      highlight.geometry.dispose();
      highlight = null;
    }
    restore?.();
    restore = null;
    if (!picked?.ref || !picked.key) return;
    const tilePalette = ctx.palette?.(picked.key);
    if (tilePalette) {
      const owner =
        paletteOf(tilePalette.palette, picked.ref) ??
        (picked.parent ? paletteOf(tilePalette.palette, picked.parent.ref) : null);
      if (owner) {
        restore = tilePalette.atlas.highlight(tilePalette, owner.first, owner.count);
        if (ctx.drawsPalette?.() !== false) return;
      }
    }
    const tile = await decoded(picked.key).catch(() => null);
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
      .find((t) => t.key === picked.key)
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
