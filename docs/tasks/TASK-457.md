# TASK-457 — Rail branching, splitting and joining (S3-7)

Status: phase 1 counted; phase 2 (branching derived from the served tracks, Freiburg trams qualify
in the bundled cities) and phase 5 (platform-length warning only) implemented. Phases 3–4 and
branch/coupling UI are not built. See
[branching gates and platform counts](../findings/2026-12-05-rail-branching/README.md).

## Finding (TASK-423, `docs/findings/2026-11-30-trains/README.md`, `src/sim/trains/`)

- A route is a fixed path between map edges or to a terminal and back (`network/trains.ts`, `routesFor`): Munich 24
  routes, Freiburg 13, Philadelphia 8, Zurich 7, London City 6, York 4, Lübeck 3, Boston and Sindelfingen 2, Heathrow
  1. Routes share track; no run is planned together with another, none couples.
- A conflict zone is where two used tracks meet, guessed from centre lines (3.2 m, trams 2.7 m). No fouling point,
  slip or diamond type and no speed over a diverging switch is in the data.
- **No platform length and no choice of platform:** a terminal train cannot take the free track, and nothing says two
  units fit. Two records of one station make two calls 0 to 72 m apart (9 pairs in Freiburg, 3 London City, 3
  Philadelphia, 1 Boston).
- Train length is one number a kind (`trainDefaults`); `Body`, claims and `standsM` assume it for the whole run.
- The deadlock check (`stuck` in `engine.ts`) assumes fixed routes and lengths. It covers a branching terminal and a
  passing loop in T423's tests.
- Capacity is the limit, not logic: Freiburg at three times the service waits 9,353 s outside but empties.
- **Unknown:** in which cities a branch, or a place to couple, is in service at all. Phase 1 counts it.

## Goal

A line may branch, its runs alternating at a planned headway on the trunk; a terminal train takes a free platform
track; a run may split or two may join at a platform, under the same block rules, without deadlock. Cargo is a later
contract.

## Scope

In: `src/sim/trains/`, `src/transit/blocks.ts`, `rail-operations.ts`, the fields named in phase 2 and 4 in
`src/schema/transit.ts`, `network/trains.ts` (branches of a line), `routing/transit.ts` and `sim/transit.ts` (a
rider's through ride, phase 4), `ui/inspector/rail.tsx`, 2D and 3D train poses for a coupled body, `bench/train-*`,
`docs/architecture.md`, tests. Out: `importers/osm/rail.ts`, `schema/rail.ts`, roads, `sim/bus.ts`, the airside lead's
files, cargo, overtaking.

## Phases

1. **Count.** Per city: switches with more than one branch in service; stations with two platform tracks of one
   direction; drawn platform length against two units; terminals with a free second track. *Deliverable:* a table.
   *Gate:* the owner picks the phases that follow.
2. **Branching.** One line, several branches with shares; the branch is a function of the run; departures interleave
   on the trunk. *Gate:* no overlap in two hours on every city with a branch; TASK-423's incident table again.
3. **Platform choice.** A terminal or branch train takes a free platform track where the data has more than one.
   *Gate:* one-track stations as before; Freiburg Hauptbahnhof's recovery before and after.
4. **Split and join** (only with a city that can show it): the front waits for the rear up to a limit, then one body
   and one set of claims; a split gives two bodies. *Gate:* 100 seeded cases (loop, terminal, branch), no overlap, no
   deadlock.
5. **Shown.** Branches and couplings in the inspector and line list; compile warnings where a station cannot hold the
   train.

## Tests that fail without it

- `tests/sim/T457-branch.test.ts`: "two branches alternate on the trunk"; "a late branch train keeps its order at the
  switch".
- `tests/sim/T457-platform.test.ts`: "a terminal train takes the free track"; "one track: as before".
- `tests/sim/T457-split-join.test.ts`: "two units run on as one body"; "a split leaves two trains with their own
  claims"; "a join gives up after its wait and runs alone"; "100 seeds: no deadlock, no overlap".
- `tests/sim/T457-crossing.test.ts`: "a coupled train holds a crossing for its whole length".
- `tests/routing/T457-riders.test.ts`: "a rider stays on through a join and sits in the right half at a split".
- `tests/city/T457-cities.city.test.ts`: "cities without a branch or coupling keep their hash".

## Identical

No branching line and no coupling: T423, T454 and every state hash. Trains by timetable: everything.

## Risks

- **Trains waiting for ever:** a join whose partner never comes (the limit), and a claim check that grows stricter
  with longer bodies. Over 1,800 s standing is reported by name and cause.
- **Respawn:** trains never respawn; a second unit too long for its platform is a compile warning, not a run-time
  repair.
- **Crossings:** longer bodies hold crossings longer; 454 P3's block must read the current length.
- **Live edits:** a coupled pair carries over by both run ids.
- **Left-hand traffic:** platform and track direction are guessed in York and Heathrow.
- **Junction groups:** tram branches inside grouped road junctions use the crossing controller's bands; the set of
  served tracks must not change unnoticed.
- Branch speeds are assumed, as no data has them; the interface says so.

## Owner decisions

| Question | Recommended |
|---|---|
| Place in the order (stage plan: last) | Last, after 458 |
| Which phases | Decided on phase 1's table; branching and platform choice likely, splitting only where shown |
| Wait for a partner | 120 s, then alone, counted; an assumption without a source |
| Platform length from the drawn shape | Yes, as a guess, with a warning |
| Cargo | Its own contract |

Parallel with: nothing in rail; anything outside it. After 454, 455 and, by plan, 458.
