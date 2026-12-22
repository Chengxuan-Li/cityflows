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
