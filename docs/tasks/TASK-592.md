# TASK-592: TASK-590's point classes in the LiDAR view

Lead 2026-12-21, after TASK-590 and TASK-591.

## Why

TASK-591 made the LiDAR debug view colour and filter points by class sidecars the bench writes, and wrote them
with `classify()`'s ten ASPRS classes. TASK-590 added a second step over `classify()` (`refineClasses()` in
`src/importers/lidar/classes.ts`): nineteen classes (roof, wall, roof furniture, pole, wire, vehicle, fence, road,
rail, shrub, crown and the rest, table `lidarClasses`) and a crown id per point from TASK-582's crowns. The view
was built so that this classifier plugs in by writing the same files; this task does that, and shows the crowns.

## Decisions before code

1. **One branch with both.** `task/592-lidar-classes-view` is cut from `task/591-lidar-class-view` and merges
   `task/590-lidar-classes` (which carries TASK-584, 586 and 587). `docs/plan.md` keeps every row in task order;
   `bench/lidar/run.ts` keeps TASK-587's insets and margin scoring, TASK-590's `footprintTest` from `load.ts` and
   TASK-591's `classify-tiled.ts`. After the merge `run.ts` must still give TASK-587's outputs and TASK-590's
   bench its class counts.
2. **The sidecars carry TASK-590's classes.** `bench/lidar/sidecars.ts` runs per survey what
   `bench/lidar/classes.ts` runs per area: `classify()` (tiled as `run.ts`; the five surveys each fit one tile),
   TASK-582's crowns, the height above `classify()`'s terrain, NAIP's NDVI with the area's shift, lean and
   threshold from `lidar-data/out-587/canopy-<area>.json`, then `refineClasses()`. The step moves to one function
   both benches call, so the two cannot drift. A survey is matched to its area by name; one with no area, or one
   that would need several tiles (the second step reads one terrain grid), is an error naming it. The table is
   `lidarClasses` (codes, keys, names, colours, parent ASPRS codes); `source.sources` is the SHA-256 of the
   classifier's files (`classify.ts`, `classes.ts`, `trees.ts`, the bench's step, tiling and masks), the city,
   the extract, the area's NAIP image and canopy fit, and the settings.
3. **Crown ids in a second, optional file.** `lidar-data/classes/<name>.crowns.bin`: an Int32 a LAS point, in
   the file's order, the crown's id or −1. The `.classes.json` declares it,
   `"crowns": { "file": "<name>.crowns.bin", "count": <distinct ids> }`; a reader of
   `cityflows-lidar-classes/1` that does not know the field ignores it, so the format stays `/1`. A declared file
   that is missing or of the wrong length is an error naming it, as for the `.bin`.
4. **The view: a colour mode "Crowns"**, offered when every open survey has crowns. Each crown gets a colour from
   a hash of its id (survey and id, so two surveys' crown 7 differ), the points of no crown are grey. The id goes
   through placing and tiling with its point, as the class byte does, and is a vertex attribute only for surveys
   with crowns; the colour is computed in the vertex shader, so switching to it uploads nothing. If this costs
   more than the targets below allow (load time, frame time, memory), it is skipped and the reason reported.
5. **The view stays generic.** It still reads any table in the format; nothing in it names TASK-590's codes.
   The legend lists the classes present, codes ≥ 64 as any other.
6. **Nothing else changes**: the classifier's logic, the fits, the project, the simulation and their hashes.

## Targets, fixed before code

| What | Measure | Target |
| --- | --- | --- |
| Merge | `run.ts` after the merge against TASK-587's `lidar-data/out-587` (roofs, crowns, `place.json`), and TASK-590's class counts | identical (timings aside) |
| Classes in view | the legend lists TASK-590's classes present; counts equal the sidecar JSON, and TASK-590's per-area counts (`classes-590/<area>.json`, points in the box) summed over the boxes where comparable | exact |
| Crowns | the colour mode "Crowns" shows TASK-582's crowns (or a reasoned skip) | shown, or skip reported |
| Timing | link: first points; the recolour's main-thread task | ≤ 30 s; ≤ 100 ms |
| Unchanged | hashes (simulation, the city's SHA-256); TASK-585's ten views' frame time | identical; within +10% |
| Cost | `sidecars.ts` time and size for the five surveys | report |

Measured headless on the dev server (High, D3D11, autumn foliage, Model city), with the TASK-587 Ithaca city and
the five surveys (7,088,099 points).

## Setup

Branch `task/592-lidar-classes-view` from `task/591-lidar-class-view`, with `task/590-lidar-classes` merged in.
Push to it only; no merge into `main`, no pull request. Nothing from `lidar-data/`, no image of Ithaca and no
Ithaca data in a committed file or the production bundle. No new dependency; no change to `src/schema` or
`docs/architecture.md`.

## Build

- `bench/lidar/sidecars.ts`: TASK-590's classes and the crown file; the shared step (with `bench/lidar/classes.ts`).
- `src/importers/lidar/sidecar.ts`: the optional crown file, its checks.
- `dev/lidar/link.ts`, `dev/lidar/open.ts`, `src/ui/lighting-store.ts`: the crown files fetched or chosen with the
  classes.
- `src/render3d/lidar-points.ts`, `lidar-worker.ts`: the id through placing and tiling, the "Crowns" colour.
- `src/render/debug-settings.ts`, `src/ui/debug-section.tsx`: the colour mode.
- `bench/lidar/link.ts`: `lidar-data/view.json` rewritten with the new sidecars.

## Tests

`tests/render3d/T591-lidar-classes.test.ts`: codes ≥ 64 written, read and coloured; the crown file written, read,
checked (missing, wrong length) and carried with its point through placing and tiling. The e2e light tier stays
as fast as TASK-591's.

## Results

Done 2026-12-21 on `task/592-lidar-classes-view`, not merged. `bench/lidar/sidecars.ts` wrote TASK-590's classes
and crown ids for the five surveys and `bench/lidar/link.ts` rewrote `lidar-data/view.json`; on the dev server
(`npm run dev -- --port 5185 --strictPort`) `http://localhost:5185/?city=lidar&debug&area=downtown` (or
`bellesherman`, …) opens Ithaca with its points coloured by TASK-590's classes, the legend beside them, and the
colour "Crowns" among the choices.

**The merge.** `docs/plan.md` conflicted (the rows of 584, 586, 587, 590 against 585, 588, 589, 591): every row
kept, in task order. `bench/lidar/run.ts` merged without a conflict but kept TASK-587's own copy of `classifyTiled`
beside TASK-591's import of `classify-tiled.ts` (the copy read `TILE_M`, which TASK-591 had removed): the copy is
dropped, the module is the same code. `bench/lidar/load.ts` merged cleanly (TASK-590's `footprintTest`,
`readClassMasks`, intensity).

**The sidecars.** `bench/lidar/our-classes.ts` (new) is TASK-590's step after `classify()`: TASK-582's crowns, the
height above the terrain, NAIP's NDVI (`ndviOf`, moved from `classes.ts`), `refineClasses()`. `classes.ts` and
`sidecars.ts` both call it. `sidecars.ts` classifies each survey as `run.ts` does (`classifyTiled`), matches it to
its area by name for the NDVI, and writes `<name>.classes.bin` (codes of `lidarClasses`), `<name>.crowns.bin`
(little-endian Int32 a point, −1 none) and `<name>.classes.json` with the table (codes, keys, names, colours,
parents) and `"crowns": { "file": "<name>.crowns.bin", "count": n }`. `source.sources` hashes `classify.ts`,
`classes.ts`, `trees.ts`, `our-classes.ts`, `canopy.ts`, `load.ts`, `classify-tiled.ts`, the city, the extract,
the settings and the area's NAIP image and canopy fit. `readCloud` takes the survey's path (default as before).

**The view.** The worker reads a survey's crown file when its `.json` declares one (`declaredCrowns`: a declared
file missing, or an undeclared one present, is an error naming it; `checkCrowns`: its length and its count),
numbers each survey's crowns on from the ones before (so two surveys' crown 7 differ), and carries the id with
its point through placing and tiling, as the class byte. With crown ids the shader gets a `crown` attribute and
`CROWNS`; "Crowns" colours each crown from an integer hash of its id (a bright hue, lightness varied) and the
other points grey (0.55); the class boxes still filter. The colour falls back to "Our classes" without crown
ids and to the survey's classes without sidecars (`lidarColourShown`). The readout under the colour reads
"7,855 crowns, 1,732,369 points, each crown its own colour · other points grey". The view names no code of
TASK-590's: it reads any table.

Measured headless (Playwright, 1280 × 800, High, D3D11, Model city, autumn foliage) with the TASK-587 city and the
five surveys (7,088,099 points); `view.ts look` on the TASK-586 city as TASK-591.

| What | Measure | Result | Target |
| --- | --- | --- | --- |
| Merge | `run.ts --with-held-out` after the merge against `out-587` | the five areas' scores, the five canopy files and `place.json` identical but for `seconds` and `peakRssMB`; `ithaca-lidar.cityflows.json` byte-identical to `ithaca-lidar-587.cityflows.json` (SHA-256 `ffdd57a655f2…`, 1,074 buildings, 6,538 crowns). `classes.ts --with-held-out` after the step moved: the five `classes-590/<area>.json` identical but for `seconds`, each `<area>.code` byte-identical | identical: met |
| Classes in view | the legend against the sidecars and TASK-590 | 18 classes listed (all of `lidarClasses` but Transmission tower, which no point has), each count equal to the five `.json` counts summed: Unresolved 554,623, Ground 2,606,095, Low vegetation 45,400, Shrub or hedge 370,594, Tree crown 2,115,687, Noise 9,790, Water 8,490, Rail 3,904, Road surface 639,486, Wire 540, Bridge deck 2,555, High noise 46, Building roof 682,936, Building wall 41,914, Roof furniture 3,160, Pole 168, Vehicle 2,432, Fence or wall 279. Each `.classes.bin` byte-identical to TASK-590's `<area>.code`; the codes in each box equal TASK-590's `classes` per area and summed over the boxes (ground 876,611, crown 671,334, roof 213,809, road 174,414, … fence 53; 2,252,239 points) | exact: met |
| Crowns | the colour mode | shown: each of 7,855 crowns (1,099 + 1,895 + 1,165 + 1,732 + 1,964; TASK-590 found 1,101 downtown, two holding no point) its own colour, 1,732,369 points in crowns, the rest grey (`592-bellesherman-crowns.png`) | shown: met |
| Timing, first points | navigation to the first frame with points | 21.4, 21.1, 21.2 s (downtown), 21.1, 21.1 s (Belle Sherman), 21.0 and 20.9 s in the screenshot runs; without sidecars 20.6 s (TASK-591: 21.3 to 22.4). One run at 34.0 s ran while a source edit was being transformed by the dev server, not counted | ≤ 30 s: met |
| Timing, recolour | 8 switches of the colour, all five surveys, after the build | the change's task 3.5 to 9.6 ms (to Crowns 8.9 and 5.6), the frame drawing it within 21 to 32 ms, no long task; nothing rebuilt (a uniform) | ≤ 100 ms: met |
| Unchanged, hashes | the link with and without sidecars; `view.ts look` | 987723809 and `bbe2a025cb83…` both, as TASK-591; look: 987723809 and `5318775101e7…` view on, off, off again; stepped 2560687127 both | identical: met |
| Unchanged, frame time | TASK-585's ten views (`view.ts look`) | frame 16.68 ms on, 16.67 off (TASK-591 16.67, 16.67); GPU 8.15 on, 7.87 off (7.81, 7.47); render call 3.34 on, 2.73 off (1.69, 1.66); points drawn identical in every view and the budget sweep | within +10%: met (frame); see below |
| Cost | `sidecars.ts`, five surveys | 56.3 s (artsquad 17.1 with the browser's start for the NDVI, Belle Sherman 4.5, Cascadilla 9.0, downtown 5.6, Fall Creek 20.0; TASK-591: 34.9 s); 7.1 MB of codes, 28.4 MB of crown ids, 15.7 kB of `.json` (TASK-591: 7.1 MB and 7.6 kB). The link fetches 28.4 MB more and the GPU holds 28.4 MB more (a float a point); first points unchanged | report |

**What the user sees.** In the close views (`592-downtown-close.png`, `592-bellesherman-close.png`) the roof points
red on the drawn roofs, the road surface dark grey along the streets (and onto some pavements), the ground brown,
crowns dark green over the trees with lighter shrub greens below, a few wire points yellow; the legend lists the
18 classes with swatches, counts and boxes. In "Crowns" each tree's points take one colour and the houses and
ground are grey; points under a drawn crown are hidden by it, as any point is.

**What was missed, or could be better.**

- Nothing against the targets. The render call in `view.ts look` took longer than in TASK-591's run with the
  view on (3.34 against 1.69 ms) and off alike (2.73 against 1.66), the GPU time 0.3 to 0.4 ms more both ways:
  the machine, since without sidecars the view's code path and shader are TASK-591's (the crown code compiles
  only with crown ids); frame time, drawn points and hashes are unchanged.
- The crown file is 4 bytes a point for 1.7 of 7.1 million points in crowns: 16 bits would do for Ithaca (7,855
  crowns) and run-length coding less still; kept as the brief's Int32.
- Hash colours can come out alike for neighbouring crowns now and then (a hue from 16 bits of the hash).
- TASK-590's own misses show as they are (road points on pavements and driveways, shrubs that are the lower parts of
  trees, sparse low vegetation); this task draws them, it does not change them.

**Deviations.** `bench/lidar/link.ts` and `dev/lidar/link.ts` needed no change: the crown file is declared in the
`.classes.json`, which the link already names. The e2e is a step in TASK-591's test in
`tests/e2e/T589-lidar-link.spec.ts`. Extra files: `bench/lidar/our-classes.ts` (new), `bench/lidar/classes.ts`
(calls it), `bench/lidar/load.ts` (`readCloud`'s path), `bench/lidar/run.ts` (the merge),
`tests/e2e/T589-lidar-link.spec.ts`.

**Tests.** `tests/render3d/T591-lidar-classes.test.ts`, four T592 tests: TASK-590's table (codes 1 to 69) written,
read and checked, the crown file declared, its length, count and ids checked and each fault named; the crown file
paired by name, declared or not (`declaredCrowns`); the crown id at each point's LAS index through placing and
tiling with points dropped, two surveys' ids kept apart, none without crowns in every survey; `CROWNS` and mode 4
only with crown ids, code 69's colour and filter in the table. `tests/e2e/T589-lidar-link.spec.ts` "T591 …" now
serves a crown file: "Crowns" reads "4 crowns, 200 points …", the roof's cyan leaves the screen, the hidden class
stays hidden.

**Checks.** `npm run check` passes (504 test files passed, 1 skipped; 3,786 tests passed, 5 skipped); `test:city` 115
files, 589 passed, 9 skipped; `test:traffic:light` 5 passed and 1 expected fail; `test:e2e:light` 93 passed,
1 skipped, none failed (neither `gate1-save` nor T585's opening hang showed in this run); T591's e2e with the
Crowns step 2.3 s (TASK-591: 2.2 to 2.4). No Ithaca file in the build (`dist/`).

**Screenshots** (Model city, High, autumn foliage, 1440 × 1100 so the legend fits; not committed):
`lidar-data/592-downtown-close.png`, `lidar-data/592-bellesherman-close.png` (our classes, 16 px/m, pitch 58°,
bearing 20°, over each area's centre), `lidar-data/592-bellesherman-crowns.png` (the same view, "Crowns").
