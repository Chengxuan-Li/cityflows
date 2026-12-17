# TASK-555 — The penthouse roof dark, and the garage-door gaps

Status: built 2026-12-17 on `task/555-roof-garage` from `main` at `72b21ad2` (Claude subagent for the lead).

**Goal.** Owner request 2026-12-17: "do the penthouse roof and garage door gaps". (A) The penthouse's own roof
still read warm grey after TASK-552; it should read clearly dark and cool (dark grey gravel, near-black bitumen,
dark grey membrane), darker than the roofs around it in sunshine, in every Model city preset. (B to E) The four
gaps TASK-552 parked: garages tagged only `building=yes`; low gabled garages; L-shaped rows with doors on one wall;
doors only within 400 m of the camera.

## In scope

- `src/render3d/roof-finish.ts` (`penthouseRoofs`' colours).
- `src/render3d/garage-doors.ts`: `unlabelledGarages` and `withUnlabelledGarages` (new), the door walls of
  irregular rows, `garageDoorRadiusM`.
- `src/render3d/scene.ts` (wiring): the recognised garages into the context source; parking lots as access; the
  doors' radius.
- `dev/specimen/specimen.ts`, `labels.ts`, `boards.mjs`: a row of unlabelled garages and its rejections, an L-shaped
  row, a low gabled garage; "taken for" on the labels.
- Tests: `tests/render/V555-roof-garage.test.ts` (new); `tests/render/V552-roof-doors.test.ts` (the penthouse's
  lower bound, re-pinned: the roof is now meant to be near black).

## Out of scope

- `src/schema`, `docs/architecture.md`, the importer (`landuse=garages` is still not imported), city data, the
  traffic simulation, `src/ui/genlab`, `src/citygen` (TASK-556).

## Results

**A. The penthouse roof.** TASK-552's dark greys (gravel `0x5d6064`) still drew warm grey in sunshine (`#7b6c61`,
luma 110): the Model city's warm grade and AgX curve lift a grey and warm it by about 25 in red less blue. The new
inputs lean blue and dark (gravel `0x344152` and two neighbours, bitumen `0x252e3f`, membrane `0x2e3b4d`) and draw
neutral cool grey and near black. Measured top-down in the tile and slate specimen towns, day, clear, the median of
the penthouse roof (TASK-552's colours → these), the same plots in both builds:

| Finish | Low | Balanced | High | Ultra | Cinematic | Colour after |
|---|---|---|---|---|---|---|
| Gravel | 96-111 → 57-67 | 88-109 → 54-65 | 88-110 → 56-67 | 88-111 → 57-67 | 88-111 → 57-67 | `#38393e` to `#434347` |
| Membrane | 91 → 54 | 87 → 50 | 89 → 53 | 90 → 53 | 90 → 54 | `#303239` to `#34363d` |
| Bitumen | 73-82 → 38-45 | 72-81 → 36-42 | 73-82 → 37-44 | 73-82 → 38-44 | 73-82 → 38-44 | `#23232a` to `#2c2c33` |

The roofs around them, unchanged (luma, Balanced, specimen towns): flat gravel 145-185 (median 169), flat membrane
158-189, flat bitumen 79-170 (median 111), green 122-133, tiled pitched roofs 85-174 in sunshine (median 114),
slate 86-109. Green penthouse roofs (`greenRoofOf`) and every other style are unchanged.

**B. Garages tagged only `building=yes`** (`unlabelledGarages`). A footprint is taken for a garage by rules only:

- *Plain*: `building=yes` (or none), one ring, no parts, no `min_height`, at most one level, at most 4 m, a flat,
  skillion or unmapped roof, filling at least 0.9 of its smallest box.
- *A row*: 4.8 to 6.8 m deep (tagged rows in the bundled towns are 5.0 to 6.5 m) and at least four 2.6 m bays long
  and twice its depth. *Lock-ups*: three or more footprints 2.3 to 3.8 m wide and 4.8 to 6.8 m deep, touching,
  aligned and of a depth within 0.8 m.
- *Free-standing*: touching nothing but tagged garages and other rows (a row built against a house is a shed or an
  extension). *A forecourt*: one long side open (no building at 1.5, 3.5 and 6 m out along it).
- *Placed*: not in industrial, commercial, retail, railway or construction land, water or green; no rail or tram
  line within 15 m; a road or parking lot within 60 m.
- Not in North America (the 'shingle' roof region): East Boston's triple-deckers and Philadelphia's rows pass every
  shape rule (149 taken in Boston even with the forecourt rule) and garages there are attached.

A recognised footprint becomes `building=garages` (or `garage`) for the 3D view only (`withUnlabelledGarages`,
beside `withRoundaboutIslands`): it stands 3 m, has no windows and takes doors. The city file, the 2D map and
the hashes are unchanged.

| Town | Row-shaped `yes` | Taken | Lock-up bays | Garages (tagged + taken) | With doors | Doors (on taken) | Recognise |
|---|---|---|---|---|---|---|---|
| Munich | 29 | 8 | 0 | 54 | 53 | 211 (48) | 5 ms |
| Freiburg | 48 | 2 | 0 | 38 | 37 | 104 (10) | 22 ms |
| York | 35 | 19 | 0 | 54 | 48 | 280 (131) | 9 ms |
| Lübeck | 203 | 4 | 3 | 32 | 30 | 109 (22) | 28 ms |
| Zurich airport | 34 | 15 | 0 | 37 | 36 | 128 (64) | 22 ms |
| Heathrow | 16 | 11 | 0 | 38 | 38 | 304 (65) | 24 ms |
| London City | 14 | 5 | 0 | 16 | 16 | 108 (26) | 3 ms |
| Philadelphia, Boston | 136, 600 | 0 | 0 | 2, 18 | 2, 18 | 3, 101 | 0 ms |
| Sindelfingen | — | 0 | 0 | 0 | 0 | 0 | 2 ms |

(TASK-552, tagged only: Munich 164 doors on 45 of 46 garages, Freiburg 100, York 150, Lübeck 86.) Most rejections
are footprints in a block's ring of houses (touching) or without an open side. Those taken are mostly low,
narrow buildings in courtyards and behind houses that stood as 10 m houses before; the map cannot tell a
garage row from a workshop or a store there, so a few may be sheds. Not taken, on purpose: single and double
`building=yes` garages (as many sheds and summer houses have that shape), rows of two or three, rows against a
house, pitched rows, anything in North America.

**C. Low gabled garages.** After TASK-554 every walled garage has at least a 3 m storey of wall, so the 2.25 m
door and its 0.4 m lintel always fit under the eaves (a 2.2 m, a 3 m gabled and a hipped one-level garage all get
a door now; TASK-552 gave the 2.2 m one none). Closed by TASK-554; tested here.

**D. L-shaped and irregular rows.** A row with more than four straight walls has doors on every wall that faces
the access (its middle a metre out at least 1.5 m nearer the road, driveway or parking lot than 3 m in), the walls
with most bays first; a door whose 4 m garage behind it would cross one already placed is left out, so a thin row
never has doors on both sides or into its end bays. Rectangular rows keep TASK-552's one wall (and back to back).
Munich 5 irregular rows, 2 with doors on more than one wall; Lübeck 3 (2); York 4 (1); Heathrow 4 (2).

**E. Doors beyond 400 m.** Doors are now built as far as the guessed roofs, 1500 m (`garageDoorRadiusM`). They are
three instanced draws of boxes; Munich, Balanced, 1600×1000, 198 frames:

| View | GPU ms a frame | Triangles | Draw calls | Doors | Extras build |
|---|---|---|---|---|---|
| Far (whole town), before → after | 5.04 → 4.96 | 3,814,308 → 3,825,312 | 186 → 188 | 3 → 211 | 180 → 176 ms |
| Mid, before → after | 8.21 → 8.17 | 4,890,716 → 4,897,696 | 141 → 141 | 74 → 211 | 118 → 111 ms |

The cost is within noise (11,000 triangles, two draws), so no far level of detail was needed.

## Checks

- Other styles: the 15 TASK-552 views (Freiburg, Munich, Philadelphia; Standard, Diorama, Line, Low poly,
  Cartoon) byte-identical. A recognised garage changes in every 3D style where it is in view (a 10 m house
  becomes a 3 m garage, as an outbuilding is drawn in all styles); flagged for the lead.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`: see the PR.

## Evidence

`D:/cityflows-wt/555-shots/`: `explore/m-penthouse.png` (before and after: gravel close, the block among its
neighbours, bitumen close), `before-|after-penthouse-*.png`, `specimen-garages-board.png` (rows taken and rejected,
the L-shaped row, low gabled garages), `munich-garages-before-after.png`, `recognised-rows-before-after.png`,
`l-rows-before-after.png`, `before-after-munich-far-crop.png` (doors 520 m from the camera target),
`standard-style-recognised-row.png`.

## Parked

- `landuse=garages` is not imported; with it, small `building=yes` footprints inside could be taken safely.
- Single and double `building=yes` garages; rows of two or three; rows against a house.
- North America: attached garages and alley garages need their own rule.
- Recognised garages change shape in every style (see Checks): the lead may prefer it for the Model city only.
