# TASK-550 — The red Full run after the Model city buildings

Status: built 2026-12-16 on `task/550-model-ci-cost`, from `origin/main` `8cadc89d` (Claude subagent for the lead).
The nightly Full run went red after TASK-543 (facades, PR 155) and TASK-544 (apartments, PV, green roofs, rooftop
plant, balconies, PR 156): T64's frame-budget case (shard e) in 49645857906 and 49693391083, and V106 in
49645857906. A red Full blocks merges.

**Goal.** Find where the Model city's cost comes from under CI's software rendering (SwiftShader through ANGLE,
headless), bring the real costs down, and get the two specs green, with TASK-546 (PR 158) merged as well. The Model
city's close look stays as it is; Standard and the other styles stay pixel-identical; the simulation is untouched.
Budgets and timeouts are not loosened as the fix.

## In scope

- Measurement under SwiftShader of `1bc63c09` (last green, before TASK-543), `34699e02` (after TASK-545), `main`
  and `main` merged with `task/546-rule-gaps`: frame time, draw calls, triangles, the Model city's parts, the 3D
  settings, and how long a Playwright action takes. `main` (`8cadc89d`) has no source change since `34699e02`, so
  the two are measured as one.
- `src/render3d` (roof props, balconies, shrubs, ground cover) if a change there pays.
- `tests/e2e/T64-trains.spec.ts`, `tests/e2e/V106-vegetation.spec.ts`.

## Out of scope

- The look of any style; the simulation; budgets and timeouts; V524's timeout (raised in PR 160).

## Acceptance

- T64 and V106 pass locally under SwiftShader, on the branch and on the branch merged with TASK-546.
- One Full run on the branch; `npm run check`; the light tiers.

## Results

- **The red cases ran in Standard, not the Model city.** Every e2e test starts in Standard
  (`tests/e2e/standard-look.ts`). The CI artefacts of T62 and T64 show the same triangles (1,203,354 and 955,647)
  and draw calls (118 and 68) in 3D before and after TASK-543, and frames 1.4 to 1.6 times slower in the 2D view
  (Pixi, untouched by the Model city: 458 to 753 ms) as much as in 3D: the runners differ in speed, the scene does not.
  `1bc63c09` itself failed T64 the same way on its first attempt (49482438761, both tries at line 296) and went
  green on a re-run; 49693391083 failed it on both attempts.
- **Why T64 fails.** While the simulation plays, the view draws every frame, and a Playwright click waits on about 11
  frames (its actionability checks and its events each wait for one; 4.0 s at a 367 ms frame here). CI draws T64's
  Standard 3D view in 1.0 to 1.45 s by runner, so the Show tab's click took 11 to 16 s against the spec's 15 s
  action limit (16.5 s in the failing trace). The fix: T64 pauses with the Play/Pause key (one key event however
  long a frame is) before its layer clicks, which then act on a view that draws only when something changes, and
  plays again for the trains-off sample. Limits unchanged. On 2 pinned cores (frames 1.6 to 1.8 s, slower than any
  CI runner) the case passed in 4.2 min; with the old order and only a frame-scaled click limit it ran past the
  test's 10 min.
- **Why V106 failed.** The 3D view sets `data-tree-counts` part-way through its build and `data-build-ms` at its end;
  on a slow runner the spec read the build time in between (null; "Cannot read properties of null"). It waits for the
  value now.
- **Measurements** (this machine, SwiftShader, 1440 × 960, Balanced, simulation paused, median frame in ms;
  Munich at T64's camera (1.6 px/m, pitch 40) and a street view (7 px/m, pitch 72), Freiburg at its home view and a
  street view). Standard, all cores:

  | build | Munich T64 | Munich street | Freiburg overview | Freiburg street | triangles, draw calls |
  |---|---|---|---|---|---|
  | `1bc63c09` | 367 | 300 | 417 | 317 | identical |
  | `main` | 367 | 283 | 417 | 317 | identical |
  | `main` + 546 | 367 | 283 | 417 | 317 | identical |

  Model city, the browser's processes (its GPU process too) pinned to 4 cores (all cores in brackets):

  | build | Munich T64 | Munich street | Freiburg overview | Freiburg street |
  |---|---|---|---|---|
  | `1bc63c09` | 3,900 (1,717) | 2,533 (1,217) | 4,133 (1,733) | 2,850 (1,450) |
  | `main` | 4,516 (1,983) | 2,800 (1,367) | 4,983 (2,083) | 3,333 (1,650) |
  | `main` + 546 | (2,050) | (1,400) | (2,183) | (1,700) |
  | roof props and balconies in 300 m cells | 4,466 (1,933) | 2,650 (1,233) | 5,000 (2,100) | 3,233 (1,533) |
  | and shrubs, beds, ground cover in cells | 4,450 (2,450) | 2,600 (1,567) | 4,983 (2,633) | 3,083 (1,500) |

  The Model city cost 4.7 times Standard's frame before TASK-543; TASK-543 and 544 added 14 to 20 %, TASK-546 3 to 5 %
  more. What each part of `main`'s Model city costs (ms saved when hidden, Munich T64 of 2,000 / Freiburg overview of
  2,117): trees 250 / –, shadows 283 to 383 / 417, roof props 200 / 183 (298k triangles in 6 draws), balconies
  133 / 100 (171k), shrubs and beds 100 / 33 (422k), ground cover 50 / 233 (555k), guessed roofs 33 / 100. Ambient
  occlusion, haze, water and tone mapping cost nothing measurable. Click latency in the Model city at T64's camera:
  19 to 22 s.
- **What was tried and left out.** The instanced props were one mesh each, drawn whole wherever the camera looked.
  Splitting them into 300 m cells (each culled to the view) saved 5 to 8 % at street level but added draw calls (Munich
  168 to 441, Freiburg 258 to 670), each about 1.7 ms under SwiftShader, so the overviews got no faster (and slower
  with all cores); on this machine's GPU it cut GPU time at street level by 10 % and raised CPU time per frame by up
  to 70 % in the Freiburg overview. As the red cases never drew the Model city, the change is not in this branch.
- Local runs as CI runs them (`CI=1`, SwiftShader, the browser and its GPU process pinned): T64's frame-budget case
  on the branch 4.2 min (2 cores) and 2.4 min (4 cores), merged with TASK-546 5.2 and 2.4 min; V106 on the branch
  7.0 and 3.9 min, merged with TASK-546 6.9 and 3.9 min; all passed.
- Full run 49726434435 on the branch: e2e (e) green with T64's case in 2.5 min (6.0 to 6.7 min when it passed
  before), e2e (a) green with V106 in 4.3 min; e2e (b) red on V105 (the wizard terrain spec's last `settlesTo`, a
  pixel comparison after re-import, both attempts), which passed in the four Full runs before on the same app code;
  this branch changes no source and not V105, so it is left for its own task. City and the other shards green; run result: failure (V105 only).
- Checks: `npm run check` exit 0 (431 files passed, 1 skipped; 3,145 tests passed, 5 skipped; build OK);
  `test:city` 105 files, 500 passed, 8 skipped; `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light`
  86 passed, 1 skipped.
- Screenshots (local, this machine's GPU, Balanced, Model city; overview and street for Munich and Freiburg):
  `D:/cityflows-wt/550-shots/before-1bc63c09/`, `after-main/` (the branch draws as `main`), `after-main546/`.
- Other styles: no source change; Standard and the other styles are untouched (the branch changes two specs).
- Known limits: CI's 4-vCPU runners could not be reproduced exactly (pinning the browser's processes is the nearest);
  the Model city at T64's camera still takes about 2 s a frame under SwiftShader, so a spec that starts in it while
  playing would meet the same click waits.
