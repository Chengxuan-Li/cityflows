import { expect, it } from 'vitest';
import { buildCity } from '../fixtures/build-city';
import { compile } from '../network';
import { cityHeights } from './heights';
import { buildTunnels, tunnel } from './tunnels';

function tunnelCity(lengthM: number) {
  const b = buildCity('Road tunnel', 7);
  const west = b.node(-200, 0, 0),
    a = b.node(0, 0, 0),
    z = b.node(lengthM, 0, 0),
    east = b.node(lengthM + 200, 0, 0);
  b.street(west, a);
  for (const road of b.street(a, z)) road.layer = -1;
  b.street(z, east);
  const result = compile(b.city);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const heights = cityHeights(result.compiled, b.city);
  return buildTunnels(result.compiled, heights, undefined);
}

it('opens the ramps of a road tunnel between retaining walls and covers its bore', () => {
  const tunnels = tunnelCity(300);
  // Two carriageways, a portal at each end of each: one trench per end, both directions in it.
  expect(tunnels.counts.roadPortals).toBe(4);
  expect(tunnels.counts.trenches).toBe(2);
  expect(tunnels.counts.roadMouths).toBe(4);
  expect(tunnels.opensGround).toBe(true);
  // The ramp falls 5 m over 60 m: open down to the portal, covered beyond it.
  expect(tunnels.open({ x: 30, y: 0 })).toBe(true);
  expect(tunnels.open({ x: 270, y: 0 })).toBe(true);
  expect(tunnels.open({ x: 150, y: 0 })).toBe(false);
  expect(tunnels.open({ x: -20, y: 0 })).toBe(false);
  expect(tunnels.counts.wallM).toBeGreaterThan(4 * 40);
});

it('covers a tunnel too short for its ramps about its deepest point, a portal at each end', () => {
  const tunnels = tunnelCity(16);
  expect(tunnels.counts.roadPortals).toBe(4);
  // One mouth runs through each short bore, open at both ends.
  expect(tunnels.counts.roadMouths).toBe(2);
  expect(tunnels.open({ x: 8, y: 0 })).toBe(false);
  expect(tunnels.open({ x: 8 - tunnel.minCoverM / 2 - 1, y: 0 })).toBe(true);
});
