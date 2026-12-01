# TASK-465 — Gates of generated cities (GC-5)

Status: draft contract 2026-12-01, waits for the owner. Size M. Phase 1 needs nothing but its own design; phases 2 to
4 need 461 and 462, phase 4 also 463.

## Finding (read from code at `f3f65573`)

- **Nothing tests a generated city.** `tests/importers` has extracts; `bench/bundled-cities.ts` builds ten fixed
  places and `tests/city/bundled-cities.city.test.ts` fails if an archive is not a fresh build. Generated cities have
  no archive: they come from a seed.
- **A runner exists.** `bench/day-run.ts` runs bundled ids only, through `openBundled`; `probeMorning`
  (`bench/import-probe.ts:353`) takes any `City`, gives completed, failed by reason, respawns, stalled heads, local
  arrivals and the state hash. "Failed under 2% of local arrivals" is `tests/traffic/munich-morning.test.ts:108`
  (parking failures; trips without a route are none there). "Worst visit under 900 s" is rule (b) of TASK-154: the
  longest wait in one visit to a road. Only `bench/seed-report.ts:280` measures it, and only for Munich's six loop
  roads; a generated city needs it for every road.
- **Audit.** `bench/geometry-audit.ts` has eleven measures, five cities or bundled ids; it takes a `City` by
  `loadAuditCity` ids, so it needs a way in. The fork class of TASK-431: PR 22 not merged, "zero" is not true of four of the
  ten cities and may not be of a generated one.
- **Cache and speed.** `bench/city-cache.ts` keys an import by extract, options and the importer's whole import graph.
  A generated city at 992 roads costs 10 s cold (461, P) and must not run in `npm test` (20 s budget). The city tier
  and the full tier are the places.
- **Determinism tests exist** for fixtures: `expect(city).toEqual(generate(seed))`
  (`tests/fixtures/synthetic-airport.test.ts:21`) and archive hashes. There is no test of the importer on two engines;
  "cross-browser hash test before the arena" is the direction document's plan.
- **A morning of the probe:** 992 roads, 0.15, seed 1, mode choice on: 2,815 completed, 0 failed, 0 respawns, mean
  delay 45 s, 1,995 local arrivals. One seed, one jitter, one grid, no water, no transit: a first point, not a gate.
  The full day was not run.
- **Base is not all green.** With 0.15, 17 h runs, Boston and Munich respawn 44 to 365 times a day (TASK-441). A
  generated city should do better than a real one; the bar is stricter than theirs (requirement 4: no gridlock).

## Goal

One command checks that generated cities import cleanly, look right, repeat, drain a morning and stay within time, for
a list of seeds and sizes; a broken generator or importer change fails it.

## Scope

In: `bench/gc-gates.ts` and `bench/gc-table.ts` (new), `tests/city/T465-*.city.test.ts`,
`tests/traffic/T465-*.test.ts` (full tier), `bench/geometry-audit.ts` (one entry for a given `City`), `package.json`
script `gc-gates`, `docs/findings/<date>-generated-cities/`, `docs/architecture.md` 14. Out: `src/`, a defect goes to
its package; the ten cities' gates; `traffic:quick`.

## Phases

1. **Test design and the empty harness** (parallel with 461). The table's columns, the visit measure for all roads,
   the seed list, the rules below, a hook that makes a city from options. On town and grid5x5 it must give their known
   numbers. *Gate:* rule table read by the owner.
2. **Import gates.** Seeds 1 to 20, three patterns, 200 roads; seeds 1 to 3 at 1,000. *Gate:* rules 1 to 3.
3. **Traffic.** Morning 07:00 to 10:00 at 0.15, seeds 1 to 5, three patterns, about 1,000 roads, with and without
   buses. *Gate:* rules 4 and 5. Left-hand: one pattern. Full demand reported, no bar.
4. **Ladder.** 200, 1,000, 2,000, 4,000 roads: text size, generate, import, compile, population, step time, peak
   memory. *Deliverable:* the size limit the owner sets. *Gate:* rule 6.
5. **Wired.** Phase 2's small set in the city tier; the rest in the nightly report, not in the merge gate.

## Rules (numbers from TASK-425; those marked R the owner sets after phase 2)

1. Import: no error, at most 2 `road_too_short` (R) per 1,000 roads, one connected component, no unsupported-tag
   warning.
2. Same options and seed: same XML hash and same `City` hash in two processes; one pinned hash per pattern,
   moved only on purpose (an importer change moves it, as it moves the archives).
3. Geometry: every audit measure at or below the worst German city (Freiburg, Munich, Sindelfingen, Lübeck); fork
   class count as TASK-431 gives it on the merged code (R; zero if the fix lands).
4. A morning at 0.15: gridlocked 0, no-route 0, failed under 2% of local arrivals, worst visit under 900 s, for five
   seeds.
5. Every place reachable by car; on foot where the walk graph reaches it; every stop on a routable lane.
6. Time: generate under 2 s and import under 15 s at 1,000 roads on the test machine, idle; larger sizes reported.

## Tests that fail without it

- `tests/city/T465-import.city.test.ts`: "20 seeds import without errors"; "the plan's counts (arterials, signals,
  bridges, places) come back".
- `tests/city/T465-same.city.test.ts`: "the pinned hashes"; "one changed option changes the hash".
- `tests/city/T465-audit.city.test.ts`: "no measure is worse than the worst German city".
- `tests/traffic/T465-morning.test.ts`: "five seeds drain, the same with mode choice off".
- `tests/bench/T465-gates.test.ts`: "the table adds up and repeats"; "a plan in two pieces on purpose fails rule 1"
  (the test that proves the gate can fail).

## Identical

Every existing gate and pin.

## Risks

- **Pinned hashes** move with every importer change (462 and 461 too): one line to update, but every importer task
  feels it. Only one small city per pattern is pinned.
- **A 2,000-road run takes long:** 4,000 roads were 90 s before the first step. The full tier grows by at least 20
  min.
- **Seeds are noisy** (14 h run lesson, 2026-11-30): single seeds are not gates; means of five are.
- Walking and buses change modes: rule 4 counts car trips as `probeMorning` does.

## Owner decisions

| Question | Recommended | Why |
|---|---|---|
| Where it runs | Small set in the city tier, the rest nightly | 10 s a city breaks the 20 s unit tier |
| Worst of | The four German cities, per measure | TASK-425 says worst bundled German city |
| Fork class zero | Required only if TASK-431 lands | Not true of Boston, Zurich, Philadelphia and Lübeck today |
| Engines | Node and Chromium only | A Firefox or Safari run is the arena stage's |
| Seeds | 1 to 5 for traffic, 1 to 20 for import | TASK-425, five seeds |
| Pinned hashes | One city per pattern | Otherwise every importer task updates many |

Not known: the worst German values (the audit has not been run for this list); the full tier's time; the worst visit
in any generated city (the probe did not measure it); the morning on the 63 s city (not run).

Critical path: 461, 462, this package, then 466.
