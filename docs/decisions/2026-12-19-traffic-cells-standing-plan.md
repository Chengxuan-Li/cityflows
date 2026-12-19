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

## Run ledger

Budget: 6 all-coarse region runs, 1 full-detail run. Each run is one line here, added when it starts.

| # | kind | demand, seed | purpose | branch and commit | result |
|---|---|---|---|---|---|
