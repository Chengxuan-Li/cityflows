# TASK-432 — Car-park aisles drawn into streets without a junction

Status: started 2026-11-30 (owner: go, all defaults). Owner: Claude subagent. Sprint 2026-12-05 (group C, revived on
`task/432-revive`): attempt 1 parked (−106 bays under the six-metre clearance). Revived 2026-12-05 by the owner's
rule (lot roads use normal junction rules with a smaller minimum radius): attempt 3 on the branch, ready for review;
1.5 m curbs at lot junctions, bays up to their corners, no signs or legends inside a lot, a mouth's legend once,
airside ids identical. A reachability census then added three circulation rules: no bay on a lot's way in or another
bay's way out, a late join is also the lot's way out, a one-way aisle's dead end keeps its bridge. +3,090 bays and
+3,411 reachable bays over main; every lot reaches at least main's count but Lübeck `pk:3391` (7 to 5, its entry kept).
Merged with main `d11b465b` (batches 3b, 3e) on 2026-12-06 and the ten archives rebuilt on the merged tree: +3,089
bays and +3,394 reachable over that main, airside identical; see `docs/findings/2026-12-05-432-revive/`.

**Finding (TASK-402).** Lot-aisle nodes lying on a road they are not joined to: Philadelphia 18, Lübeck 16, Boston 34, Zurich 35, and York, London City, Munich,
Sindelfingen at single places. At the places checked OSM shares the node; `joinLotAisles` (`src/importers/osm/lot-junctions.ts`) leaves
some aisles unjoined and they are still drawn, with edge lines and KEEP CLEAR in a traffic lane.

**Phase 1, diagnosis.** For every unjoined aisle of the ten cities: why (diagnostic, reachability, layer, access, split), whether OSM shares the node, whether it can be joined
by rule. Counts per reason. Note that Boston keeps its pinned airside and that TASK-284 and TASK-387 touched this code.
**Phase 2, fix.** Join by rule where traffic stays legal; where not, do not draw the aisle across the street (end it at the kerb). Reachability, parking stock and stall counts must not drop.

Files: `src/importers/osm/lot-junctions.ts`, `lots.ts`, tests, archives and pins, `docs/findings/2026-11-30-aisles/`. Out of scope: continuity, markings, sim.

## Rules

Stage 1 of `docs/decisions/2026-11-30-stage-plan.md`. Numbers 431 to 439 and 420 to 425 are this lead's; the airside lead uses
403 and up and owns `src/sim/aircraft*`, `flight-operations.ts`, `ground-vehicles.ts`, Heathrow and Zurich airside pins. OSM
mismatches are fixed by rules, never by OSM edits or per-id curation. No demand, mode, parking or global driving parameter
changes. No Markdown beyond this task file and a findings folder when named.

**Tests.** Focused tests and `npm run check` per package. City and traffic tiers once, on the merged tree. No e2e except `test:e2e:light` once
at the end for drawing or UI changes. Nothing waits on GitHub.

**Gates for a fix** (a diagnosis changes nothing): Munich 0.15 at most 3% worse, full demand (mean of seeds 1 to 5) at most 2% worse, Freiburg at most 5 s
worse, drains, respawns and failures not worse, audit tolerance, `npm run capacity-check` before and after, focused tests that fail without the fix.
A fix that does not pass stays on its branch, parked, with its numbers.
