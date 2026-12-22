import { turbineSites } from '../../../render3d/turbines';
import type { ContextFeature } from '../../../schema';
import type { LayerBuildContext, LayerBuilder, LayerTileContent } from '../types';
import { SITE_FLOATS, TURBINES } from './tile';

/**
 * Tiled region, step 3: the wind turbines (render3d/turbines.ts `Turbines3D`) as the `turbines`
 * layer on the ground grid (2 km tiles, z14 on the global grid; loaded out to the horizon: they
 * stand 100 to 200 m and are seen from 20 km). A tile holds the sites (`turbineSites` on the build's ground) whose tower
 * it holds, `SITE_FLOATS` floats each (`sites`: x and z from the tile's corner, the ground at the
 * axis and the lowest round the base, hub height, rotor diameter, phase, yaw jitter).
 */

/** The place's turbines, found once. */
const turbinesOf = new WeakMap<LayerBuildContext, ContextFeature[]>();

export const turbines: LayerBuilder = {
  name: TURBINES,
  grid: 'ground',
  tile(ctx, c, r): LayerTileContent | null {
    const x0 = ctx.origin.x + c * ctx.farM,
      y0 = ctx.origin.y + r * ctx.farM;
    let all = turbinesOf.get(ctx);
    if (!all)
      turbinesOf.set(
        ctx,
        (all = (ctx.source.context?.features ?? []).filter(
          (f) => f.kind === 'point' && f.class === 'wind_turbine',
        )),
      );
    const features = all.filter(
      (f) =>
        f.kind === 'point' &&
        f.pos.x >= x0 &&
        f.pos.x < x0 + ctx.farM &&
        f.pos.y >= y0 &&
        f.pos.y < y0 + ctx.farM,
    );
    if (!features.length) return null;
    const sites = turbineSites(features, (x, y) => ctx.heights.terrain.groundAt(x, y));
    const array = new Float32Array(sites.length * SITE_FLOATS);
    sites.forEach((s, i) =>
      array.set(
        [s.x - x0, s.z - y0, s.groundY, s.baseY, s.hubM, s.rotorM, s.phase, s.jitterRad],
        i * SITE_FLOATS,
      ),
    );
    return {
      instances: { sites: { site: { array, itemSize: SITE_FLOATS } } },
      extra: { turbines: sites.length },
    };
  },
};

/** Tiled region, step 3: the turbines layer's builder (bench/tiles-build-layers.ts runs it). */
export const builders: LayerBuilder[] = [turbines];
