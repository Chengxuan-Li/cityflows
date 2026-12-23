import { expect, test } from 'vitest';

// The per-zone latest stations kept as the base's with a few lanes changed (`LaneStations`), and
// `zoneCoreDelta`'s arrays reused from zone to zone: with the module's own check on
// (CITYFLOWS_EGRESS_CHECK, read when it loads), every zone's stations equal a fresh pass over the
// zone's allowed lanes, and the compile's bay departures and exits are unchanged.
process.env.CITYFLOWS_EGRESS_CHECK = '1';
const { loadAuditCity } = await import('../../bench/junction-audit');
const { compile } = await import('../../src/network');
const { zoneThresholds, parkingEgress } = await import('../../src/network/parking-egress');
const { vehicleClasses } = await import('../../src/schema');

test('every access zone of Sindelfingen gives the latest stations of a fresh pass', () => {
  const result = compile(loadAuditCity('sindelfingen'), () => {});
  if (!result.ok) throw new Error(result.diagnostics.find((d) => d.severity === 'error')?.message);
  const city = result.compiled;
  const kind = vehicleClasses.indexOf('car');
  const outgoing = city.lanes.map((): number[] => []);
  for (const movement of city.movements)
    if (!movement.neverGreen) outgoing[movement.fromLane]!.push(movement.toLane);
  const incoming = city.lanes.map((): number[] => []);
  outgoing.forEach((tos, from) => tos.forEach((to) => incoming[to]!.push(from)));
  const zones = zoneThresholds(city, outgoing, incoming, 'car', false, 30, new Map());
  const ids = [...new Set(city.roads.map((road) => road.zone[kind]!))].sort((a, b) => a - b);
  expect(ids.length).toBeGreaterThan(10);
  let differ = 0;
  const base = zones.latest(-1);
  for (const zone of ids) {
    // Throws on the first lane that differs from a fresh pass (`same`).
    const stations = zones.latest(zone);
    expect(zones.latest(zone)).toBe(stations);
    for (const lane of city.lanes)
      if (!Object.is(stations.at(lane.idx), base.at(lane.idx))) differ++;
  }
  // Some zones' stations differ from the base's: the sparse path is exercised.
  expect(differ).toBeGreaterThan(0);
  // The compile's own reads of them (as `compileBayDepartures` and the diagnostics).
  const egress = parkingEgress(city, 30);
  expect(egress.connectors.length).toBe(city.connectors.length);
});
