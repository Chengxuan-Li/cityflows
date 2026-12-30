/** The town round the full piece in the app's own look: its ground, streets as flat bands, buildings and
 * trees, tile by tile, drawn in the app's scene under the same sun. Where the piece stands they are cut
 * out: ground and streets at its edge, buildings and trees one by one. */
import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  DataTexture,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  type Material,
  Mesh,
  MeshLambertMaterial,
  RedFormat,
  SphereGeometry,
  UnsignedByteType,
  Vector4,
} from 'three';
import { lonLatToLocal } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { mapPalettes, style } from '../../render/style';
import { buildingMaterial, groundMaterial } from '../../render3d/context';
import { groundTier, setGroundTier } from '../../render3d/ground-depth';
import type { City } from '../../schema/city';
import { tileKey, type Rules, type TileId } from '../contract';
import type { PlainTile } from './plain';
import type { PlainReply, PlainRequest } from './plain.worker';

type Geo = NonNullable<City['geo']>;
/** The ground of a piece in its city's frame. */
export interface Ground {
  min: Vec2;
  max: Vec2;
}

const WORKERS = 2;
/** The meshes of the tiles may hold so much, bytes; the furthest are dropped first. */
const MAX_BYTES = 600e6;
/** The bare ground under everything reaches so far, metres: past the haze, short of where the scene's
 * camera stops, whose cut would show as a line. */
const PLAIN_M = 12_000;
/** The grid of how built up the ground is: cells a side, and metres to one. */
const GRID = 1024,
  GRID_M = 10;

/** Heights over the scene's ground, metres, as the app's own layers lie: the bare ground lowest. */
const HEIGHT = { plain: -0.04, walks: -0.01, roads: 0 };

interface Shown {
  tile: TileId;
  made: PlainTile;
  frame: { lon: number; lat: number };
  group: Group;
  buildings: Mesh;
  trees: InstancedMesh;
}

export class Outskirts {
  readonly tiles = new Map<string, Shown>();
  /** What the last tiles took in the worker, ms, and those that failed. */
  readonly built: number[] = [];
  readonly failed = new Map<string, string>();
  private readonly workers: { worker: Worker; busy?: string }[] = [];
  private wanted: TileId[] = [];
  private geo: Geo | undefined;
  private ground: Ground | undefined;
  private rules: Rules | undefined;
  /** The box that is cut out, in the scene's x and z: min, max. */
  private readonly cut = { value: new Vector4() };
  private readonly materials: Record<'ground' | 'walks' | 'roads' | 'buildings', Material>;
  private readonly crown = new SphereGeometry(1, 7, 4);
  private readonly leaves = new MeshLambertMaterial();
  private readonly plain: Mesh;
  private readonly grid = new DataTexture(
    new Uint8Array(GRID * GRID),
    GRID,
    GRID,
    RedFormat,
    UnsignedByteType,
  );

  constructor(
    /** What the scene draws beside its city. */
    private readonly into: Group,
    private readonly onChange: (grid: DataTexture, rect: [number, number, number, number]) => void,
  ) {
    const flat = (color: number, tier: number) => {
      const material = new MeshLambertMaterial({ color, side: DoubleSide });
      if (tier) setGroundTier(material, tier);
      return material;
    };
    const { background, walk, buildings } = mapPalettes.light;
    const walls = buildingMaterial(buildings.window);
    walls.side = DoubleSide;
    this.materials = {
      ground: this.cutOut(groundMaterial()),
      walks: this.cutOut(flat(walk.sidewalk, groundTier.runway)),
      roads: this.cutOut(flat(style.asphalt, 0)),
      buildings: walls,
    };
    this.grid.magFilter = this.grid.minFilter = LinearFilter;
    this.grid.unpackAlignment = 1;
    this.plain = new Mesh(
      new CircleGeometry(PLAIN_M, 64).rotateX(-Math.PI / 2),
      this.cutOut(flat(background, groundTier.base)),
    );
    this.plain.position.y = HEIGHT.plain;
    this.plain.renderOrder = 2;
    this.plain.receiveShadow = true;
    this.plain.userData.element = 'ground';
  }

  /** The piece that stands, or that is about to: the tiles are placed in its frame and cut to it. */
  setPiece(geo: Geo, ground: Ground) {
    this.geo = geo;
    this.ground = ground;
    this.cut.value.set(ground.min.x, ground.min.y, ground.max.x, ground.max.y);
    this.into.add(this.plain);
    for (const shown of this.tiles.values()) this.place(shown);
    this.paintGrid();
  }

  /** The tiles to have, the most wanted first, under the visitor's rules or else each under its
   * region's. */
  want(tiles: TileId[], rules?: Rules) {
    if (rules?.version !== this.rules?.version) this.clear();
    this.rules = rules;
    this.wanted = tiles;
    this.next();
  }

  report = () => ({
    tiles: this.tiles.size,
    wanted: this.wanted.length,
    failed: Object.fromEntries(this.failed),
    MB: Math.round([...this.tiles.values()].reduce((sum, { made }) => sum + made.bytes, 0) / 1e6),
    ms: this.built,
  });

  clear() {
    for (const { worker } of this.workers) worker.terminate();
    this.workers.length = 0;
    for (const key of [...this.tiles.keys()]) this.drop(key);
    this.failed.clear();
  }

  private next() {
    const waiting = this.wanted.filter((tile) => {
      const key = tileKey(tile);
      return (
        !this.tiles.has(key) &&
        !this.failed.has(key) &&
        !this.workers.some(({ busy }) => busy === key)
      );
    });
    // The first tile past the limit ends the row: those after it are further off still.
    const order = new Map(this.wanted.map((tile, i) => [tileKey(tile), i]));
    const kept = [...this.tiles].sort(
      ([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity),
    );
    let bytes = 0;
    let full = false;
    for (const [key, { made }] of kept) {
      bytes += made.bytes;
      if (bytes > MAX_BYTES) {
        full = true;
        this.drop(key);
      }
    }
    for (const tile of full ? [] : waiting) {
      let free = this.workers.find(({ busy }) => !busy);
      if (!free && this.workers.length < WORKERS) this.workers.push((free = this.start()));
      if (!free) return;
      free.busy = tileKey(tile);
      free.worker.postMessage({ tile, ...(this.rules && { rules: this.rules }) } as PlainRequest);
    }
  }

  private start() {
    const worker = new Worker(new URL('./plain.worker.ts', import.meta.url), { type: 'module' });
    const mine: { worker: Worker; busy?: string } = { worker };
    worker.addEventListener('message', ({ data }: MessageEvent<PlainReply>) => {
      delete mine.busy;
      if (data.type === 'failed') this.failed.set(tileKey(data.tile), data.error);
      else {
        this.built.push(data.ms);
        this.show(data.made, data.frame);
      }
      this.next();
    });
    worker.addEventListener('error', ({ message }) => {
      if (mine.busy) this.failed.set(mine.busy, message);
      delete mine.busy;
      this.next();
    });
    return mine;
  }

  private show(made: PlainTile, frame: { lon: number; lat: number }) {
    const group = new Group();
    const add = (
      geometry: BufferGeometry,
      material: Material,
      element: string,
      height = 0,
      order = 0,
    ) => {
      const mesh = new Mesh(geometry, material);
      mesh.position.y = height;
      mesh.renderOrder = order;
      mesh.receiveShadow = true;
      mesh.userData.element = element;
      group.add(mesh);
      return mesh;
    };
    const { ground, walks, roads, buildings } = this.materials;
    add(geometryOf(made.ground), ground, 'surroundings', 0, 3);
    add(flatOf(made.walks), walks, 'walk', HEIGHT.walks);
    add(flatOf(made.roads), roads, 'road', HEIGHT.roads);
    const houses = add(geometryOf(made.buildings), buildings, 'building');
    houses.castShadow = true;
    const { matrices, colours } = made.trees;
    const trees = new InstancedMesh(this.crown, this.leaves, 0);
    trees.instanceMatrix = new InstancedBufferAttribute(matrices, 16);
    trees.instanceColor = new InstancedBufferAttribute(colours, 3);
    trees.count = matrices.length / 16;
    trees.castShadow = trees.receiveShadow = true;
    trees.userData.element = 'tree';
    trees.computeBoundingSphere();
    group.add(trees);
    const shown = { tile: made.tile, made, frame, group, buildings: houses, trees };
    this.tiles.set(tileKey(made.tile), shown);
    this.place(shown);
    this.paintGrid();
  }

  /** Puts a tile where it lies in the piece's frame, and leaves out what the piece has itself. */
  private place({ frame, group, made, buildings, trees }: Shown) {
    const { geo, ground } = this;
    if (!geo || !ground) return;
    const at = lonLatToLocal(geo, frame);
    // Both frames are Mercator, each true to scale at its own latitude.
    const k = Math.cos((geo.origin.lat * Math.PI) / 180) / Math.cos((frame.lat * Math.PI) / 180);
    group.position.set(at.x, 0, at.y);
    group.scale.set(k, 1, k);
    this.into.add(group);
    const inside = (x: number, y: number) => {
      const [u, v] = [at.x + x * k, at.y + y * k];
      return u >= ground.min.x && u < ground.max.x && v >= ground.min.y && v < ground.max.y;
    };
    const { stretches } = made;
    const total = buildings.geometry.getAttribute('position').count;
    const index = new Uint32Array(total);
    let n = 0;
    for (let i = 0; i < stretches.length; i += 4) {
      if (inside(stretches[i + 2]!, stretches[i + 3]!)) continue;
      const end = stretches[i]! + stretches[i + 1]!;
      for (let j = stretches[i]!; j < end; j++) index[n++] = j;
    }
    buildings.geometry.setIndex(
      n === total ? null : new BufferAttribute(n ? index.slice(0, n) : new Uint32Array(3), 1),
    );
    // The crowns outside go first, and only they are drawn.
    const { matrices, colours } = made.trees;
    const all = matrices.length / 16;
    let count = 0;
    for (let i = 0; i < all; i++) {
      if (inside(matrices[16 * i + 12]!, matrices[16 * i + 14]!)) continue;
      if (i !== count) {
        swap(matrices, 16, i, count);
        swap(colours, 3, i, count);
      }
      count++;
    }
    trees.count = count;
    trees.visible = count > 0;
    trees.instanceMatrix.needsUpdate = true;
    if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
  }

  private drop(key: string) {
    const { group, trees } = this.tiles.get(key)!;
    this.tiles.delete(key);
    group.removeFromParent();
    trees.dispose();
    for (const child of group.children) if (child !== trees) (child as Mesh).geometry.dispose();
  }

  /** The tiles' grids of how built up the ground is, as one round the piece. */
  private paintGrid() {
    const { geo } = this;
    if (!geo) return;
    const bytes = this.grid.image.data as Uint8Array;
    bytes.fill(0);
    const half = (GRID * GRID_M) / 2;
    for (const { made, frame } of this.tiles.values()) {
      if (!made.built) continue;
      const at = lonLatToLocal(geo, frame);
      const { bytes: from, width, height, rect } = made.built;
      const cell = 1 / (rect[2] * width);
      const first = (corner: number) => Math.max(0, Math.ceil((corner + half) / GRID_M - 0.5));
      for (let y = first(at.y + rect[1]); y < GRID; y++) {
        const v = Math.floor(((y + 0.5) * GRID_M - half - at.y - rect[1]) / cell);
        if (v >= height) break;
        for (let x = first(at.x + rect[0]); x < GRID; x++) {
          const u = Math.floor(((x + 0.5) * GRID_M - half - at.x - rect[0]) / cell);
          if (u >= width) break;
          const i = y * GRID + x;
          bytes[i] = Math.max(bytes[i]!, from[v * width + u]!);
        }
      }
    }
    this.grid.needsUpdate = true;
    this.onChange(this.grid, [-half, -half, 1 / (2 * half), 1 / (2 * half)]);
  }

  /** A material that draws nothing where the piece stands. */
  private cutOut<M extends Material>(material: M): M {
    const before = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      before(shader, renderer);
      shader.uniforms.cutBox = this.cut;
      shader.vertexShader =
        'varying vec2 vCutAt;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvCutAt = (modelMatrix * vec4(transformed, 1.0)).xz;',
        );
      shader.fragmentShader =
        'uniform vec4 cutBox; varying vec2 vCutAt;\n' +
        shader.fragmentShader.replace(
          'void main() {',
          'void main() {\nif (all(greaterThan(vCutAt, cutBox.xy)) && all(lessThan(vCutAt, cutBox.zw))) discard;',
        );
    };
    material.customProgramCacheKey = () => `cut-out:${key}`;
    return material;
  }
}

function geometryOf(arrays: PlainTile['ground']) {
  const geometry = new BufferGeometry();
  for (const [name, { array, itemSize, normalized }] of Object.entries(arrays))
    geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
  return geometry;
}
/** Loose triangles flat on the ground. */
function flatOf(positions: Float32Array) {
  const up = new Int8Array((positions.length / 3) * 4);
  for (let i = 1; i < up.length; i += 4) up[i] = 127;
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('normal', new BufferAttribute(up, 4, true));
}
function swap(list: Float32Array, size: number, a: number, b: number) {
  for (let i = 0; i < size; i++)
    [list[a * size + i], list[b * size + i]] = [list[b * size + i]!, list[a * size + i]!];
}
