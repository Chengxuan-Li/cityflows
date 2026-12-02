# TASK-465 — Gates of generated cities (GC-5)

Status: approved by the owner 2026-12-01 (second version, after an independent review), recommended values as written. Size M. Phase 1 needs
nothing; phases 2 and 3 need 461 (all three patterns) and 462 phase 2; phase 4 also 463.

## Finding (read at `f3f65573`, cited lines checked at `6bc7c51e`)

- **Nothing tests a generated city.** Generated cities have no archive: they come from a seed.
- **The parts exist.** `probeMorning` (`bench/import-probe.ts:353`) takes any `City` and gives completed, failed by reason,
  respawns, stalled heads, local arrivals and the state hash. The worst visit over every road is measured in
  `tests/city/bundled-cities.city.test.ts:119-157` (TASK-154's rule, generalised). `auditGeometry(city, net)` already takes a
  `City` (`bench/geometry-audit.ts:1939`). `bench/fork-lanes.ts` measures lanes outside their road's block.
- **The audit's totals are raw** (`totals()`, `geometry-audit.ts:1979`): counts and sums over the whole city, so a small city
  cannot fail a bar set by a large one. Counts must be read per road or per junction; maxima stay maxima.
- **No bundled city has zero fork-class roads.** `bench/fork-lanes.ts` "outside" (a lane centre over 2 m outside its road's
  block) after TASK-431 (PR 38): Freiburg 10 of 1,017 roads, Munich 8 of 886, Sindelfingen 4 of 926, Lübeck 3 of 1,513.
- **Two readings disagree.** 461 gates on no `road_too_short`; the first draft of this file allowed 2 per 1,000 roads.
- **Tiers.** `vite.config.ts` puts every `tests/**/*.test.ts` outside `tests/traffic` and not `*.city.test.ts` in the unit tier
  (`npm test`, about 20 s). CI runs `test:city` and `test:traffic:light` on every push and the whole traffic tier nightly
  (`.github/workflows`). The owner (2026-11-30): no heavy runs in CI; a gate run needs a claim about efficiency.
- **Time.** Owner's probe: 240 roads import in 1.4 s, 992 roads in 6.2 to 6.5 s. A morning at 992 roads was run once (2,815
  trips, none failed, 45 s mean delay); its wall time was not recorded.
- **Bundled bars.** The city tests allow a worst visit of 1,800 s and 3 gridlocked trips a run (owner, 2026-11-30). TASK-425
  asks a generated city for 900 s and none.

## Goal

One command checks that generated cities import cleanly, look right, repeat, drain a morning and stay within time, for a list
of seeds and sizes; a broken generator or importer change fails it.

## Scope

In: `bench/gc-gates.ts` (new; makes cities through 461's `importGenerated` and 463's `generate`, runs `probeMorning`, the
visit measure, `auditGeometry`, `fork-lanes`), `package.json` script `gc-gates`, `tests/city/T465-*.city.test.ts`,
`docs/findings/<date>-generated-cities/`, `docs/architecture.md` 14. Out: `src/` (a defect goes to its package), the ten cities'
gates, `traffic:quick`, `tests/traffic/` (no new file in the nightly tier).

## Rules (R: the owner sets the number after phase 2)

1. **Import:** no error, no `road_too_short`, no disconnected road, one component, no unsupported-tag warning.
2. **Repeat:** same XML hash and same `City` hash in two Node processes; one pinned hash per pattern, at the smallest size,
   moved only on purpose.
3. **Geometry, per road or junction:** each audit count over the city's roads (or junctions, for junction measures) at or
   below the worst of Freiburg, Munich, Sindelfingen and Lübeck on the same measure; maxima at or below their maxima. Forks:
   `fork-lanes` "outside" 0 roads (recommended), else at or below Freiburg's 9.8 per 1,000 roads (R).
4. **Morning at 0.15:** 07:00 to 10:00; gridlocked 0, no-route 0, worst visit under 900 s on each run; failed under 2% of local
   arrivals on the mean of the runs. Five city seeds (1 to 5), each with demand seed equal to the city seed. At two sizes: the
   default (about 1,000 roads) and the largest offered (464).
5. **Reach:** every place reachable by car; on foot where the walk graph reaches it; every stop on a routable lane.
6. **Time:** the 1,000-road city's cold import at most Freiburg's cold import (1,017 roads) on the same run and machine (R:
   the ratio); generate under 2 s. Larger sizes reported.

## Phases

1. **Design and harness** (parallel with 461). Columns, rules, seed list, the visit measure taken from the bundled test, a
   hook that makes a city from options; on town and grid5x5 it gives their known numbers. Run time per row stated. *Gate:* the
   rule table read by the owner.
2. **Import gates.** Seeds 1 to 20, three patterns, about 240 roads; seeds 1 to 3 at 1,000. *Gate:* rules 1 to 3, 5.
3. **Traffic.** Rule 4: five seeds, three patterns, at the default size; five seeds, one pattern, at the largest; with and
   without the bus plan. Left-hand: one pattern. Full demand reported, no bar.
4. **Ladder.** About 240, 1,000, 1,500, 2,600 roads: text size, generate, import, compile, population, step time, peak RSS.
   *Deliverable:* the largest size, for the owner. *Gate:* rule 6.
5. **Wired.** The city tier gets one city of about 240 roads a pattern: import, rules 1 and 2 (about 5 s in all). The rest is
   `npm run gc-gates`, run by the lead on a change to `src/citygen`, `importers` or `network`; not in CI.

## Tests that fail without it

- `tests/city/T465-import.city.test.ts`: "one city a pattern imports without errors"; "the plan's counts come back".
- `tests/city/T465-same.city.test.ts`: "the pinned hashes"; "one changed option changes the hash".
- `tests/city/T465-gates.city.test.ts`: "the table adds up and repeats"; "a plan in two pieces on purpose fails rule 1"; "a
  bundled city's audit read per road equals its totals divided".

## Identical

Every existing gate and pin.

## Risks

- **Pinned hashes** move with every importer change; one small city a pattern.
- **Run time.** Phase 3 is 35 mornings or more; it runs locally, never in CI, and its time is part of phase 1's table.
- **Seeds are noisy** (2026-11-30): bars of correctness on each run, rates on the mean.
- Rule 4 counts car trips as `probeMorning` does; walking and buses change modes.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Where it runs | Three small cities in the city tier; the rest a local command, not in CI | No heavy runs in CI (owner, 2026-11-30) |
| Seeds | City seeds 1 to 5, demand seed equal | A generator change shows in the city, not only in the trips |
| Each run or mean | Gridlock, no-route and worst visit on each; failed share on the mean | Correctness on each run, rates are noisy |
| Morning bars | TASK-425's: worst visit 900 s, no gridlock | A generated city has no mapping fault; the bundled 1,800 s and 3 are for real maps |
| Worst of | The four German cities, per road or junction | Totals cannot fail a small city |
| Fork class | Zero by `fork-lanes` "outside" | Generated arms are at least 60 degrees and no ramp is made |
| `road_too_short` | Zero, as in 461 | The generator controls edge length |
| Sizes gated | Default and largest offered | A gate at one size says nothing about the one offered beside it |
| Time bar | A ratio to Freiburg's import on the same run | Machines and load differ; a fixed 15 s does not travel |
| Engines | Node in the gates; Chromium in 461's e2e | Chromium-family only (owner, 2026-12-01) |

Not known: the German values per road (the audit has not been run that way); a morning's wall time at 1,000 and at the
largest size; the worst visit in any generated city.

Critical path: 461, 462 phases 1 and 2, this package, then 466. 464's largest size waits for phase 4.

## Changes from the first draft

- Rule 3 normalised per road or junction; the fork measure named (`fork-lanes` "outside") with a bar; TASK-431 is merged and no
  bundled city is at zero.
- Seeds chosen (city seed, demand seed equal), each run against mean stated.
- `road_too_short` zero, as in 461.
- Traffic gated at two sizes.
- Rule 6 a ratio to Freiburg's import on the same run.
- No heavy run in CI: traffic out of `tests/traffic`, into a local command; city-tier cost stated; the unit-tier test renamed
  `*.city.test.ts`.
- The worst visit over every road and `auditGeometry(city, net)` already exist; the hook only feeds them.
