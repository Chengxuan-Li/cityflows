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
