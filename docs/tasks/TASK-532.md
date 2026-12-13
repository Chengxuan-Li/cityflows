# TASK-532 — The red nightly Full run of db3b7722

Status: built 2026-12-13 (Claude subagent), branch `task/532-full-red` from main `db3b7722`; not merged (the lead
reviews). Full run 48996315676 failed four specs; the run before, 48835298374 on `5e2e4576`, passed. Between them:
PR 135 (the model city style branch) and PR 137 (TASK-525). Every spec already opened in Standard (TASK-525's
`standardLook` in `playwright.config.ts`), so none of the four failed on the first-visit look.

## Cause and fix per spec

1. **V115 "draws only visible changes" (2D and 3D).** Not a regression: a default changed. `a7578678` (PR 135) turned
   the Places layer off by default, so the spec's `uncheck()` changed nothing and drew no frame (frames stayed 20 in 2D
   and 14 in 3D, on CI and locally). The spec now flips the switch from whatever it is and puts it back.
2. **T62 "cached paint ... resize" (`resized: silhouettes and depth`, 13.1% of pixels).** A real regression on
   software GPUs, from the 3D track (`track-detail.ts`, PR 135). The SwiftShader-only rail paint cache tests one depth
   per pixel, so near the camera it drew the bed paint through along the ballast's toes, where the mesh path tests
   each sample. Disabling the cache made the two capture frames identical, which showed the cache to be the cause.
   Making the cache copy discard the paint the 3D track replaces (`fadePaint`) changed no pixel. The 3D track's
   chunks are also built under an 8 ms frame budget, so a capture's two frames could show different track. Fix: the
   cache serves only while no 3D track chunk is in range (`TrackDetail3D.shown`), and a test capture builds the
   chunks in range at once, as it places the labels. In T62 the cache now steps aside where the 3D track shows, and
   the resized and two-pixel views zoom out (2.5 to 1.1, 1.6 to 0.8) to stay beyond the 3D track's 240 m, so they
   still test the cache. Every view: at most 0.55% of pixels changed (limit 1%); the views with the 3D track show 0.
3. **Heathrow "renders in 2D and 3D" (480 s limit, at the Pause click).** A real regression in the 3D build, from the
   tunnels (PR 135). Locally on SwiftShader, Heathrow's `setCity` took 17.1 s against 8.5 s before the merge (CI
   reported 10.2 s before). A CPU profile put 6.5 s in clipper's boolean operations, almost all from
   `outsideTrench`: each walk triangle near any of Heathrow's 99 trenches was clipped by all of them. Fix: it clips
   by the trenches whose box meets the triangle's. The build now takes 7.6 s, and twelve 3D views at Heathrow's
   tunnel ends are pixel-identical before and after. The stall at the Pause click did not reproduce locally on
   SwiftShader: the click took 16 s before the merge and 17 s after, with the same 3D frame time (2.3 s and 2.2 s).
   So the rest of the CI time is the runner's (item 4).
4. **Freiburg landing (60 s default limit, at the Pause click).** No regression found. Locally on SwiftShader the
   spec's steps take 20.3 s before the merge and 19.8 s after. On CI it took 43.6 s in 48835298374, and the
   failing run's `rest` runner was slower everywhere: gate1-run took 12.7 to 18.6 s, demo B 5.5 to 7.6 s and V183
   49.8 to 78 s, with unchanged code. The spec now takes real-places' 240 s limit for the same steps. That limit
   measures the runner: the frame budgets it gates are skipped on CI.

## Evidence

- CI log: `gh run view 48996315676 --log-failed`; frame reports compared with 48835298374.
- Local reproductions on main: V115 failed with the same frame counts (20 and 14), and T62 with the same 0.13114.
- Old and new were compared as test-mode builds of `5e2e4576` and `db3b7722`, served side by side, with CDP CPU
  profiles of the 3D switch and timed test steps (Freiburg, Heathrow, Zurich), all on SwiftShader. Zurich's build
  also grew (3.9 to 5.4 s) with the new 3D content and has no single cause.

Files: `src/render3d/scene.ts`, `track-detail.ts`, `tunnels.ts`; `tests/e2e/T62-rail-stations.spec.ts`,
`V115-redraw.spec.ts`, `freiburg-landing.spec.ts`.

## Round 2: the 20 to 40% slower `rest` group (Full run 49089556168 on `4505cd9c`)

Heathrow again ran out of its 480 s at the Pause click, and the `rest` group took 90 min against 45 to 56 before
PR 135. The question was what in PR 135 makes every test slower.

**Cause: the runner, not PR 135.** The slowdown is one factor on every test of the group, 2D and engine work
included, and the same factor shows on runs without PR 135:

- The light set inside `rest`, 76 tests summed: 427 to 574 s on eight Full runs before PR 135 (2026-12-09 to 12-11), but 675 s on Full run
  48408814485 (`ad726116`, 2026-12-09, no PR 135); 671 and 691 s on the two runs since. A slow runner, drawn three
  times out of eleven.
- On that slow pre-135 runner the real-places figures match the two failing runs: Munich's 2D frame 222 ms (213 and
  225 since; 117 to 123 on fast runners), its 3D first frame 9.3 s (10.0, 10.1), and **Heathrow failed at 8.1 min
  and passed on retry at 6.8 min**. Heathrow already sat at its 480 s limit on a slow runner before PR 135; it takes
  3.1 to 3.7 min on a fast one.
- The PR CI `e2e` job (the light set) is no evidence either way: 720 and 724 s on two runs before PR 135, 529 s on
  PR 135's own branch run (`4aa553a6`), 461 to 659 s since. Its 540 to 659 s step at the merge was a runner draw.
- Locally, `5e2e4576` against this branch (test builds side by side, Standard look): an idle 2D map draws no frame
  on either and costs the same main-thread time (150 against 160 ms in 5 s); T461's four generated cities in Chromium
  take 7.7 against 7.6 s and 7.9 against 8.1 s; page load and bundle size are the same (main chunk +4 kB; the 3D
  chunk loads only on the 3D switch). The serif label stack belongs to the model city only.

**What PR 135 does add, in 3D (Standard look).** Like for like (slow runner against slow runner), the 3D build grew:
Zurich 9.7 to 14.7 s, Boston 6.2 to 9.6 s, Munich 4.0 to 4.7 s; and the frame by 10 to 15% (Zurich 3.5 to 3.9 s,
Boston 2.1 to 2.4 s). Triangles per frame grew 8% at Zurich (4.59 to 4.99 million: water walls and banks 19 to
271 thousand, tunnels 67 thousand) and at Heathrow (7.79 to 8.44 million: tunnel structures 252 thousand, cast into
the shadow map too, water 12 to 134 thousand). Those are the new content, not waste, and stay. CPU profiles of the
build found three pieces of waste, removed here with the same output:

1. `vegetationClearance` (`src/render/vegetation.ts`), which since PR 135 also filters the 3D trees again (with the
   track beds): each plant walked every edge of every road surface, building and water body whose box its crown
   met, with a `Math.hypot` and an object per edge. Now an area is tested by `preparePolygon` (once a plant enters
   its unpadded box) and an edge's distance only where the plant is within reach of the edge's box. Zurich's 3D
   tree filter took 0.9 s. The 2D tree placement uses the same test and gains too (Boston 2.8 to 0.5 s in Node).
2. `waterCurrents` (`water.ts`) tested every point of the banks against every still-water ring; now only rings
   whose box holds the point.
3. The tunnels' `cells` (`tunnels.ts`) took the ring's min and max over all its points again for every cell; now
   once per ring (Heathrow 0.71 to 0.25 s).

Same output: for Zurich, Heathrow, Munich, Freiburg and Boston, `placeTrees` hashes the same and both clearances
(tracks with 15 m and 0 m junctions) answer the same for every tree and 40 000 random points (0 differences; 3 to 10
times faster). Every 3D object's geometry, index, instance matrices and colours hash the same as before at Zurich,
Heathrow and Munich (430, 1034 and 343 objects), and the tree counts, triangles and draw calls match. Engine state
is untouched (render code only).

Timings (local, SwiftShader, test builds; open = `?city=` to Play enabled, build = `data-build-ms`):

| Place    | open: `5e2e4576` / `4505cd9c` / now | 3D build: `5e2e4576` / `4505cd9c` / now |
| -------- | ----------------------------------- | --------------------------------------- |
| Zurich   | 32.1 / 31.2 / 25.6 s                | 3.6 / 6.1 / 4.6 s                       |
| Heathrow | 41.0 / 40.9 / 40.9 s                | 5.7 / 8.3 / 7.5 s                       |
| Boston   | 16.0 / 16.1 / 13.9 s                | 2.8 / 3.8 / 3.4 s                       |

(Means of two runs each. Heathrow's remaining 1.8 s is the tunnels' own work: clipper offsets and the trench caps.)

These cut the build only; the Heathrow test on a slow runner stays near its limit, as it was before PR 135. No limit
was raised. What is left is the runner draw (lead's call: the Heathrow case's length on software GL, or its limit).

## Round 2 decision (lead, 2026-12-13)

Heathrow's render check gets 720 s on CI instead of 480 s. Its run time follows the runner: 3.1 to 3.7 min on
fast runners, over 8 min on slow ones, before the model city merge (Full 48408814485, passed on retry) and after it
(Full 49089556168). The frame budgets stay as they are; CI skips them on its software GPU, so only the wait changes.
