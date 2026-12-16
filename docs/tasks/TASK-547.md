# TASK-547 — Building lab: footprints, inputs and stocks through the Model city rules

Status: built 2026-12-15 on `task/547-building-lab`, branched from `main` at `34699e02` (Claude subagent for the
lead); owner request of 2026-12-15 ("a site for me to visualize and test the variations of the building"). Runs beside
TASK-546 (rule gaps), which changes the rule files this task only reads.

**Goal.** A page in the app where the owner makes a building, or a whole stock of them, and sees it drawn by the real
app in the Model city style (`model`) with what the rules chose for it. The buildings are written as OSM XML at the
region's real place (TASK-545's specimen places) and read by the app's own importer, so they carry only what city data
carries; the panel calls the rule functions on the imported buildings, so it is always true to the code.

## In scope

- `src/ui/lab/footprints.ts` (new): the footprint generators: rectangle; L, T, U and H with arm widths; courtyard ring
  with its hole; trapezoid or skewed parallelogram; wedge (a corner-lot triangle); irregular polygon (corners, radius
  and angle jitter, seed); stepped row (units with jittered widths and depths); curved block (an arc). Shared: width,
  depth, rotation, free angles (0 keeps right angles), notch or chamfer. Every outline is checked: no crossings, outer
  ring anticlockwise, holes clockwise and inside.
- `src/ui/lab/real.ts`, `dev/lab/real-footprints.ts` and `fixtures/lab/real-footprints.json` (new): 1,215 real outlines
  sampled from the bundled extracts (Freiburg, Munich, Lübeck, York, Philadelphia) by building type and area band,
  each with its city and OSM id, mapped levels, height and roof shape. Only buildings with walls: canopies
  (`building=roof`), carports, ships, bridges and ruins are left out; churches, schools, hotels, stations and other
  special buildings form the class Other (lead, 2026-12-15).
- `src/ui/lab/settings.ts` (new): the settings, their defaults and ranges, and the address (`?lab=buildings&s=`, the
  difference from the defaults as base64url JSON; every field checked on the way in).
- `src/ui/lab/town.ts`, `src/ui/lab/import.ts` (new): the town (a single building on an open plot or among dense
  neighbours, or a stock grid with shape and use mixes, size and height ranges, irregularity, spacing and a sweep per
  axis) as OSM XML at the region's place; read by the importer.
- `src/ui/lab/facts.ts` (new): what the rules chose, through `dev/specimen/rules.ts` and `labels.ts` (TASK-545), and
  the stock summary.
- `src/ui/lab/lab.tsx`, `lab.css`, `route.ts` (new): the page: Single and Stock modes, the controls, the results panel,
  camera presets (overview, street, top), day, evening and night, a trees switch, copy link and reset. The town is
  rebuilt 300 ms after a change, read in the import wizard's worker and opened by the app; the camera stays.
- `src/main.tsx`, `index.html`: `?lab=buildings` opens the lab, a chunk of its own fetched only there, in every build;
  not linked from the front page or the city list.
- `src/ui/view3d.ts` (new) and `src/ui/map-view.tsx`: the map's 3D view, for the lab's camera.
- `dev/specimen/labels.ts`: four helpers exported.
- `tests/dev/lab.test.ts`, `tests/e2e/T547-building-lab.spec.ts` (new).

## Out of scope

- The rule files (`facade-style.ts`, `roof-finish.ts`, `guessed-roofs.ts`, `roof-accessories.ts`, `rooftops.ts`,
  `balconies.ts`, `context.ts`): read, never changed. `src/schema` and `docs/architecture.md` do not change.
- `start_date`: no rule reads it, so the lab offers no control for it; the panel says the age band is guessed.
- The specimen route stays in dev and test builds only.

## Acceptance

1. `?lab=buildings` opens the lab in dev, test and production builds; the app's eager chunks grow by the lazy-import
   stub only.
2. Every generator gives valid outlines over its whole range and the same outline for the same seed; the real outlines
   are valid; every building of every shape imports.
3. The panel and the stock summary come from the rule functions on the imported buildings.
4. The settings survive the address; the camera stays when the town is rebuilt; the light changes the scene only for
   the visit, the interface switch the interface only.
5. No bundled city's hash changes; `npm run check`, `test:city`, `test:traffic:light` and `test:e2e:light` pass.

## Results

- Screenshots (not committed) in `D:/cityflows-wt/547-shots`.
- Timing: a single building imports in about 70 ms and its facts take 10 ms; a 144-building stock imports in 330 ms
  (in the worker) and its facts take 50 ms. A rebuild, debounce to drawn, takes about 2 s.
- Bundle (production build): the app's eager JavaScript (`main` and the chunks it imports statically) 2,006,487 bytes
  (644,538 gzip) before and 2,007,671 bytes (645,681 gzip) after, +1.2 kB: the lazy-import stub and the chunk links.
  Rolldown now keeps the modules the app shares with the lab in a chunk of their own (`controls`, 169 kB), so `main`
  itself shrinks from 1,286,935 to 1,118,751 bytes; the app loads both at start, as before. The lab chunk is 270 kB
  (the real outlines 237 kB of it) and its CSS 3.6 kB; the rule modules it shares with the 3D scene split from the
  scene's chunk into one the scene loads with it (1,423,680 bytes before, 1,426,825 in two chunks after). A first
  version called the importer on the main thread and grew the eager chunks by 11 kB (the importer's share of the bus-
  stop and junction-group modules); the lab now reads its town in the import wizard's worker.
- Dev server: two `403 Forbidden` responses (the Arimo `woff2` files under `/@fs/D:/cityflows/node_modules/`) and
  `Uncaught (in promise) NetworkError` from the `document.fonts.load` calls that wait for them. The worktree's
  `node_modules` is a junction to `D:/cityflows/node_modules`, outside the root Vite serves files from, so Vite refuses
  the fonts. The app at `?city=grid5x5` and `?city=freiburg` shows the same four errors on the same server; test and
  production builds bundle the fonts and show none. The lab's own font warm-up is gone; the lab now shows the two
  from the 2D and 3D label layers.
