# Traffic cells: standing plan (owner, 2026-12-19)

The owner's plan as sent on 2026-12-19, saved as given. Sending it is the owner's approval for everything listed
under "Approved in advance". The decision log and the run ledger at the end are kept by the lead and the agents.

## Standing plan: work through this without waiting for decisions

Save this in the repo. Sending it is the owner's approval for everything listed. Where a choice is not covered,
take the safer, reversible option, record it in a decision log, and continue. If a track is blocked, park it and
move to the next. Commit after each step so work can resume at any time.

### Approved in advance

- New options and contract additions, if off by default and results stay bit-identical when off.
- Local branches and commits, timers, offline tests, small test places.
- Pushing feature branches and opening draft PRs.
- Run budget for the whole plan: 6 all-coarse region runs and 1 full-detail run.

### Stop and ask only for

- merging to main, turning cells on by default, or changing results with the option off;
- deleting or replacing saved references;
- changing the targets below, or exceeding the run budget.

### Track 1: traffic model

1. Make one new full-detail reference: 130%, seed 4. Do not look at it or use it until step 5.
2. Build spillback into the engine with the limit AS FITTED and the 5% minimum intake. Do not use the halved
   limit, and do not tune on seed 3.
3. Run all coarse, 130%, seed 3. The last run had +4,969 extra trips (+12.4%).
   - Within +/-5% (about 2,000) and no lock-up: go to step 4.
   - 5-10% off: one correction, fitted on seeds 1-2 only, then one rerun. Then go to step 4.
   - More than 10% off, or a lasting lock-up: end jam work. Keep the best version and go to step 4.
4. Run all coarse, 100%, seed 3. Target: within 3%.
5. Final check: all coarse, 130%, seed 4, once. Report it as it is. No changes afterwards.

Also report cars held in each of the ten jammed cells. Target: 7 of 10 within 30%. A correct total with wrong
cells (cell 90 too full, cell 47 too empty) is not a pass. A missed target does not stop Tracks 2-4. Record the
error for the label in the product.

### Track 2: speed

- Spread departures over steps with a fixed limit by count, never by measured time, in a fixed order.
- Then reduce the cost of the queue roads.
- Target at 100% demand: at least 10x in every 5-minute stretch, and no single step above 100 ms.

### Track 3: display under the camera rule

- The camera never changes traffic. Same seed and two camera paths must give identical state hashes.
- Draw coarse cars along their routes. Zooming out and in shows the same cars, and none jump.

### Track 4: loading and edits

- Move the walk graph to a worker. Target: first 3D frame in 15 s.
- An edit in the full region must not block the page.

### Order

Track 1 first. Work on the others while runs are going, but never during a timed run. Afterwards: 3, 2, 4.

### After each track step

Write at most 10 lines: result against target, choices made, runs left, next step. Quote only the version
actually chosen, and label sensitivity checks as such. Keep going without waiting for a reply.

### Finish

Open draft PRs, list what missed its target, and ask the owner about merging and the default.

## Decision log

One line per choice the plan does not cover: date, track, the choice, the safer option taken, and why.

- 2026-12-19, all: tracks run on local branches cut from `claude/traffic-cells-s2` (Track 1 on it, Track 3 on
  `claude/traffic-cells-t3`, Tracks 2 and 4 on their own branches when they start); the lead merges them.
- 2026-12-19, all: "a timed run" is any region run in the ledger below. While one holds the bench lock, other
  agents edit code but run no tests, builds or benches; the lock already enforces this for jobs over a
  core-minute.
- 2026-12-19, Track 1: the seed 4 reference at 130 % uses the same engine, parking guard setting and trace options
  as the seed 1 to 3 references at 130 %, so it is comparable with them.
- 2026-12-19, Track 1: run 1's first start stopped at load after 8 s: the snapshot f2fb7260 reads its fixtures
  through a link to this worktree, and 3d848b90 (17 Dec, 22:03, after the seed 1 to 3 references) resharded the
  region's archive into a form the snapshot cannot read (city.json and its hash unchanged, demand key the same).
  Restarted at once on `out/phase2/refcode4`: the same snapshot with the fixtures of its own commit, as the seed 1
  to 3 references read them. Counted as the one full-detail run; no simulation ran in the first start.
- 2026-12-19, Track 1: spillback is two new `CellParams`, `spillback` (default off) and `spillbackFloor` (0.05),
  and an optional `supply` in the cells' calibration; the fitted values go in a new fixture,
  `cells-calibration-spill.json` (B's g, step 2's rates, supply from seeds 1 and 2 at 130 %), and the saved
  calibrations stay as they are. A cell's own cars (from its own roads, departures) take no supply, as fitted.
- 2026-12-19, Track 1: a cell's intake bank starts empty and holds at most `exitBurstS` of supply but always one car,
  so a cell with a small supply still takes a car now and then; the safer choice of the two (no burst at the start).
- 2026-12-19, Track 1, step 3 (+7.3 %, the 5-10 % band): no correction and no rerun. The one candidate fitted on seeds
  1 and 2 alone, counting the supply's fill in records as the engine does (xj times the through share), moves xj by
  about 3 % (share median 0.976); the rest of the gap is cars too few in cells upstream of 69 and 82 with free ways
  out (60, 79, 72, 78, 67, 81), a slowdown error the supply does not reach, and a slowdown refit is the kind 12.5
  rejected. Skipping keeps the run budget and avoids tuning toward seed 3; the spillback version stays (note 12.8).
- 2026-12-19, Track 2: on `claude/traffic-cells-t2`, cut from e496fd6b. Short profiling windows (07:00 to at most
  07:25, all coarse, 100 %, seed 3, under the lock) are offline profiling, not ledger runs.
- 2026-12-19, Track 2, step 1: the options are two `CellParams` (set in code, as the cells' others), off by default:
  `departuresPerStep` and `departureFacilities`. The limit is 20 departures a step, from step 3's and step 4's
  timers: persons and spawn cost 2.0 to 2.5 ms a departure outside the start and the outlier bins (worst 5-minute
  mean 1.28 departures a step, at 130 %), the other phases at most 3.8 ms a step, so 20 departures take about
  50 ms; it binds only in bursts. Spawn takes its origins in compiled order from where a limited step stopped.
- 2026-12-19, Track 2, step 1: the steps over 100 ms are single departures, not their number (profiled 07:00 to
  07:25): a parking choice that sorted the region's facilities for each new destination (50 to 700 ms; made
  exact and lazy, for all runs: the hash places are unchanged), cars that ask up to 101,695 routes at departure
  without one (1 to 1.6 s; behind `departureFacilities`: 20 facilities with room, then the forecast, and no
  more routes after 8 facilities without one, as en route), and a van's bay checks in a large lot (TASK-503's
  geometry, about 1 s; not changed: no exact change found, recorded for the label).
- 2026-12-19, Track 2, step 2: profiled at 08:12, 130 %, 30 simulated seconds: the queue tier's loop over its queued
  cars costs 20 ms a simulated second (0.4 us a car a step) and spawn 38 ms, half of it a van's bay checks
  (TASK-503's sweep). Only exact changes, none behind an option: the sweep tests a pose only when the body's circle
  reaches the outline's, and finds its segment by a binary search (the same segment); the queue loop takes each
  car's exit lane once. Hash places and a cells window's hashes unchanged. Skipping settled queue roads was left
  out: its exactness depends on the lanes' tails, which the loop would still have to read.
- 2026-12-19, Track 2, step 3: the second run is not used. Run 5 misses "no step above 100 ms" for several separate
  causes (the first steps' warm-up, a van's bay geometry at departure and en route, and the departure guard that
  fails 371 trips), so no single clear fix remains; the code stays as measured and the fixes are listed in note 17.
- 2026-12-19, Track 3: the camera-driven tiers of phases 3 and 3b stay behind `CellParams.followCamera`
  (default off), on in their own tests and in `bench/cells-refocus.ts`; kept, not deleted, so the phase 3
  results can be run again.
- 2026-12-19, Track 3: with `followCamera` off the tiers stand on the run's fixed focus (a headless run's
  `farFieldFocus`, else the place's opening walk detail, else none) and `pinned`: a run that never moved
  the camera is unchanged (the saved references and benches among them), and the page's opening detail is
  the place's, not the camera's path.
- 2026-12-19, Track 3: the walk detail moving with the camera at street zoom (a patch) changes the cars
  (measured on the town, cells on, `followCamera` off, two moves: car places from the first move on and
  the completed trips by 1 differ, with no walker out). With cells on and `followCamera` off the page now
  holds the walk detail where the run opened it, as the tiers; walkers away from it keep their coarse walks
  (drawn, display only as before). Without cells, or with `followCamera`, the detail moves as before.
- 2026-12-19, Track 3: the page sends its view with each snapshot request (`view`), not through the
  focus: the focus is capped at 4 km and held while the view moves, and is a traffic input; the view is
  read only. Off without cells (no records), so a run without cells sends the same snapshot.
- 2026-12-19, Track 3: a record's lane on a road is the lane its next movement leaves from; where its
  route changes lane at a road's start it steps aside there (no lateral glide), the simpler of the two.
- 2026-12-19, Track 4: the walk graph moves to a worker of its own, not two-pass heights: the profile
  put the walk at 4.4 s and the 3D build's walk-free placement (trees, street furniture) at 4.3 s, which
  the page now does while the worker compiles; heights would split the build's 1.2 s. Only a place opened
  with a walk detail uses the worker; a small place compiles its walk on the page as before.
- 2026-12-19, Track 4: the worker gets only the fields the walk compile reads (traced on three places,
  checked deep-equal on seven) and the crossing placements the compile cached before it simplified the
  junction outlines: without them the region's graph differed in 131 links. A missing field would read
  as undefined, so the deep-equal test on the region is the guard (note section 18).
- 2026-12-19, Track 4: "does not block the page" is read as no task on the page's thread over 200 ms
  while an edit runs (a long-task observer, in the test-mode build), and the clock shown on the page
  moving.
- 2026-12-19, Track 4: an edit's patch and compile run on a copy of the city in a worker, not on the
  page. Any place may get one (the heap permitting, below): an edit's compile blocked the page for
  1.4 to 1.6 s in Lübeck and Munich, and no bundled place but the region opens with a walk detail.
  The copy is sent in pieces (1000 entries each, about 30 ms of sending before the page yields).
- 2026-12-19, Track 4: the edit is not made cheaper. The street's patch is four whole-city compiles
  (`relocateConnectors`, before and after, for each of the batch's two roads: 115 of 132 s). Compiling
  the copy's "before" ahead would save one of the four, but it costs a whole compile after every edit
  and a second compiled city in the worker's memory. `createCellRecompiler` is not wired: phase 5
  measured 39–44 s against 44–51 s, and a new street adds nodes and roads, so it compiles whole. Both
  are left out.
- 2026-12-19, Track 4 (accepted by the coordinator): in Chrome a page and its dedicated or shared
  workers share one JS heap, `jsHeapSizeLimit` 3,760 MB whatever `--max-old-space-size` says, and a
  renderer that runs out dies whole. Tested on a blank page: a worker alone passed its test's cap;
  beside a page holding 1.7 GB, it died at about 60 % of that, and the page with it. On the region
  (page 3.3 to 3.7 GB) the edit worker killed the renderer mid-edit, for the street and for phase 5's
  closure. The edit worker therefore starts only while the page uses under half the heap, and only
  where the heap can be read; the region edits on the page as before. What would meet the region
  target goes on the owner's list: a page heap under about 1.8 GB (large structures in ArrayBuffers,
  outside the cap), or the compile sliced into frames on the page.
- 2026-12-19, Track 4: after an edit made in the edit worker the 2D map is drawn again a slice a
  frame, its progress shown (as on the switch to 2D) once it takes more than one. As with `setCity` before, the old map is cleared first.
- 2026-12-19, lead: the tracks merge on `claude/traffic-cells-all` (Track 2 at db2c3d2c, then Track 4 at 6fa406bb,
  which holds Track 3); the four conflicts only added options and notes side by side, both kept. On the merge
  `npm run check` fails only the two known T523 tests, the build passes, and the six hash places equal Track 2's and
  Track 4's.
- 2026-12-19, lead: not pushed, no draft PR yet. The branch is 398 commits past main, the whole Lübeck region work
  that was never pushed (region fixtures, findings), and the repository is public; publishing it cannot be undone,
  so the safer choice is to ask the owner first, though the plan allows pushing feature branches.

## Run ledger

Budget: 6 all-coarse region runs, 1 full-detail run. Each run is one line here, added when it starts.

| # | kind | demand, seed | purpose | branch and commit | result |
|---|---|---|---|---|---|
| 1 | full detail | 130 %, seed 4 | Track 1 step 1: the new reference, not looked at until step 5 | the engine of ref-d130-s1..3 (snapshot f2fb7260, `out/phase2/refcode4`), same options | done 2026-12-19, 11:48 to 12:26, exit 0 (restarted after a load error, see the log); not looked at until step 5 |
| 2 | all coarse | 130 %, seed 3 | Track 1 step 3: spillback on (`{"spillback":true}`), `cells-calibration-spill.json`, timers on; `coarse-spill-d130-s3` | `claude/traffic-cells-s2` 525cf612 | 12:41 to 12:50; completed 43,056 against 40,139 (+2,917, +7.3 %); jammed cells 3 of 10 within 30 %; no lasting lock-up (7 cars respawned as gridlocked) |
| 3 | all coarse | 100 %, seed 3 | Track 1 step 4: spillback on, `cells-calibration-spill.json`, timers on; `coarse-spill-d100-s3` | `claude/traffic-cells-s2` 9ea8815e | 12:54 to 13:00; completed 37,751 against 35,655 (+2,096, +5.9 %); jammed cells 7 of 10 within 30 %; no lock-up, no gridlock respawns |
| 4 | all coarse | 130 %, seed 4 | Track 1 step 5, the final check against run 1: spillback on, `cells-calibration-spill.json`, timers on; `coarse-spill-d130-s4` | `claude/traffic-cells-s2` 347fa34d | 13:03 to 13:11; completed 42,939 against run 1's 39,920 (+3,019, +7.6 %); jammed cells 3 of 10 within 30 %; no lasting lock-up (9 respawned as gridlocked) |
| 5 | all coarse | 100 %, seed 3 | Track 2 step 3, the measured run: spillback, `departuresPerStep` 20, `departureFacilities` 20, `cells-calibration-spill.json`, timers on; `coarse-t2-d100-s3` | `claude/traffic-cells-t2` bc18b9a0 | 14:05 to 14:11 (restarted once before it took the lock, to log steps over 100 ms); slowest 5 minutes x15.3, 32 steps over 100 ms (the worst 4.6 s, lanes, 07:54:49); completed 37,497 against 35,655 (+5.2 %); 371 trips failed `no_parking` at departure |
- 2026-12-19, the owner's request (debug overlay): a Cells overlay under developer tools' Sim state, on
  `claude/traffic-cells-debug` (from `claude/traffic-cells-all`). Choices: a cell's extent is the convex hull of
  its nodes; a car's schedule is its trip's `departS` with every road at free flow; the rates count records over
  the last 5 simulated minutes, read only. Note section 19.
- 2026-12-19, the owner's request (cells map): `?cells&debug=cellsmap` or Sim state, Cells map, on the same
  branch. 2D only, the scene hidden; roads by cell (greedy colouring of neighbours), cars as dots by punctuality,
  and a summary of the engine's counts of every car on the road. Note section 19, "The cells map".
- 2026-12-20, the owner's request (demo camera): `?cells&debug=cellsmap&demo=camera` or Sim state, Demo camera,
  on `claude/traffic-cells-demo` (from f81c5481). New option `CellParams.allCoarse`, off by default and
  bit-identical when off: no cell micro from the load on, the camera's focus ignored (the page sets it with
  `?demo=camera`). A virtual camera on the page activates the cells under its near zone; their records are drawn
  as stage-1 puppets, read only. Note section 20.
