# TASK-546 — Model city rule gaps and the penthouse roof

Status: built 2026-12-15 on `task/546-rule-gaps` from `origin/main` `34699e02` (Claude subagent for the lead); owner
request of 2026-12-15 after TASK-545's specimen towns: close the nine rule gaps the boards show, and give the
penthouse a proper roof ("the penthouse roof is pale and plain; on top of it you may still have something").

**Goal.** The Model city style (`model`) gives every building the walls and the roof a real one of its use, age and
region would have, and its walls and roof never contradict each other. Conceptual realism and coherence, not counts.
Only the Model city changes: Standard, diorama, the other drawn styles, 2D and the traffic simulation stay
pixel-identical and hash-identical.

## In scope

- `src/render3d/facade-style.ts`: one verdict per building (`buildingVerdict`: age, new-flats look, roof call) that
  the walls (`wallStyle`) and the guessed roof (`guessRoof`) both read; new houses; shed ages; retail boxes
  (`isBigBox`, `bigBoxEntrance`, `bigBoxBrand`, `brandColours`); `mappedRoofShape`.
- `src/render3d/guessed-roofs.ts`: `guessRoof` with the verdict (new houses, older blocks, older sheds), low
  one-storey roofs, courtyard ring roofs, sawtooth share by age and finish by map, the penthouse's own roof.
- `src/render3d/roof-finish.ts`: older sheds' pitched finishes, `terraceFinish` (pavers, decking),
  `penthouseRoofFinish`, `sawtoothFinish`, PV on small garage and supermarket roofs.
- `src/render3d/rooftops.ts`: a scaled-down set on low flat roofs, the penthouse's roof plan and items, the terrace's
  railing and planters, a retail box's entrance canopy and sign; all inside the TASK-543 clearance rule.
- `src/render3d/context.ts`: retail out of the office facades, `outlineFacts` by `mappedRoofShape`, the verdict
  passed to the walls and to `RoofSource`, the terrace finish under a penthouse.
- `src/render3d/style-looks.ts` (`modelBuilding` only): new houses' windows and timber, shed walls by age, the retail
  box's wall, terrace finishes.
- `dev/specimen/*`: rows for new houses, a garage under 4 m and small retail; the terrace row's mapped column maps
  `roof:material` without `roof:shape`; labels read the verdict, the sawtooth finish and the penthouse's roof.
- Tests: `tests/render/V546-rule-gaps.test.ts`; `src/render3d/context.test.ts` (retail is plain now).

## Out of scope

- `src/schema`, `docs/architecture.md`, the OSM importer: unchanged (see fix 4).
- Every style but the Model city; the traffic simulation.

## Acceptance

1. Each of the nine gaps closed or parked with a reason; the penthouse roof and its terrace treated.
2. Walls and roof read one verdict; a test shows they cannot disagree.
3. Deterministic per id; rules, no per-id lists; mapped tags first.
4. Other styles pixel-identical; Model city frame time reported against main; no bundled city's hash changes.
5. `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light` green.

## Results

Each fix, its decision and its numbers (lead defaults; each share with its reason):

1. **New houses.** `ageOf` for houses and terraces: with no mapped roof 60 % old, 12 % new (`newHouseShare`: about
   the share of housing built since 2000 in the cities we model), 28 % post-war; under a mapped flat roof 50 % new
   (a flat-roofed house is most often recent), 15 % old (30 % with brick or stone walls); under a mapped pitched roof
   5 % new. Mapped glass makes any building new. New houses: render 50 %, timber 30 %, fibre cement 20 %; no
   shutters; wide windows about 3 m apart, two in five floor to ceiling, thin dark frames, no stone base. Their guessed
   roof: flat 40 %, lean-to 35 %, low gable 25 % (at 0.6 × the region's pitch). `start_date` is not in the city data,
   so it is not read.
2. **Shed ages.** `shedAge`: 22 % old, 33 % new, the rest post-war (mapped pitched roof: 45 / 15); +15 % old in a
   dense town; footprints over 5,000 m² half as often old and +20 % new (logistics halls); mapped brick or stone 70 %
   old; mapped metal at most 8 % old. Walls: old in the region's brick with tall small-paned windows under brick arches,
   timber loading doors, a blue-brick plinth; post-war concrete panels or sheet with the high window strip; new
   sandwich panels (joints every metre) with a coloured band and a window strip under it. Older sheds take sawtooth
   on 50 % of eligible roofs (post-war 34 %, new 8 %) and a low gable (0.6 × pitch, tile or slate by region on most)
   on 75 % of those up to 3,000 m² and 30 m deep.
3. **Low one-storey roofs.** Garages, sheds, huts, cabins, kiosks, allotment houses and untagged buildings under
   60 m², 2 to 4 m tall and 8 to 120 m²: flat / low gable / lean-to by region: tile 45 / 30 / 25, slate 50 / 25 / 25,
   shingle 20 / 60 / 20 (North American sheds are gabled), neutral 75 / 10 / 15 (the flat-roofed south and east). A
   row of garages never takes a gable; a kiosk takes a low hip. Houses under 4 m take the house rules.
4. **Roof tags without a shape.** The importer files `roof:material`, `roof:colour`, `roof:height` and `roof:levels`
   under `shape: 'flat'` when `roof:shape` is missing, and the city data cannot tell that from a mapped flat roof
   (`roof.shape` is required in `src/schema`). Without a schema change, `mappedRoofShape` reads a "flat" roof with a
   pitched-only material (tiles, slate, shingles, wood), storeys or a height over 0.5 m as unmapped: its shape is
   guessed and its mapped material and colour win. A roof with only a colour, or a material that fits a flat roof
   (gravel, concrete, metal), stays mapped flat. Fixtures: Freiburg 15, Munich 4, Lübeck 141 (100 `wood`),
   Philadelphia 15, York 2 roofs carry details without a shape. **Parked for a lead decision:** a strict fix records
   "shape not mapped" in the schema (an optional flag on `roof`, or `shape` optional) and re-pins the city hashes; not
   made here. No importer change, so no hash changes.
5. **Sawtooth finish.** `sawtoothFinish`: a mapped `roof:material` that names a finish is the slopes' finish; ribbed
   metal otherwise, in the mapped `roof:colour` where there is one.
6. **Retail walls.** Retail and supermarkets left the office facades (`facadeKind`). Big box (`isBigBox`: retail,
   supermarket or mall of 1,000 m² up to 9 m tall, any shop kind of 2,500 m² up to 15 m): clad in light sandwich
   panels, a dark plinth, a fascia band in one of eight brand colours along the top, no windows but one glazed
   entrance in the middle of the outline's first wall run (12 m or 0.4 of the run wide, up to 4.2 m tall) under a
   canopy on two posts and the brand's sign; no awnings. Small retail: the shopfront ground floor (`groundOf`).
   Mixed use keeps its shopfronts.
7. **Courtyard roofs.** Outlines with holes, residential or untagged, 6 to 25 m tall, 200 to 12,000 m²: a hipped ring
   roof (the straight skeleton of `roofs.ts`, which already handles holes), or a mansard in the slate region where the
   wings are 8 m deep or more and the block 12 m tall (45 %). Older blocks on 80 %, post-war 40 %, half as often outside
   tile and slate; none where the verdict makes the walls new flats. First attempt clean: the tests build square and
   L-shaped courtyards (concave corners outside and in) as hipped and mansard roofs and check the roof covers the
   footprint exactly once, no triangle faces down, every vertex is finite and between eaves and ridge; a roof the
   skeleton cannot build falls back to flat. No penthouse on courtyard blocks (skipped: `penthouseOf` takes one
   ring).
8. **Low flat roofs.** Flat roofs from 2 m and under 6 m (under 4 m for sheds and boxes), 12 m² or more, within the
   accessories' 800 m, and garages' and sheds' roofs: a coping flush with the wall, one to three vent pipes, a small
   air conditioner on buildings people use (55 %, one per 250 m² on bigger roofs; none on garages or green roofs), and
   PV rows by `solarShare`, which now takes garage, carport and supermarket roofs of any size. Nothing on huts and
   garages under 40 m² that took a low pitched roof. Every item through `roomFor` (footprint + 0.6 m).
9. **One verdict.** `buildingVerdict` gives `{ age, flats, roof }` once per piece in `buildContext`; `wallStyle`
   takes it and `RoofSource.verdict` carries it to `guessRoof`. New flats or a penthouse → roof `flat` (never a
   guess); a mapped pitched roof → `mapped`, and `apartmentStyleOf` gives no new-flats look under it. Older
   `apartments` and `residential` blocks in tile and slate regions take guessed pitched roofs (70 %, up to 1,500 m²
   and 25 m); offices and retail stay flat.
10. **Penthouse roof.** Its own finish (`penthouseRoofFinish`): green by `greenRoofOf`'s share for a new block, else
    gravel 45 %, bitumen 35 %, dark membrane 20 %, all mid or dark tones; an anthracite fascia under a 0.3 m coping
    upstand; on it, its own roof plan (`penthousePlanKey`): a lift and stair overrun on 70 % of slabs of 35 m² or
    more, one or two small air conditioners, two or three vent pipes, PV rows tilted to the sun by the block's share
    unless green. The main roof round it is a terrace (`terraceFinish`): concrete pavers 60 %, timber decking 40 %; a
    low upstand with a glass railing and a handrail at the edge; three to six planters with shrubs; no plant, units or
    skylights on the terrace. Both plans keep the clearance rule.

Checks, this machine, against main `34699e02`:

- Other styles pixel-identical: the 15 views TASK-544 used (Standard, diorama, line, low-poly, cartoon × Munich
  industrial, Freiburg homes, Philadelphia close) are byte-identical before and after. No importer change, so no
  bundled city's hash changes.
- GPU time per frame (bench/model-city-fx.ts, 1920 × 1080, five rounds, Model city at Balanced): Freiburg 1.83 to
  1.87 ms, Munich 1.63 to 1.64 ms; at night Freiburg 1.61 to 1.60 ms, Munich 1.42 to 1.40 ms (within 0.1 ms; measured
  while the city tier ran on the CPU).
- `npm run check` green (unit: 432 files, 3,167 tests); `test:city` 105 files, 500 passed; `test:traffic:light` 5
  passed, 1 expected fail; `test:e2e:light` 85 passed, 1 skipped, `gate1-save` failed once on a signal-phase value
  and passed on its own (no render code in it; CI's e2e green).
- Evidence (not committed): after boards in `D:/cityflows-wt/546-shots/boards` (before: `545-boards/v2`); close-ups
  `fix-<n>-<what>.png` and street views `street-*.png` in `D:/cityflows-wt/546-shots`.

Exports added (TASK-547 imports these files; nothing removed, no signature broken; new parameters are optional):
`facade-style.ts` `newHouseShare`, `bigBoxEntrance`, `bigBoxBrand`, `brandColours`, `buildingVerdict`,
`BuildingVerdict`, `RoofCall`, `mappedRoofShape`, `styleBits.bigBox`, `wallStyle(..., verdict?)`;
`guessed-roofs.ts` `guessRoof(piece, region, verdict?)`, `sawtoothOf(piece, sun, age?)`, `penthouseAt`;
`roof-finish.ts` `terraceFinish`, `penthouseRoofFinish`, `sawtoothFinish`, `finishes.pavers`, `finishes.deck`;
`rooftops.ts` `penthouseSlab`, `penthousePlanKey`, `ModelRoofInfo.penthouseRoof`; `context.ts`
`RoofSource.verdict`.

Known limits: garages have no door in their walls yet; the specimen garage row reports no age band (bare kinds have
none, as before).
