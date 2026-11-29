# TASK-391 — Boston Logan landside: mean delay ten times other cities; into the showcase

Status: running 2026-11-29 (Codex, gpt-6.2-sol high). Base: main (after TASK-390). Parked-task follow-up in the owner's
9-hour run of 2026-11-29; city work merges under the traffic merge rule.

## Finding (TASK-374, TASK-379, TASK-381, TASK-390)

Boston's landside morning probe (seed 1, demand 0.15, choice on, 07:00–10:00) is out of the showcase. On main it has
1,758.5 s mean delay and 47 gridlocks, against 151 s for Philadelphia and 85–160 s for the other showcase cities.
TASK-379 classified 54 gridlocks (40 spillback with usable room before a crossing, 13 other spillback, 1 cycle); its two
pocket-staging variants did not help. TASK-381 V2 cut gridlocks to 39 at the time; later rebuilds give 47. Worst
visits sit on `r:458` (3,216–3,841 s).

A mean delay that large is not a few local gridlocks. It points at a capacity or demand mismatch at the scale of the
map.

## Goal

Find where Boston's delay comes from at map scale before any local rule:
- delay by road class and area (airport terminal loops and curbs, tunnels and their portals, gateways, local streets);
- demand against gateway and portal capacity (trips per gateway per hour against the lanes the map gives them);
- whether the airport's landside demand (passengers, staff, ground vehicles) is sized against the terminal roads;
- the `r:458` queue and the 47 gridlocks by cause, as TASK-379 did.

Then fix the rule that is wrong, for every city, by app rule. If the map's capacity really is short for the demand the
app generates, say which demand rule is oversized and fix that rule (a general rule, not a Boston constant). If every
rule checks out, report the evidence and change nothing.

Boston joins the showcase when its morning passes the showcase drain criterion; say how far it is.

## Scope

`src/sim/**`, `src/network/**`, `src/importers/**`, demand generation, tests, bundled-city rebuilds and re-pins if
archives change. Out of scope: OSM edits, per-id curation, signal programs, gate floors, `bench/traffic-baseline.json`,
showcase thresholds.

## Gates

- A test per rule changed that fails without it.
- Boston morning table against main: completed, mean delay, worst visit, gridlocks, stalled heads, and the delay
  breakdown by area.
- Traffic merge rule against main (Munich within 3% on seeds 1–12 × 4 configurations, full demand within 2% on the mean
  of seeds 1–5, Freiburg within 5 s, drain, every showcase passes).
- Airside: Heathrow peak and London City day identical, else the airport gate (not worse).
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

If the first version fails a gate, at most one variant, with both tables.
