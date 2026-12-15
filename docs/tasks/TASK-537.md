# TASK-537 — The red nightly Full run after the UI redesign

Status: built 2026-12-14 on `task/537-full-red` from main `e4dc6c91` (Claude subagent for the lead); not merged (the
lead reviews).

**Goal.** The scheduled Full run 49126347741 on `68045917` (TASK-527 to 530 merged, the redesign's later steps not
yet) failed in e2e groups b, c and rest. Main has since taken TASK-531 to 536. Find each failure's cause on current
main: update a spec that predates a deliberate change, fix the app where it regressed, and leave a spec that passes
3/3 alone.

To see main's own state, a Full run was dispatched on `e4dc6c91` before any change (49198318322, on this branch
before its first commit). It failed crossings and T16 (b), T54 (c), T80 (e), and T75 operating, roundabout-imported and T527 (rest); V105,
real places at 390 px and qa-phone-recentre passed there.

## Cause and fix per spec

1. **crossings.spec (TASK-091), `toBeLessThan(779)` got 827. A real regression, from TASK-529.** Compile keeps two
   facts about a node beside it, in module tables keyed by the node object: its junction corners (`junctionCorners`,
   `junctions.ts`) and whether it is a signalised crossing laid out as a plain node (`isSignalCrossing`, TASK-348).
   TASK-529's open worker compiles the city and posts it to the page; a structured clone of the nodes does not carry
   those tables. The page then placed every crossing without its curb returns (`placeCrossing` starts the band 1 m
   clear of the curbs it finds; with none it starts 0.25 m from the cut), so a freshly opened city drew its crossings
   tight to the junctions, while the compile's stop lines and walk links, and any redraw after an edit, use the
   placement the compile made. The spec saw it as the first edit moving the other two crossings of the junction out
   from under the selection ring (only 52 fewer marking pixels for a whole crossing gone) and as Undo not restoring
   the first drawing. Measured on the grid: 140 of 156 road ends placed differently; Freiburg's two plain signalised
   crossings (r:30 at n:31, r:1383 at n:1382) drew no stripes. Fix: the worker sends both facts by node
   (`nodeExtras`) and `receiveCompiled` restores them (`restoreNodeExtras`). The received city now places every
   crossing as the compile did in grid5x5, town, Munich, Sindelfingen, Lübeck, York, Philadelphia and Freiburg.
   `tests/ui/T529-open-worker.test.ts` now also compares the node extras and every road end's crossing stripes of
   the page's and the worker's city (it failed on both before the fix). The spec's threshold is unchanged.
2. **T16-performance (grid5x5, grid5x5-stress, town), "Simulation worker is not attached".** The spec predates
   TASK-529: it kept the last worker attached over CDP as the engine. Opening the project file now starts the open
   worker after the engine's worker, and when the open worker terminates its detach cleared the session. The spec
   now keeps every attached worker and asks the newest one still attached, which is the engine once the city has
   opened (a replaced engine terminates after its last reply). The heap and frame checks are unchanged.
3. **T54-parking-motion (Munich, select a car in 3D), click position null.** The spec predates TASK-529: it waited
   for `view3D()`, which answers as soon as the 3D scene object exists, and a session's first 3D view is now built a
   few parts per frame behind its opening stage. It clicked before the car was in the 3D scene. The spec now waits,
   two frames after pressing 3D, until no opening stage is shown, the 3D view is shown and `vehicleToScreen` finds
   the car.
4. **T75-operating-crossings (rail and tram).** Passed in the red run; failed on main after TASK-531 (locally and
   in 49198318322, both attempts). Two spec causes: it pressed a pressed `3D` to get back to 2D, which the 2D/3D segmented control no
   longer toggles (so it read the hidden 2D map's crossing state); and the pressed button's tooltip opens 0.7 s
   into a hover, over the top of the map, between the spec's two "frozen" frames. It now presses `2D` or `3D` and
   moves the pointer onto the city's name.
5. **T80-transit (Munich mode shares).** Failed in 49198318322 (group e, both attempts): TASK-531 moved the mode
   shares into Data › Trips, a closed disclosure; T79 was updated then, T80 was not. It now opens Trips as T79 does.
6. **qa-production T527 (production project), "Test timeout of 60000ms exceeded".** Passes locally (6.7 s, 3/3) but
   ran out of the 60 s default in both runs on CI, both attempts, at its last steps (Skip on the tour). Since
   TASK-529 the public build opens Freiburg playing in 3D, and on CI's software GPU every step waits on 3D frames:
   the first qa-production test took 47.6 s there. Both tests now take the 240 s limit the Freiburg landing and
   real-places checks have had since TASK-532. Nothing it checks changed.
7. **roundabout-imported (Sindelfingen), "Clipped area is either empty or outside the resulting image".** Passed in
   the red run; fails on main locally and in 49198318322. Since TASK-531 the Details panel floats over the map's
   left side. After selecting r:214 the spec frames r:1068 by dragging the ring to the map's middle; the drag
   started on the panel, so the map did not move and the ring stayed off screen. `frame` now closes the inspector
   first (the next step re-selects through the Roundabout tool anyway).
8. **V105-terrain, real-places at 390 px, qa-phone-recentre:121.** Pass on main: all three passed in 49198318322
   and 3/3 locally (qa-phone-recentre:121 was flaky in the red run; real-places at 390 px caught the page error
   "Cannot read properties of null (reading 'set')" on both attempts there, gone since). Not changed.

Local-only, not CI failures: real-places' frame budgets for Munich and London City (3D p95 6.6 ms against 6, a
loaded shared machine) and Heathrow's "one render submission per captured frame" (151 against 150 over 180 frames);
CI skips the budgets and samples 12 frames.

## Evidence

- Probes (removed): a vitest that compiled a project, sent it through `prepareCity` and `structuredClone`, and
  compared `crossingStripes` road end by road end; restoring the nodes or roads from the original made them equal,
  restoring single fields did not, which pointed to the side tables. A Playwright probe of crossings.spec saved the
  junction before the edit, after it and after Undo: the crossings stood at the curbs only after an edit.
- T75's two frozen frames, saved: they differ only in the "Flat map · V" tooltip at the map's top edge.

Files: `src/network/junctions.ts` (`nodeExtras`, `restoreNodeExtras`), `src/ui/open-city.ts`;
`tests/ui/T529-open-worker.test.ts`; `tests/e2e/T16-performance.spec.ts`, `T54-parking-motion.spec.ts`,
`T75-operating-crossings.spec.ts`, `T80-transit.spec.ts`, `roundabout-imported.spec.ts`, `qa-production.spec.ts`.

## Gates (2026-12-14, Windows)

- `npm run check`: exit 0; `Test Files  424 passed | 1 skipped (425)`, `Tests  3064 passed | 5 skipped (3069)`,
  build `✓ built`.
- `npm run test:e2e:light`: `86 passed (6.6m)` (gate1-save passed this time).
- `npm run test:city`: `Test Files  105 passed (105)`, `Tests  500 passed | 8 skipped (508)`.
- `npm run test:traffic:light`: `Test Files  2 passed (2)`, `Tests  5 passed | 1 expected fail (6)`.
- Touched and listed specs: crossings, T75 level and operating 6/6; T16 3/3; T54; T80; roundabout-imported;
  qa-production 2/2; V105, qa-phone-recentre:121, real-places:45 at 1440 and 390 px, qa-production 3/3 each.

## V105 on CI (after the PR opened)

The branch's Full run 49209593544 failed V105 at line 115 on both attempts: after the re-import
without terrain, the 3D frame two animation frames later was not yet the flat frame. Since
TASK-529 the 3D view rebuilds part by part, and CI's software GPU is slow. Both "back to the flat
frame" checks now poll (60 s) until the frame is byte-identical again; the comparison itself is
unchanged, so a real difference still fails. Locally: 2/2.

## airport-editing on CI (after the PR opened)

The same Full run, and main's run 49198318322, failed `airport-editing.spec.ts:20` on both
attempts: the click on the new stand opened the Stand inspector (which already named G-ULNG as the
occupant) instead of the aircraft's. The 2D map picks aircraft from the poses it last drew, which
on CI's software GPU trail the snapshot the test stepped to. The click now repeats (60 s) until the
aircraft inspector opens; the claim (a parked aircraft is picked over its stand) is unchanged.
Locally: 2/2 in the file.
