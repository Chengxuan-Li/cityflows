# Airport terminals drawn as terminals, by rule (TASK-588)

Status: test version on `task/588-concourse-buildings`, A2 round 4. Nothing pushed or merged.

## Decisions

- K1. **A terminal is decided once, in the source as drawn.** `withTerminals`
  (`src/render/terminals.ts`) sets `sub: 'terminal'` on the terminal buildings and their plain
  (`yes`) parts, beside `withRoundaboutIslands`: in the tile builder's `open`
  (`bench/tiles-build-3d.ts`, read by every 3D and layer build) and in the city scene's rendered
  source and style extras. Every rule that reads a building's `sub` then sees one kind. The city
  data is unchanged (no schema change, no re-import): a terminal is a drawing decision, as the
  works buildings of weirs are (`worksBuildings`).
- K2. **The rule.** Tagged `building=terminal`; or a hall (`yes`, `building`, `transportation`,
  `train_station`, `commercial`, `retail`, `office`, `public`, `civic`) with more than half its
  outline's corners within a terminal area (`airport.terminals`: `aeroway=terminal` or
  `building=terminal`), a metre's grace; or a station hall (`transportation`, `train_station`)
  within 30 m (the importer's terminal-group reach) of a terminal area or of a hall already found,
  step by step; or a hall mostly within a terminal building so found.
  - The aerodrome outline is not a reason. Zurich tags some hundred airside workshops and huts
    `building=transportation`, up to 2 km from its terminals; with "a station hall on the
    aerodrome" 97 of them became glass terminals. Joined by 30 m, Frankfurt's 30 of 32
    `transportation` outlines join (all of Terminal 1's piers and Terminal 2) and Zurich's 31
    within reach of its terminal areas.
  - Gates and stands were tried as a sign: Terminal 2 has no gate nodes and only remote stands in
    the import (TASK-586 B1), so they cannot decide it.
- K3. **The look**, from `sub === 'terminal'`: facade kind `curtain`, age new, storeys 4.2 m
  where no levels are mapped, no street storey; the roof flat (no guessed roof, near or far), a
  membrane or standing-seam metal finish, never green or gravel; roof plant as an office's. The
  walls carry `styleBits.terminal`.
- K4. **`styleBits.terminal` = 2^23 in the walls' `uv.y`** (an additive change to the walls' style
  code, facade-style.ts; the last bit a Float32 holds exactly). The Model style's curtain wall reads
  it: glazed floor to ceiling, a paler glass, 92 % of panes lit at the night's full light. A tile
  built before this has no terminal bit and draws as before; a page before this ignores the bit.
  No tile or layer format version changes.
- K5. **The terminal glazing follows the pieces.** `terminalGlazing` glazes every terminal
  building by the rule (before: buildings with 80 % of their corners within a terminal area),
  each piece's own walls from its base to 1.5 m under its roof, none on canopies or structures;
  panes laid along each wall run, split at facets. City mode's glazing changes with it (Heathrow,
  London City, Zurich, Boston Logan): see TASK-588's pictures.
- K6. **Where the fix lives.** In the tile data (near `3d`, `far`, `roofs` and `airport`
  archives of a unit with an airport, and the far join derived from them) and in the page (the
  Model style's curtain wall for the terminal bit). Both are needed: new tiles on an old page are
  glass curtain walls lit as offices; an old tile on the new page is unchanged.

## Left open

- The Standard look keeps its own window grid on terminals (the glazing covers most of it).
- A 1,400 m² `transportation` hall by the long-distance station (`-7674, 6504`) stands 30 to
  60 m from the nearest terminal building and stays a plain building.
- London City's DLR station (`train_station`, against the terminal) joins the terminal and is
  drawn glazed.
