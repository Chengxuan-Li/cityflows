/** The plain town in one of the app's scenes, under its one sun: the tiles' ground, streets as flat
 * bands, buildings and trees. Where the full piece stands they are cut out: ground and streets at its
 * edge, buildings and trees one by one. */
import {
  BufferAttribute,
  type BufferGeometry,
  CircleGeometry,
  DataTexture,
  DoubleSide,
  Group,
  type InstancedMesh,
  LinearFilter,
  type Material,
  Mesh,
  MeshLambertMaterial,
  RedFormat,
  Sphere,
  UnsignedByteType,
  Vector3,
  Vector4,
} from 'three';
import { lonLatToLocal, type GeoReference } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import type { VisualSettings } from '../../render/lighting';
import { mapPalettes, style } from '../../render/style';
import { buildingMaterial, groundMaterial } from '../../render3d/context';
import { groundTier, setGroundTier } from '../../render3d/ground-depth';
import type { Weather } from '../../render3d/effects';
import { lightBreeze, setWaterWind, waterMaterial, waterWindOf } from '../../render3d/water-shader';
import { geometryOf } from './arrays';
import type { Drawing, Standing } from './outskirts';
import { keepStretches, RoofParts, type Roofing } from './roof-details';
import type { Shows } from './layers';
import { Trees, type Stand } from './trees';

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

/** What the walls' material draws windows by (context.ts). */
const WINDOWS = ['facade', 'windowInfo'];

interface Shown extends Standing {
  group: Group;
  water?: Mesh;
  walks: Mesh;
  buildings: Mesh;
  /** What the walls' windows are drawn by, while they are not shown. */
  windows?: Record<string, BufferAttribute>;
  trees: Stand;
  roofs: Roofing;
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
    'ground' | 'water' | 'walks' | 'roads' | 'pitches',
    Material
  > & { buildings: ReturnType<typeof buildingMaterial> };
  private readonly trees: Trees;
  private readonly roofs: RoofParts;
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
    this.trees = new Trees(into);
    this.roofs = new RoofParts(into);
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
      pitches: this.cutOut(
        new MeshLambertMaterial({
          ...{ vertexColors: true, side: DoubleSide },
          ...{ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 },
        }),
      ),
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

  /** What the camera looks at, in the scene's frame, and from how far: there the trees are the app's, and
   * the roofs have on them what the app puts there. */
  focus({ x, y }: Vec2, awayM: number) {
    this.trees.focus(x, y, awayM);
    this.roofs.focus(x, y, awayM);
  }
  /** What throws a shadow, by the settings. */
  setCasters({ trees, buildings }: VisualSettings['casters']) {
    this.trees.casting = trees;
    this.roofs.casting = this.housesCast = buildings;
    for (const shown of this.tiles.values()) shown.buildings.castShadow = buildings;
  }
  private housesCast = true;
  /** What the visitor wants to see, as the scene shows it of a full piece. Pavements and footways are one
   * mesh here: it goes with the last of them. */
  setLayers(shows: Shows) {
    this.shows = shows;
    this.trees.shown = shows.layers.trees;
    this.roofs.shown = shows.buildings;
    for (const shown of this.tiles.values()) this.layer(shown);
  }
  private shows: Shows | undefined;
  private layer(shown: Shown) {
    if (!this.shows) return;
    const { layers, buildings } = this.shows;
    shown.buildings.visible = buildings;
    shown.walks.visible = layers.sidewalks || layers.footways;
    if (layers.buildingDetails === !shown.windows) return;
    const { geometry } = shown.buildings;
    // Three.js frees the buffers of those a geometry has as it is disposed.
    geometry.dispose();
    if (shown.windows) {
      for (const [name, attribute] of Object.entries(shown.windows))
        geometry.setAttribute(name, attribute);
      shown.windows = undefined;
      return;
    }
    shown.windows = {};
    for (const name of WINDOWS) {
      if (!geometry.hasAttribute(name)) continue;
      shown.windows[name] = geometry.getAttribute(name) as BufferAttribute;
      geometry.deleteAttribute(name);
    }
  }
  /** The walls, whose windows are lit after dark as the scene lights its own: with the same program too,
   * the dearest of all. */
  get walls() {
    return this.materials.buildings;
  }
  get detailedTrees() {
    return this.trees.detailed;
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
    const { ground, water, walks, roads, pitches, buildings } = this.materials;
    add(geometryOf(made.ground), ground, 'surroundings', 0, 3);
    const lake =
      made.water.fetch.length > 0
        ? add(waterOf(made.water, this.wind), water, 'water', HEIGHT.water)
        : undefined;
    const paths = add(flatOf(made.walks), walks, 'walk', HEIGHT.walks);
    add(flatOf(made.roads), roads, 'road', HEIGHT.roads);
    if (made.pitches) add(geometryOf(made.pitches), pitches, 'marking');
    const houses = add(geometryOf(made.buildings), buildings, 'building');
    houses.castShadow = this.housesCast;
    const roofs = this.roofs.stand(made.roofs, buildings);
    if (roofs.blocks.length) group.add(...roofs.blocks.map(({ mesh }) => mesh));
    const trees = this.trees.stand(made.trees);
    if (trees.meshes.length) group.add(...trees.meshes);
    const shown: Shown = {
      ...{ made, frame, group, water: lake, walks: paths },
      ...{ buildings: houses, trees, roofs },
    };
    this.layer(shown);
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
    this.trees.destroy();
    this.roofs.destroy();
    this.into.clear();
    this.plain.geometry.dispose();
    (this.plain.material as Material).dispose();
    for (const material of Object.values(this.materials)) material.dispose();
    this.grid.dispose();
  }

  remove(key: string) {
    const shown = this.tiles.get(key);
    if (!shown) return;
    this.tiles.delete(key);
    const { group, trees, roofs } = shown;
    group.removeFromParent();
    this.trees.remove(trees);
    this.roofs.remove(roofs);
    for (const child of group.children)
      if (!trees.meshes.includes(child as InstancedMesh)) (child as Mesh).geometry.dispose();
  }

  /** Puts a tile where it lies in the piece's frame, and leaves out what the piece has itself. */
  private place({ frame, group, made, buildings, trees, roofs }: Shown) {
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
    const stands = (x: number, y: number) => !inside(x, y);
    keepStretches(buildings.geometry, made.stretches, stands);
    this.roofs.keep(roofs, { ...at, k }, stands);
    this.trees.keep(trees, made.trees, { ...at, k }, stands);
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
