# TASK-591: the LiDAR view colours points by our classes

Lead 2026-12-21, after TASK-589.

## Why

The LiDAR debug view (TASK-585, fast since TASK-588, one link since TASK-589) colours and filters points by the
survey's classes, and Ithaca's surveys carry only 1 (unclassified) and 2 (ground): its filter (Ground,
Unclassified, Other) cannot show roofs or crowns apart. Our classifier (`classify()`, TASK-580) gives every point
an ASPRS class from OSM masks and the points' shape, and TASK-590 is adding many more (user codes 64 and up:
roof, wall, roof furniture, pole, wire, vehicle, fence) from inputs the browser does not have (NAIP's NDVI, the
OSM extract). The view should show those classes, without running a classifier itself.

## Decisions before code

1. **Per-point class sidecars, written by the bench.** For a survey `<name>.las`:
   - `lidar-data/classes/<name>.classes.bin`: one byte per LAS point, in the file's point order: the point's code;
   - `lidar-data/classes/<name>.classes.json`, self-describing:
     `{ "format": "cityflows-lidar-classes/1", "las": "<name>.las", "points": n, "source": { "classifier",
     "version", "sources" }, "table": [{ "code", "key", "name", "colour": "#rrggbb", "parent"? }],
     "counts": { "<code>": n } }`. `source.sources` is the SHA-256 of the classifier's source files; `parent` the
     ASPRS code a reader that knows only those falls back to (TASK-590's table).
   The view reads only these files and never imports a classifier, so TASK-590's classifier plugs in by writing
   the same two files. The format, its checks and the default table for the ASPRS codes (names and colours as
   TASK-590's table, building red) live in `src/importers/lidar/sidecar.ts`, shared by the writer and the view.
2. **The writer is `bench/lidar/sidecars.ts`**, not `bench/lidar/classes.ts` as first planned: TASK-590's branch
   adds a `bench/lidar/classes.ts` of its own (its scores and audit), and two new files of one name would
   collide at merge. It runs today's `classify()` per survey exactly as `bench/lidar/run.ts` does: the same city
   and OSM extract for the masks, the same settings, whole or in 320 m tiles with a 108 m margin
   (`classifyTiled`, moved from `run.ts` to `bench/lidar/classify-tiled.ts` so both call one function). It writes
   the sidecars for every `.las` in `lidar-data/` and `lidar-data/serve/` (or the paths given) and adds their
   paths to `lidar-data/view.json`; `bench/lidar/link.ts` adds them too when it writes the manifest and every
   survey has its sidecars.
3. **The manifest** gains `"classes": ["<path>.classes.json", …]`, one per survey in the order of `"las"`, each
   `.classes.bin` beside its `.json`. A link that names its own surveys (`&las=`) takes no classes.
4. **The view.**
   - Sidecars come with the surveys from the link, with the `.las` in "Open LiDAR" (`.classes.bin` and `.json`
     chosen alongside), or from "Open classes…" in the LiDAR group, which reads the open surveys again with
     the classes chosen. A sidecar is matched to its survey by name; a survey without one when others have
     them, a sidecar without its survey, a `.bin` whose length is not the survey's point count, counts in the
     `.json` that differ from the `.bin`'s, a code missing from the table, or two tables naming one code
     differently: each is an error naming the file, and nothing is loaded.
   - The worker carries each point's class byte through placing (points outside the city are dropped, the byte
     kept with its point) and tiling (shuffled with its point), and counts each tile's points by class.
   - A colour mode "Our classes", the default when the survey has sidecars (set for the visit, not stored); the
     legend lists each class present, its colour and its point count in the city, with a checkbox each: the
     class filter follows the sidecar's table instead of the survey's groups. The hidden codes are stored with
     the debug settings.
   - The class colours and shown flags are a 256 × 1 texture the vertex shader looks the class byte up in, so a
     colour or filter change uploads 1 KB and rebuilds nothing; a hidden class's points are moved out of the
     clip volume. The level of detail counts only shown classes toward the budget (each tile's per-class
     counts), so hiding classes keeps the shown ones' density.
   - Without sidecars the view is TASK-589's: the class shader code is compiled only for a survey with classes.
5. **Nothing else changes**: the project, the simulation, their hashes; the classifier's logic (TASK-590 works
   on `classify.ts` at the same time).

## Targets, fixed before code

| What | Measure | Target |
| --- | --- | --- |
| Classes shown | link with sidecars: points coloured by our classes, legend with counts matching the sidecar JSON | yes, counts exact |
| Filter | one checkbox per class present, toggling hides exactly that class | yes (test) |
| Index | class of each drawn point equals the sidecar byte at its LAS index, with points dropped outside the city | exact (unit test) |
| Timing | link: first points; recolour after switching colour mode | ≤ 30 s as TASK-589; recolour ≤ 100 ms main-thread task |
| Unchanged | without sidecars: TASK-589's behaviour and tests; hashes; TASK-585's views frame time | identical; within +10% |
| Sidecar cost | `sidecars.ts` time and size for the five surveys | report |

Measured headless on the dev server (High, D3D11, autumn foliage, Model city), with the TASK-587 Ithaca city and
the five surveys (7,088,099 points).

## Setup

Branch `task/591-lidar-class-view` from `task/589-lidar-link`. Push to it only; no merge, no pull request.
Nothing from `lidar-data/` and no image of Ithaca is committed.

## Build

- `src/importers/lidar/sidecar.ts` (new): the format, its parse and checks, the default ASPRS table, names.
- `bench/lidar/sidecars.ts` (new), `bench/lidar/classify-tiled.ts` (new, from `run.ts`), `bench/lidar/run.ts`,
  `bench/lidar/link.ts`, `dev/lidar/link.ts`, `dev/lidar/open.ts`.
- `src/render3d/lidar-points.ts`, `lidar-worker.ts`: the class byte through place and tile, the shader's table.
- `src/render/debug-settings.ts`: the colour "Our classes", the hidden codes.
- `src/ui/lighting-store.ts`, `src/ui/debug-section.tsx`, `src/ui/app.css`: sidecars matched, the legend.

## Tests

`tests/render3d/T591-lidar-classes.test.ts`: the sidecar parsed and each fault named; the class byte through
placing and tiling with dropped points equal to the sidecar's byte at the LAS index; the legend's counts; the
level of detail with hidden classes. `tests/dev/T589-lidar-link.test.ts`: the manifest's classes.
`tests/e2e/T591-lidar-classes.spec.ts` (light tier): the link with a tiny sidecar colours by our classes, shows
the legend with its counts, and a checkbox hides exactly its class.

## Results

Done 2026-12-21 on `task/591-lidar-class-view`, not merged. `bench/lidar/sidecars.ts` wrote the sidecars of the
five surveys and added them to `lidar-data/view.json`; on the dev server (`npm run dev -- --port 5185
--strictPort`) `http://localhost:5185/?city=lidar&debug&area=downtown` (or `bellesherman`, `cascadilla`,
`artsquad`, `fallcreek`, or no area) opens Ithaca with its points coloured by our classes, the legend beside them.
A link that names its own surveys (`&project=…&las=…`) opens them without classes, as TASK-589 did.

**The sidecars.** `lidar-data/classes/<name>.classes.bin` (a byte a point, the LAS file's order) and
`<name>.classes.json`:

```json
{
  "format": "cityflows-lidar-classes/1",
  "las": "<name>.las",
  "points": 1000,
  "source": { "classifier": "classify (TASK-580), tiled as bench/lidar/run.ts", "version": "<commit>", "sources": "<sha256>" },
  "table": [{ "code": 1, "key": "unresolved", "name": "Unresolved", "colour": "#9e9e9e" }, …],
  "counts": { "1": 100, "2": 900 }
}
```

`sources` is the SHA-256 of `classify.ts`, `classify-tiled.ts`, the city and the OSM extract the masks come from,
and the settings; `parent` (optional) is the ASPRS code to fall back to, as in TASK-590's table. The writer for
TASK-590's classes needs only `sidecarOf(las, codes, source, table)` and the two `writeFileSync`s of
`sidecars.ts`.

Measured headless (Playwright, 1280 × 800, High, D3D11, Model city, autumn foliage) with the TASK-587 city and the
five surveys (7,088,099 points). Other agents' benches and checks ran on the machine through most of the runs:
the city's 3D build, 92 s on a quiet machine, took 111 to 192 s in the loaded runs.

| What | Measure | Result | Target |
| --- | --- | --- | --- |
| Classes shown | the link with sidecars | the points coloured by our classes from the first frame (colour "Our classes"); the legend lists the nine classes present, each with its colour and points: Unresolved 659,862, Ground 3,249,485, Low vegetation 197,939, Medium vegetation 526,434, High vegetation 1,844,453, Building 589,045, Noise 9,836, Water 8,490, Bridge deck 2,555, each equal to the five `.json` counts summed (no point of these surveys lies outside the city) | yes, counts exact: met |
| Filter | a box a class present; one unticked | the nine boxes replace the survey's three groups; the e2e unticks Building roof (200 of 2,000 synthetic points): 1,800 drawn and no roof colour on screen; then Ground: 300; Building roof again: 500 and its colour back; the hidden codes stored (`[2]`). Unit: the level of detail counts the shown classes alone, hiding a class drops exactly its points | yes (test): met |
| Index | each drawn point's class against the sidecar's byte at its LAS index, a point in eleven outside the city | equal for all 5,454 kept points of the synthetic survey, after placing and after tiling (two copies, shuffled), the 546 outside dropped with their bytes; the tiles' class counts are the kept bytes' | exact: met |
| Timing, first points | navigation to the first frame with points | with sidecars 21.3, 21.7, 22.4 s on the quieter runs (TASK-589: 20.5 to 21.2); alternated with and without sidecars on the loaded machine: with 29.9, 31.0, 28.8, 28.6, 29.9 s, without 30.8, 29.4, 29.3, 29.4, 29.5 s | ≤ 30 s: met on a quiet machine; the sidecars add nothing measurable (10 more files, 7.1 MB, fetched with the surveys) |
| Timing, recolour | switching the colour mode (18 switches over three runs, all five surveys loaded, after the build) | the change's task 2.2 to 7.6 ms, and once 68 ms (loaded machine; a long task of 68 ms); the frame drawing it within two frames (19 to 32 ms, then 95 ms that once); nothing rebuilt: the mode is a uniform, a filter change a 1 KB texture | ≤ 100 ms: met |
| Unchanged, without sidecars | TASK-589's link and tests | the link with `&project=&las=`: colour "Height above ground", the survey's groups (Ground, Unclassified, Other), no legend; T585 and T589's tests pass unchanged | identical: met |
| Unchanged, hashes | simulation, the city's SHA-256 | 987723809 and bbe2a025cb83… with sidecars and without, as TASK-589's; `bench/lidar/view.ts look` (TASK-586 city): 987723809 and 5318775101e7… with the view on, off, off again; stepped 2560687127 both | identical: met |
| Unchanged, frame time | TASK-585's ten views (`view.ts look`, as TASK-589) | frame 16.67 ms view on and off (TASK-589: 16.68, 16.67); GPU 7.81 on, 7.47 off (7.72, 7.47); render call 1.69 on, 1.66 off (2.24, 1.71); points drawn identical in every view and the budget sweep | within +10%: met |
| Sidecar cost | `sidecars.ts` on the five surveys | 34.9 s in all (artsquad 12.2 s with the first run's start, Belle Sherman 0.7, Cascadilla 6.1, downtown 3.2, Fall Creek 12.8; `run.ts`'s classify step for Belle Sherman 0.49 s); 7.1 MB of `.bin` (a byte a point) and 7.6 kB of `.json` | report |

**The classes are `run.ts`'s.** Each area's class shares in its box, from the sidecar, equal TASK-587's
`lidar-data/out-587/<area>.json` (`classes` and `pointsInBox`) in all five areas.

**What the user sees.** The link opens as TASK-589's; the points come at about 21 s coloured by our classes:
roofs red, crowns dark green, lower vegetation lighter greens, ground brown; the LiDAR group lists the classes with
their swatches and counts, each with its box. In the close views (`lidar-data/591-*-close.png`) the red roof points
lie on the drawn roofs and the green crown points over and beside them; points over the roofs' edges where a crown
overhangs are vegetation, as they should be. "Survey class" (the former "Class") shows the survey's own groups.

**What was missed, or could be better.**

- Nothing against the targets on a quiet machine. On the loaded machine the first points came at 28.6 to 31.0 s
  with or without sidecars (one run over 30 s, with sidecars; without, 30.8 s once): the load, not the sidecars.
- A hidden class's points still pass through the vertex shader (moved out of view there): hiding most classes
  draws the rest at their full density, so up to every point of the tiles in view is processed. The frame time
  stayed at 16.7 ms; a survey many times larger would want the runs split by class, at the cost of more draw calls.
- Classes of TASK-590 that its table has and the survey lacks are not listed (the legend shows the classes
  present); the crown id TASK-590 gives each point is not in the byte and not shown.

**Deviations.** The writer is `bench/lidar/sidecars.ts` (decision 2: TASK-590 adds a `bench/lidar/classes.ts`).
The e2e is a third test in `tests/e2e/T589-lidar-link.spec.ts`, which already serves the link's files, rather than a
`T591` spec. Extra files: `bench/lidar/classify-tiled.ts` (moved from `run.ts`), `bench/lidar/run.ts` (calls it),
`src/ui/app.css` (the legend's counts), `tests/dev/T589-lidar-link.test.ts`.

**Tests.** `tests/render3d/T591-lidar-classes.test.ts` (9 tests): the sidecar written and read back, its `.bin`
checked against the `.json` and the survey, each fault named; class files paired with surveys and each missing
one named; tables merged, a conflict named; the byte at each point's LAS index through placing and tiling with
dropped points; the tiles' class counts; nothing of it without a sidecar; the level of detail with hidden
classes; the shader's table (colours, shown flags, "Our classes" only with classes).
`tests/dev/T589-lidar-link.test.ts`: the manifest's classes, none for the link's own surveys, malformed lists
named. `tests/e2e/T589-lidar-link.spec.ts` "T591 …" (light tier, 2.2 to 2.4 s): the link with a tiny sidecar
colours by our classes, the legend counts the points in the city (not the 10 outside), each box hides exactly its
class; "Open classes…" reads the survey again with other class files (every point a roof: one box, 2,000).

**Checks.** `npm run check` passes (502 test files, 3,773 tests passed, 5 skipped); `test:city` 115 files, 589
passed, 9 skipped; `test:traffic:light` 5 passed and 1 expected fail; `test:e2e:light` 91 passed, 1 skipped,
2 failed: `gate1-save` (the known flake) and T585, which timed out in its first step, `openOsm` on a small OSM city,
before any LiDAR file is opened: the opening hang TASK-589 recorded. T585 and T589's specs repeated four times
gave the same hang once in four on this branch and once in four on `task/589-lidar-link` (line 39 both times);
every other run of them passed, T591's test 6 of 6.

**Screenshots** (Model city, High, autumn foliage; not committed): `lidar-data/591-downtown-area.png`,
`lidar-data/591-downtown-close.png`, `lidar-data/591-bellesherman-area.png`, `lidar-data/591-bellesherman-close.png`
(each with the legend in view; "area" the link's close oblique, "close" 16 px/m, pitch 58°, over roofs and crowns).
