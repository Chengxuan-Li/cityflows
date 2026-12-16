# TASK-552 — The penthouse roof in daylight, and garage doors

Status: built 2026-12-16 on `task/552-roof-doors`, on top of TASK-546 (PR 158, `task/546-rule-gaps` `f61a863c`, not yet
merged) (Claude subagent for the lead). Two owner-approved follow-ups to TASK-546 in the Model city.

**Goal.** (1) The penthouse's own roof reads as the mid or dark finish TASK-546 meant (gravel, bitumen, a dark
membrane, or green) in the Model city in sunshine, not as light tan, in the style's soft model palette. (2) Garages get
doors on the wall a car drives in by, sized to the building, one per bay on a row of garages, none where no door
fits; by rules on the footprint and its access, no per-id lists.

## In scope

- `src/render3d/roof-finish.ts` (`penthouseRoofFinish`'s colours).
- `src/render3d/garage-doors.ts` (new): `garageDoorPlan` (the rules, pure) and `garageDoors` (instanced boxes).
- `src/render3d/scene.ts`: the doors among the Model city's extras, beside the balconies.
- `dev/specimen/labels.ts`, `dev/specimen/boards.mjs`: a garage's doors on its label; `dev/specimen/specimen.ts`: a
  row of garages (single, double, a row, back to back, too shallow, too low) after the outbuildings, cells with their
  own footprint (`SpecimenCell.size`).
- Tests: `tests/render/V552-roof-doors.test.ts`.

## Out of scope

- `src/schema`, `docs/architecture.md`, the importer, the traffic simulation: unchanged.
- Every style but the Model city.

## Acceptance

1. The penthouse roof reads mid or dark in daylight; the cause found and named.
2. Garage doors: on a street- or driveway-facing wall, single about 2.5 m wide, double about 5 m, 2.0 to 2.25 m
   high; one per bay on a row; none on garages too small or too low for a door; rules only.
3. Other styles byte-identical; exports additive; no schema change; no city hash changes; GPU cost small.
4. `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light` green.

## Results

**1. The penthouse roof.** Cause: TASK-546 gave the penthouse's own roof the right finishes (gravel, bitumen, a dark
membrane, never the pale one) but mid-grey colours (gravel `0x7f7b75`). A flat roof faces the sun squarely; the Model
city lights a sunlit face with its high-range sun (about 2.8 times) through the AgX tone curve and the warm grade, which
lift a mid grey on it to a light tan: the gravel drew as `#9e8774` (luma 139) in sunshine, as light as the pavement
(`#a18c79`, 143). Fix (`roof-finish.ts`, `penthouseRoofs` only): dark basalt chippings and cool dark greys, so they
read mid and dark grey after the grade; bitumen stays the darkest. Measured top-down in the tile specimen town, Model
city, day mode, clear, Balanced:

| Finish | Before | After |
|---|---|---|
| Gravel (45% of bare penthouse roofs) | `#9e8774` luma 139 | `#796a5f` luma 108 |
| Bitumen | `#5e4e44` luma 81 | `#4f433b` luma 69 |
| Membrane | `#77685d` luma 106 | `#60544c` luma 86 |

(At a fixed June 13:00 sun: gravel 120, bitumen 80, membrane 98.) Warm, soft greys, not near-black; the main flat
roofs' finishes are unchanged, and the penthouse roof now reads clearly darker than the roof it stands on.

**2. Garage doors** (`garage-doors.ts`; Model city only, among its extras like the balconies, built within 400 m of the
camera target). Rules, on the footprint and its access, no per-id lists:

- Only `building=garage` and `building=garages` (and their parts). A door is 2.25 m tall, lower to leave a 0.4 m lintel
  under the eaves; under 2 m, no door (walls under 2.4 m).
- Door walls: straight walls (segments bending under 3° merged) with at least one 2.6 m bay along them
  (`floor((L - 0.2) / 2.6)` bays) and a car's 4 m of garage behind them, whose doors would not open into another
  building (a point 0.4 m out inside another outline). None qualifies: no door (a 3.6 × 3.6 m garage, a 2.4 m wide one).
- Which wall: for a row, the one with the most bays; then the one nearest a road (its middle, 1 m out; within half a
  metre is a tie; roads beyond 60 m do not count), then the deeper, then ring order. A row two garages deep (10 m or
  more) also takes doors on the opposite wall with as many bays (back to back).
- Kind by a hash of the building's seed: sectional (horizontal panels) on 50% of garages in tile and neutral regions,
  40% slate, 90% shingle (North America), and 0.4 times that on rows (lock-ups keep up-and-over doors); else
  up-and-over (vertical ribs, a handle).
- Size: one door per bay, 2.5 m wide (less on a short bay, 0.45 m of pier), centred in its bay; a single garage with two
  bays and a sectional door takes one door 5 m wide (or the wall less 0.6 m). Colours: sectional mostly white, some
  anthracite, grey, timber-look; up-and-over white, cream, brown, green, oxide red, blue-grey, galvanised; on a row each
  door its own colour (owners paint their own).
- Drawn as two thin boxes per door (a dark reveal 0.06 m larger, the leaf 0.03 m proud, a 64 × 128 panel texture per
  kind): three instanced meshes in all, only when a door is in range.

Real towns (all their garages, `garageDoorPlan` over the bundled cities):

| City | Garages (rows) | With doors | Doors | Sectional / up-and-over | No door: too low / no wall |
|---|---|---|---|---|---|
| Freiburg | 36 (12) | 34 | 100 | 11 / 23 | 1 / 1 |
| Munich | 46 (31) | 45 | 164 | 13 / 32 | 0 / 1 |
| Philadelphia | 2 (0) | 2 | 3 | 1 / 1 | 0 / 0 |
| York | 35 (25) | 30 | 150 | 3 / 27 | 0 / 5 |
| Lübeck | 25 (11) | 24 | 86 | 13 / 11 | 0 / 1 |

Specimen row (tile): single 3 × 6 m one door 2.5 m; double 6 × 6 m one sectional 5 m or two up-and-over; row 18 × 6 m six
doors toward the street; back to back 15 × 12 m five and five; 3.6 × 3.6 m and a 2.2 m tall garage none.

**Checks.**

- Other styles: the 15 views of TASK-544/546 (Standard, diorama, line, low-poly, cartoon × Munich industrial, Freiburg
  homes, Philadelphia close), test-mode builds of `f61a863c` and this branch, byte-identical.
- No importer, schema or `docs/architecture.md` change; no city hash re-pin. Exports additive (`garage-doors.ts`'s
  exports; `SpecimenLabel.doors`, `SpecimenCell.size` in dev).
- GPU: at most three more draw calls with Model city extras in range (Munich's largest garage court: 74 doors, 148
  instances, boxes of 12 triangles); not benched further.
- `tests/render/V552-roof-doors.test.ts` (12 tests): penthouse colours mid or dark and darker than the main flat roofs;
  door toward the road on either side, on rotated footprints; double bays; a row's doors along its long wall and
  back to back; doors within their walls; none on small, narrow, low garages or sheds; a blocked wall moves the door;
  deterministic; the scene builder's instances on the wall face; only the Model city has the extras.
- `npm run check` green (433 files, 3,179 tests; again after merging `main`); `test:city` 105 files, 500 passed,
  8 skipped; `test:traffic:light` 5 passed, 1 expected fail; `test:e2e:light` 85 passed, 1 skipped, 1 failed:
  gate1-save, the known flake (TASK-540: fails on `main` about two runs in five; a 2D editor save, no changed file in
  its path), 2 of 3 on its rerun.

**Evidence** (`D:/cityflows-wt/552-shots`): `before-/after-penthouse-{gravel-close,gravel-street,bitumen-close,
membrane-close,gravel-close-slate}.png`; specimen garages `after-garage-{single-close,single-street,double-close,
double-close-2,row-close,row-street,back-to-back,too-shallow,too-low,row-slate,double-shingle}.png`; outbuildings
`before-/after-outbuilding-{double-close,double-flat}.png`; real towns `before-/after-{munich-garage-row-close,
munich-garage-row-street,munich-garage-double-close,munich-garage-double-street,york-garage-court-north,
york-garage-court-south}.png` (test-mode builds of `f61a863c` and this branch, taken before the sectional anthracite
was lightened from `0x41464b` to `0x565b60`: on a shaded wall it read as an opening); identity views `identity/`.

**Known limits, parked.**

- Garages mapped as `building=yes` (or not tagged) get no doors: the rules do not guess a garage from size alone.
- A mapped gabled or hipped garage whose roof builder leaves its walls under 2.4 m gets none (the specimen's mapped
  gabled 3 m garage).
- The access is the nearest centreline of the city's roads (driveways and service ways where the city has them).
  An L-shaped or irregular row takes one wall only.
- Doors are built round the camera target like the balconies (400 m), not city-wide.
