import { beforeAll, expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { catenary } from '../../src/network/catenary';
import {
  compile,
  detailAround,
  detailCentre,
  openingDetail,
  withWalkDetail,
  type CompiledCity,
} from '../../src/network';
import type { Project } from '../../src/project/types';
import { busLineShapes } from '../../src/render/bus-lines';
import { placeBusStops } from '../../src/render/bus-stops';
import { detailFocus } from '../../src/render/focus';
import { cityGrades } from '../../src/render/grades';
import { labelCandidates } from '../../src/render/labels';
import { drawBusLines } from '../../src/render/layers/bus-lines';
import { drawJunction, drawRoadJoins } from '../../src/render/layers/nodes';
import { drawCrossings, drawMovementArrow, drawRoad } from '../../src/render/layers/roads';
import { deckCover } from '../../src/render/layers/shadows';
import { drawLots } from '../../src/render/layers/stalls';
import { drawTransitions } from '../../src/render/layers/transitions';
import { drawWalk } from '../../src/render/layers/walk';
import { platformLights } from '../../src/render/lighting';
import { railGeometry } from '../../src/render/rail-geometry';
import { paintedCity } from '../../src/render/road-paint';
import { sideBySideEdges } from '../../src/render/side-by-side';
import { placeDetails } from '../../src/render/street';
import { stripTicks } from '../../src/render/strip-geometry';
import { TiledGraphics } from '../../src/render/tiled-graphics';
import { placeTramStops } from '../../src/render/tram-stops';
import { walkGeometry } from '../../src/render/walk-geometry';
import { limit } from '../timeouts';

// TASK-523: the 2D map's city, as the region opens in the app (compiled by detail, round the
// middle), built by every part of the map's `setCity` that runs without a browser, and again with
// the detail moved. On the host, packed lane normals threw in the bus lines (2026-12-13): the
// map's city was left set part way, and every frame after threw in the vehicles.

let project: Project;
let compiled: CompiledCity;

beforeAll(async () => {
  project = await openBundled('luebeck-region');
  const detail = openingDetail(Object.values(project.city.nodes).map(({ pos }) => pos));
  expect(detail).toBeDefined();
  const result = compile(project.city, undefined, { detail });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
  compiled = result.compiled;
}, limit(600_000));

/** The map's `setCity` (render/scene.ts), its parts that need no browser, on `city`. */
function drawMap(city: CompiledCity) {
  const source = project.city;
  const painted = paintedCity(city);
  const { nodeGrades, roadGrades } = cityGrades(painted);
  const pen = () => new TiledGraphics();
  labelCandidates(painted, source);
  const tramStops = placeTramStops(painted, source);
  platformLights(painted, tramStops);
  placeBusStops(painted, source);
  const lines = busLineShapes(painted, source);
  drawBusLines(lines).graphics.destroy();
  if (painted.rail) {
    catenary(painted, roadGrades, nodeGrades);
    railGeometry(painted, source);
  }
  const grades = new Set([...roadGrades, ...nodeGrades]);
  for (const grade of grades) deckCover(painted, roadGrades, nodeGrades, grade);
  const surfaces = pen(),
    markings = pen(),
    crossings = pen(),
    nodes = pen(),
    arrows = pen(),
    walks = pen();
  for (const road of painted.roads) {
    drawRoad(surfaces, markings, painted, road, false, crossings, source);
    drawTransitions(surfaces, markings, painted, road, false, undefined, source);
    drawRoadJoins(surfaces, painted, road);
    drawCrossings(crossings, painted, road, source);
  }
  for (const node of painted.nodes) drawJunction(surfaces, nodes, painted, node);
  for (const movement of painted.movements) drawMovementArrow(arrows, movement);
  sideBySideEdges(painted, source);
  for (const shape of walkGeometry(painted, source)) drawWalk(walks, shape);
  stripTicks(painted, source);
  drawLots(painted, source).container.destroy({ children: true });
  placeDetails(painted, source, detailFocus(painted));
  return { lines: lines.length, roads: painted.roads.length };
}

test(
  'luebeck-region: the 2D map builds its city, opened by detail and with the detail moved',
  () => {
    const drawn = drawMap(compiled);
    // The region has bus lines: the part that threw is run.
    expect(drawn.lines).toBeGreaterThan(0);
    expect(drawn.roads).toBe(compiled.roads.length);
    const middle = detailCentre(compiled.detail!);
    const moved = withWalkDetail(
      project.city,
      compiled,
      detailAround({ x: middle.x + 4000, y: middle.y }),
    );
    expect(moved.walk).not.toBe(compiled.walk);
    drawMap(moved);
  },
  limit(600_000),
);
