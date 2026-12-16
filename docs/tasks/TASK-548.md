# TASK-548 — Building lab fixes: live updates, reload, trees switch

Status: built 2026-12-15 on `task/548-lab-fixes`, branched from `task/547-building-lab` at `29ac82e9` (Claude
subagent for the lead); owner report of 2026-12-15 on the lab of TASK-547, served by `npm run dev`. A branch and PR of
its own, after TASK-547's.

**Goal.** A change in the lab feels live: the scene stays while the new town is prepared and is swapped without the
full-screen loading screen; a reload reloads; the trees switch draws trees; nothing leaks over many changes.

## In scope

- `src/ui/lab/lab.tsx`, `lab.css`: one import worker for the visit; one town built at a time, a town superseded while
  it is read is dropped, the latest settings win; sliders and fields wait 250 ms after they rest, menus, switches and
  buttons build at once; the first town opens behind the loading screen, every later one in place; an "Updating"
  note on the map and the results dimmed meanwhile; an error boundary (a message and Reload instead of a white page);
  the trees switch reads its value before the state update.
- `src/ui/store.ts`: `replaceProject`, an open in place of the open project with no loading screen and no 2D preview;
  its session (`keepView`) keeps the map's camera.
- `src/ui/map-view.tsx`, `src/ui/view3d.ts`: a session that arrives while the 3D view is up is drawn by its
  part-by-part build alone, and the 3D view draws nothing while it builds (the canvas keeps the last frame); no 3D
  loading stage and no re-aim for an in-place replacement; `view3D.drawn`, the editor the 3D view draws.
- `src/render3d/scene.ts`: lines (the overhead wires) are disposed with every rebuild.
- `src/render/scene.ts`: the hidden 2D map settles Pixi's render-group update lists every frame.
- `tests/e2e/T548-lab-live.spec.ts` (new, in the light set), `playwright.config.ts`.

## Out of scope

- Replacing only the changed buildings in the running scene: the app has no edit command for a city's buildings, so
  the lab swaps the whole town (a few hundred milliseconds) behind the scene before.
- The app's open path (open worker, engine worker per open) is unchanged; the lab uses it as it is.

## Findings

1. **Every change looked like a reload.** The lab opened each town with `loadProject`, the app's full open: the
   loading screen, the 2D preview, then the 3D build. It now uses `replaceProject`.
2. **The lab hung, and a reload was the way out.** A one-building town's 2D preview lasts a few tens of
   milliseconds; on a real GPU often no frame saw it, and it is the preview that switches the map out of 3D. The session then came in with the 3D view
   up: the frame started the part-by-part build and also drew the city at once (`setCity`), which marked it drawn, so
   the build never finished, nor the open waiting for it: the loading screen and "Building" stayed for good. In headed
   Chrome it hung within the first five changes in most runs, menu changes and slider drags alike, and never in
   headless Chromium, whose SwiftShader frames are slow. A reload (F5, `page.reload()`, `location.reload()`) reloaded
   the page in every state reproduced here: headless and headed Chromium, Chrome and Edge, a real F5 sent by the
   operating system, a persistent profile, slider drags, the hung state, and a second dev server re-optimising the
   dependency cache under the page. No `beforeunload` handler but Vite's own, no service worker, no worker or context
   left behind. That F5 did nothing in the owner's browser was not reproduced; the hang it was used to escape is
   fixed.
3. **The trees switch made the page white.** Its handler read `e.currentTarget.checked` inside the state updater,
   which React runs after the event, when `currentTarget` is null: the TypeError unmounted the page. The app's own
   Trees layer reads its value at once and is not affected (Freiburg in 3D, trees off and on).
4. **Leaks.** Each change kept the overhead-wire geometry and material of the town before (`disposeContent` disposed
   meshes only), and, with the 2D map hidden, about 43 destroyed Pixi objects in its update lists, which Pixi clears
   only when it draws. Both are fixed.

## Acceptance

1. A change shows no loading screen; the scene and camera stay until the new town draws.
2. The latest settings win; a superseded town is never opened.
3. Workers, WebGL contexts, 3D geometries and textures, listeners and DOM nodes stay flat over 60 changes.
4. The trees switch draws trees; a render error shows a message.
5. A reload reloads the page with its settings; `npm run check`, `test:city`, `test:traffic:light`,
   `test:e2e:light` (with T548) pass.

## Results

- Screenshots and timings (not committed) in `D:/cityflows-wt/548-shots`: `lab-trees-on.png`, `lab-mid-update.png`,
  `lab-after-update.png`, `app-freiburg-trees-on.png`, `timings.txt`. Probe scripts in `D:/cityflows-wt/548-probe`.
- Change to new frame (Shape menu, dev server, 10 changes): headed Chrome 927 ms median with the loading screen every
  time and hangs, now 395 to 403 ms with none; headless Chromium 2,805 ms, now 1,641 ms.
- Over 60 changes: 2 live workers, 4 WebGL contexts, 43 geometries, 11 textures, 253 listeners and 823 DOM nodes
  throughout; the JS heap 24.2 MB at the start, 29.2 MB after 10 (warm-up), 31.3 MB after 60, the growth V8 compiled
  code.
- T548 fails on TASK-547's code (the loading screen shows on a change) and passes here.
- Dev servers in other worktrees share `node_modules/.vite` through the `node_modules` junction and re-optimise it
  whenever their root differs ("Re-optimizing dependencies because vite config has changed"); the probes here ran
  with a cache of their own. A page from another server kept working through it, F5 included.
- Tiers (2026-12-15, this machine): `npm run check` green (unit 432 files, 3,167 tests); `test:city` 105 files, 500
  tests; `test:traffic:light` 5 tests and 1 expected fail; `test:e2e:light` 86 passed, 1 skipped, 1 failed:
  `gate1-save` (phase green 25 s after reopen, 5 s expected), which fails the same way on TASK-547's code here and
  passes on its CI run.
