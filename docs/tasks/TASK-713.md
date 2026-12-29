# TASK-713: Building colour as a lookup into a palette

Round 6b of the shared basis (lead, 2026-12-28), the globe's ask 3. Decision note:
`docs/decisions/2026-12-28-colour-lookup.md`. Contract change approved by the owner (2026-12-28):
a per-building colour index and a palette in the render3d building material, provided main's
city view looks the same.

## Problem

- **Colour is baked into every vertex.** `buildContext` paints each building's walls, roof, roof
  infill, canopy slab, elevator shaft, plinth and plain block with a 3-float vertex colour
  (`paint`, `elevatorShaft`), from `buildingColour`, a mapped `colour` or `roof:colour`, a mapped
  material or the map palette. To recolour a building (a highlight, a selection, a theme, a colour
  from its facts) an app has to rebuild or rewrite its geometry.
- **Colour is most of a vertex's unique bytes.** Twelve bytes a vertex repeat one of a handful of
  colours a building; geometry that differs only by colour cannot be shared.

## Change

- **A palette and an index** (`src/render3d/building-palette.ts`): the two building geometries
  `buildContext` returns (`buildings`, the plain blocks, and `detailedBuildings`) carry a
  `colourIndex` (one unsigned integer a vertex) instead of `color`; `palette` holds the colours,
  one RGBA float texel an entry, in a data texture, and `paletteOwners` the entries of each owner
  (a building outline with its parts, a city wall or gate, an elevator mapped as a node): its
  entries are consecutive, so one owner is recoloured by writing its texels.
- **The building material looks the colour up** (`buildingMaterial(windowColour, palette)`): in
  the vertex shader, after three's colour chunk, `vColor.rgb` is the palette's texel for an index
  above zero; index 0 keeps the vertex's own colour, for the guessed roofs of the drawn styles,
  which share the material and keep their vertex colours. Every style's copy of the material
  (style-pass.ts) runs the source's shader code first, so it reads the same `vColor`.
- **Exact colours.** The palette stores the same 32-bit floats the vertex colours held, so the
  colour every fragment gets is bit for bit the one before: main's city view does not change.
- **Unchanged:** the ground (`groundMaterial`), the 2D map, facade styles, windows, lit windows,
  finishes and every other mesh keep their paths; the fixtures' bytes are unchanged.

## Tests

`tests/render/T713-colour-lookup.city.test.ts`: for every bundled real place, the colour each
vertex of both building geometries resolves to (index, palette) equals the vertex colour the base
(`claude/basis-base` 94f70173) wrote, as hashes of the colour arrays pinned from the base, with the
light map palette, and the dark one for Freiburg and York.

`tests/render/T713-colour-lookup.test.ts`: the palette's owners partition its entries; each
building's vertices index only its own entries; a building of mapped colours keeps them; recolouring
one owner's texels changes the colour of its vertices only; the guessed roofs carry index 0.

Before and after screenshots of the bundled cities (2D, and 3D in Standard and the model city at
day and night at two fixed poses each), Playwright, outside the repository: pixel diff in the
decision note.
