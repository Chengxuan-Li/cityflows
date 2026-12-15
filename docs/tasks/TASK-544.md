# TASK-544 — Roofs and apartments: new flats, PV by region, green roofs, rooftop plant, balconies (Model city)

Status: in progress on `task/544-roof-and-apartments` from `task/543-facades` (`52a81063`), Claude subagent for the
lead; owner request of 2026-12-15 (after the TASK-543 review), balconies added the same day.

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

(Filled in as the items land.)
