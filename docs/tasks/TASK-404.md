# TASK-404 — Wake spacing behind an arrival that has already left final

Status: started 2026-11-30 (Codex, gpt-6.2-sol, high). Part of the owner's 12-hour run. Airside; merges on the gates.

## Finding (TASK-403, 2026-11-30)

`spacedOnFinal` (`src/sim/aircraft.ts`, TASK-330) compares a new arrival only with arrivals still on approach to the
same runway. Once the leader is handed off to taxi it is no longer seen, so a follower whose threshold time is inside
the wake minimum can be released. Measured on 27L: one super-to-medium gap in the three peaks (182.2 s where the
simulator's own minimum is 188.0 s, G-PIXW then G-ILJN) and 14 on day 1 of seed 1. `--checks` does not test wake separation, so no
gate saw it.

## Work

1. **Check first, no behaviour change.** A wake-separation check in the airside checks (`--checks`): for successive
   arrivals on one runway, threshold to threshold, against the radar minimum and the wake pair the simulator uses, with
   count, pairs and worst shortfall. Diagnostic only, reports otherwise identical. Count on main at Heathrow (peaks 1-3,
   and the recorded days where the touchdown records allow it), Zurich, Boston and London City, per pair. State which
   other pairs could be caught by the same hole and why, or why only super leaders are.
2. **Fix.** Keep the last arrival's threshold time and wake category per runway after it leaves final, and test the
   follower against it as well. Plain correction on by default, no switch, if the gates pass. The smallest change; no
   new constant.
3. Not in this task: other departure/arrival wake rules, changed minima (RECAT, time-based), the landing-gap rules of
   TASK-403.

## Scope

`src/sim/aircraft.ts`, `bench/airside-delay.ts`, `tests/sim/aircraft-checks.ts`, tests, `docs/architecture.md`. Out of
scope: city traffic, schema, importer, archives, helicopters (TASK-399 edits `aircraft.ts` in parallel: keep edits
local), gate floors.

## Phases and gates

- **Phase A:** items 1 and 2, the fixture test that fails without the fix, Heathrow peaks seeds 1 to 3, the light tiers,
  city identity. Then report; no days yet.
- **Phase B** (lead resumes after TASK-399 has landed): merge main, then Heathrow days 1 to 3, Zurich days 1 to 3, Boston
  day 1, London City day 1.
- Pass: no wake shortfall left beyond one 0.1 s tick; completed and landings up or equal and go-arounds not worse than
  main (peaks 435 / 194 / 10; days 2,623 / 1,330 / 68; Zurich 729 / 364 / 7, 727 / 364 / 7, 746 / 374 / 8; Boston
  992 / 497 / 17; London City 150 / 75 / 0), zero overlaps and real runway conflicts, no new gridlock or stalled queue;
  cities byte-identical; `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, airport startup pins.

If the fix costs traffic at Heathrow it fails the gate as written: park it, keep the branch, and report the cost; the
lead puts the choice (correct spacing against the count) to the owner. The check (item 1) merges either way.
