import { Group, type Object3D } from 'three';
import { firstVisual, sceneLight } from '../../../render/lighting';
import { Plumes, type Emitter } from '../../../render3d/plumes';
import { looks } from '../../../render3d/style-looks';
import { weatherLight, weatherOf } from '../../../render3d/weather';
import { SEASON } from '../vegetation/look';
import type { LayerViewModule } from '../types';
import { PLUMES, type PlumesExtra } from './tile';

/**
 * Tiled region, step 3: the plumes drawn (build.ts makes the tiles of their emitters). The
 * emitters of every plumes tile shown are one `Plumes` (render3d/plumes.ts), made again as the
 * tiles shown change, each emitter with its stretch of the noise from the whole place's list; so
 * the nearest few large enough on screen (`plumeTuning.marchedMax`, 4) are marched across all the
 * tiles loaded, the rest drawn as ribbons, as the app draws a place's. A tile's object is an empty
 * marker that the host shows, hides and drops with the tile. Drawn as scene.ts `updatePlumes`
 * draws them: only in a style whose look has them (the Model style), in its light and weather
 * (look.ts: the light drawn now, TASK-577, in the first visual's clear weather) and the season the
 * trees show; the billows move while the simulation's clock does.
 */
export const plumesView: LayerViewModule = {
  name: PLUMES,
  grid: 'ground',
  create(ctx) {
    const markers = new Map<Object3D, PlumesExtra['emitters']>();
    const shown = ctx.look.style !== 'standard' && !!looks[ctx.look.style].extras?.plumes;
    const weather = weatherOf[firstVisual.weather];
    const light = weatherLight(sceneLight(firstVisual, 0, ctx.look.palette.background), weather);
    let plumes: Plumes | null = null;
    let key = '';
    let lastMs = 0;
    let lastSim: number | null = null;

    const drop = () => {
      plumes?.dispose();
      plumes = null;
      ctx.setPlumes?.(null);
    };

    return {
      objects(tile) {
        const marker = new Group();
        marker.name = 'plume emitters';
        marker.userData.joined = false;
        markers.set(marker, (tile.extra as PlumesExtra).emitters);
        return [marker];
      },
      frame(frame) {
        const dtS = Math.min(0.1, Math.max(0, (frame.nowMs - lastMs) / 1000));
        lastMs = frame.nowMs;
        if (!shown) return;
        // The emitters of the tiles in the scene and shown; a marker that joined and left is gone.
        const active: PlumesExtra['emitters'] = [];
        for (const [marker, emitters] of markers) {
          if (marker.parent) marker.userData.joined = true;
          else if (marker.userData.joined) {
            markers.delete(marker);
            continue;
          }
          if (marker.parent && marker.visible) active.push(...emitters);
        }
        active.sort((a, b) => a.index - b.index);
        const now = active.map((e) => e.index).join();
        if (now !== key) {
          key = now;
          drop();
          if (active.length) {
            const made = (plumes = new Plumes(active.map((e): Emitter => e)));
            ctx.setPlumes?.((depth) => {
              const texture = made.draw(ctx.renderer, ctx.camera, depth, false);
              return texture && { texture, sun: made.sun, sky: made.sky };
            });
          }
        }
        if (!plumes) return;
        plumes.setWeather(weather, SEASON, ctx.look.light ?? light);
        const running = frame.simTimeS !== null && frame.simTimeS !== lastSim;
        lastSim = frame.simTimeS;
        plumes.update(frame.nowMs, dtS, running, ctx.camera, ctx.renderer.domElement.clientHeight);
      },
      dispose: drop,
    };
  },
};

/** Tiled region, step 3: the plumes layer's view. */
export const views: LayerViewModule[] = [plumesView];
