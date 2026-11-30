# TASK-403 — Heathrow: what fills the gap between landings on 27L

Status: started 2026-11-30 (Codex, gpt-6.2-sol, high). Part of the owner's 12-hour run. Airside; merges on the gates.

## Finding (lead, 2026-11-30, from recorded runs)

- Heathrow's 06:00–08:00 peaks on main land 22 / 18 / 21.5 aircraft an hour on 27L (seeds 1 to 3), with a median gap of
  137 / 185 / 156 s; days land 18 to 19 an hour with 140 to 152 s. Arrivals still queue at the end (62 / 53 / 36 at the
  peaks, 98 / 98 / 95 over the days), and 887 / 875 / 861 of about 1,306 scheduled movements are completed.
- TASK-343 gave 96 s as the median gap that wake spacing alone needs. Real Heathrow lands well above 30 an hour on one
  runway; no source was read for this, so state one before using a number as a target.
- TASK-343, 344, 360, 363, 366, 367, 376, 380 and 382 attributed parts of it on older trees. TASK-382 and 383 changed
  the picture since; no attribution has been made on current main.

## Work

1. **Attribution, no behaviour change.** On Heathrow peaks seeds 1 to 3 (then one day), account for every second between
   successive touchdowns on 27L: wake spacing (by pair), runway still occupied (rollout, exit, vacating, who blocks the
   exit), crossings held or granted, departures in line or on the runway, final spacing added beyond wake and why,
   sequencing refusals by cause (stand, way in, tow, ground queue, admission rank), no arrival near enough in the queue
   (admission distance, off-map delay), go-arounds and their cost. The parts must add up to the measured gap. Say which
   causes set the gap (binding) and which only coincide.
2. **What each would give.** For the binding causes, an upper bound by measurement (for example a run where that one
   constraint is lifted, marked as not realistic), not by estimate.
3. **Rules.** At most two switched rules, aimed at the largest binding cause that has a sourced operational rule, off by
   default. Do not rebuild a dropped setting (TASK-366 `p`/`a`, TASK-376 `h`/`ah`, TASK-380 `pn`) or the six kept
   switched-off settings, and do not change runway direction mid-day (owner, 2026-11-23). Peaks first; a rule that does
   not raise peak landings stops there.

## Scope

`src/sim/aircraft.ts`, `src/sim/flight-operations.ts`, `src/sim/aircraft-motion.ts`, `bench/airside-delay.ts`, tests,
`docs/architecture.md`. Out of scope: city traffic, schema, importer, archives, helicopter rules (TASK-399 runs in
parallel in `aircraft.ts`, so keep edits local), gate floors, runway direction.

## Gates (for a rule)

- Cities byte-identical; with the switch off, every airport identical to main.
- Heathrow peaks seeds 1 to 3 (main 435 completed / 194 landings / 10 go-arounds), days seeds 1 to 3 (2,623 / 1,330 /
  68), Zurich days (`--daily 730`), Boston days, London City day, all with `--checks`: completed and landings up or
  equal, go-arounds not worse, zero overlaps and real runway conflicts, no new gridlock or stalled queue.
- A test per rule that fails without it; `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, bundled
  airport startup pins.

A rule that fails stays off on a parked branch. The attribution is the deliverable even when no rule passes.
