import type { Group } from 'three';
import { Turbines3D, turbineParts } from '../../../render3d/turbines';
import { LiveTiles, shared } from '../levels';
import type { LayerTile, LayerViewModule } from '../types';
import { sitesOf, TURBINES } from './tile';

/**
 * Tiled region, step 3: the `turbines` layer drawn (build.ts makes its tiles): each tile's
 * turbines a `Turbines3D` of its sites, the towers, nacelles and rotors one set of shapes and one
 * material for every tile (`turbineParts`). The rotors turn on the page's clock and face the
 * app's default wind; their lights come on after dark at the airfield lights' level (TASK-577,
 * scene.ts `applyLight`). Drawn as 'other', as the app's.
 */

interface TurbinesTileState {
  root: Group;
  turbines: Turbines3D;
  /** The light level set (airfield lights'). */
  light: number;
}

export const turbinesView: LayerViewModule = {
  name: TURBINES,
  grid: 'ground',
  create(ctx) {
    const parts = turbineParts();
    for (const g of [...parts.towers, parts.nacelle, ...parts.rotors]) shared(g);
    const live = new LiveTiles<TurbinesTileState>((tile) => tile.turbines.dispose());
    return {
      objects(tile: LayerTile) {
        const site = tile.instances.sites?.site;
        if (!site) return [];
        const turbines = new Turbines3D([], () => 0, parts, sitesOf(site.array, tile.origin));
        const root = turbines.group;
        root.userData.styleRole = 'other';
        live.add({ root, turbines, light: 0 });
        return [root];
      },
      frame(frame) {
        const height = ctx.renderer.domElement.clientHeight;
        const on = ctx.look.light?.airfieldLights ?? 0;
        for (const tile of live.shown()) {
          if (tile.light !== on) tile.turbines.setLight((tile.light = on));
          tile.turbines.update(frame.nowMs, ctx.camera, height, true);
        }
      },
      dispose() {
        for (const tile of live.all()) tile.turbines.dispose();
        for (const g of [...parts.towers, parts.nacelle, ...parts.rotors]) g.dispose();
        parts.material.material.dispose();
      },
    };
  },
};

/** Tiled region, step 3: the turbines layer's views (the tiled 3D view draws them). */
export const views: LayerViewModule[] = [turbinesView];
