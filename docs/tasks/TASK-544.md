# TASK-544 — Roofs and apartments: new flats, PV by region, green roofs, rooftop plant, balconies (Model city)

Status: built 2026-12-15 on `task/544-roof-and-apartments` from `task/543-facades` (`52a81063`), Claude subagent for
the lead, five items; not pushed, waiting for the lead's review. Owner request of 2026-12-15 (after the TASK-543
review), balconies added the same day.

**Goal.** In the Model city (`model` in code), the residential blocks and roofs of a city built in the last decades:
new apartment blocks with their own facades and penthouses, rooftop solar in the shares of each region, green roofs on
newer flat roofs, big plant on big flat roofs, and balconies and loggias by region and age. The same rules as TASK-543:
display only, deterministic by each building's seed, rules and never per-OSM-id lists, mapped tags first, Standard, the
diorama, the other drawn styles and 2D pixel-identical, the same frame and build budgets.

## In scope

- `src/render3d/facade-style.ts`: the decisions as exported pure functions (the specimen map reads them): a new block's
  look (`apartmentStyleOf`), its penthouse (`penthouseOf`), the storey and bay layout the shader draws
  (`storeyClass`, `streetClass`, `facadeLayout`, `bayGrid`), balcony kinds.
- `src/render3d/style-looks.ts`: the Model city's building shader: new-flat bays (recessed, projecting, panels, banded),
  floor-to-ceiling windows with French balconies, glazed penthouse walls; sedum and gravel roof finishes.
- `src/render3d/roof-finish.ts`, `roof-accessories.ts`: rooftop PV shares by region, roof shape and building type;
  green-roof finishes; mapped `roof:material` first.
- `src/render3d/guessed-roofs.ts`, `rooftops.ts`: penthouses; PV and large plant on flat roofs, inside the TASK-543
  clearance rule.
- A balcony builder in `src/render3d` (instanced or merged geometry, shadows), near the camera like the other extras.
- `src/render3d/context.ts`, `scene.ts`: wiring. Tests next to these units and in `tests/render`; `docs/plan.md` row.

## Out of scope

- New imported tags (`generator:source`, `roof:solar` and the like are not in the city data; only `roof:material`,
  `roof:shape`, `roof:colour`, `building:material`, `building:colour`, levels and heights are). `src/schema` and
  `docs/architecture.md` do not change.
- Standard's buildings, the diorama's props and the other styles.

## Acceptance

1. New apartment blocks (new by the age guess, flat-roofed, 9 m or more, `apartments` or `residential`, or untagged
   blocks of that size off commercial land) get one of four facades: windows set in deep reveals, boxed out in frames,
   coloured panels beside them, or bands along the floors; cladding accents in a few tones; floor-to-ceiling windows with
   French balconies; a set-back glazed penthouse where the block is 12 m or more and a box fits 1.8 m in from its walls.
2. Rooftop PV by region and roof type: high in central Europe (south-facing pitched roofs and sheds most), lower in
   Britain and the north-east US; mapped roof materials win.
3. Green roofs: some newer flat roofs extensive sedum with gravel edges, the odd intensive one with shrubs; mapped
   `roof:material=grass` or `plants` wins.
4. Large rooftop plant (air handlers, cooling towers, ducts, plant rooms) on large flat roofs of offices, malls and sheds,
   sized to the building, inside the TASK-543 clearance rule.
5. Balconies and loggias on residential facades, on whole bays of the facade's grid, never across a corner or a
   shopfront storey: small ones on older central-European blocks, long bands or loggias on post-war ones, deep
   glass-railed and sometimes staggered ones on new ones. Geometry within the extras' distance limit, merged or
   instanced, casting shadows.
6. Other styles pixel-identical; Model city frame time within 0.1 ms; build times reported; light tiers green.

## Results

- Decision functions, exported and pure (for the specimen map): `facade-style.ts` `apartmentStyleOf`, `penthouseOf`,
  `boxCorners`, `storeyClass`, `streetClass`, `facadeLayout`, `bayGrid`, `packStyleX`, `ageOfStyle` (and `ageOf` now
  takes the region); `roof-finish.ts` `greenRoofOf`, `solarShare`, `finishNames`; `rooftops.ts` `largePlantOf`,
  `Batch`; `balconies.ts` `balconyStyleOf`, `balconyPlan`. Already exported before: `ageOf`, `wallFinish`,
  `groundOf`, `wallStyle`, `hasShutters`, `roofRegion`, `roofFinish`, `guessRoof`, `sawtoothOf`.
- Item 1, new flats. `ageOf` makes flat-roofed apartment blocks of 9 m or more new more often (32 % in central Europe,
  18 to 22 % elsewhere). `apartmentStyleOf` gives them a variant (reveals, frames, panels, bands), one of eight accents,
  floor-to-ceiling windows with a French balcony's rail in every other bay column or all, and a penthouse wish (12 m
  or more, 200 to 4,000 m²). The shader draws bays of about 3.6 m (`modelApartment`). `penthouseOf` fits a box 1.8 m
  in from every wall (5 by 4.5 m or more, three quarters of the block's length at most, shrunk till it fits);
  `guessed-roofs.ts` builds it on the roof (glazed walls, an overhanging slab), model only, so the other styles keep
  their blocks; the roof props keep clear of it. 4 penthouses in Freiburg, 18 in Munich.
- The storeys the shader draws are decided on the CPU now (`storeyClass`, `streetClass`, carried over the walls'
  colour in `uv.x`, which is packed 5-6-5): balconies stand on them. The storey heights keep TASK-543's ranges, by a
  new hash, so a few buildings show one storey more or less than before.
- Item 2, PV. `solarShare`: central Europe 0.24, Britain 0.09, North America 0.07, elsewhere 0.13; times 1.9 for
  sheds, barns and retail boxes, 1.3 for new blocks; on pitched roofs times 1.35 on faces within 30 degrees of the sun,
  0.8 on the rest, none under 0.45; flat roofs from 150 m². Mapped glass, green or solar roofs and churches none.
  Sheds get PV fields between their rooflight strips; larger flat roofs larger arrays.
- Item 3, green roofs. `greenRoofOf`: new 38 %, post-war 7 %, older 3 % of flat roofs from 60 m², times 1 in central
  Europe, 0.45 Britain, 0.4 North America, 0.6 elsewhere; sheds and boxes 4 %; mapped `grass`, `plants` or `vegetation`
  green it, any other mapped material keeps it bare. 15 % of green roofs of 250 m² or more on newer buildings are
  intensive (shrubs in raised beds). Sedum shader (muted greens, olive and rust patches), a gravel margin inside the
  parapet, a third of the plant. Freiburg 122 of 2,024 flat roofs, Munich 102 of 1,115.
- Item 4, plant. `largePlantOf`: offices, shops and sheds from 1,200 m², other non-residential roofs from 3,000 m²;
  a plant room (not on smaller sheds), an air handler with fans and a duct per 2,500 m² up to four, cooling towers in
  pairs on offices and malls. All inside the TASK-543 clearance (the clearance test runs with them).
- Item 5, balconies. `balconyStyleOf`: residential blocks (and half the untagged ones of 9 m or more); older 45 % in
  central Europe (12 to 30 % elsewhere) small with metal railings; post-war 75 % (30 to 55 %) bands or loggias; new
  90 % (65 to 80 %) deep with glass railings, 30 % staggered. `balconyPlan` puts them on whole bays inside one wall
  segment (0.3 m from its ends, not the end bays of runs of four or more), above the street storey; bands, loggias and
  deep ones on walls facing the sun or a courtyard. Instanced boxes casting shadows within 400 m of the camera
  (`balconyRadiusM`): within the roof accessories' 800 m, Munich's 14,000 balconies cost 0.5 ms a frame; within 400 m
  nothing measurable.
- Timings, this machine, against main `ab42f617` (TASK-543). GPU time per frame (bench/model-city-fx.ts, 1920 x 1080,
  five rounds, Model city at Balanced): Freiburg 1.99 to 2.04 ms, Munich 1.73 to 1.76 ms; at night Freiburg 1.71 to
  1.80 ms, Munich 1.49 to 1.55 ms (within 0.1 ms). `buildContext` (interleaved medians of 11): Freiburg 386 to 377 ms,
  Munich 128 to 132, Lübeck 438 to 435, Philadelphia 168 to 165, Sindelfingen 12 to 12 (noise). The Model city's
  extras (guessed roofs, roof props, balconies; medians of 9): Freiburg 260 to 272 ms, Munich 99 to 124, Lübeck 620 to
  562, Philadelphia 272 to 301, Sindelfingen 230 to 133 (roof items' far pairs skip the exact overlap test now).
- Checks (after merging main `ab42f617`): `npm run check` exit 0 (430 files passed, 1 skipped; 3,140 tests passed, 5
  skipped; build OK); `test:city` 105 files, 500 passed, 8 skipped; `test:traffic:light` 5 passed, 1 expected fail;
  `test:e2e:light` 86 passed.
- Known limits: the penthouse stands on the mapped height (as the guessed roofs do), not inside it, so a block with a
  penthouse reads a storey taller in the Model city; a loggia is a frame on the wall, not a recess; balconies take no
  door in the window behind them; `generator:source` and `roof:solar` are not imported, so no mapped PV beyond
  `roof:material`; untagged blocks get balconies on a guess (half as often as tagged residential ones).
- Other styles: Standard, diorama, line, low-poly and cartoon pixel-identical before and after (15 views).
- Screenshots (local): `D:/cityflows-wt/544-shots/a1-apartments.png`, `a2-pv.png`, `a3-green-roofs.png`,
  `a4-rooftop-plant.png`, `a5-balconies.png`, `overview.png`.
