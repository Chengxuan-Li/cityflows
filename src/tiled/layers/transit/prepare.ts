import type { Group, Object3D } from 'three';
import { trainTimetable } from '../../../network/trains';
import { departureDisplay, placeStationFurniture } from '../../../render/station-furniture';
import { placeTramStops } from '../../../render/tram-stops';
import { AirfieldLights3D } from '../../../render3d/airfield-lights';
import { Apron3D } from '../../../render3d/apron';
import { buildCatenary } from '../../../render3d/catenary';
import { focusAround, type Focus } from '../../../render/focus';
import { buildAirside } from '../../../render3d/geometry';
import { buildMarkingsSteps } from '../../../render3d/markings';
import { LevelCrossings3D } from '../../../render3d/level-crossings';
import { platformSlabs } from '../../../render3d/platforms';
import { buildRailSteps } from '../../../render3d/rail';
import { finish } from '../../../render3d/steps';
import { TrackDetail3D } from '../../../render3d/track-detail';
import { trackRise } from '../../../render3d/track-rise';
import { buildTunnelsSteps } from '../../../render3d/tunnels';
import type { LayerBuildContext } from '../types';

/**
 * Tiled region, phase D, transit: the place's rail and airport built once (node only), as
 * Scene3D's build does them (scene.ts, "rail" to "catenary"), for the transit layers to cut by
 * tile. Shared by the three builders of a run: the first to prepare builds it.
 */

/** Seconds since midnight the departure boards are drawn for: the tiled page's default start. */
export const BOARD_TIME_S = 7 * 3600 + 50 * 60;

const rails = new WeakMap<LayerBuildContext, ReturnType<typeof buildRail>>();
const buildRail = (ctx: LayerBuildContext) =>
  finish(buildRailSteps(ctx.compiled, ctx.source, ctx.heights));
/** The place's rail as the app's 3D view builds it (render3d/rail.ts `buildRail`), built on first
 * call for this context: the transit layers cut it, the ground layer opens its cuttings. */
export function railOf(ctx: LayerBuildContext) {
  let rail = rails.get(ctx);
  if (!rail) rails.set(ctx, (rail = buildRail(ctx)));
  return rail;
}

function build(ctx: LayerBuildContext) {
  const { compiled: city, source, heights } = ctx;
  const t0 = performance.now();
  const rail = railOf(ctx);
  const tunnels = finish(buildTunnelsSteps(city, heights, rail.heights));
  const rise = rail.heights ? trackRise(city, rail.heights) : undefined;
  const trackDetail = rise && new TrackDetail3D(city, heights, rail.heights!, rise);
  const catenary = buildCatenary(city, heights, rail.heights, rise);
  // Supports and wires as built (setZoom hides them until the view's zoom says otherwise).
  catenary.setZoom(Infinity);
  let stations: ReturnType<typeof placeStationFurniture> | undefined;
  let boards: Record<string, { header: string; rows: string[] }> = {};
  let tramStops: ReturnType<typeof placeTramStops> = [];
  let crossings: Group | undefined;
  if (city.rail) {
    stations = placeStationFurniture(city, source);
    stations.slabs = platformSlabs(city.rail, rail.heights!, rise!);
    const frankfurt = /frankfurt|rhein-main|rhine-main/i.test(ctx.place);
    if (frankfurt) {
      for (const p of [...stations.platforms, ...stations.entrances])
        p.brand = p.metro && !p.sbahn ? 'vgf' : 'db';
    }
    const table = trainTimetable(city.rail);
    boards = Object.fromEntries(
      stations.platforms
        .filter((p) => p.display)
        .map((p) => [
          p.platform,
          departureDisplay(city.rail!, table, p.platform, BOARD_TIME_S, undefined, true),
        ]),
    );
    tramStops = placeTramStops(city, source);
    if (frankfurt) for (const stop of tramStops) stop.brand = 'vgf';
    // The crossings at rest (aspect 0: open, lamps dark): the tiled view runs no trains.
    const levelCrossings = new LevelCrossings3D(city.rail.facilities ?? [], heights, city.rail);
    levelCrossings.setSnapshot();
    crossings = levelCrossings.group;
  }
  const groundAt = (x: number, y: number) => heights.terrain.groundAt(x, y);
  const airside = source.airport ? buildAirside(source, heights) : [];
  // The airside's paint, which the near tiles leave out (geometry.ts: a tile's markings have no
  // airport): the markings of a focus nowhere, as scene.ts `tiledGeometrySteps` builds them.
  const far = { x: ctx.origin.x + 1e9, y: ctx.origin.y + 1e9 };
  const nowhere: Focus = { ...focusAround(far, 1), own: focusAround(far, 1) };
  const airsideMarkings = source.airport
    ? finish(buildMarkingsSteps(city, source, heights, nowhere))
    : undefined;
  // TASK-589: on terrain the airside's paint is draped relative to the ground at its own height,
  // -2 mm, which is above sea level, not above the ground (markings.ts): it lay some 100 m under
  // Frankfurt's paving. Each vertex is raised by the ground's surface there, as the paving is
  // draped (geometry.ts `buildAirside`), so the paint lies 8 mm over the runways.
  if (airsideMarkings && heights.terrain.grid) liftOntoGround(airsideMarkings, heights);
  let apron: Object3D | undefined;
  let airfieldLights: AirfieldLights3D | undefined;
  if (city.airside) {
    // As the scene: at the airfield's elevation (the middle of its first runway).
    const runway = city.airside.runways[0];
    const middle = runway?.line[Math.floor(runway.line.length / 2)];
    const airfieldM = middle ? groundAt(middle.x, middle.y) : 0;
    if (source.airport) {
      // TASK-586: without the jet bridges, which the airport replay (layers/aircraft) draws
      // docking to its aircraft; the masts, boards and glazing stay.
      const a = new Apron3D(source.airport, city.airside, source.context, airfieldM, groundAt, {
        bridges: false,
      });
      apron = a.group;
    }
    airfieldLights = new AirfieldLights3D(city.airside, source.airport?.approachAids, groundAt);
    airfieldLights.update(undefined, []);
  }
  const ms = Math.round(performance.now() - t0);
  console.info(`transit: rail, tunnels, catenary, stations and the airport built in ${ms} ms`);
  return {
    rail,
    tunnels,
    trackDetail,
    catenary,
    stations,
    boards,
    tramStops,
    crossings,
    airside,
    airsideMarkings,
    apron,
    airfieldLights,
  };
}
export type Transit = ReturnType<typeof build>;

/** TASK-589: raises every vertex of `geometry` (the airside's paint of a focus nowhere: no road's)
 * by the terrain's surface under it. */
export function liftOntoGround(
  geometry: import('three').BufferGeometry,
  heights: LayerBuildContext['heights'],
) {
  const p = geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++)
    p.setY(i, p.getY(i) + heights.terrain.surfaceAt(p.getX(i), p.getZ(i)));
  p.needsUpdate = true;
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
}

const built = new WeakMap<LayerBuildContext, Transit>();
/** The place's transit, built on first call for this context. */
export function transitOf(ctx: LayerBuildContext): Transit {
  let t = built.get(ctx);
  if (!t) built.set(ctx, (t = build(ctx)));
  return t;
}
