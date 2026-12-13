import { expect, test } from 'vitest';
import { grid5x5 } from '../../src/fixtures/grid5x5';
import { compile, type CompiledCity } from '../../src/network';
import { createRouteProvider, freeFlowLinkCosts, type RouteRequest } from '../../src/routing';
import type { City } from '../../src/schema';
import { routingFixture } from './fixtures';

// TASK-523 (sim speed): the provider keeps the road pairs it found unreachable, per road graph.
// A graph belongs to one compiled city (and version), so an edit that closes roads and one that
// opens them again each get their own answers, never the other's.

function compiled(city: City) {
  const result = compile(city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.compiled;
}

/** The grid with every road closed to cars but the request's first and last. */
function closedGrid(open: readonly string[]) {
  const city = grid5x5();
  for (const road of Object.values(city.roads))
    if (!open.includes(road.id)) road.access = { car: 'no' };
  return city;
}

function plain(net: CompiledCity, request: RouteRequest) {
  return createRouteProvider().route(net, freeFlowLinkCosts(net), request);
}

test('a closure and its reopening each route afresh through one provider', () => {
  const { compiled: open, request } = routingFixture(grid5x5());
  const provider = createRouteProvider();
  const first = provider.route(open, freeFlowLinkCosts(open), request);
  if (!first.ok) throw new Error(first.reason);
  const ends = [first.route.roads[0]!, first.route.roads.at(-1)!].map((r) => open.roads[r]!.id);
  const closed = compiled(closedGrid(ends));
  const reopened = compiled(grid5x5());
  for (const [net, ok] of [
    [closed, false],
    [closed, false],
    [reopened, true],
    [closed, false],
    // The same city as a new object of the same version (a walk detail or disruptions patch).
    [{ ...reopened }, true],
    [reopened, true],
  ] as const) {
    const costs = freeFlowLinkCosts(net);
    const result = provider.route(net, costs, request);
    expect(result.ok).toBe(ok);
    expect(result).toEqual(plain(net, request));
    if (!result.ok) expect(result.reason).toBe('class_forbidden');
    expect(provider.reachable!(net, costs, { ...request, fromPosM: 0 })).toBe(
      plain(net, { ...request, fromPosM: 0 }).ok,
    );
  }
});

test('reachable answers as route does, from the start of every lane, asked twice', () => {
  const city = grid5x5();
  // Destination and private zones make some ways in reachable only from inside.
  const ids = Object.keys(city.roads);
  for (const id of ids.slice(0, 6)) city.roads[id]!.access = { car: 'private' };
  for (const id of ids.slice(-6)) city.roads[id]!.access = { all: 'destination' };
  const net = compiled(city);
  const costs = freeFlowLinkCosts(net);
  const provider = createRouteProvider();
  const targets = net.connectors.filter((c) => c.direction !== 'out').slice(0, 12);
  let reached = 0,
    unreached = 0;
  for (let round = 0; round < 2; round++)
    for (const target of targets)
      for (const lane of net.lanes) {
        const request: RouteRequest = {
          fromLane: lane.idx,
          fromPosM: 0,
          toConnector: target.idx,
          vehicleClass: 'car',
          desiredSpeedFactor: 1,
          noise: 0.2,
          seed: lane.idx,
        };
        const ok = plain(net, request).ok;
        expect(provider.reachable!(net, costs, request)).toBe(ok);
        expect(provider.route(net, costs, request).ok).toBe(ok);
        if (ok) reached++;
        else unreached++;
      }
  expect(reached).toBeGreaterThan(0);
  expect(unreached).toBeGreaterThan(0);
});
