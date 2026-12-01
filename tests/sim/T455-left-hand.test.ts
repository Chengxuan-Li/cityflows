import { expect, test } from 'vitest';
import { transitNetwork } from '../../src/routing/transit';
import { TRANSIT_RIDER_ID } from '../../src/sim/transit';
import { busBlocks } from '../../src/transit/bus-operations';
import { busStreet, commuters, legs, load, ridden, stopIds, trip, until } from './bus-riders';

test('T455 a left-hand kerb stop is boarded from its own pavement', () => {
  const times = (['right', 'left'] as const).map((side) => {
    const city = busStreet({ side });
    // The pole was mapped across the street: it is the kerb that counts.
    city.transit.stops[stopIds.homes]!.osmIds = [1];
    const { engine, compiled } = load(city, commuters(city, [120, 130]));
    const south = side === 'right' ? 1 : -1;
    const network = transitNetwork(compiled, 1.4, 0.6, {
      transit: compiled.transit!,
      runs: busBlocks(compiled)!.runs,
    })!;
    for (const stop of network.stops) {
      const [access] = stop.access;
      expect(Math.sign(access!.point.y)).toBe(south);
      expect(access!.platformM).toBeLessThan(3);
      for (const p of stop.shape) expect(Math.sign(p.y)).toBe(south);
    }
    // The bus stands between them and the middle of the road.
    let seen = 0;
    while (engine.timeS < 440) {
      engine.step();
      const { walkers } = engine.snapshot();
      walkers?.id.forEach((id, i) => {
        if (id < TRANSIT_RIDER_ID) return;
        seen++;
        expect(walkers.y[i]! * south).toBeGreaterThan(2);
      });
    }
    expect(seen).toBeGreaterThan(100);
    until(engine, 2000);
    for (const person of [0, 1]) {
      expect(ridden(engine, person)).toEqual(['pt:100@400']);
      expect(trip(engine, person).state).toBe('completed');
    }
    return legs(engine, 0).map(({ kind, startedS }) => [kind, Math.round(startedS!)]);
  });
  expect(times[1]).toEqual(times[0]);
});
