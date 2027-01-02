/** The app's own scene (src/render3d) over the preview's map: a canvas that shows a piece, and the town
 * round it in the same look, from where the map's camera is. The map stays what the visitor moves. */
import type { Map as GlMap } from 'maplibre-gl';
import { createGeoReference, localToLonLat, type GeoReference } from '../../geo/projection';
import type { Vec2 } from '../../geo/vec2';
import { drawnStyle, type DrawnMapStyle } from '../../render/lighting';
import { labelLayersOf } from '../../render/labels';
import { paintedCity } from '../../render/road-paint';
import { mapPalettes } from '../../render/style';
import { keepWalkGeometry } from '../../render/walk-geometry';
import { Scene3D } from '../../render3d/scene';
import { keepRippleBytes } from '../../render3d/water-ripples';
import type { View } from '../page/address';
import type { Models } from '../places/models';
import type { BuiltPiece } from './wire';
import { Around } from './around';
import type { FarLand } from './land';
import { useLayers, type Shows } from './layers';
import type { Rising } from './rising';
import { Veil } from './veil';
import { clockS, lightWithin, type SceneLimits } from './light';
import { sourceOf } from './meshes';
import { extentOf } from './piece';
import { plantFrame } from './planting';
import { treePlace } from './trees';
import { awayOf, overTheGround, sceneView } from './view';

/** What a frame may spend on building the scene, ms. */
const SLICE_MS = 12;
const LONG_MS = 100;
/** A draw that leaves room for more in the next one, ms. */
const LIGHT_MS = 25;
const NO_LABELS = labelLayersOf({
  ...useLayers.getInitialState().layers,
  roadNames: false,
  placeNames: false,
});

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

export interface SceneTimes {
  /** From the first part to the last, ms. */
  buildMs: number;
  /** The steps that held the page long, and of which part, ms. */
  long: [part: string, ms: number][];
  /** What each part held the page for in all and how long it took with its waits, ms. */
  parts: Record<string, [held: number, took: number]>;
}

export class TownScene {
  readonly canvas = document.createElement('canvas');
  private readonly scene: Scene3D;
  readonly around: Around;
  /** The frame of what stands in it. */
  private geo: GeoReference | undefined;
  private frame = 0;
  private shown = false;
  /** Holds a full piece. */
  private full = false;
  /** Ends when the scene is free to be built in: two builds would mix. */
  private turn: Promise<unknown> = Promise.resolve();
  /** A view to draw in place of the visitor's. */
  private instead: View | undefined;

  /** `before`: the canvases lie over this element. */
  constructor(
    before: Element,
    private readonly map: GlMap,
    private readonly viewOf: () => View,
    limits: SceneLimits,
    /** What of it hides the map. */
    private readonly rising: Rising,
    /** The ground has its heights. */
    private readonly terrain: boolean,
    /** The graphics card gave the scene up. */
    lost: (why: string) => void,
    /** The models of the place files (../places). */
    models?: Models,
  ) {
    this.canvas.className = 'scene';
    this.lightNow = lightWithin(limits);
    before.append(this.canvas);
    this.scene = new Scene3D(this.canvas);
    this.scene.trainsRun = false;
    this.scene.extrasFollow = false;
    this.scene.byPart = true;
    this.around = new Around(
      this.scene.outside,
      (grid, rect) => this.scene.setBuiltDensity(grid, rect),
      models && { models, came: () => this.scene.invalidate() },
    );
    this.veil = new Veil(rising, terrain);
    this.scene.onDrawn = (renderer, camera) =>
      this.veil.draw(renderer, camera, this.geo!, this.levelM, this.awayM);
    map.on('render', this.drawn);
    map.on('moveend', this.keepClear);
    this.lost = () => lost('The graphics card gave the scene up');
    this.canvas.addEventListener('webglcontextlost', this.lost);
  }
  private readonly lost: () => void;
  private readonly veil: Veil;
  /** How high lies what the camera looks at, and how far off, metres. */
  private levelM = 0;
  private awayM = 0;
  /** The state of `rising` that was drawn last. */
  private risen = -1;
  private readonly lightNow: ReturnType<typeof lightWithin>;
  private readonly drawn = () => {
    if (this.shown) this.draw();
  };

  get origin() {
    return this.geo?.origin;
  }

  /** Frees all it holds, its place on the graphics card too. */
  destroy() {
    this.gone = true;
    this.hide();
    this.map.off('render', this.drawn);
    this.map.off('moveend', this.keepClear);
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.around.destroy();
    this.veil.dispose();
    this.scene.destroy();
    this.canvas.remove();
  }
  private gone = false;

  /** Only the plain town, round a place; a full piece that stands is cleared away. */
  async plain(at: { lon: number; lat: number }) {
    await this.turn;
    if (this.gone) return;
    if (this.full) {
      this.scene.clearCity();
      this.full = false;
    }
    this.light(createGeoReference(at));
    this.around.setGround(this.geo!);
  }

  /** Ends when it draws in the style that was asked for last. */
  styled = () => this.scene.whenStyled();

  /** Readies the plain town for its first frame, off the page's thread as far as the browser can. */
  prepare = () => this.inStyle(drawnStyle(this.lightNow()), true, () => this.scene.compileAhead());

  /** Builds a piece and draws it, hidden, from some views, so that its programs are there for the pieces
   * that come. */
  async warm(piece: BuiltPiece, views: readonly View[], current: () => boolean) {
    if (piece.ripples) keepRippleBytes(piece.ripples);
    this.instead = views[0];
    try {
      await this.build(piece, current);
      for (const view of views) {
        if (!current()) return;
        this.instead = view;
        this.draw();
        await nextFrame();
      }
    } finally {
      this.instead = undefined;
      this.scene.shelveCity();
      this.full = false;
    }
  }

  /** The visitor's light within what the page allows, as both are now. */
  private relight() {
    if (!this.geo) return;
    const { origin } = this.geo;
    const visual = this.lightNow();
    const style = drawnStyle(visual);
    this.inStyle(style, style !== this.wanted, () =>
      this.scene.setVisual(visual, clockS(visual, origin), origin),
    );
    this.wanted = style;
    this.around.setWeather(this.scene.weather);
    this.around.setCasters(visual.casters);
    this.scene.lightWalls(this.around.walls);
  }

  private wanted: DrawnMapStyle | undefined;
  /** Has the plain town follow the style. `compiles`: the scene now compiles the programs of what stands
   * round it, and so finds all that the style has, also what is drawn only once they are there. */
  private inStyle<T>(style: DrawnMapStyle, compiles: boolean, work: () => T) {
    if (compiles) this.around.setStyle(style);
    const done = work();
    this.around.setStyle(style, this.scene.style);
    return done;
  }

  private light(geo: GeoReference) {
    this.geo = geo;
    this.scene.setMapPalette(mapPalettes.light);
    this.relight();
    this.showLayers(true);
    this.scene.setTiles(false);
    this.scene.setCallouts(false);
  }

  /** What the visitor wants to see of the town. `anew`: the scene has other parts than before. */
  private showLayers(anew = false) {
    const shows = useLayers.getState();
    if (shows === this.shows && !anew) return;
    this.shows = shows;
    const { scene } = this;
    const { layers, buildings } = shows;
    scene.setSurroundings(true, buildings);
    scene.setBuildingDetails(layers.buildingDetails);
    scene.setTrees(layers.trees, layers.streetTrees);
    scene.setWalkLayers(layers.sidewalks, layers.footways);
    scene.setRail(layers.rail);
    scene.setOverheadLines(layers.overheadLines);
    scene.setStreet(layers.streetLights, layers.signs, layers.curbs, layers.markings);
    scene.setParkingStalls(layers.parkingStalls);
    scene.setLabels(this.full ? labelLayersOf(layers) : NO_LABELS);
    this.around.setLayers(shows);
  }
  private shows: Shows | undefined;

  /** Builds a piece in slices, and draws it once before it says that it is there. Ends early when
   * `current` no longer holds; a `patient` one rests while the visitor moves the map. */
  build(
    piece: BuiltPiece,
    current: () => boolean,
    patient = false,
  ): Promise<SceneTimes | undefined> {
    const mine = this.turn.then(() =>
      current() && !this.gone
        ? this.buildNow(piece, () => current() && !this.gone, patient)
        : undefined,
    );
    this.turn = mine.catch(() => {});
    return mine;
  }

  private async buildNow(piece: BuiltPiece, current: () => boolean, patient: boolean) {
    const { scene } = this;
    const { city, compiled, rules } = piece;
    const geo = city.geo!;
    this.hide();
    this.full = true;
    this.light(geo);
    this.look();
    scene.standsWithin = extentOf(city);
    scene.treePlace = treePlace(geo);
    scene.plantFrame = plantFrame(geo);
    const source = sourceOf(city, rules, piece.water);
    const painted = paintedCity(compiled);
    const { links } = painted.walk;
    keepWalkGeometry(
      painted,
      piece.walks.map((shape) => ({ ...shape, link: links[shape.link]! })),
    );
    const start = performance.now();
    const long: SceneTimes['long'] = [];
    let part = '';
    const spent: SceneTimes['parts'] = {};
    let began = start;
    const end = () => {
      const now = performance.now();
      (spent[part] ??= [0, 0])[1] += now - began;
      began = now;
    };
    const held = <T>(work: () => T) => {
      const at = performance.now();
      const done = work();
      const took = performance.now() - at;
      (spent[part] ??= [0, 0])[0] += took;
      if (took > LONG_MS) long.push([part, Math.round(took)]);
      return done;
    };
    const parts = scene.buildCity(compiled, source, !!city.terrain, true, piece.made);
    for (let done = false; !done;) {
      const until = performance.now() + SLICE_MS;
      do {
        const next = held(() => parts.next());
        done = !!next.done;
        if (!next.done && next.value) {
          end();
          part = next.value;
        }
      } while (!done && performance.now() < until);
      do await nextFrame();
      while (patient && this.map.isMoving() && current());
      if (!current()) return;
    }
    this.showLayers(true);
    scene.setBoundary(false);
    scene.setPlaces(false);
    scene.setPedestrians(false);
    this.around.setGround(geo, extentOf(city), city.terrain, piece.models);
    const buildMs = performance.now() - start;
    end();
    part = 'style';
    await scene.whenStyled();
    end();
    part = 'first draws';
    const meshes = scene.firstDraws();
    meshes.next();
    for (const step of this.around.oneByOne()) {
      held(() => this.draw());
      await nextFrame();
      void step;
    }
    // More of them a frame while they are light.
    for (let done = false, many = 1; !done;) {
      for (let i = 0; i < many && !done; i++) done = !!meshes.next().done;
      const at = performance.now();
      held(() => this.draw());
      many = performance.now() - at < LIGHT_MS ? 2 * many : 1;
      await nextFrame();
    }
    end();
    return current() ? { buildMs, long, parts: spent } : undefined;
  }

  private look() {
    const view = sceneView(this.geo!, this.instead ?? this.viewOf());
    this.awayM = awayOf(view.zoom, this.canvas.clientHeight);
    this.around.focus(view.centre, this.awayM);
    if (!this.terrain) return this.scene.setView(view.centre, view.zoom, view.pitch, view.bearing);
    const heightAt = (p: Vec2) => this.around.heightAt(p);
    this.levelM = this.targetM(view.centre);
    const pitch = overTheGround(view, this.canvas.clientHeight, this.levelM, heightAt);
    this.scene.setView(view.centre, view.zoom, pitch, view.bearing, this.levelM);
  }
  /** The height of what the camera looks at. Until something of the town stands there it is the map's own:
   * its blocks are seen beside the first tiles. */
  private targetM(centre: Vec2) {
    const { map, around } = this;
    const stands = around.standsAt(centre);
    if (stands === undefined && !this.instead && map.getTerrain()) return map.getCenterElevation();
    return (stands ?? around.heightAt(centre)) + this.lift();
  }
  /** While the visitor moves the map its middle keeps its height, and is over the ground or under it. */
  private lift() {
    const { map } = this;
    const ground = !this.instead && map.queryTerrainElevation(map.getCenter());
    return typeof ground === 'number' ? map.getCenterElevation() - ground : 0;
  }

  /** The land round the town, as far as it is seen. */
  setFar(land: FarLand) {
    this.around.setFar(land);
    this.veil.setLand(land);
  }

  draw() {
    if (!this.geo) return;
    this.relight();
    this.showLayers();
    this.look();
    if (this.risen !== this.rising.version) this.scene.invalidate();
    this.risen = this.rising.version;
    this.scene.render(0, 0, false);
  }

  /** Places on the ground of the building at a point of the view (parts of its width and height), the surest
   * first: a little further along the line of sight than where it meets the wall, and where it does. */
  groundAt(at: Vec2): { lon: number; lat: number }[] {
    const hit = this.geo && this.shown ? this.scene.hitBuilding(at) : undefined;
    if (!hit) return [];
    const { point, along } = hit;
    return [0.3, 1, 0].map((m) =>
      localToLonLat(this.geo!, { x: point.x + m * along.x, y: point.z + m * along.z }),
    );
  }

  /** No name goes under what the page lays over the town. */
  private readonly keepClear = () => {
    const boxes = [...document.querySelectorAll('.bar, #choices, #place, .scene-news, .credits')]
      .map((element) => element.getBoundingClientRect())
      .filter(({ width }) => width)
      .map(({ left, top, right, bottom }) => [left, top, right, bottom]);
    this.scene.setCovered(boxes);
  };

  /** Shows it over whatever is shown, in a fade of the whole picture, or `atOnce`: then what hides the map
   * comes in `rising`'s time. `gone`: the scene it takes the place of. */
  show(atOnce = false, gone?: TownScene) {
    if (this.shown || !this.geo) return;
    this.shown = true;
    this.scene.takeSurfaces(gone?.shown ? gone.scene : undefined);
    this.canvas.style.transition = atOnce ? 'none' : '';
    this.keepClear();
    this.canvas.parentElement!.append(this.canvas);
    // The canvas was moved: its fade starts from what it is now.
    void this.canvas.offsetWidth;
    this.canvas.dataset.shown = '';
    const go = () => {
      if (!this.shown) return;
      if (!this.map.isMoving()) this.draw();
      this.frame = requestAnimationFrame(go);
    };
    go();
  }
  hide() {
    this.shown = false;
    this.canvas.style.transition = '';
    cancelAnimationFrame(this.frame);
    delete this.canvas.dataset.shown;
  }
}
