# TASK-589: one link opens the LiDAR city with its points

Lead 2026-12-21, after TASK-588.

## Why

The LiDAR debug view (TASK-585, loading fast since TASK-588) takes two manual steps every time: open the Ithaca
project with "Open project", then choose the five `.las` files in the Develop panel's Debug section. Comparing
roofs and canopy against the survey is a thing done many times a day; it should be one link on the dev server.

## Decisions before code

1. **Dev and test builds only.** `/?city=lidar&debug` is handled as `?city=specimen-<region>` is
   (TASK-545): `src/main.tsx` imports `dev/lidar/open.ts` only when `import.meta.env.DEV` or the mode is
   `test`, so a production build carries none of it. The built bundle is grepped to check.
2. **How it finds the files: a manifest.** The link reads `lidar-data/view.json` by URL from the dev server
   (which serves the worktree by path; `lidar-data/` is git-ignored, so nothing of Ithaca is committed or
   bundled):
   `{ "project": "<path>", "las": ["<path>", …], "views": { "<name>": { "centre": {x, y}, "zoom", "pitch", "bearing" } } }`,
   paths relative to the server root, views in the city's frame (zoom in pixels a metre, angles in degrees, as
   `setView3D`). `bench/lidar/link.ts` writes it: by default the newest `ithaca-lidar-*.cityflows.json` and
   every `.las` in `lidar-data/serve/`, and one view per area of `bench/lidar/areas.json`, the close oblique
   camera of `bench/lidar/look.ts` (9 px/m, pitch 55°, bearing 20°) over the area's centre; `--project`,
   `--las`, `--out` change it. `&project=<path>` and `&las=<a,b>` in the link override the manifest's (both
   given, no manifest is read); `&area=<name>` frames that view.
3. **What the link does, in order, with no other click.** It reads the manifest, starts fetching the project
   and the surveys at once, and opens the project's bytes through the store's `open`, as "Open project" does,
   so the city and its hashes are the ones the file gives. It asks for the 3D view, opens the Develop panel
   (whose Debug section `?debug` opens) and sets the LiDAR view on, coloured by height above ground, for this
   visit (the stored debug settings are not rewritten). The surveys are fetched one after the other with the
   progress in the LiDAR group ("Fetching file n of 5: <name>") and handed, as soon as the city is in the store,
   to the loader the file input uses, so TASK-588 draws them while the city's 3D view builds. `&area=` sets its
   camera once the build has begun and the points are in (the build and the view's first points aim the camera
   themselves before that).
4. **Missing data says what is missing.** No manifest, a malformed one, or a project that cannot be fetched:
   the app's error line names the file, says how to write the manifest (`node --experimental-strip-types
   --import ./bench/register.ts bench/lidar/link.ts`), and the app stays as an empty visit with its menus
   (Open project, New city). A survey that cannot be fetched: the project opens and the LiDAR group's alert
   names the file. An unknown `&area=` names the views there are.
5. **Nothing else changes.** Other links, the normal app, the project, the simulation and their hashes are
   untouched; the view's code is TASK-585's and TASK-588's.

## Targets, fixed before code

| What | Measure | Target |
| --- | --- | --- |
| One link | `/?city=lidar&debug` on the dev server opens city, 3D, Debug LiDAR group and points with no other click | yes |
| Points early | navigation to the first frame with points | ≤ 30 s (project open is ~20 s today) |
| Missing data | link without manifest or with a wrong path | clear message naming the file; app otherwise usable |
| Production | built bundle contains no trace of the link code or `lidar-data` paths | none |
| Unchanged | other links, hashes (simulation, city SHA-256), TASK-585 views frame time | identical; within +10% |

Measured headless on the dev server (High, D3D11, autumn foliage, Model city), with the TASK-587 Ithaca city
and the five surveys (7,088,099 points, 237 MB).

## Setup

Branch `task/589-lidar-link` from `task/588-lidar-load`. Push to it only; no merge, no pull request. Nothing from
`lidar-data/` and no image of Ithaca is committed.

## Build

- `dev/lidar/link.ts` (new): the manifest's and the link's parsing, pure.
- `dev/lidar/open.ts` (new): the link's sequence.
- `src/main.tsx`: the `?city=lidar` branch, dev and test builds only.
- `src/ui/debug-section.tsx`: the file input's loader exported for the link.
- `bench/lidar/link.ts` (new): writes the manifest.
- `eslint.config.js`: `lidar-data/` ignored (git-ignored; throwaway probes live there).

## Tests

`tests/dev/T589-lidar-link.test.ts`: the link's query and the manifest parsed, overrides, and each missing piece
named. `tests/e2e/T589-lidar-link.spec.ts` (light tier if under about 20 s): the link opened with a small project
and a synthetic survey routed by Playwright draws the points with no click; a missing manifest shows its message.

## Results

Done 2026-12-21 on `task/589-lidar-link`, not merged. On the dev server (`npm run dev -- --port 5185
--strictPort`), with `lidar-data/view.json` written by `bench/lidar/link.ts` (the TASK-587 city
`ithaca-lidar-587.cityflows.json`, the five surveys, a view per area):

- `http://localhost:5185/?city=lidar&debug` opens Ithaca with all five surveys;
- `http://localhost:5185/?city=lidar&debug&area=bellesherman` (or `downtown`, `cascadilla`, `artsquad`,
  `fallcreek`) also frames that area from the close oblique camera;
- `&project=<path>&las=<a.las,b.las>` opens other files, paths relative to the worktree.

Measured headless (Playwright, 1280 × 800, High, D3D11, Model city, autumn foliage), four runs between 18:55 and
19:20, times from navigation:

| What | Measure | Result | Target |
| --- | --- | --- | --- |
| One link | city, 3D, Debug LiDAR group and points with no other click | the project opens in 3D, the Develop panel shows the Debug section scrolled to the LiDAR group, points on, colour "Height above ground"; the group counts "Fetching file n of 5", then "Waiting for the city", then the reader's own phases | yes: met |
| Points early | navigation to the first frame drawing points | 20.8, 20.5, 20.6, 20.6 s (surveys fetched by 1.0 to 1.2 s; the city in the store at 17.3 to 17.6 s; read, placed and tiled 2.6 to 3.0 s after) | ≤ 30 s: met |
| Missing data | no manifest; a wrong project path; a wrong survey path; an unknown area | the error line: "No lidar-data/view.json on the dev server: it names the LiDAR project and surveys. Write it with node … bench/lidar/link.ts, or name both files in the link (&project=<path>&las=<a,b>)"; "<path> is not on the dev server (a path relative to the worktree, as in lidar-data/view.json)", nothing opened, the menus usable; a survey: the project opens and the LiDAR group's alert names the file; an area: "No view "ithaca" in lidar-data/view.json: downtown, cascadilla, artsquad, fallcreek, bellesherman" | met |
| Production | the built bundle grepped for `lidar-data`, `openLidarLink`, `Fetching file`, `Waiting for the city`, `dev/lidar`, `bench/lidar`, `is not on the dev server`, `No view` | 0 files in `npm run build`'s `dist/` and in a production build elsewhere (the only `view.json` in either is a project file's own member, in the project reader) | none: met |
| Unchanged | hashes: the link against the same file through "Open project" | simulation 987723809 both; the city's SHA-256 (its JSON) bbe2a025cb83… both | identical: met |
| Unchanged | TASK-585's ten views (`bench/lidar/view.ts look`, the TASK-586 city as in TASK-588) | frame 16.68 ms view on, 16.67 off (TASK-588: 16.67, 16.67); GPU 7.72 on, 7.47 off (7.78, 7.52); render call 2.24 on (1.71 and 2.58 in TASK-588's two runs); its hashes 987723809 and 5318775101e7… as TASK-588's | within +10%: met (+0.06%) |
| Unchanged | other links | `?city=<id>`, `?city=specimen-<region>`, the lab and the plain visit take the branches they took (`city === 'lidar'` only); `test:e2e:light` passes | identical: met |

**What the user sees.** The link opens straight into the 3D view and the Develop panel, its Debug section open
and scrolled to the LiDAR group. The surveys are fetched in about a second while the project opens (the group
reads "Fetching file 3 of 5: cascadilla.las…", then "Waiting for the city…"); when the city is in the store (17 s,
the open worker's parse and compile) the surveys go to the loader the file input uses, and from then on it is
TASK-588's view: the points alone over the background at 20.6 s while the opening panel counts its stages, the
city's 3D build done at about 90 s, the points set on the drawn ground 0.7 s later. With `&area=` the camera moves
to the area once the build has begun and the points are in, so neither the build's aim nor the points' first aim
takes it back. The LiDAR settings are set for the visit (`useDebug` without storing): the viewer's stored debug
choices are unchanged, which the e2e checks.

**What was missed, or could be better.**

- Nothing against the targets. The points wait for the project's open (17 s), the floor here: reading the surveys
  before the city is in the store would need the city's frame from the project file on the main thread or in
  the LiDAR worker, about 3 s earlier points; not done, the target is met.
- The bundled-build tour ("1 / 3 Watch") shows after the build on a first visit, over the view; the screenshot
  probe seeds `cityflows.tour` as seen. Not changed: it belongs to every first visit.
- A flake met while writing the e2e: a first version made its project through the page (`openOsm`, then Save);
  run after T585's spec, that `openOsm` hung at "Drawing the map, stage 4 / 4" in 3 of 16 runs (never with
  T589 alone, 16 of 16). The spec now writes the project file in Node (18 of 18 with T585 before it). The hang
  itself, in the app's opening and not in this task's code, was not investigated further.

**Deviations.** `openLidar` moved from `src/ui/debug-section.tsx` to `src/ui/lighting-store.ts` (beside
`useLidar`), with the city as an argument, so the link can call it: a `.tsx` file may export components only
(`react-refresh/only-export-components`). The manifest also carries the views, and the link's other settings
(`&project=`, `&las=`) work without it. Extra files: `src/ui/lighting-store.ts`, `eslint.config.js`
(`lidar-data` ignored: git-ignored local data and probes), `playwright.config.ts` (the spec in the light tier,
1.3 to 1.5 s a test).

**Tests.** `tests/dev/T589-lidar-link.test.ts` (3 tests): the link's query, overrides and survey list; the
manifest's files and views resolved, the link's over them; each missing or malformed piece named.
`tests/e2e/T589-lidar-link.spec.ts` (2 tests, light tier): the link with a small OSM city and a synthetic survey
routed by Playwright draws 2,000 points with no click, in 3D, height colour, the area's camera, the points set on
the ground, the stored debug settings untouched; a missing manifest and a missing survey are named.

**Checks.** `npm run check` passes (501 test files, 3,763 tests passed, 5 skipped); `test:city` 115 files, 589
passed, 9 skipped; `test:traffic:light` 5 passed and 1 expected fail; `test:e2e:light` 92 passed (`gate1-save`
passed this time).

**Screenshots** (Model city, High, autumn foliage; not committed): `lidar-data/589-link-whole-early.png` (3 s after
the first points, the city still opening), `lidar-data/589-link-bellesherman-built.png` (`&area=bellesherman`
after the build, the LiDAR group in view).
