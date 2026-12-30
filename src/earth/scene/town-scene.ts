/** The app's own scene (src/render3d) over the preview's map: a canvas that shows a piece, and the town
 * round it in the same look, from where the map's camera is. The map stays what the visitor moves. */
import type { Map as GlMap } from 'maplibre-gl';
import { lonLatToLocal } from '../../geo/projection';
import { labelLayersOf } from '../../render/labels';
import { firstVisual, type VisualSettings } from '../../render/lighting';
import { mapPalettes } from '../../render/style';
import { defaultLayers } from '../../render/types';
import { Scene3D } from '../../render3d/scene';
import { lookOf } from '../../render3d/building-look';
import type { View } from '../page/address';
import type { BuiltPiece } from './wire';
import { Outskirts } from './outskirts';
import { sceneView } from './view';

/** Daylight in the Model city look: the hour stands still. */
const daylight: VisualSettings = {
  ...firstVisual,
  mode: 'fixed',
  time: '10:00',
  shadowSoft: false,
  shadowResolution: 4096,
  // The haze is full where the town round the piece ends (page/footprint.ts `furthestM`).
  fogDistance: 0.7,
};
/** What a frame may spend on building the scene, ms. */
const SLICE_MS = 12;
/** The scene draws stops and stations as signs without a name, to be asked: nobody can ask here. */
const LABELS = labelLayersOf({ ...defaultLayers, stopNames: false, stationNames: false });

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

export interface SceneTimes {
  /** From the first part to the last, ms. */
  buildMs: number;
  /** The longest that one part held the page, and which, ms. */
  longestMs: number;
  longest: string;
}

export class TownScene {
  private readonly scene: Scene3D;
  private built: BuiltPiece | undefined;
  private frame = 0;
  private shown = false;
  readonly outskirts: Outskirts;

  constructor(
    readonly canvas: HTMLCanvasElement,
    map: GlMap,
    private readonly viewOf: () => View,
  ) {
    this.scene = new Scene3D(canvas);
    this.scene.trainsRun = false;
    this.outskirts = new Outskirts(this.scene.outside, (grid, rect) =>
      this.scene.setBuiltDensity(grid, rect),
    );
    map.on('render', () => this.draw());
  }

  /** Builds a piece in slices, and draws it once before it says that it is there. Ends early when
   * `current` no longer holds. */
  async build(piece: BuiltPiece, current: () => boolean): Promise<SceneTimes | undefined> {
    const { scene } = this;
    const { city, compiled, rules } = piece;
    const geo = city.geo!;
    this.hide();
    this.built = undefined;
    scene.setMapPalette(mapPalettes.light);
    scene.setVisual(daylight, 0, geo.origin);
    this.look(piece);
    const start = performance.now();
    let longestMs = 0,
      longest = '',
      part = '';
    const parts = scene.buildCity(compiled, { ...city, look: lookOf(rules) }, false, true);
    for (let done = false; !done;) {
      const until = performance.now() + SLICE_MS;
      do {
        const at = performance.now();
        const next = parts.next();
        const took = performance.now() - at;
        if (took > longestMs) [longestMs, longest] = [took, part];
        done = !!next.done;
        if (!next.done && next.value) part = next.value;
      } while (!done && performance.now() < until);
      await nextFrame();
    }
    if (!current()) return;
    scene.setLabels(LABELS);
    scene.setCallouts(false);
    scene.setBoundary(false);
    scene.setPlaces(false);
    scene.setPedestrians(false);
    scene.setSurroundings(true, true);
    scene.setTiles(false);
    const [west, south, east, north] = geo.bbox;
    this.outskirts.setPiece(geo, {
      min: lonLatToLocal(geo, { lon: west, lat: north }),
      max: lonLatToLocal(geo, { lon: east, lat: south }),
    });
    this.built = piece;
    const buildMs = performance.now() - start;
    await scene.whenStyled();
    this.draw();
    await nextFrame();
    this.draw();
    await nextFrame();
    return { buildMs, longestMs, longest };
  }

  private look(piece: BuiltPiece) {
    const view = sceneView(piece.city.geo!, this.viewOf());
    this.scene.setView(view.centre, view.zoom, view.pitch, view.bearing);
  }

  private draw() {
    if (!this.built) return;
    this.look(this.built);
    this.scene.render(0, 0, false);
  }

  show() {
    if (this.shown || !this.built) return;
    this.shown = true;
    this.canvas.dataset.shown = '';
    const go = () => {
      if (!this.shown) return;
      this.draw();
      this.frame = requestAnimationFrame(go);
    };
    go();
  }
  hide() {
    this.shown = false;
    cancelAnimationFrame(this.frame);
    delete this.canvas.dataset.shown;
  }
}
