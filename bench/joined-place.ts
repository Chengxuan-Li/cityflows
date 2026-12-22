import type { City } from '../src/schema';

/** A joined region's car parks without the mapped portals whose connector the join dropped
 * (bench/a2-import.ts join --drop-refs): a portal names its own connector, and one left naming a
 * dropped connector fails the compile (`parking_invalid`, "needs its own connector"). Returns how
 * many it dropped. */
export function dropDanglingPortals(city: City): number {
  let dropped = 0;
  for (const facility of Object.values(city.parking ?? {})) {
    if (!facility.mappedPortals?.length) continue;
    const own = new Set(facility.connectors.map((c) => c.id));
    const kept = facility.mappedPortals.filter((portal) => own.has(portal.connectorId));
    dropped += facility.mappedPortals.length - kept.length;
    facility.mappedPortals = kept;
  }
  return dropped;
}
