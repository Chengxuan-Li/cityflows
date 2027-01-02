/** The plain town in one of the app's scenes, under its one sun: the tiles' ground, streets as flat
 * bands, buildings and trees. Where the full piece stands they are cut out: ground and streets at its
 * edge, buildings and trees one by one. */
import {
  BufferAttribute,
  BufferGeometry,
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
import type { DrawnMapStyle, VisualSettings } from '../../render/lighting';
import { mapPalettes, style } from '../../render/style';
import { buildingMaterial, groundMaterial } from '../../render3d/context';
import { groundTier, setGroundTier } from '../../render3d/ground-depth';
import type { Weather } from '../../render3d/effects';
import { looks } from '../../render3d/style-looks';
import { lightBreeze, setWaterWind, waterMaterial, waterWindOf } from '../../render3d/water-shader';
import { createTerrain, type Terrain } from '../../render3d/terrain';
import { tileKey, TILE_Z } from '../contract';
import type { ModelMark, Models } from '../places/models';
import { geometryOf } from './arrays';
import { groundMesh, slopesAt } from './laid';
import type { FarLand, Grid } from './land';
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
/** On ground with heights the plain town goes in under the edge of the piece so far, metres: the two
 * grounds meet to a few centimetres, and nothing shows between. */
const UNDER_M = 0.5;
/** The land far off goes down so far at its tiles' edges, metres. */
const FAR_DOWN_M = 80;

/** What the walls' material draws windows by (context.ts). */
const WINDOWS = ['facade', 'windowInfo'];

interface Shown extends Standing {
  group: Group;
  water?: Mesh;
  walks: Mesh;
  pitches?: Mesh;
  buildings: Mesh;
  /** So many of the corners that are drawn are of what is mapped. */
  walls: number;
  /** What the walls' windows are drawn by, while they are not shown. */
  windows?: Record<string, BufferAttribute>;
  trees: Stand;
  roofs: Roofing;
  terrain?: Terrain;
  /** The meshes of its models that are there, each with its place. */
  models: { mark: ModelMark; meshes: Mesh[] }[];
}
/** The land far off as it is drawn: the corners of its mesh's index for each of its tiles. */
interface Far {
  land: FarLand;
  mesh: Mesh;
  parts: { key: string; index: Uint32Array }[];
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
    'ground' | 'water' | 'deep' | 'walks' | 'roads' | 'pitches' | 'banks' | 'docks',
    Material
  > & { buildings: ReturnType<typeof buildingMaterial> };
  private readonly trees: Trees;
  private readonly roofs: RoofParts;
  private readonly plain: Mesh;
  private far: Far | undefined;
  /** The piece's own ground, before the app levels it for the streets. */
  private own: Terrain | undefined;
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
    /** The models of the place files, and to be told when one came. */
    private readonly placed?: { models: Models; came(): void },
  ) {
    into.add(this.ownModels);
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
    const water = (tier: number) => {
      const material = waterMaterial(mapPalettes.light.context.water);
      material.defines = { CF_OPEN_WATER: '' };
      setGroundTier(material, tier);
      return this.cutOut(material);
    };
    this.materials = {
      ground: this.cutOut(groundMaterial()),
      water: water(groundTier.places),
      // On ground with heights no ground lies over it, and it is as high as the piece's, which goes on
      // over its edge (open-water.ts) and is dark where that ends: this one is drawn before it.
      deep: water(-1),
      walks: this.cutOut(flat(walk.sidewalk, groundTier.runway)),
      roads: this.cutOut(flat(style.asphalt, 0)),
      pitches: this.cutOut(
        new MeshLambertMaterial({
          ...{ vertexColors: true, side: DoubleSide },
          ...{ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 },
        }),
      ),
      banks: this.cutOut(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide })),
      docks: this.cutOut(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide })),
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
  setGround(geo: GeoReference, ground?: Ground, heights?: Grid, models: readonly ModelMark[] = []) {
    this.geo = geo;
    this.ground = ground;
    this.own = heights && createTerrain(heights);
    const { min, max } = ground ?? { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } };
    const under = heights ? UNDER_M : 0;
    this.cut.value.set(min.x + under, min.y + under, max.x - under, max.y - under);
    for (const shown of this.tiles.values()) this.place(shown);
    for (const mesh of this.ownModels.children as Mesh[]) mesh.geometry.dispose();
    this.ownModels.clear();
    for (const mark of models) this.ownModels.add(...this.meshesOf(mark));
    this.layerModels();
    if (this.far) this.lay(this.far.mesh, this.far.land.frame);
    this.paintGrid();
  }

  /** The models of the full piece, which leaves out their buildings itself. */
  private readonly ownModels = new Group();
  /** The materials of the models, as this scene draws with them. */
  private readonly modelled = new Map<Material, Material>();
  /** None for a model that is not there. */
  private meshesOf({ model, x, y, groundM = 0, plinth }: ModelMark): Mesh[] {
    const parts = this.placed?.models.get(model);
    if (!parts) return [];
    const meshes = parts.map(({ geometry, material }) => {
      const own = this.modelled.get(material) ?? material.clone();
      this.modelled.set(material, own);
      const mesh = new Mesh(geometry, own);
      mesh.position.set(x, groundM, y);
      return mesh;
    });
    if (plinth) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(plinth, 3));
      geometry.computeVertexNormals();
      meshes.push(new Mesh(geometry, this.plinths));
    }
    for (const mesh of meshes) {
      mesh.receiveShadow = true;
      mesh.castShadow = this.housesCast;
      // A drawn style gives the generated buildings its own colours and windows, by attributes that a
      // model has not: it keeps its own, as the mapped masts and towers do.
      mesh.userData = { element: 'furniture', isBuilding: true };
    }
    return meshes;
  }
  private readonly plinths = new MeshLambertMaterial({ color: 0x8d8981, side: DoubleSide });
  private layerModels() {
    const visible = this.shows?.buildings ?? true;
    this.ownModels.visible = visible;
    for (const { mark, meshes, frame } of this.tileModels())
      for (const mesh of meshes) mesh.visible = visible && !this.insideOf(frame)(mark.x, mark.y);
  }
  private *tileModels() {
    for (const { models, frame } of this.tiles.values())
      for (const model of models) yield { ...model, frame };
  }
  /** Has the models of a tile stand that are there by now; the others as they come. */
  private model(key: string, shown: Shown) {
    const { placed } = this;
    for (const mark of shown.made.models ?? []) {
      if (!placed || shown.models.some((one) => one.mark === mark)) continue;
      const meshes = this.meshesOf(mark);
      if (meshes.length) {
        shown.group.add(...meshes);
        shown.models.push({ mark, meshes });
      } else
        void placed.models.load(mark.model).then((parts) => {
          if (!parts || this.tiles.get(key) !== shown) return;
          this.model(key, shown);
          this.place(shown);
          this.layerModels();
          placed.came();
        });
    }
  }

  /** The land round the town, as far as it is seen, in place of the level ground there. */
  setFar(land: FarLand | undefined) {
    if (land === this.far?.land) return;
    this.far?.mesh.removeFromParent();
    this.far?.mesh.geometry.dispose();
    this.far = land && this.farOf(land);
    this.clearFar();
  }

  private farOf(land: FarLand): Far {
    const { tiles, cells, heights, sideM } = land;
    const side = tiles * cells + 1,
      step = sideM / (side - 1);
    const at = (x: number, y: number) =>
      heights[
        Math.min(side - 1, Math.max(0, Math.round(y / step + (side - 1) / 2))) * side +
          Math.min(side - 1, Math.max(0, Math.round(x / step + (side - 1) / 2)))
      ]!;
    const parts: Far['parts'] = [];
    const each = 3 * ((cells + 1) ** 2 + 8 * (cells + 1));
    const corners = new Float32Array(tiles * tiles * each);
    for (let y = 0; y < tiles; y++)
      for (let x = 0; x < tiles; x++) {
        const made = groundMesh(
          cells + 1,
          (col, row) => {
            const [u, v] = [
              (x * cells + col) * step - sideM / 2,
              (y * cells + row) * step - sideM / 2,
            ];
            return [u, at(u, v), v];
          },
          FAR_DOWN_M,
        );
        const first = parts.length * each;
        corners.set(made.corners, first);
        const tile = { z: TILE_Z, x: (land.x + x) & (2 ** TILE_Z - 1), y: land.y + y } as const;
        parts.push({ key: tileKey(tile), index: made.index.map((i) => i + first / 3) });
      }
    const geometry = geometryOf({
      position: { array: corners, itemSize: 3 },
      normal: { array: slopesAt(corners, step, at), itemSize: 4, normalized: true },
    });
    const mesh = new Mesh(geometry, this.plain.material);
    mesh.position.y = HEIGHT.plain;
    mesh.renderOrder = 2;
    mesh.receiveShadow = true;
    mesh.userData.element = 'ground';
    this.lay(mesh, land.frame);
    this.into.add(mesh);
    return { land, mesh, parts };
  }

  /** Leaves out of the land far off what stands as a tile. */
  private clearFar() {
    const { far, plain } = this;
    plain.visible = !far;
    if (!far) return;
    const left = far.parts.filter(({ key }) => !this.tiles.has(key));
    const index = new Uint32Array(left.reduce((sum, part) => sum + part.index.length, 0));
    let n = 0;
    for (const part of left) {
      index.set(part.index, n);
      n += part.index.length;
    }
    // Three.js frees the index with the geometry alone.
    if (far.mesh.geometry.index) far.mesh.geometry.dispose();
    far.mesh.geometry.setIndex(new BufferAttribute(index, 1));
    far.mesh.visible = n > 0;
  }

  /** How high what stands there has the ground at a place in the scene's frame, metres; `undefined` where
   * there is only the land far off. */
  standsAt({ x, y }: Vec2): number | undefined {
    if (!this.geo) return;
    for (const { terrain, frame, made } of this.tiles.values()) {
      if (!terrain) continue;
      const { at, k } = this.placeOf(frame);
      const [u, v] = [(x - at.x) / k, (y - at.y) / k];
      const half = made.land!.sideM / 2;
      if (Math.abs(u) <= half && Math.abs(v) <= half) return terrain.groundAt(u, v);
    }
    return this.own?.groundAt(x, y);
  }
  /** The same everywhere. */
  heightAt(p: Vec2): number {
    const stands = this.standsAt(p);
    if (stands !== undefined) return stands;
    const { far } = this;
    if (!far || !this.geo) return [...this.tiles.values()][0]?.made.land?.range[0] ?? 0;
    const { at, k } = this.placeOf(far.land.frame);
    const { heights, sideM } = far.land;
    const side = Math.sqrt(heights.length);
    const point = (n: number) =>
      Math.min(side - 1, Math.max(0, Math.round((n / sideM + 0.5) * (side - 1))));
    return heights[point((p.y - at.y) / k) * side + point((p.x - at.x) / k)]!;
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
    for (const { meshes } of this.tileModels())
      for (const mesh of meshes) mesh.castShadow = buildings;
    for (const mesh of this.ownModels.children) mesh.castShadow = buildings;
  }
  private housesCast = true;
  /** What the style has of the town, as the scene shows it of a full piece: roofs it guesses and what stands
   * on them, groves, the app's own crowns, mown pitches. What one of the styles lacks is left out: while the
   * scene still draws in the one before (`shown`), that one's are gone already, and the next one's come
   * with it. */
  setStyle(wanted: DrawnMapStyle, shown = wanted) {
    const [a, b] = [wanted, shown].map(extrasOf);
    const has = (extra: keyof Extras) => !!a?.[extra] && !!b?.[extra];
    const guesses = has('guessedRoofs');
    this.roofs.kind = guesses
      ? 'guessed'
      : has('roofs') && !a!.guessedRoofs && !b!.guessedRoofs
        ? 'mapped'
        : undefined;
    this.trees.setStyle(has('groves'), has('crowns'));
    const pitches = has('pitches');
    if (guesses === this.style.guesses && pitches === this.style.pitches) return;
    this.style = { guesses, pitches };
    for (const tile of this.tiles.values()) this.dress(tile);
  }
  private style = { guesses: true, pitches: true };
  private dress({ buildings, walls, pitches }: Shown) {
    buildings.geometry.setDrawRange(0, this.style.guesses ? Infinity : walls);
    if (pitches) pitches.visible = this.style.pitches;
  }
  /** What the visitor wants to see, as the scene shows it of a full piece. Pavements and footways are one
   * mesh here: it goes with the last of them. */
  setLayers(shows: Shows) {
    this.shows = shows;
    this.trees.shown = shows.layers.trees;
    this.roofs.shown = shows.buildings;
    for (const shown of this.tiles.values()) this.layer(shown);
    this.layerModels();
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
    const { land } = made;
    const [low, high] = land?.range ?? [0, 0];
    const add = (
      geometry: BufferGeometry,
      material: Material,
      element: string,
      height = 0,
      order = 0,
    ) => {
      // Wide enough for what stands over a tile's edge; the corners are not gone through for it.
      geometry.boundingSphere = new Sphere(
        new Vector3(0, (low + high) / 2, 0),
        TILE_REACH_M + (high - low) / 2,
      );
      const mesh = new Mesh(geometry, material);
      mesh.position.y = height;
      mesh.renderOrder = order;
      mesh.receiveShadow = true;
      mesh.userData.element = element;
      group.add(mesh);
      return mesh;
    };
    const { ground, water, deep, walks, roads, pitches, banks, docks, buildings } = this.materials;
    if (land)
      add(geometryOf(land.bare), this.plain.material as Material, 'ground', HEIGHT.plain, 2);
    add(geometryOf(made.ground), ground, 'surroundings', 0, 3);
    const lake =
      made.water.fetch.length > 0
        ? add(
            waterOf(made.water, this.wind),
            land ? deep : water,
            'water',
            land ? -HEIGHT.water : HEIGHT.water,
          )
        : undefined;
    const paths = add(
      land ? geometryOf(land.walks) : flatOf(made.walks),
      walks,
      'walk',
      HEIGHT.walks,
    );
    add(land ? geometryOf(land.roads) : flatOf(made.roads), roads, 'road', HEIGHT.roads);
    const mown = made.pitches && add(geometryOf(made.pitches), pitches, 'marking');
    // As the piece's own (scene.ts): its banks take the colours of the style's ground.
    if (made.banks) add(geometryOf(made.banks), banks, 'surroundings');
    if (made.docks) add(geometryOf(made.docks), docks, 'deck').castShadow = true;
    const houses = add(geometryOf(made.buildings), buildings, 'building');
    houses.castShadow = this.housesCast;
    const roofs = this.roofs.stand(made.roofs, buildings);
    if (roofs.blocks.length) group.add(...roofs.blocks.map(({ mesh }) => mesh));
    const trees = this.trees.stand(made.trees);
    if (trees.meshes.length) group.add(...trees.meshes);
    const shown: Shown = {
      ...{ made, frame, group, water: lake, walks: paths },
      ...{ buildings: houses, walls: made.walls, trees, roofs, models: [] },
      ...(mown && { pitches: mown }),
      ...(land && { terrain: createTerrain(land.grid) }),
    };
    this.layer(shown);
    this.tiles.set(key, shown);
    this.into.add(group);
    this.model(key, shown);
    this.place(shown);
    this.layerModels();
    this.clearFar();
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
    this.far?.mesh.geometry.dispose();
    (this.plain.material as Material).dispose();
    for (const material of Object.values(this.materials)) material.dispose();
    for (const material of [this.plinths, ...this.modelled.values()]) material.dispose();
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
    this.clearFar();
  }

  /** Where the middle of a tile lies in the piece's frame, and its metres in the piece's. */
  private placeOf(frame: Standing['frame']) {
    const geo = this.geo!;
    // A town at 180 degrees has tiles on both sides of that line.
    const turns = Math.round((geo.origin.lon - frame.lon) / 360);
    const at = lonLatToLocal(geo, { ...frame, lon: frame.lon + 360 * turns });
    // Both frames are Mercator, each true to scale at its own latitude.
    const k = Math.cos((geo.origin.lat * Math.PI) / 180) / Math.cos((frame.lat * Math.PI) / 180);
    return { at, k };
  }
  private lay(it: Group | Mesh, frame: Standing['frame']) {
    if (!this.geo) return;
    const { at, k } = this.placeOf(frame);
    it.position.set(at.x, it.position.y, at.y);
    it.scale.set(k, 1, k);
  }

  /** Whether a place in a tile's frame is on the ground of the full piece. */
  private insideOf(frame: Standing['frame']) {
    const { ground } = this;
    if (!ground || !this.geo) return () => false;
    const { at, k } = this.placeOf(frame);
    return (x: number, y: number) => {
      const [u, v] = [at.x + x * k, at.y + y * k];
      return u >= ground.min.x && u < ground.max.x && v >= ground.min.y && v < ground.max.y;
    };
  }

  /** Puts a tile where it lies in the piece's frame, and leaves out what the piece has itself. */
  private place(shown: Shown) {
    const { frame, group, made, buildings, trees, roofs, models } = shown;
    if (!this.geo) return;
    const { at, k } = this.placeOf(frame);
    this.lay(group, frame);
    const inside = this.insideOf(frame);
    // A building is known by the middle of its box, here as in `stretches`.
    const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
    const modelled = (x: number, y: number) =>
      models.some(({ mark }) => same(mark.x, x) && same(mark.y, y));
    const stands = (x: number, y: number) => !inside(x, y) && !modelled(x, y);
    shown.walls = keepStretches(buildings.geometry, made.stretches, stands, made.walls);
    this.dress(shown);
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

type Extras = NonNullable<(typeof looks)['model']['extras']>;
const extrasOf = (style: DrawnMapStyle): Extras | undefined =>
  style === 'standard' ? undefined : looks[style].extras;

/** Without `flow` it is still: no current. */
function waterOf(
  { corners, fetch, flow, index }: Standing['made']['water'],
  wind: typeof lightBreeze,
) {
  const geometry = flatOf(corners);
  if (index) geometry.setIndex(new BufferAttribute(index, 1));
  geometry.setAttribute(
    'flow',
    flow ? new BufferAttribute(flow, 3) : new BufferAttribute(new Int8Array(fetch.length * 4), 4),
  );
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
