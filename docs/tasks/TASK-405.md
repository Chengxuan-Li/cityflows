# TASK-405 — A helicopter climbs out over an aircraft that waits for it

Status: started 2026-11-30 (Codex, gpt-6.2-sol, high). Part of the owner's 12-hour run. Airside; merges on the gates.

## Finding (TASK-404 Phase B, 2026-11-30)

Heathrow seed 3 day, 49,557–49,560 s, on the TASK-404 tree (branch task/404-wake-spacing `9f3b8279`, output
`R/t404/b/lhr-d3.err`): helicopter G-EQQO (A139) climbs out at 15.5 to 19.6 m above G-FZMY (B748), which stands on Link 43
(`ae:33696`, next `ae:33690` on Link 44). Four one-second samples in `overlapCount`. The wake fix only changed the traffic
that led there; nothing in it touches helicopters.

Likely cause, to be confirmed: `heliClear` (`src/sim/aircraft.ts`, TASK-358) skips every aircraft that already waits for the
helicopter (`other.waits.some((w) => w.pred === h && !passed(w))`), because it assumes that aircraft waits short of the pad.
The low sweep of a departure reaches further than the pad, so an aircraft waiting short of the pad can stand in the
sweep. Main has the same code, so the case is possible there too; no recorded main run shows it.

## Work

1. Confirm the cause (the wait G-FZMY holds, its point against the pad and the departure sweep) in a fixture that
   overlaps on main. State if another cause is found.
2. Fix with the smallest rule. Preferred: an aircraft that waits for the helicopter and stands in the departure sweep but
   not over the pad makes the helicopter climb straight to `HELI_CLEAR_M` first, the rule TASK-399 gave for a parked
   helicopter in the way (`padClearanceM`); if it stands over the pad's own footprint, the movement is refused as now.
   No deadlock: neither may wait for the other for ever. Same for the arrival and hover-taxi sweeps if they share it.
3. The fixture overlaps without the fix and not with it.

## Scope

`src/sim/aircraft.ts` helicopter rules, tests, `docs/architecture.md`. Out of scope: everything fixed-wing, gate floors, schema,
city traffic, archives, TASK-404's fix.

## Gates

- Where the case does not arise, runs are identical to TASK-399's final tree: Heathrow peaks 1-3 and days 1-3, Zurich days 1-3
  (`--daily 730`), London City day 1, Boston day 1, all with `--checks`; otherwise completed and landings up or equal,
  go-arounds not worse, helicopter waits reported, zero overlaps (bodies and helicopters) and real runway conflicts.
- Replay of the failing day: merge this fix into a scratch branch with `9f3b8279` and run Heathrow seed 3 as far as
  14:00; no overlap at 49,557 s.
- Cities byte-identical; `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`, airport startup pins.

## Result (2026-11-30)

**Pass.** Implemented in `29758be2908981f46dca762677bf273b0201ae8e` on
`task/405-heli-liftoff` (committed at 16:23:58 UTC). All final gates use that source, with
`src/sim/aircraft.ts` last written at `2026-11-30T16:23:44.3387367Z` and source blob
`b0e7f724799b744e668ee51c3b3ac46bd1170cdd`. The regression fixture was last written at
`2026-11-30T16:23:44.4345633Z`. Each gate log records its actual HEAD, source and fixture
timestamps, command, and exit. The only follow-up commit records this result.

**Cause.** The replay confirmed an active wait from G-FZMY (236, B748) to G-EQQO
(349, A139) at 49,552.9 s, immediately before liftoff. G-FZMY was stopped on Link 43
(`ae:33696`, next `ae:33690`) at (80.325, 536.468), 43.70 m from the centre of
`hl:34862` at (123.123, 545.295). The pad body was clear. The normal low departure
footprint extended 16.67 m west and already intersected the wing at the 5.56 m sweep
sample. The old `heliClear` skipped G-FZMY because of the existing pad wait, even
though it did not protect the longer sweep.

**Rule.** Check the waiting aircraft's current body and whether it can still stop short
of the whole low footprint. If an existing waiter blocks a departure, use the TASK-399
vertical profile and recheck the stationary body in its parked heading without sweep-sampling
padding. An occupied vertical footprint still blocks liftoff. Existing safe waits are retained,
and a moving aircraft that can stop short can be held earlier. A hover transfer blocked by its
own waiter is refused (or its pending request is dropped if blocked before it starts), so both
cannot stay waiting on that sweep. Arrivals still check their low final from the hover point,
before they establish any ground wait. No changes to fixed-wing policy, city traffic, OSM data,
archives, or dependencies.

**Fixture.** On main's `b37441ed` helicopter logic, the B77W stops on the taxiway at
(101.379, 200) with a live wait for the A139 at (115, 237). The pad is clear, but
forward motion starts at 15.002 m and there are three overlap samples, at 154, 155
and 156 s. On the final source the same fixture starts forward at 20.001 m with zero
overlaps. Both aircraft depart without a stuck wait. The blocked hover-transfer test
also fails before the fix (incorrectly accepted) and passes after it. The first candidate
still used sweep padding for the stationary vertical footprint and failed the fixture by
holding both aircraft. The final candidate checks the exact stationary footprint and passes.

**Replay.** Clean cherry-pick `2520d95f055fcd371beb261d91b88c2cc3af1abc` on the
original failing `9f3b8279` in `D:/cityflows-wt/405r` (`task/405-replay`, left for
the lead). Replay source blob `f2039af78774182bc92b1eba7d9b4abb85599ef4`, last written
`2026-11-30T16:25:13.8398538Z`. Heathrow seed 3 from midnight through 14:00 matched
the recorded run at every hourly checkpoint through 13:00. G-EQQO was still over the
pad at 19.8 m on tick 49,556.3 and first moved forward at 20.001 m on tick 49,556.4.
By 49,557 it was at 20.1 m and G-FZMY was rolling again. The four original overlap
samples at 49,557–49,560 s were absent. Whole replay: 0 body overlaps, 0
helicopter-pair overlaps, 0 real runway conflicts, 408 completed / 211 landed / 8 go-arounds,
6 helicopter movements, 0 s mean and worst helicopter wait. The local probe read snapshots
and wait links from the benchmark wrapper without changing simulator source.

**Ladder.** Compared against `R/t399/p2r/final-*.json` with only `wallS` removed.
Score is completed / landed / go-arounds. Helicopters are completed / mean wait s /
worst wait s. Overlaps are body / helicopter-pair, followed by real runway conflicts.

| Case | TASK-399 score | TASK-405 score | TASK-399 helicopters | TASK-405 helicopters | Overlaps / heli overlaps / conflicts | Match |
|---|---:|---:|---:|---:|---:|---|
| zrh-d1 | 729 / 364 / 7 | 729 / 364 / 7 | 20 / 43.3 / 498 | 20 / 43.3 / 498 | 0 / 0 / 0 | Identical |
| zrh-d2 | 727 / 364 / 7 | 727 / 364 / 7 | 20 / 41.8 / 405 | 20 / 41.8 / 405 | 0 / 0 / 0 | Identical |
| zrh-d3 | 746 / 374 / 8 | 746 / 374 / 8 | 20 / 52 / 565 | 20 / 52 / 565 | 0 / 0 / 0 | Identical |
| lhr-p1 | 155 / 66 / 4 | 155 / 66 / 4 | 1 / 0 / 0 | 1 / 0 / 0 | 0 / 0 / 0 | Identical |
| lhr-p2 | 137 / 62 / 6 | 137 / 62 / 6 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | Identical |
| lhr-p3 | 143 / 66 / 0 | 143 / 66 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | 0 / 0 / 0 | Identical |
| lhr-d1 | 887 / 451 / 20 | 887 / 451 / 20 | 6 / 47.5 / 285 | 6 / 47.5 / 285 | 0 / 0 / 0 | Identical |
| lhr-d2 | 875 / 444 / 25 | 875 / 444 / 25 | 6 / 0 / 0 | 6 / 0 / 0 | 0 / 0 / 0 | Identical |
| lhr-d3 | 861 / 435 / 23 | 861 / 435 / 23 | 6 / 0 / 0 | 6 / 0 / 0 | 0 / 0 / 0 | Identical |
| lcy-d1 | 150 / 75 / 0 | 150 / 75 / 0 | — | — | 0 / 0 / 0 | Identical |
| bos-d1 | 992 / 497 / 17 | 992 / 497 / 17 | — | — | 0 / 0 / 0 | Identical |

Every normalized report was identical, including movement timings, helicopter waits,
queue/stall counters and gridlock. All eleven runs had zero body overlaps, helicopter-pair
overlaps and real runway conflicts.

**City identity.** All 12 tracked project archives are byte-identical to the TASK-399 final
tree at `787966e1`. The eight non-airport archives, compiled graphs and diagnostics also
match the TASK-399 identity logs. The Freiburg and Munich morning state hashes match
(`984432786` and `942848764`), with 1,528 and 2,574 completed trips.

**Gate commands and final lines.** Logs and raw benchmark JSON are in
`D:/cityflows-wt/330-pilot/R/t405/`. Light tiers used one worker and
`CITYFLOWS_TEST_TIMEOUT_MS=240000`. TASK-399's timed crossing gap was on by default.

```text
node --experimental-strip-types --import ./bench/register.ts bench/airside-delay.ts fixtures/projects/<id>.cityflows.json SEED OUT.json --checks
```

Use `zurich-airport` seeds 1–3 with `--daily 730`; `heathrow` seeds 1–3 with
`--from 6 --to 8` for peaks and no added flags for full days; `london-city-airport` and
`boston-logan` seed 1 with no added flags. The replay uses `heathrow` seed 3 in
`405r`, `--to 14 --drain 0`, and the additional Node flag
`--import file:///D:/cityflows-wt/330-pilot/R/t405/replay-probe.mjs` before the benchmark
script. Final bench lines follow (times UTC).

```text
zrh-d1 exit 0 UTC 2026-11-30T16:27:40.6073397Z
zrh-d2 exit 0 UTC 2026-11-30T16:27:53.3302991Z
zrh-d3 exit 0 UTC 2026-11-30T16:27:26.8205003Z
lhr-p1 exit 0 UTC 2026-11-30T16:34:12.4047469Z
lhr-p2 exit 0 UTC 2026-11-30T16:33:11.9798583Z
lhr-p3 exit 0 UTC 2026-11-30T16:33:02.1020497Z
lhr-d1 exit 0 UTC 2026-11-30T17:59:08.3815795Z
lhr-d2 exit 0 UTC 2026-11-30T17:52:21.8542101Z
lhr-d3 exit 0 UTC 2026-11-30T18:04:13.7118489Z
lcy-d1 exit 0 UTC 2026-11-30T18:04:26.1795641Z
bos-d1 exit 0 UTC 2026-11-30T18:07:45.0376677Z
replay-lhr-d3-14 exit 0 UTC 2026-11-30T17:12:05.8668956Z
```

| Command | Final output |
| --- | --- |
| `npm run check` | `Test Files 328 passed \| 1 skipped (329)`; `Tests 2390 passed \| 2 skipped (2392)`; `✓ built in 2.46s`; exit 0. Existing build size and dynamic-import warnings. |
| `npm run test:city` | `Test Files 77 passed (77)`; `Tests 300 passed \| 1 skipped (301)`; exit 0. |
| `npm run test:traffic:light` | `Test Files 2 passed (2)`; `Tests 5 passed \| 1 expected fail (6)` (existing Munich T29); exit 0. |
| `CITYFLOWS_TEST_PORT=5394 npm run test:e2e:light -- --output D:/cityflows-wt/330-pilot/R/t405/e2e-output --workers 1` | `66 passed (4.3m)`; exit 0. |
| `./node_modules/.bin/vitest.cmd run --project traffic tests/traffic/bundled-airport-load.test.ts` | `Test Files 1 passed (1)`; `Tests 4 passed (4)`; exit 0. |
| `./node_modules/.bin/vitest.cmd run --project unit tests/sim/aircraft-helipads.test.ts tests/sim/aircraft-helicopter-crossings.test.ts tests/sim/flight-operations.test.ts` | `Test Files 3 passed (3)`; `Tests 31 passed (31)`; exit 0. |
| `node --experimental-strip-types --import ./bench/register.ts D:/cityflows-wt/330-pilot/R/t405/city-identity.mjs` and `python compare-cities.py` | `munich state 942848764 completed 2574`; exit 0. `City identity PASS`. |
| `python archive-identity.py` | `12 project archives byte-identical to TASK-399 final (787966e1)`; exit 0. |
| `python compare-ladder.py` and `python verify-replay.py` | `Failed: none`; `Pending: none`; `Replay PASS: active widebody-to-helicopter wait observed, then vertical clearance before forward flight`; exit 0. |

No unexpected failure on final source. The full traffic and Playwright suites,
checkpoint performance suite and advisory traffic quick run were not run. No push, merge
to main, dependency install, download, or fixture data change.
