# TASK-740: Trains and trams that look like the real ones

Owner, 2026-12-30: "realistic s-bahn/db train/intercity/tram etc. models", for the Frankfurt
Rhine-Main tiles first, then `main`. Sister task: TASK-741 (platforms, signs, brands).

## Problem

Every train is the same extruded tube with painted windows (`train-kit.ts`, TASK-332). Seen from a
platform or a street the noses are blunt wedges, windows are flat dark stripes, the double-deck set
has one tall window band instead of two rows, every tram is red and white, and an ICE, a Nightjet
and a FlixTrain differ only in colour, or not at all.

## Change

- **Shapes.** Each German variant is recognisable from its silhouette, front, side and roof:
  - `ice`: ICE 3 family. Long, smooth, pointed nose in plan and in profile, the windscreen a dark
    curved panel flowing into the nose, nose hatch seam, small headlamp clusters low on the sides.
  - `intercity`: a BR 101-like locomotive (sloped angular cab, side grilles, no passenger windows,
    pantographs) with Intercity coaches and a control car whose front is not the locomotive's.
  - `doubledeck`: two separate window rows, low entrances between the decks, a real control car
    front, and a locomotive (BR 146/147-like) at the other end of the set.
  - `sbahn`: ET 423/430-like: rounded sloped front with the black windscreen surround, large
    windows, three wide door pairs per car, articulated joints.
  - `stadtbahn`: Frankfurt U5-like. `tram`: Frankfurt S-type-like, with low-floor modules, large
    glazing, roof equipment and deep fronts.
- **Detail** at the near level: recessed or bevelled glazing with a sky-like tint, door leaves with
  windows and handles, cab side windows, wipers, end lamps, underframe equipment boxes, bogies with
  frames and suspension, roof equipment (air conditioning, resistors, insulators), pantographs with
  two arms and a head, gangway bellows with folds, couplers.
- **Liveries and brands.** Correct colours per product: DB long distance (light grey, red stripe),
  DB Regio and S-Bahn traffic red, Nightjet dark blue, FlixTrain green, Frankfurt's VGF for the
  U-Bahn and trams. Lettering and marks (the product's name, the DB sign, car class, a line and
  destination display at the front and side) come from an atlas drawn in the page by our own code.
- **Categories to models** in the Frankfurt tiles: `NJ` and `FLX` get their own liveries. Where the
  operator of a line is known from a named source (HLB, VIAS and others in the Rhine-Main area), a
  regional multiple unit in that operator's livery may stand in for the double-deck set.
- **Displays** show the line and destination the trains layer already knows.

## Rules

- One builder, records per variant, as now. Other variants (`dlr`, `tube`, `nyc`, `elizabeth`) must
  not look worse and need no new work.
- Budgets: near body and gear at most 9,000 triangles a car, two draw calls a variant and level plus
  at most one for lettering; the far level keeps its box and one draw call. The per-frame work in
  `trains.ts` and the tiled `view.ts` allocates nothing new per car.
- No simulation change: car counts, pitches, lengths, speeds and dwell stay. No tile format change:
  what the tiles hold today must draw with the new models.
- Night: windows and lamps still light through `CABIN_LIGHTS`. Selection, picking, following and
  labels still work.
- Everything is made by our own code from published dimensions. No copied models, textures, fonts or
  logo files. State the reference dimensions in each record.

## In scope

- `src/render3d/train-kit.ts`, `train-variants.ts`, `trains.ts`, new `src/render3d/train-*.ts`
- `src/tiled/layers/trains/view.ts`, and `categoryRuns`' `variant` in `files.ts`
- `dev/rail-models.ts` (options for new liveries), unit tests beside the code

## Out of scope

- Station, platform, sign and tram stop files (TASK-741), `src/sim`, `src/network`, `src/schema`

## Tests

- `src/render3d/train-kit.test.ts`, `train-variants.test.ts` updated: extents, budgets, lamps and
  cabs in the direction of travel, coupling; two window rows on the double-deck; every tiled
  category maps to a built variant and livery.
- `tests/city/train-variants.city.test.ts`; light tiers at merge.
