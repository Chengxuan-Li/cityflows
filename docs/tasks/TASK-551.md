# TASK-551 — V105 re-import frame on slower CI runners

Status: built 2026-12-16 on `task/551-v105` from main `8cadc89d` (Claude subagent for the lead); not merged (the
lead reviews).

**Goal.** `tests/e2e/V105-terrain.spec.ts` failed in the Full run's `e2e (b)` group on both tries at its last
`settlesTo(flat[0])` (after `importCity(false)`): the 60 s poll never saw the 3D frame equal the `flat` frame taken
earlier in the same test. It failed on main `8cadc89d` (49693391083 attempt 3) with the same app code that passed
attempts 1 and 2, and on `task/550-model-ci-cost` (49726434435, 4 of 4 tries). Find the cause; fix the app if the
re-imported city draws differently, the spec if its assumption is wrong.

## Cause

A spec race, not an app change. Since TASK-529 the import wizard closes when `loadProject` resolves, which is when
the city's traffic is loaded (`openCity` → `loadSession`). The open is not finished then: the map is still drawn part
by part ("Drawing the map", stage 4 of 5), and with the view in 3D the session's 3D view is built after it ("Building
the 3D view", stage 5 of 5) behind the "Opening" strip, with the 3D canvas hidden. The first frame of that build calls
`aim3D` (`src/ui/map-view.tsx`), which points the 3D camera at the middle of the 2D view at the 2D fitted zoom
(pitch 55, bearing 0): the new city, framed. The spec called `setView3D({ x: 66, y: 203 }, 3, 35, 55)` right after the
wizard closed, `city()` and a `data-terrain` check that was already true from the previous session. When the build
had not started yet, `aim3D` replaced that view and the camera stayed on the whole city for the rest of the poll.

Evidence:

- The four failing tries of 49693391083 attempt 3 and 49726434435 have byte-identical expected and received frames
  (`D:/cityflows-wt/551-shots/ci-expected-flat.png`, `ci-received-after-reimport.png`): the received frame is the whole
  of Sindelfingen, north up, at a 55 degree pitch, which is `aim3D`'s view, not a partial build.
- The trace of the failing try: `setView3D` ran at 633.5 s; the screencast frame at 633.4 s shows the strip at
  "Drawing the map, stage 4/5" (`ci-at-setView3D-stage4-drawing-map.jpeg`), the one at 635.1 s "Building the 3D view,
  stage 5/5" (`ci-1.6s-later-stage5-building-3d.jpeg`); the last frame of the poll still shows the whole city.
- It depends on the runner's speed. `e2e (b)` per runner CPU (from T16's `performance.json` in the job logs):

  | Run, attempt | CPU | V105 |
  | --- | --- | --- |
  | 48835298374 | AMD EPYC 9V74 | passed (1.4 min) |
  | 49108436713 | Intel Xeon Platinum 8573C | passed (1.9 min) |
  | 49209593544 | Intel Xeon Platinum 8573C | failed both tries at the same line |
  | 49219892380, 49640836947 | Intel Xeon 6975P-C | passed (1.5 min) |
  | 49336699961 | Intel Xeon 6975P-C | failed, passed on retry (flaky) |
  | 49482438761 a1 | Intel Xeon 6975P-C | failed both tries |
  | 49482438761 a2 | AMD EPYC 9V74 | passed |
  | 49645857906 | AMD EPYC 9V45 | failed, passed on retry (flaky) |
  | 49693391083 a1, a2 | AMD EPYC 9V45 | passed (1.4 min) |
  | 49693391083 a3 | Intel Xeon Platinum 8573C | failed both tries |
  | 49726434435 a1 | Intel Xeon Platinum 8573C | failed both tries |
  | 49726434435 a2 | AMD EPYC 7763 | failed both tries |

  The failing runners ran the whole group 30 to 50 % slower (14.8 min against 7.5 min for the same commit). Same
  runner image (ubuntu-26.04 20261129.15.1) and Chrome for Testing 156.0.8078.4 throughout; the date plays no part
  (the frames do not differ in season or light, only in camera).
- Reproduced locally (see Verification): with the page's CPU throttled 6x from the re-import, the unchanged spec
  logs the opening strip still shown at `setView3D` and the camera moved off (66, 203) once the open ends, and fails
  the same way; the fixed spec passes under the same throttle.

The app's behaviour is right: a city opened while the view is in 3D is framed when its 3D view is built, and nobody
can move the hidden 3D camera before that (only the test hook can). The earlier `settlesTo` (TASK-537) waits for a
build to finish, but cannot recover a camera that was re-aimed.

## Fix

`tests/e2e/V105-terrain.spec.ts` only. `importCity` waits, after the wizard closes, until no "Opening" strip is shown
(`[aria-label^="Opening "]`, as T54 does since TASK-537), so the spec sets its 3D view after the open has aimed and
built the view. The first switch to 3D waits the same way after `data-terrain` appears (that build began the view's
opening stage), so `flat` is always taken from a finished build. No assertion or limit changed.

## Verification

- Local reproduction (Windows, `CI=1`, group b, no retries), with copies of the spec that throttle the page's CPU
  6x (`Emulation.setCPUThrottlingRate`) from the re-import to the `setView3D` call and log the 3D view:
  - the unchanged spec: at `setView3D` the strip read "Drawing the map, Stage 4 / 5"; once the open ended the view
    was centre (4.2, -15.0), zoom 0.49, pitch 55, bearing 0 instead of (66, 203), 3, 35, 55; it failed at the last
    `settlesTo` with a received frame byte-identical to CI's (`D:/cityflows-wt/551-shots/local-throttled-orig-received.png`);
  - the fixed spec: no strip at `setView3D`, the view still (66, 203), 3, 35, 55 after the open; passed (1.0 min).
- The fixed spec unthrottled: passed (47.9 s).
- The command output (`npm run check`, the light tiers, V105) is in the PR.
