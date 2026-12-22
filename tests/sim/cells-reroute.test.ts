import { expect, test } from 'vitest';
import { bypass } from '../../src/fixtures/bypass';
import { createRouteProvider, freeFlowLinkCosts } from '../../src/routing';
import { DEFAULT_SIM_PARAMS } from '../../src/sim/params';
import { createRerouter, vehicleRouteRequest } from '../../src/sim/reroute';
import { createVehicles, DRIVING, OFF_LANE } from '../../src/sim/vehicle';
import { setup } from './fixtures';

// Traffic cells (phase 2c): a car off the lanes (a record, a queued car) whose check falls due is
// held for it, to take it where its route can change; without the sample (no cells) it is not.
test('cells: a due check of a car off the lanes is held until taken, within the replan cap', () => {
  const compiled = setup(bypass());
  const params = { ...DEFAULT_SIM_PARAMS, rerouteIntervalS: 60, maxReplans: 1 };
  const costs = freeFlowLinkCosts(compiled);
  const provider = createRouteProvider();
  const origin = compiled.connectors[0]!;
  const build = (sample?: (id: number, timeS: number) => boolean) => {
    const vehicles = createVehicles(1, compiled.lanes.length, compiled.movements.length);
    vehicles.state[0] = DRIVING;
    vehicles.lane[0] = origin.lane;
    vehicles.position[0] = 5;
    vehicles.destination[0] = 1;
    vehicles.speedFactor[0] = 1;
    const result = provider.route(
      compiled,
      costs,
      vehicleRouteRequest(vehicles, params, 0, origin.lane, 5),
    );
    if (!result.ok) throw new Error(result.reason);
    vehicles.route[0] = result.route;
    vehicles.lane[0] = OFF_LANE;
    const rerouter = createRerouter(compiled, vehicles, params, provider, costs, false, sample);
    rerouter.start(0, 0);
    return rerouter;
  };

  const cells = build(() => true);
  expect(cells.takeDue(0)).toBe(false);
  cells.update(60, () => {
    throw new Error('a car off the lanes is not rerouted by the update');
  });
  expect(cells.takeDue(0)).toBe(true);
  expect(cells.takeDue(0)).toBe(false);
  cells.update(120, () => {});
  cells.replanned(0);
  expect(cells.takeDue(0)).toBe(false);

  const sampledOut = build(() => false);
  sampledOut.update(60, () => {});
  expect(sampledOut.takeDue(0)).toBe(false);

  const micro = build();
  micro.update(60, () => {});
  expect(micro.takeDue(0)).toBe(false);
});
