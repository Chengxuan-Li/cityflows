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
