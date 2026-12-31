/** The plain town in one of the app's scenes, under its one sun: the tiles' ground, streets as flat
 * bands, buildings and trees. Where the full piece stands they are cut out: ground and streets at its
 * edge, buildings and trees one by one. */
import {
  BufferAttribute,
  type BufferGeometry,
  CircleGeometry,
  ConeGeometry,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  type Material,
  Mesh,
  MeshLambertMaterial,
  RedFormat,
  Sphere,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
  Vector4,
} from 'three';
import { lonLatToLocal, type GeoReference } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { mapPalettes, style } from '../../render/style';
import { buildingMaterial, groundMaterial } from '../../render3d/context';
import { leafy } from '../../render3d/crowns';
import { groundTier, setGroundTier } from '../../render3d/ground-depth';
import type { Weather } from '../../render3d/effects';
import { lightBreeze, setWaterWind, waterMaterial, waterWindOf } from '../../render3d/water-shader';
import { geometryOf } from './arrays';
import type { Drawing, Standing } from './outskirts';

/** The ground of a piece in its city's frame. */
export interface Ground {
  min: Vec2;
  max: Vec2;
}

/** The bare ground under everything reaches so far, metres: past the haze, short of where the scene's
 * camera stops, whose cut would show as a line. */
const PLAIN_M = 12_000;
/** The grid of how built up the ground is: cells a side, and metres to one. */
const GRID = 1024,
  GRID_M = 10;
/** From a tile's middle to the furthest of what it draws, metres; a tile is at most 2.5 km wide. */
const TILE_REACH_M = 2_600;
/** Heights over the scene's ground, metres, as the app's own layers lie: the bare ground lowest. */
const HEIGHT = { plain: -0.04, water: -0.02, walks: -0.01, roads: 0 };

interface Shown extends Standing {
  group: Group;
  water?: Mesh;
  buildings: Mesh;
  /** The broadleaves and the conifers. */
  trees: InstancedMesh[];
}

export class Around implements Drawing {
  private readonly tiles = new Map<string, Shown>();
  private geo: GeoReference | undefined;
  private ground: Ground | undefined;
  /** The weather whose wind and rain are on the water. */
  private weather: Weather | undefined;
  private wind = lightBreeze;
  /** The box that is cut out, in the scene's x and z: min, max. */
  private readonly cut = { value: new Vector4() };
  private readonly materials: Record<
    'ground' | 'water' | 'walks' | 'roads' | 'buildings',
    Material
  >;
  /** Crown and conifer, one high on a radius of one, in the outline, the shades and the leaves of the
   * app's (render3d/crowns.ts). */
  private readonly crowns = [
    shaded(new SphereGeometry(1, 7, 4).scale(1.4, 0.36, 1.4).translate(0, 0.64, 0)),
    shaded(new ConeGeometry(1.05, 0.9, 7).translate(0, 0.55, 0)),
  ] as const;
  private readonly leaves = [false, true].map((needle) =>
    leafy(new MeshLambertMaterial({ vertexColors: true }), needle, false),
  );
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
    private readonly onGrid: (grid: DataTexture, rect: [number, number, number, number]) => void,
  ) {
    const flat = (color: number, tier: number) => {
      const material = new MeshLambertMaterial({ color, side: DoubleSide });
      if (tier) setGroundTier(material, tier);
      return material;
    };
    const { background, walk, buildings } = mapPalettes.light;
    const walls = buildingMaterial(buildings.window);
    walls.side = DoubleSide;
    const water = waterMaterial(mapPalettes.light.context.water);
    water.defines = { CF_OPEN_WATER: '' };
    setGroundTier(water, groundTier.places);
    this.materials = {
      ground: this.cutOut(groundMaterial()),
      water: this.cutOut(water),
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
    into.add(this.plain);
  }

  /** The frame the tiles are placed in, and the full piece they are cut to, where one stands. */
  setGround(geo: GeoReference, ground?: Ground) {
    this.geo = geo;
    this.ground = ground;
    const { min, max } = ground ?? { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } };
    this.cut.value.set(min.x, min.y, max.x, max.y);
    for (const shown of this.tiles.values()) this.place(shown);
    this.paintGrid();
  }

  /** The wind and the rain on the water. */
  setWeather(weather: Weather) {
    if (weather === this.weather) return;
    this.weather = weather;
    this.wind = waterWindOf(weather);
    for (const { water } of this.tiles.values()) if (water) setWaterWind(water.geometry, this.wind);
  }

  add(key: string, { made, frame }: Standing) {
    const group = new Group();
    const add = (
      geometry: BufferGeometry,
      material: Material,
      element: string,
      height = 0,
      order = 0,
    ) => {
      // Wide enough for what stands over a tile's edge; the corners are not gone through for it.
      geometry.boundingSphere = new Sphere(new Vector3(), TILE_REACH_M);
      const mesh = new Mesh(geometry, material);
      mesh.position.y = height;
      mesh.renderOrder = order;
      mesh.receiveShadow = true;
      mesh.userData.element = element;
      group.add(mesh);
      return mesh;
    };
    const { ground, water, walks, roads, buildings } = this.materials;
    add(geometryOf(made.ground), ground, 'surroundings', 0, 3);
    const lake =
      made.water.fetch.length > 0
        ? add(waterOf(made.water, this.wind), water, 'water', HEIGHT.water)
        : undefined;
    add(flatOf(made.walks), walks, 'walk', HEIGHT.walks);
    add(flatOf(made.roads), roads, 'road', HEIGHT.roads);
    const houses = add(geometryOf(made.buildings), buildings, 'building');
    houses.castShadow = true;
    const trees = this.crowns.map((crown, i) => {
      const mesh = new InstancedMesh(crown, this.leaves[i], 0);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.element = 'tree';
      group.add(mesh);
      return mesh;
    });
    const shown = { made, frame, group, water: lake, buildings: houses, trees };
    this.tiles.set(key, shown);
    this.into.add(group);
    this.place(shown);
    this.paintGrid();
  }

  /** Hides the tiles and shows them one more at each step, so that they do not all go to the graphics
   * card in one frame. */
  *oneByOne() {
    const groups = [...this.tiles.values()].map(({ group }) => group);
    for (const group of groups) group.visible = false;
    for (const group of groups) {
      yield;
      group.visible = true;
    }
    yield;
  }

  destroy() {
    for (const key of [...this.tiles.keys()]) this.remove(key);
    this.into.clear();
    this.plain.geometry.dispose();
    (this.plain.material as Material).dispose();
    for (const part of [...Object.values(this.materials), ...this.crowns, ...this.leaves])
      part.dispose();
    this.grid.dispose();
  }

  remove(key: string) {
    const shown = this.tiles.get(key);
    if (!shown) return;
    this.tiles.delete(key);
    const { group, trees } = shown;
    group.removeFromParent();
    for (const mesh of trees) mesh.dispose();
    for (const child of group.children)
      if (!trees.includes(child as InstancedMesh)) (child as Mesh).geometry.dispose();
  }

  /** Puts a tile where it lies in the piece's frame, and leaves out what the piece has itself. */
  private place({ frame, group, made, buildings, trees }: Shown) {
    const { geo, ground } = this;
    if (!geo) return;
    // A town at 180 degrees has tiles on both sides of that line.
    const turns = Math.round((geo.origin.lon - frame.lon) / 360);
    const at = lonLatToLocal(geo, { ...frame, lon: frame.lon + 360 * turns });
    // Both frames are Mercator, each true to scale at its own latitude.
    const k = Math.cos((geo.origin.lat * Math.PI) / 180) / Math.cos((frame.lat * Math.PI) / 180);
    group.position.set(at.x, 0, at.y);
    group.scale.set(k, 1, k);
    const inside = (x: number, y: number) => {
      if (!ground) return false;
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
    // Three.js frees no index but the one a geometry has as it is disposed; the rest is loaded again.
    if (buildings.geometry.index) buildings.geometry.dispose();
    buildings.geometry.setIndex(
      n === total ? null : new BufferAttribute(n ? index.slice(0, n) : new Uint32Array(3), 1),
    );
    const { matrices, colours, conifers } = made.trees;
    const count = matrices.length / 16;
    const broad = count - conifers;
    for (const [mesh, from, to] of [
      [trees[0]!, 0, broad],
      [trees[1]!, broad, count],
    ] as const) {
      const kept: number[] = [];
      for (let i = from; i < to; i++)
        if (!inside(matrices[16 * i + 12]!, matrices[16 * i + 14]!)) kept.push(i);
      const some = (list: Float32Array, size: number) => {
        if (kept.length === count) return list;
        const out = new Float32Array(kept.length * size);
        kept.forEach((i, at) => out.set(list.subarray(i * size, (i + 1) * size), at * size));
        return out;
      };
      mesh.dispose();
      mesh.instanceMatrix = new InstancedBufferAttribute(some(matrices, 16), 16);
      mesh.instanceColor = new InstancedBufferAttribute(some(colours, 3), 3);
      mesh.count = kept.length;
      mesh.visible = kept.length > 0;
      mesh.computeBoundingSphere();
    }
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
    this.onGrid(this.grid, [-half, -half, 1 / (2 * half), 1 / (2 * half)]);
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

/** Still water: no current. */
function waterOf({ corners, fetch }: Standing['made']['water'], wind: typeof lightBreeze) {
  const geometry = flatOf(corners);
  geometry.setAttribute('flow', new BufferAttribute(new Int8Array(fetch.length * 4), 4));
  geometry.setAttribute('wave', new BufferAttribute(new Float32Array(fetch.length * 2), 2));
  geometry.userData.fetch = fetch;
  setWaterWind(geometry, wind);
  return geometry;
}

/** Loose triangles flat on the ground. */
function flatOf(positions: Float32Array) {
  const up = new Int8Array((positions.length / 3) * 4);
  for (let i = 1; i < up.length; i += 4) up[i] = 127;
  return geometryOf({
    position: { array: positions, itemSize: 3 },
    normal: { array: up, itemSize: 4, normalized: true },
  });
}

/** Darker underneath and light on top, as the app's crowns are. */
function shaded(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const colours = Array.from({ length: position.count }, (_, i) => {
    const top = Math.min(1, Math.max(0, (position.getY(i) - 0.35) / 0.6));
    return Array<number>(3).fill(0.55 + 0.55 * top);
  });
  return geometry.setAttribute('color', new Float32BufferAttribute(colours.flat(), 3));
}
