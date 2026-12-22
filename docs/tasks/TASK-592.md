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

(after the work)
