import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { pointAtDistance } from '../../src/geo/polyline';
import { simView } from '../../src/host/sim-view';
import { compile } from '../../src/network';
import { gradeProfiles, laneHeightAt } from '../../src/network/heights';
import type { CompiledCity } from '../../src/network';
import { limit } from '../timeouts';

// TASK-523: the engine's worker reads heights (parking spaces grouped by level, a manoeuvre's
// level) from the compiled city it gets, `simView`: they must be the full city's. Sindelfingen has
// parking on ramps and decks. The view is cloned as posting it does, so nothing of the full city
// is reached through shared objects.
test(
  'sindelfingen: the simulation view gives the full city heights',
  async () => {
    const project = await openBundled('sindelfingen');
    const result = compile(project.city);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics.slice(0, 3)));
    const full = result.compiled;
    const view = structuredClone({
      ...simView(full),
      laneSpatial: undefined,
    }) as unknown as CompiledCity;
    expect(gradeProfiles(view)).toEqual(gradeProfiles(full));
    const spaces = (city: CompiledCity) =>
      (city.parkingSpaces ?? []).map((s) => laneHeightAt(city, city.lanes[s.lane]!, s.position));
    const connectors = (city: CompiledCity) =>
      city.connectors.map((c) => {
        const lane = city.lanes[c.lane]!;
        return laneHeightAt(
          city,
          lane,
          pointAtDistance(lane.polyline, lane.cumulative, c.positionM),
        );
      });
    // Its roads reach above the ground (ramps, decks).
    expect(gradeProfiles(full).roads.some((road) => road.deckM > 0)).toBe(true);
    expect(spaces(view)).toEqual(spaces(full));
    expect(connectors(view)).toEqual(connectors(full));
  },
  limit(600_000),
);
