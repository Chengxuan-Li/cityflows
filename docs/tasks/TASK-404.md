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

## Result (2026-11-30) — Phase A

The diagnostic (`79cd72f4`) uses the same radar/wake calculation as the release check, at the follower's approach
speed. With `--checks`, it reports the count and worst shortfall overall and by pair, for successive fixed-wing
arrivals on each physical runway, including the drain. It uses the simulated threshold time attached to the touchdown
event, not the rounded touchdown interval. The other benchmark fields are unchanged by the diagnostic.

The fix (`9e9c831d`) retains the most recent lander's threshold time and wake category per runway at taxi handoff.
The next release checks it as well as aircraft still on final. No new minimum, configuration switch, departure or
crossing rule. An inline A388-to-PC24 fixture asked for the follower only after the leader was taxiing. Before the
fix its threshold gap was 229.834 s against 279.547 s required. The fixture passes with the fix.

**Phase A passed.** The fix eliminated the peak shortfall without changing throughput. All required gates passed.

### Recorded main wake spacing

The three Heathrow peaks and Heathrow day 1 use the exact TASK-403 threshold traces, including the peak drain.
The other days use the archived TASK-399 arrival rows. The touchdown tick comes from planned time plus delay,
and the threshold comes from the runway's aiming point and the type's approach speed. The reconstruction matches
the overlapping trace rows, and the day totals and median touchdown gaps reconcile with the archived reports.
No day was rerun in Phase A. The table shows shortfalls over all pairs checked. All shortfalls were super-to-medium,
and every other observed pair had zero.

| Main reference | Fixed-wing touchdowns checked by seed | Super → medium shortfalls by seed | Worst shortfall by seed (s) |
| --- | --- | --- | --- |
| Heathrow 27L, peaks incl. drain | 65 / 61 / 65 | 0 / 0 / 1 | 0 / 0 / 5.802 |
| Heathrow 27L, days | 448 / 441 / 432 | 14 / 5 / 7 | 8.802 / 10.084 / 6.802 |
| Zurich 14, days at 730 fixed-wing movements | 354 / 354 / 364 | 0 / 0 / 0 | 0 / 0 / 0 |
| Boston 22L, day 1 | 497 | 0 | 0 |
| London City 27, day 1 | 75 | 0 | 0 |

The initial final is 10 km. If the required distance is no larger than that, a follower released after any
handoff cannot be early. Only super-to-heavy, super-to-medium, super-to-light, and heavy-to-light need more.
At the slowest configured follower speeds, the 6 NM pairs could be short only if a super or heavy leader handed
off within 15.44 s or 20.98 s of threshold respectively. Even excluding threshold-to-touchdown time, their minimum
rolls at maximum taxi exit speed are 26.51 s and 23.53 s. Super-to-medium and super-to-light can therefore hit
this hole. Only super-to-medium did in the recorded runs. The fixture exercises super-to-light.

### Heathrow peak gate

The landing totals use the fleet through the 09:00 drain. The 27L touchdown counts use 06:00–08:00.
Wake shortfalls are checked through the drain.

| Seed | Completed, main → fix | Landed, main → fix | Go-arounds, main → fix | 27L touchdowns, main → fix | Wake shortfalls, main → fix |
| --- | --- | --- | --- | --- | --- |
| 1 | 155 → 155 | 66 → 66 | 4 → 4 | 44 → 44 | 0 → 0 |
| 2 | 137 → 137 | 62 → 62 | 6 → 6 | 36 → 36 | 0 → 0 |
| 3 | 143 → 143 | 66 → 66 | 0 → 0 | 43 → 43 | 1 → 0 |
| **Total** | **435 → 435** | **194 → 194** | **10 → 10** | **123 → 123** | **1 → 0** |

All three candidate peaks had zero body overlaps, zero helicopter overlaps, zero real runway conflicts,
and no gridlock. Peak and final five-minute stall counts were unchanged (peak 9 / 4 / 7, final 0 / 0 / 1),
as were final queued arrivals (62 / 53 / 36). There were no tail-on-runway stops. The fix delayed seed 3's
G-ILJN touchdown by 10.0 s behind G-PIXW. Its peak's mean movement delay shifted from 1,423.9 s to 1,428.5 s.

**City identity.** All 12 bundled project archives match the bytes of the main snapshot (`6274549f`)
and the fixture tree is unchanged. Eight non-airport compiled graph and diagnostics hashes also match the
TASK-399 references, as do the Freiburg and Munich morning states (984432786 / 1,528 completed and
942848764 / 2,574 completed respectively).

### Verification

The diagnostic was committed at 06:11:35 and the fix at 06:12:38 local time on 2026-11-30. The last
simulator source edit was at 06:12:18 and the benchmark/checker edits at 06:11:01. The source for every
gate below is `9e9c831d`. The focused regression was also run red on the diagnostic-only commit before
the simulator fix. The logs, raw benchmark JSON, pair counts, and source stamps are in
`D:/cityflows-wt/330-pilot/R/t404/` (`$scratch`).

The peak command was `node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/heathrow.cityflows.json SEED OUT.json --from 6 --to 8 --checks`.
The other gates used one Vitest worker and a 240,000 ms timeout scale where applicable.

| Gate command | Start (local) | Final output |
| --- | --- | --- |
| `node node_modules/vitest/vitest.mjs run --project unit tests/sim/aircraft-wake.test.ts tests/sim/aircraft-checks.test.ts` | 07:26:26 | 2 files passed, 3 tests passed (4.55 s). The fix test failed on the diagnostic-only commit as intended. |
| Heathrow peak command above, seeds 1 / 2 / 3 | 06:22:47 / 06:33:41 / 06:13:05 | Each exit 0 and each `arrivalWake` has count 0, no pairs, worst 0. The comparison ends with `Peak throughput PASS; peak wake/overlap/conflict/gridlock/stall PASS`. |
| `npm run check` | 06:13:05 | 325 files passed, 1 skipped. 2,364 tests passed, 2 skipped (1,307.89 s). Build succeeded in 3.13 s with bundler warnings. |
| `npm run test:city` | 06:36:45 | 77 files passed. 300 tests passed, 1 skipped (3,516.79 s). |
| `npm run test:traffic:light` | 06:45:42 | 2 files passed. 5 tests passed, 1 existing expected failure (T29), 310.17 s. |
| `npm run test:e2e:light -- --output "$scratch/e2e-output"` (port 5394) | 06:50:53 | `66 passed (6.2m)`. |
| `npm run test:traffic -- tests/traffic/bundled-airport-load.test.ts` | 06:57:08 | 1 file passed, 4 tests passed (125.49 s). The pins did not change. |
| `git hash-object --no-filters` for each project and `git diff --exit-code 6274549f HEAD -- fixtures` | 06:17 | 12 project archives byte-identical to main. No fixture tree changes. |
| `node --experimental-strip-types --import ./bench/register.ts ../330-pilot/R/t399/city-identity.mjs` with the archived hash comparison | 06:42:44 | Eight city archive, compiled graph and diagnostics hashes and two morning-state rows match TASK-399. |

No Phase B airport days or checkpoint-only full traffic, Playwright, or performance tiers were run.
No changes were pushed or merged.

### Phase B (lead, 2026-11-30): the fix is parked, the check merges

Tree `9f3b8279` (the fix, main `ac34651c` and TASK-399's `787966e1`, whose Heathrow runs are identical to main); outputs in
`R/t404/b`. Wake shortfalls are 0 in all eleven runs.

| Run | Main: completed / landings / go-arounds | With the fix | Body overlap samples |
| --- | ---: | ---: | ---: |
| Heathrow day 1 | 887 / 451 / 20 | 886 / 451 / 24 | 0 |
| Heathrow day 2 | 875 / 444 / 25 | 870 / 444 / 22 | 0 |
| Heathrow day 3 | 861 / 435 / 23 | 863 / 438 / 26 | 4 |
| **Heathrow days** | **2,623 / 1,330 / 68** | **2,619 / 1,333 / 72** | **4** |
| Heathrow peaks 1-3 | 435 / 194 / 10 | 435 / 194 / 10 | 0 |
| Zurich days 1-3 | 729 / 364 / 7, 727 / 364 / 7, 746 / 374 / 8 | the same | 0 |
| Boston day 1 | 992 / 497 / 17 | 992 / 497 / 17 | 0 |
| London City day 1 | 150 / 75 / 0 | 150 / 75 / 0 | 0 |

The days fail the gate as written (four fewer completed, four more go-arounds, four overlap samples). The overlap is a
helicopter climbing out over a B748 on the ground, in code the fix does not touch: TASK-405. The fix stays on branch
task/404-wake-spacing.

The check alone (`79cd72f4`, cherry-picked): the three Heathrow peaks equal `R/t399/final-p1..3` in every field but `wallS`
and the new `arrivalWake` (0 / 0 / 1 shortfalls); `npm run check` 2,387 tests passed, 2 skipped; `test:traffic:light` 5 passed,
1 expected fail. `test:city`, `test:e2e:light` and the startup pins ran on the Phase A tree (check and fix), not again here.

### Adopted by the owner (lead, 2026-11-30)

The owner adopted the fix ("Yes, adopt it"). Tree `b85716be` (main with TASK-405, and the fix); outputs in `R/t404/d`. All eleven runs match
Phase B except Heathrow day 3, whose 4 overlap samples are gone; its scores are unchanged (863 / 438 / 26). Wake shortfalls, overlaps and real
runway conflicts are 0 in every run. `npm run check` 2,396 passed, 2 skipped; `test:city` 300 passed, 1 skipped; `test:traffic:light` 5 passed,
1 expected fail; startup pins 4 passed; `test:e2e:light` 66 passed; the eight city projects and the Freiburg and Munich mornings identical to
main. The full traffic, Playwright and performance tiers were not run.
