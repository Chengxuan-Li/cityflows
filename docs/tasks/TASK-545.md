# TASK-545 — Specimen city: the Model city's visual language

Status: in progress 2026-12-15 on `task/545-specimen`, branched from `task/543-facades` (Claude subagent for the
lead; `origin/main` merged in after PR 155, `task/544-roof-and-apartments` merged in at `380bd9e6`); owner request of 2026-12-15 (a "visual language" map of how the Model city style turns a building's inputs into
its look). Runs beside TASK-543 (facades, PR 155) and TASK-544 (apartments, PV, green roofs, rooftop plant,
balconies), and takes up their rules as they land.

**Goal.** A hypothetical specimen town per roofing region, in which every building is a real specimen drawn by the
real app in the Model city style (`model`), labelled with what the rules chose for it: the region package, the
building's use, its guessed age band, its street storey, its walls, its roof shape and finish, and what stands on the
roof. The labels and the relation charts come from calling the rule functions in `src/render3d` on each specimen's
inputs, so the legend is always true to the code.

## In scope

- `dev/specimen/specimen.ts` (new): the towns. A grid of plots along east-west streets, one row per use (detached
  house, terraced houses, a small `building=residential` block, perimeter-block apartments, a modern apartment block,
  mixed use with shops, office, big-box retail, industrial shed, warehouse) and one column per age band or shape
  variant (old, post-war, modern; smaller and lower; larger and taller; a mapped pitched `roof:shape`;
  `roof:shape=flat`; mapped `building:material`, `building:colour`, `roof:material`, `roof:colour`). Written as OSM XML
  at a real location per region and read by the app's own importer (`importOsm`), so the specimen carries only what
  the city data carries. The age columns move a building by at most 1 m, in 10 cm steps, until `ageOf` gives the
  column's band; a band no step reaches is reported, not forced. With TASK-544: a row of new apartment blocks whose
  plots are nudged until each shows its cell's look (the four facades, a penthouse, tall windows throughout, a green
  roof, staggered deep balconies), and a large office row for the rooftop plant.
- `dev/specimen/rules.ts`, `dev/specimen/labels.ts` (new): each specimen's facts from `outlineFacts`, `wallStyle`
  (read back as the shader gets it), `roofRegion`, `guessRoof`, `sawtoothOf`, `modelRoof`, `roofFinish`,
  `roofAccessories` and `rooftopProps`, and TASK-544's `apartmentStyleOf`, `penthouseOf`, `balconyStyleOf`,
  `balconyPlan`, `greenRoofOf`, `largePlantOf`, `solarShare` and `guessedRoofs`' roof info; the relation data (each
  row's base specimen over 400 seeds).
- `dev/specimen/open.ts` (new) and `src/main.tsx`: `?city=specimen-<region>` (tile, slate, shingle, neutral) in dev
  and test builds only, and `window.cityflowsSpecimen` for the board renderer (its labels, relations, and the trees
  off for the close row views). Not in the city list, the landing page,
  or a production build.
- `src/render3d/context.ts`: `outlineFacts` and `footprint` exported (no change in behaviour), so the labels read a
  building exactly as the scene does.
- `dev/specimen/boards.mjs` (new): the board renderer (Playwright against a test build): `board-<region>.png`,
  `rows-<region>.png`, `relations-<region>.png`, and `board-tile-night.png`.
- `tests/dev/specimen.test.ts` (new): the generator is deterministic; each town resolves to its region; the age
  columns reach their bands wherever the rules allow; every new-flats cell is reached and shows its look.

## Out of scope

- The rule files (`roof-finish.ts`, `facade-style.ts`, `guessed-roofs.ts`, `roof-accessories.ts`, and TASK-544's new
  ones): read, never changed here. `src/schema` and `docs/architecture.md` do not change.
- The board images: written to `boards/` in the worktree, not committed.

## Acceptance

1. `?city=specimen-<region>` opens the town in a test build (`npm run build -- --mode test`) and in `npm run dev`; a
   production build carries none of it.
2. Every label on the boards comes from the rule functions on the imported building; the relation chart's shares
   from the same functions over seeds.
3. The specimen changes no bundled city's hash (`npm run test:city`); `npm run check` and `test:e2e:light` pass.
4. After TASK-544 lands, its dimensions (apartment kinds, PV share, green roofs, rooftop plant, balconies) are added
   to the grid and labels and the boards rendered again into `boards/v2/`.

## Results

Boards (not committed; in the worktree's `boards/`): `boards/` from the TASK-543 rules; `boards/v2/` with TASK-544
merged at `380bd9e6` (a new-flats row with eight cells and a large office row). Each has `board-<region>.png`,
`rows-<region>.png`, `relations-<region>.png` for tile, slate, shingle, neutral, and `board-tile-night.png`.

What the rules cannot produce, as the specimens show:

- Houses and terraces are never new (`ageOf`: 60 % old, 40 % post-war unless mapped glass); sheds and warehouses
  have no age band.
- A one-storey building (under 4 m) never gets a guessed roof; a small one-storey box keeps a bare flat roof.
- `roof:material` or `roof:colour` without `roof:shape` imports as a flat roof, so the building gets no guessed roof
  and counts as flat-roofed for its age.
- Sawtooth slopes are ribbed metal even under a mapped `roof:material`.
- Apartments, offices and retail never get guessed pitched roofs; `building=residential` does, and with TASK-544 a
  new `residential` block can get the new-flats facade under a guessed gabled roof (the facade rule does not know the
  guess; a penthouse wins over the guessed roof).
- Courtyard blocks never get a guessed roof or a penthouse.
- Retail gets the office facade kinds (ribbon, stone).
- Flat roofs under 6 m (4 m for sheds and big boxes) get no props, plant or PV.
- The specimen plots are spread out (built share under 0.4), so the dense-centre effects do not show.
