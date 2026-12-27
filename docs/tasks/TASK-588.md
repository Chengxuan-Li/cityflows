# TASK-588: Frankfurt's concourses drawn as terminals, by rule

A2 round 4 (lead, 2026-12-26). Owner: "there's a few visible errors in the texture mapping and
building type detection for a few of the concourses for FRA - fix that as a rule". Decision note:
`docs/decisions/2026-12-26-terminal-buildings.md`.

## Problem

Seen in the tiled view at the jet-bridge probe's poses and closer, by day and at 22:00
(`a2/r2/588/shots/base`):

- **The 3D view had no idea of a terminal.** It typed a building by its `building` tag alone.
  Frankfurt tags Terminal 1's piers A, A-Plus, B, C (and Z, A's upper floor) and Terminal 2's
  piers D and E `building=transportation`, and Terminal 3 with piers G, H and J
  `building=yes` with plain `building:part`s. None of these is a kind the facade rules know:
  - Pier A: green roofs, twelve tile roofs guessed on its small parts (gabled, half-hipped,
    hipped), render walls with older narrow windows, a residential lit-window pattern at night.
  - Piers B and C: nine tile roofs guessed on their parts (half-hipped, gabled, pyramidal), red
    brick and concrete-panel runs, post-war ribbon windows.
  - Terminal 2: red brick, window surrounds and cornices, shopfronts with fascias on the apron
    side, solar panels; at night scattered lit flat windows.
  - Pier H: a curtain-wall office (its outline is 69 m tall for the control tower), a gambrel,
    two gabled and a lean-to roof guessed on its gate rooms.
  - Pier J and G: plain post-war blocks with bitumen roofs.
- **The terminal glazing rose to 69 m round pier H.** `terminalGlazing` (render3d/apron.ts) gave
  each building within an `aeroway=terminal` area panes up to the outline's own height, parts
  ignored. H's outline carries the tower's 69 m: glass walls 69 m high, unroofed, round the whole
  pier and its gate rooms. Terminal 2 and the Terminal 1 piers outside the mapped terminal areas
  had no glazing at all.
- **The glazing skipped curved walls.** Panes were laid per facet, and facets under 3 m got none,
  so a wall curved in short facets had gaps.

## Change

- **One rule for what is a terminal** (`src/render/terminals.ts`, `terminalBuildings`,
  `withTerminals`). A building is a terminal where it is tagged `building=terminal`; where most of
  its outline lies within one of the airport's terminal areas (`aeroway=terminal` or
  `building=terminal`) and its tag is a hall's (`yes`, `transportation`, `commercial`, `office`
  and the like, not a canopy, car park, hangar or house); where it is a station hall
  (`transportation`, `train_station`) within 30 m of a terminal area or of a hall already found,
  step by step; or where it lies mostly within a terminal building so found (an outline mapped
  twice). Its `sub` becomes `terminal`, and so do its parts tagged `yes`; a tower or canopy part
  keeps its own. The 3D view's source as drawn is marked once: the tile builder's `open`
  (`bench/tiles-build-3d.ts`, so the near and far tiles and every layer) and the city scene's
  rendered source and style extras (`render3d/scene.ts`).
- **A terminal's look** (the rules that read `sub`):
  - Its facade kind is the curtain wall (`context.ts facadeKind`), its age new, its storeys
    4.2 m where no levels are mapped, no street storey, no shutters, flats or house bits
    (`facade-style.ts`). Its walls carry a new style bit, `styleBits.terminal` (bit 23 of the
    walls' `uv.y`).
  - Its roof stays flat: no guessed roof, on the near tiles or the far (`guessed-roofs.ts`); its
    flat roofs are a pale membrane or standing-seam metal, never gravel or green
    (`roof-finish.ts`).
  - The Model style's curtain wall, on a terminal (`style-looks.ts`): glazed floor to ceiling
    (no spandrel band), a paler glass, and lit nearly all through after dark (92 % of the panes at
    the night's full light, against an office's 30 to 50 %).
- **The glazing follows the pieces** (`terminalGlazing`): every terminal building by the rule,
  each piece's own walls from its own base to under its roof (`buildingPieces`,
  `buildingHeights`), none on canopies or structures. Panes are laid along each wall run
  (`wallRuns`), a whole number to the run, split where a facet ends.
- **Roof plant and an empty add.** Terminal roofs carry plant as an office's (`rooftops.ts`
  `plantKinds`); a focus without props no longer calls `group.add()` with nothing (three warned
  on the terminal tiles, whose guessed roofs and their chimneys are gone).
- **Data**: the FRA unit (z11-1072-694) rebuilt with `--builder 5d71c3761742c9fa`: the `3d`,
  `far`, `roofs` and `airport` archives changed, the rest (`coarse` included) are the same bytes.
  Pack `11-1072-694.b4c710f0acc10534`; the far join made again for the pack's far tiles (55 of 59
  derived anew): `join/far.59705d134bb97c9e.pmtiles`. Test root `a2/r2/588/tiles/a2-lite`
  (release `bf1d75f5dbf6e3bb`).
- **City mode** changes where an airport section has terminals: Heathrow, London City, Zurich
  and Boston Logan (2, 2, 34 and 13 buildings marked; Heathrow has one tagged `terminal` already). Lübeck, Munich, Freiburg,
  York, Philadelphia and Sindelfingen have no airport section and no `building=terminal`: nothing
  marked, nothing changes.

## Tests

`tests/render/T588-terminals.test.ts`:

- The rule marks a pier tagged `transportation` 29 m off a terminal area and the next one 30 m off
  that, a plain concourse within the area, and `building=terminal` anywhere; it leaves a station
  away from the terminal, an airside workshop, and a car park, canopy, house, hangar and office in
  or beside it. Without an airport only the tag counts. A place without terminals gets its own
  array and source back.
- A curved pier whose middle lies off its own floor counts by most of its outline; its plain part
  is marked, its tower and canopy parts are not; an outline mapped twice goes with the hall.
- A terminal is the curtain wall, new, roof flat, no guessed roof with or without a verdict, the
  terminal bit and no house, shutters, flats, works or retail bits, no street storey; its flat
  roofs are membrane or metal on 400 seeds.
- Pier H's glazing stays under its concourse's roof, not the tower's 69 m (fails on the old code);
  a drum of 1 m facets is glazed along more than 90 % of its perimeter.
