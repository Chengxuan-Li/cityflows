# TASK-397 — Mini-roundabouts: vehicles drive round the island, not across it

Status: running 2026-11-29 (Claude subagent). Base: main `fa520999`. Follow-up of TASK-395 in the owner's 9-hour run
of 2026-11-29 (roundabouts are the owner's priority); city work merges under the traffic merge rule.

## Finding (TASK-395)

Mini-roundabouts (TASK-269 imported, TASK-395 added) are drawn with an island or painted circle, but vehicles still
take the junction's straight movement paths across it. At a real mini-roundabout cars pass the island on the driving
side's circulating side (anticlockwise in right-hand traffic, clockwise in left-hand traffic); only long vehicles may
overrun a traversable island (FGSV Merkblatt für die Anlage von Kreisverkehren, 2006; DMRB CD 116, mini-roundabouts).

## Goal

At a mini-roundabout node, every movement's path goes round the island on the circulating side: right turns (left in
left-hand traffic) stay a short arc outside the island; through and other turns swing round it; U-turns go round it.
Paths keep the existing lane endpoints. One rule for all styles: cars, vans and bikes go round; trucks and buses may
overrun the island. Conflict areas between movements follow the new paths, so give-way still works.

## Scope

`src/network/**` (movement geometry at mini-roundabout nodes), `src/sim/**` only as the paths need, `src/render/**`
if drawn paths need it, tests. Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`,
signal programs, ring roundabouts.

## Gates

- A test that fails without the change: path points stay outside the island radius for cars at a synthetic mini, for
  both driving sides.
- Screenshots in `docs/findings/2026-11-29-mini-paths/` (before and after, 2D and 3D, traffic at York n:21 added and an
  imported York mini).
- Cities with imported minis (York, London City, others found) re-pinned where paths move; traffic merge rule against
  main (Munich within 3% on seeds 1–12 × 4 configurations, full demand within 2% on the mean of seeds 1–5, Freiburg
  within 5 s, drain, every showcase passes); cities without minis identical; Heathrow peak and London City airside
  identical or not worse.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.
