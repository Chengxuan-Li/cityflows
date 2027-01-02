/** The buildings: a three.js scene drawn inside the map, in the map's own GL context. So they
 * hide each other and stand on the map exactly, whatever the camera does, the names stay above
 * them, and one canvas is smoothed and sent to the screen.
 *
 * The scene is in metres from the centre of one tile near the view, x east, y up, z south; each
 * tile's group is placed by its frame. The map's camera comes as one matrix in 64-bit numbers;
 * `follow` takes the camera's place out of it, so that what the GPU gets stays small. */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Fog,
  Group,
  type Material,
  Matrix4,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  Sphere,
  Vector3,
  Vector4,
  WebGLRenderer,
} from 'three';
import { TILE_Z, frameOf, tileAt, tileKey, type TileId, type TileMesh } from '../contract';
import { materialFor } from '../build/materials';
import { metresPerPixel } from './footprint';
import { feetOf, FOOT, footOfAll, footOfVertices, type Ground } from './ground';
import { HAZE, hazeOf, hazeOver, skyLight, SUN, sunLight } from './light';
import type { StandingModel, TileWithModels } from '../places/on-page';
import { ask, asking, BUILDING, buildingOfVertices, makeTint, numberTile } from './picking';

const SIDE = 2 ** TILE_Z;
/** The scene moves to a tile near the view when its own is this many tiles away. */
const FAR_TILES = 6;
/** How long a new tile's buildings take to rise, ms. */
const RISE_MS = 700;
/** They sink so many times faster. */
const SINK = 1.7;
/** How far the edge of a shadow is soft, metres. */
const SOFT_M = 0.5;
const SHADOW_PX = 4096;
/** Over terrain the shadows lie on a sheet of so many squares to a side. */
const SHADE_CELLS = 256;

/** While buildings rise their shadows are drawn anew this often, ms. */
const SHADE_MS = 200;

/** `b - a` round the grid, the short way. */
const across = (a: number, b: number) => ((b - a + SIDE * 1.5) % SIDE) - SIDE / 2;

/** Where a tile's group stands in a scene about another tile, metres, and its scale: a metre is
 * another length on the map at another latitude. */
export function placeOf(tile: TileId, origin: TileId) {
  const { sideM } = frameOf(origin);
  return {
    x: across(origin.x, tile.x) * sideM,
    z: (tile.y - origin.y) * sideM,
    scale: sideM / frameOf(tile).sideM,
  };
}

/** Takes a map's matrix, from the scene to the screen, apart: the camera's place, and what is left
 * when the scene is told from there, turned to look at `target`. */
export function cameraOf(whole: Matrix4, target: Vector3) {
  // The camera is the one point the matrix sends to no place on the screen.
  const eye = new Vector4(0, 0, 1, 0).applyMatrix4(whole.clone().invert());
  const position = new Vector3(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w);
  const world = new Matrix4();
  const ahead = target.clone().sub(position);
  // Straight down, any level direction does for up.
  const up =
    Math.hypot(ahead.x, ahead.z) < 1e-3 * ahead.length()
      ? new Vector3(0, 0, -1)
      : new Vector3(0, 1, 0);
  world.lookAt(position, target, up).setPosition(position);
  return { world, projection: whole.clone().multiply(world) };
}

/** The map's view for a scene about the tile `origin`: the camera, and the ground in the middle, which is
 * `highM` high there. */
export function viewFrom(
  map: number[],
  centre: { lng: number; lat: number },
  origin: TileId,
  highM = 0,
) {
  const { sideM, lon, lat } = frameOf(origin);
  // The map repeats round the world: the scene stands in the copy the view is in.
  const turns = Math.round((centre.lng - lon) / 360);
  const unit = 1 / (SIDE * sideM);
  const [x, y] = [(origin.x + 0.5) / SIDE + turns, (origin.y + 0.5) / SIDE];
  // The map: x east, y south, z up, the world 1 across. The scene: x east, y up, z south.
  const toMap = new Matrix4().set(unit, 0, 0, x, 0, 0, unit, y, 0, unit, 0, 0, 0, 0, 0, 1);
  const whole = new Matrix4().fromArray(map).multiply(toMap);
  const mercator = (deg: number) => Math.log(Math.tan(Math.PI / 4 + (deg * Math.PI) / 360));
  const target = new Vector3(
    ((centre.lng - turns * 360 - lon) / 360) * SIDE * sideM,
    highM,
    ((mercator(lat) - mercator(centre.lat)) / (2 * Math.PI)) * SIDE * sideM,
  );
  return { ...cameraOf(whole, target), target };
}
/** Has a scene drawn from there. */
export function lookFrom(
  camera: PerspectiveCamera,
  { world, projection }: ReturnType<typeof cameraOf>,
) {
  camera.matrix.copy(world);
  camera.matrixWorldNeedsUpdate = true;
  camera.projectionMatrix.copy(projection);
  camera.projectionMatrixInverse.copy(projection).invert();
  return new Vector3().setFromMatrixPosition(world);
}

/** How far the furthest corner lies from the tile's middle, metres. A tile has a million numbers, and
 * three's own way of asking them was most of the time that a new tile took on the page's thread. */
export function reachOfAll(positions: Float32Array) {
  let most = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!,
      y = positions[i + 1]!,
      z = positions[i + 2]!;
    const far = x * x + y * y + z * z;
    if (far > most) most = far;
  }
  return Math.sqrt(most);
}

/** A building by its tile and its id there. */
export interface BuildingAt {
  tile: TileId;
  id: string;
}

interface Shown {
  tile: TileId;
  ids: string[];
  group: Group;
  bytes: number;
  /** How far it has risen, 0 to 1, and whether it is to stand or to sink. */
  risen: number;
  up: boolean;
  /** Its trees, and how far they have grown, 0 to 1. */
  trees?: Mesh;
  grown: number;
}

interface TownOptions {
  id?: string;
  /** A layer on the same map whose renderer this one draws with, so with the same materials. It has
   * its own scene and shadows: of two towns in one place neither shades the other. */
  beside?: TownLayer;
  /** The side of its shadow map. */
  shadowPx?: number;
  /** Whether it has shadows now; once it has none it gets no more. */
  shadows?: () => boolean;
  /** Where the haze is full: how far the ground is drawn for an eye so high, metres. */
  reachOf?: (eyeM: number) => number;
  /** What it stands on where the map has terrain; absent, on level ground at 0. */
  ground?: Ground;
}

/** The meshes of a built tile that are drawn by the walls' shader, and the one of its trees. */
const FACADES = 'facades';
const TREES = 'trees';
/** The height of what rises, as a part of its own: fast at first. */
const heightAt = (risen: number) => Math.max(0.01, 1 - (1 - risen) ** 3);

export class TownLayer implements CustomLayerInterface {
  readonly id: string;
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map?: GlMap;
  private renderer?: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera();
  private readonly sun = sunLight();
  private readonly fog = new Fog(HAZE);
  private readonly haze = hazeOver(this.fog);
  private readonly ground: Mesh;
  /** The map's terrain, where it has any, and the last of its changes that the shadows know. */
  readonly terrain?: Ground;
  private terrainVersion = 0;
  /** Asks the map for its ground before each frame; there only with terrain. */
  prerender?: CustomLayerInterface['prerender'];
  private readonly tiles = new Map<string, Shown>();
  private origin?: TileId;
  /** What the shadows were last drawn for. */
  private shaded = { x: NaN, z: NaN, reach: 0 };
  private stale = true;
  private shadedAt = 0;
  /** How often the shadows were drawn. */
  private shades = 0;
  /** Called after a frame that shows tiles which the one before did not. */
  onShown: ((keys: string[]) => void) | null = null;
  private news: string[] = [];
  private readonly beside?: TownLayer;
  private readonly shadows: () => boolean;
  private readonly reachOf?: (eyeM: number) => number;
  /** The part of the view's width that is drawn, 0 to 1. */
  private clip: readonly [number, number] = [0, 1];
  /** Tiles came since the last frame that was drawn. */
  private fresh = false;
  /** Whether trees stand with the buildings (woods.ts). While only some of the tiles stand they do not: the
   * wood goes on beside them, flat. */
  woods = true;
  /** The chosen building, tinted, and its tile's meshes that are drawn once more for it. */
  private chosen?: BuildingAt;
  private readonly mark = new Group();
  private readonly tint = makeTint();
  private question?: { x: number; y: number; tell(building?: BuildingAt): void };

  constructor({
    id = 'town-buildings',
    beside,
    shadowPx = SHADOW_PX,
    shadows = () => true,
    reachOf,
    ground = beside?.terrain,
  }: TownOptions = {}) {
    this.reachOf = reachOf;
    this.id = id;
    this.shadows = shadows;
    this.beside = beside;
    this.scene.add(skyLight(), this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(shadowPx, shadowPx);
    const shade = new ShadowMaterial({
      color: new Color('#26344a'),
      opacity: 0.34,
      depthWrite: false,
      fog: false,
    });
    this.terrain = ground;
    const cells = ground ? SHADE_CELLS : 1;
    this.ground = new Mesh(new PlaneGeometry(1, 1, cells, cells).rotateX(-Math.PI / 2), shade);
    this.ground.position.y = 0.05;
    if (ground) {
      ground.stand(shade, 'sheet');
      this.ground.frustumCulled = false;
      ground.stand(this.tint);
      ground.stand(asking);
      if (!beside)
        this.prerender = (_gl, input) => {
          if (this.renderer && !input.defaultProjectionData.projectionTransition)
            ground.draw(this.renderer, input);
        };
    }
    this.ground.receiveShadow = true;
    this.ground.onBeforeRender = this.asTheMap;
    this.haze.onBeforeRender = this.asTheMap;
    this.scene.fog = this.fog;
    this.scene.add(this.ground, this.mark);
    // The map has its own haze over terrain.
    if (!ground) this.scene.add(this.haze);
    this.camera.matrixAutoUpdate = false;
  }

  onAdd(map: GlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.renderer = this.beside?.renderer;
    if (this.renderer) return;
    this.renderer = new WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
  }

  onRemove() {
    this.waiting.clear();
    this.answer();
    this.tint.dispose();
    for (const { tile } of [...this.tiles.values()]) this.remove(tile);
    this.ground.geometry.dispose();
    (this.ground.material as ShadowMaterial).dispose();
    this.haze.geometry.dispose();
    (this.haze.material as Material).dispose();
    for (const material of this.models.values()) material.dispose();
    this.models.clear();
    // With its shadow map.
    this.sun.dispose();
    if (!this.beside) this.renderer?.dispose();
    this.renderer = undefined;
  }

  /** The building at a point of the view, `x` and `y` parts of it from its top left; none where
   * something else is in front. */
  pick(x: number, y: number): Promise<BuildingAt | undefined> {
    this.answer();
    if (!this.tiles.size) return Promise.resolve(undefined);
    return new Promise((tell) => {
      this.question = { x, y, tell };
      this.map?.triggerRepaint();
    });
  }

  private answer(building?: BuildingAt) {
    this.question?.tell(building);
    this.question = undefined;
  }

  /** Tints a building, or none. */
  choose(building?: BuildingAt) {
    this.chosen = building;
    this.markChosen();
    this.map?.triggerRepaint();
  }

  private markChosen() {
    this.mark.clear();
    const { chosen } = this;
    const shown = chosen && this.tiles.get(tileKey(chosen.tile));
    const at = shown ? shown.ids.indexOf(chosen.id) : -1;
    if (at < 0) return;
    this.tint.uniforms.chosen!.value = at + 1;
    for (const { geometry } of shown!.group.children as Mesh[])
      if (geometry.hasAttribute(BUILDING)) {
        const mesh = new Mesh(geometry, this.tint);
        // Over the shadows on the ground.
        mesh.renderOrder = 1;
        this.mark.add(mesh);
      }
  }

  /** Draws only what is between two parts of the view's width, 0 to 1 from the left. */
  clipTo(from: number, to: number) {
    this.clip = [from, to];
    this.map?.triggerRepaint();
  }

  /** The clip in the canvas's own pixels, which are the device's. What is outside keeps its colour
   * and its depth. */
  private cut(renderer: WebGLRenderer, { width, height }: HTMLCanvasElement) {
    const [from, to] = this.clip.map((part) => Math.round(part * width)) as [number, number];
    renderer.setScissor(from, 0, to - from, height);
    renderer.setScissorTest(true);
  }

  /** The walls' shader takes seconds to compile, and drawing with it before that is done stops the
   * picture. So it is compiled aside as soon as the map is there, and tiles that need it wait:
   * what stood in their place goes on standing. */
  private compiled: 'no' | 'asked' | 'yes' = 'no';
  private readonly waiting = new Map<string, TileWithModels>();
  private compiling?: Promise<void>;
  private compile(renderer: WebGLRenderer) {
    // The materials of a borrowed renderer are compiled once, by the layer that lends it.
    this.compiling = this.beside ? this.beside.compiling : this.compileAside(renderer);
    if (!this.compiling) return;
    this.compiled = 'asked';
    void this.compiling.then(() => {
      this.compiled = 'yes';
      const waiting = [...this.waiting.values()];
      this.waiting.clear();
      for (const built of waiting) this.add(built);
    });
  }
  private async compileAside(renderer: WebGLRenderer) {
    const plane = new PlaneGeometry(1, 1);
    const each = new Group();
    for (const name of [FACADES, 'walls', 'glass'])
      each.add(Object.assign(new Mesh(plane, this.materialOf(name)), { receiveShadow: true }));
    // Compiled for the lights of the scene it is drawn in.
    await renderer.compileAsync(each, this.camera, this.scene);
    plane.dispose();
  }

  /** Shows a tile, in the place of the same tile as it was. */
  add(built: TileWithModels) {
    const key = tileKey(built.tile);
    this.waiting.delete(key);
    if (this.compiled !== 'yes' && built.meshes.some(({ material }) => material === FACADES)) {
      this.waiting.set(key, built);
      return;
    }
    const before = this.tiles.get(key);
    if (before) this.free(before);
    const group = new Group();
    let trees: Mesh | undefined;
    const feet = this.terrain && feetOf(built.meshes, built.ids.length);
    for (const one of built.meshes) {
      if (!one.index.length) continue;
      const mesh = this.meshOf(one, feet);
      group.add(mesh);
      if (one.material === TREES) trees = mesh;
    }
    for (const model of built.models ?? []) group.add(...this.meshesOfModel(model));
    this.origin ??= built.tile;
    this.place(group, built.tile);
    this.scene.add(group);
    // A tile built again does not rise again.
    // Nor does the town as it was, beside the one that stands.
    const risen = before?.risen ?? (this.beside ? 1 : 0);
    const { tile, ids, bytes } = built;
    const grown = before?.grown ?? risen;
    const up = before?.up ?? true;
    this.tiles.set(key, { tile, ids, group, bytes, risen, up, trees, grown });
    if (this.chosen && tileKey(this.chosen.tile) === key) this.markChosen();
    if (!before) this.news.push(key);
    this.fresh = true;
    this.repaint();
  }

  remove(tile: TileId) {
    const key = tileKey(tile);
    this.waiting.delete(key);
    const shown = this.tiles.get(key);
    if (!shown) return;
    this.free(shown);
    this.tiles.delete(key);
    if (!shown.group.visible) return;
    if (this.chosen && tileKey(this.chosen.tile) === key) this.markChosen();
    this.repaint();
  }

  /** Has a tile's buildings stand or sink into the ground, where they are not seen. */
  setUp(key: string, up: boolean) {
    const shown = this.tiles.get(key);
    if (!shown || shown.up === up) return;
    shown.up = up;
    this.map?.triggerRepaint();
  }

  /** The tiles there are, and how far each has risen, 0 to 1. */
  *standing() {
    for (const [key, { tile, risen }] of this.tiles) yield { key, tile, risen };
  }

  /** Whether a tile's buildings stand in their full height. */
  hasRisen(tile: TileId) {
    return this.tiles.get(tileKey(tile))?.risen === 1;
  }

  /** Whether any of it is seen. */
  get isSeen() {
    return [...this.tiles.values()].some(({ risen, up }) => risen > 0 || up);
  }

  /** What another layer of this map draws with, once it is there. */
  get drawsWith() {
    return this.renderer;
  }

  /** What is on the GPU, for the page's own numbers. */
  report() {
    let [triangles, bytes, seen] = [0, 0, 0];
    for (const shown of this.tiles.values()) {
      if (shown.risen > 0) seen++;
      bytes += shown.bytes;
      for (const mesh of shown.group.children as Mesh[])
        triangles += (mesh.geometry.index ?? mesh.geometry.getAttribute('position')).count / 3;
    }
    const geometries = this.renderer?.info.memory.geometries ?? 0;
    const { shades } = this;
    return { tiles: this.tiles.size, seen, geometries, triangles, bytes, shades };
  }

  private repaint() {
    this.stale = true;
    this.map?.triggerRepaint();
  }

  private free({ group }: Shown) {
    this.scene.remove(group);
    for (const mesh of group.children as Mesh[]) mesh.geometry.dispose();
  }

  private place(group: Group, tile: TileId) {
    const { x, z, scale } = placeOf(tile, this.origin!);
    group.position.set(x, 0, z);
    group.scale.set(scale, scale, scale);
  }

  private materialOf(name: string) {
    const material = materialFor(name);
    return this.terrain?.stand(material, 'building', name) ?? material;
  }

  private meshOf(built: TileMesh, feet?: Float32Array) {
    const { material, positions, normals, colours, index, attributes = {} } = built;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    if (colours) geometry.setAttribute('color', new BufferAttribute(colours, 3, true));
    for (const [name, { array, itemSize, normalized }] of Object.entries(attributes))
      geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
    const buildings = buildingOfVertices(built);
    if (buildings) geometry.setAttribute(BUILDING, new BufferAttribute(buildings, 1));
    if (feet) geometry.setAttribute(FOOT, new BufferAttribute(footOfVertices(built, feet), 2));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.boundingSphere = new Sphere(new Vector3(), reachOfAll(positions));
    // Once on the GPU the page needs no second copy.
    const drop = function (this: BufferAttribute) {
      this.array = new (this.array.constructor as Uint32ArrayConstructor)(0);
    };
    for (const attribute of Object.values(geometry.attributes))
      (attribute as BufferAttribute).onUpload(drop);
    geometry.index!.onUpload(drop);
    // A pane casts no shadow that its wall does not.
    return this.meshWith(geometry, this.materialOf(material), material !== 'glass');
  }

  /** A model in the place of its building, whose number it has for a click. */
  private meshesOfModel({ mark, building, parts }: StandingModel) {
    return parts.map(({ geometry: whole, material }) => {
      const geometry = whole.clone().translate(mark.x, 0, mark.y);
      const { count, array } = geometry.getAttribute('position');
      geometry.setAttribute(
        BUILDING,
        new BufferAttribute(new Uint16Array(count).fill(building + 1), 1),
      );
      if (this.terrain) geometry.setAttribute(FOOT, new BufferAttribute(footOfAll(mark, count), 2));
      geometry.boundingSphere = new Sphere(new Vector3(), reachOfAll(array as Float32Array));
      let own = this.models.get(material);
      if (!own) {
        own = material.clone();
        this.terrain?.stand(own, 'building');
        this.models.set(material, own);
      }
      return this.meshWith(geometry, own, true);
    });
  }
  /** The materials of the models, as this layer draws with them. */
  private readonly models = new Map<Material, Material>();

  private meshWith(geometry: BufferGeometry, material: Material, castShadow: boolean) {
    const mesh = new Mesh(geometry, material);
    mesh.userData.reach = geometry.boundingSphere!.radius;
    if (this.terrain) mesh.customDepthMaterial = this.terrain.depth;
    mesh.receiveShadow = true;
    mesh.castShadow = castShadow;
    mesh.onBeforeRender = (_renderer, _scene, _camera, _geometry, drawnWith) => {
      this.asTheMap();
      numberTile(drawnWith, mesh.parent!.userData.number as number);
    };
    return mesh;
  }

  render(
    gl: WebGL2RenderingContext | WebGLRenderingContext,
    { defaultProjectionData }: CustomRenderMethodInput,
  ) {
    const { map, renderer } = this;
    if (renderer && this.compiled === 'no') this.compile(renderer);
    // On the globe itself, far out, no building is drawn.
    if (!map || !renderer || !this.isSeen || defaultProjectionData.projectionTransition > 0)
      return this.answer();
    // Of a town that is clipped away only new tiles are drawn, so that the graphics card has them;
    // without shadows, whose map it then needs not hold.
    const hidden = this.clip[0] >= this.clip[1];
    if (hidden && !this.fresh) return this.answer();
    this.fresh = false;
    const centre = map.getCenter();
    this.moveOrigin(tileAt(centre.lng, centre.lat));
    const moving = this.rise();
    this.stand();
    const target = this.follow(defaultProjectionData.mainMatrix as unknown as number[], centre);
    if (!hidden) this.shade(target);
    const chosen = this.chosen && this.tiles.get(tileKey(this.chosen.tile));
    if (chosen) {
      this.mark.position.copy(chosen.group.position);
      this.mark.scale.copy(chosen.group.scale);
    }
    const canvas = map.getCanvas();
    renderer.resetState();
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    this.cut(renderer, canvas);
    if (renderer.shadowMap.needsUpdate) {
      this.mapRange = [...(gl.getParameter(gl.DEPTH_RANGE) as Float32Array)] as [number, number];
      gl.depthRange(0, 1);
    }
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    if (this.question) this.answer(this.under(renderer, this.question, canvas));
    renderer.resetState();
    if (moving) map.triggerRepaint();
    if (this.news.length) {
      const { news } = this;
      this.news = [];
      this.onShown?.(news);
    }
  }

  private under(renderer: WebGLRenderer, at: { x: number; y: number }, view: HTMLCanvasElement) {
    const tiles = [...this.tiles.values()];
    tiles.forEach(({ group }, i) => (group.userData.number = i));
    // Without shadows the ground is not drawn before either.
    const { visible } = this.ground;
    this.ground.visible = this.mark.visible = this.haze.visible = false;
    const hit = ask(renderer, this.scene, this.camera, at, view);
    this.ground.visible = visible;
    this.mark.visible = this.haze.visible = true;
    const shown = hit && tiles[hit.tile];
    const id = shown?.ids[hit!.building];
    return id === undefined ? undefined : { tile: shown!.tile, id };
  }

  /** The map keeps a thin slice of the depth for its flat layers. The shadows need all of it: in
   * their long reach that slice is many metres. So it is given back for the frames that draw
   * shadows, until the first mesh is drawn into the map. */
  private mapRange?: [number, number];
  private readonly asTheMap = () => {
    if (!this.mapRange) return;
    this.renderer!.getContext().depthRange(...this.mapRange);
    this.mapRange = undefined;
  };

  private moveOrigin(here: TileId) {
    const { x, y } = this.origin!;
    if (Math.abs(across(x, here.x)) <= FAR_TILES && Math.abs(here.y - y) <= FAR_TILES) return;
    this.origin = here;
    for (const { group, tile } of this.tiles.values()) this.place(group, tile);
    this.stale = true;
  }

  private last = 0;
  /** Lets tiles rise from the ground, and sink; gives whether any still does. */
  private rise() {
    const now = performance.now();
    const step = Math.min(50, now - this.last) / RISE_MS;
    this.last = now;
    let moving = false;
    const towards = (is: number, up: boolean) =>
      up ? Math.min(1, is + step) : Math.max(0, is - SINK * step);
    for (const shown of this.tiles.values()) {
      const { group, risen, up, trees, grown } = shown;
      shown.risen = towards(risen, up);
      group.visible = shown.risen > 0;
      group.scale.y = group.scale.x * heightAt(shown.risen);
      if (trees) {
        shown.grown = towards(grown, up && this.woods);
        trees.visible = shown.grown > 0;
        trees.scale.y = heightAt(shown.grown);
      }
      if (shown.risen === risen && shown.grown === grown) continue;
      // One frame more when it is there: its blocks give way then (handover.ts).
      moving = true;
      const still = (is: number) => is === 0 || is === 1;
      if (still(shown.risen) && still(shown.grown)) this.stale = true;
    }
    if (moving && now - this.shadedAt > SHADE_MS) this.stale = true;
    return moving;
  }

  /** Has everything stand on the ground as it is now. */
  private stand() {
    const { terrain } = this;
    if (!terrain) return;
    terrain.setFor(this.origin!);
    if (terrain.version !== this.terrainVersion) this.stale = true;
    this.terrainVersion = terrain.version;
    for (const { tile, group } of this.tiles.values())
      for (const mesh of group.children as Mesh[]) {
        const up = group.scale.y * mesh.scale.y;
        const { reach } = mesh.userData as { reach: number };
        terrain.lift(mesh.geometry.boundingSphere!, reach, up, terrain.rangeOf(tile));
      }
  }

  /** Sets the camera to the map's; gives the ground in the middle of the view. */
  private follow(map: number[], centre: { lng: number; lat: number }) {
    const view = viewFrom(map, centre, this.origin!, this.terrain?.middle(this.origin!));
    const { target } = view;
    const eye = lookFrom(this.camera, view);
    Object.assign(this.fog, hazeOf(eye.y - target.y, eye.distanceTo(target), this.reachOf));
    this.haze.position.set(target.x, 0, target.z);
    return target;
  }

  /** Ends the shadows: an empty map of them, a small one. The light goes on casting them, for a light
   * without shadows is another shader, and seconds pass until that is compiled. */
  private unshade() {
    const { sun, ground } = this;
    if (!ground.visible) return;
    ground.visible = false;
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    sun.shadow.mapSize.set(16, 16);
    // Over nothing: far from every town.
    sun.shadow.camera.far = 2;
    sun.shadow.camera.updateProjectionMatrix();
    this.renderer!.shadowMap.needsUpdate = true;
  }

  /** Points the sun's shadows at what is in view, and draws them anew only when they must be. */
  private shade(target: Vector3) {
    const map = this.map!;
    const canvas = map.getCanvas();
    const pixel = metresPerPixel({ lat: map.getCenter().lat, zoom: map.getZoom() });
    const wide = Math.max(canvas.clientWidth, canvas.clientHeight) * pixel * 1.1;
    // In steps, so that zooming does not draw them anew each frame.
    const reach = Math.min(3000, Math.max(250, 2 ** (Math.ceil(Math.log2(wide) * 2) / 2)));
    const { shaded, sun, ground } = this;
    if (!this.shadows()) return this.unshade();
    const moved = Math.hypot(target.x - shaded.x, target.z - shaded.z);
    if (!this.stale && reach === shaded.reach && moved < reach * 0.12) return;
    this.stale = false;
    this.shadedAt = performance.now();
    this.shades++;
    this.shaded = { x: target.x, z: target.z, reach };
    sun.target.position.copy(target);
    sun.position.copy(target).addScaledVector(SUN, 2 * reach + 600);
    const { camera, normalBias } = sun.shadow;
    Object.assign(camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1 });
    camera.far = 4 * reach + 1200;
    camera.updateProjectionMatrix();
    sun.shadow.radius = Math.min(3, Math.max(1, (SOFT_M * sun.shadow.mapSize.x) / (2 * reach)));
    if (normalBias !== reach / 2000) sun.shadow.normalBias = reach / 2000;
    ground.position.x = target.x;
    ground.position.z = target.z;
    ground.scale.setScalar(2 * reach);
    this.renderer!.shadowMap.needsUpdate = true;
  }
}
