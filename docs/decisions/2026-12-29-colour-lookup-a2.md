# Frankfurt takes the colour lookup: a palette in the near 3D tiles, an atlas in the view

Date: 2026-12-29. TASK-722, branch `task/722-colour-lookup-a2` (from `claude/a2-round2` a6855f16,
with `task/713-colour-lookup` 8e30d230 merged). The port that
`docs/decisions/2026-12-28-colour-lookup.md` ("Frankfurt's near 3D tiles") describes. The owner
approved TASK-713's colour index and palette (2026-12-28); Frankfurt adopting it in its tiles is in
the approved plan (PLAN-r6b 3b). Nothing in `src/schema` or `docs/architecture.md` changes.

## The merge

- `render3d/context.ts`: the stepped build (`buildContextSteps`) keeps TASK-712's ref runs
  (`building-ids.ts`) beside TASK-713's owner runs; the building material keeps the far buildings'
  window defines (`CF_FAR`) beside the palette lookup.
- `render3d/scene.ts`: Frankfurt's `addGround` and palette rebuild give the material the context's
  palette. The place built round the camera (TASK-523's tiles, pooled into one geometry) builds
  each tile with a palette of its own: pooled, their indices would point into the wrong palette, so
  each tile's colours are made its own again before pooling (`ownColours`: `color` from the
  palette, the index all 0). They are the palette's very floats: the look is as before.
- On this line more meshes share the building shader than on main: the far buildings, the roofs
  layer's guessed roofs and the near tiles of releases before the palette, none with an index. An
  attribute a mesh lacks reads what another program left at that location (three sets the
  generic value for a few materials' defaults), so the lookup is compiled in only where the
  material has a palette (`CF_PALETTE`); main's scene always gives one, so main's shader is as
  TASK-713 made it. The roofs layer's tiles drop the guessed roofs' zero index (their bytes as
  before).

## The format (core: `src/tiled/geometry3d.ts`)

1. **Additive, no version bump.** `Tile3dMeta.palette = { entries, owners, refs }`, the array
   `palette` (RGBA `Uint8`, 4 bytes an entry, entry 0 none and zero) and `palette:owners` (a row an
   owner with a ref, in entry order: n `Uint32` ref indices, n gaps, n counts, in byte planes as the
   index). The building meshes carry `colourIndex` (one value a vertex, `Uint8` under 256 entries,
   else `Uint16`, not normalised) in place of `color`. An old reader of a new tile finds no `color`
   on the buildings (it would draw them without their colours); a new reader of an old tile finds
   no `palette` and gets its vertex colours, as before. The release format stays at version 2.
2. **One palette a tile**, both building meshes indexing it, as TASK-713 has one palette for both
   geometries. The encoder keeps only the entries the written meshes use (the plain set, left out of
   the A2 bake, has two entries a building of its own: the plain block's top and sides) and numbers
   them again in order, so an owner's entries stay consecutive.
3. **Owners by ref.** An owner is an outline with its parts (TASK-713's), a city wall or gate; its
   ref is the outline's (TASK-712's ids give parts their own refs; a part's building is its
   outline). Elevators mapped as nodes have no ref and no row; their entries are in the palette.
4. **Quantised as the colours were.** Each entry is `round(v x 255)` of the linear float, as
   `color` was: an entry's bytes are the bytes every vertex of that colour carried.
5. **Welding** takes `colourIndex` in place of `color`: within an owner the same colour is the same
   index, so the same vertices weld; two buildings' vertices equal in every other attribute no
   longer weld (their `windowSeed` differs, so few do). The triangles are unchanged.
6. **Stored small.** A first trial stored the index as it is (`Uint16` little-endian) and each
   owner's ref as a string. On the Kaiserstrasse unit (z11-1073-693, each array gzipped alone,
   summed over its 250 tiles) the index took 0.69 MB, more than the vertex colours it replaced
   (0.31 MB: a few colours over and over compress to little), and the owners' refs 0.40 MB, the
   strings TASK-712's table already holds; the unit's near tiles came to 156.52 MB against
   155.81 MB. So (a) the index is stored as each value's step from the one before (mod 2^16, as a
   signed step), zigzagged, `Uint16` in byte planes (`indexSteps`): a building's vertices run
   through its few entries, so the steps are mostly 0 (0.26 MB; byte planes alone gave 0.67 MB);
   and (b) an owner's ref is an index into `ids.refs` (TASK-712's table, "712's ids give the
   refs"), going on into `palette.refs` for refs the table does not name (an outline whose body
   draws no triangle of its own: its parts do), 0.13 MB. The decoder gives the index back as
   `Uint8`/`Uint16` and the owners' refs as strings (`Tile3dPalette`).
7. **Golden vector** `near3dPalette` (`tests/tiled/golden.ts` `goldenPaletteCases`): `near3dIds`'s
   meshes and table with the buildings indexed into 40 owners, some without a ref, some entries
   unused. Every old pin is unchanged.

## The bake

`buildTile3d` returns the context build's palette with its owners by ref (`tilePalette`); the near
builder passes it to `encodeTile3d`. The facts and footprints are as TASK-712 wrote them.

**The far layer keeps its vertex colours.** Its buildings are far.ts's prisms, not the context
build's pieces: TASK-713 does not touch their colours, they have no refs (TASK-712 resolves a far
hit by the footprint under it) and no owner to highlight, and the far tiles are not drawn where the
near ones are. A far palette would save bytes only, for a second shader path; not done.

## The view

1. **One atlas, not a texture a tile.** three sends a Lambert material's uniforms again only when
   the material changes from one draw to the next (`uniformsNeedUpdate` is for shader materials),
   so a texture a tile would need a material a tile, and with it every drawn style's copy
   (style-pass.ts) and every hook later laid on the shared material (weather, seasons, the quick
   stand-in). The view keeps one RGBA8 texture (`tile-palette.ts` `PaletteAtlas`, rows of 2,048
   texels, 64 rows to start, doubled when full) holding every loaded near tile's entries, and moves
   each tile's index to its place there as the tile is made (`atlasIndex`: entry e of a tile at
   texel `offset + e`), as a `Float32` attribute (exact to 2^24 texels). A tile that leaves frees
   its texels for the next. Changed texels go up as update ranges, row by row.
2. **8-bit palettes against the 8-bit vertex colours.** Both are the same byte: the old tile stored
   `round(v x 255)` a vertex, normalised, which the shader read as byte / 255; the palette stores the
   same byte an entry, and an `RGBA8` texel (`UnsignedByteType`, no colour space) read by
   `texelFetch` is byte / 255. So each vertex's `vColor` is bit for bit what it was, and the look
   cannot change. (TASK-713's float palette on main keeps the builders' 32-bit floats for the same
   reason: there the vertex colours were floats.)
3. **Old tiles.** A near tile without a palette gets an index of zeros (`Uint8`): its vertices keep
   their own colours.

## The highlight

The facts panel's building is lightened by writing its owner's entries (45 % of the way to
TASK-712's overlay yellow, in linear values) in the atlas; closing the panel, Escape or the next pick
puts them back. No geometry is made: the wall's own shading, windows and lights stay on it. A
part's pick lights its whole building (its outline's owner: the palette has no finer owner). A tile
that leaves while lit is not written back (its texels may be another's by then).

**TASK-712's overlay stays**, for three cases. (1) The Model style, the page's first, draws a wall
by its finish and seed (style-looks.ts), not by its vertex colour: on the trial root the palette
write lit the picked buildings in the Standard look and changed no wall in the Model style. Where
the drawn style is not Standard (`drawsPalette`), the overlay is drawn as well; making the Model
style show the palette would be a change to the drawn styles' shaders, not this task's. (2) A tile
from before the palette. (3) A pick whose ref has no owner in the tile under it (a building drawn
in a neighbouring tile). A switch of style while a building is lit keeps the highlight it had
until the next pick.

## Numbers

Trial: the near 3D layer of z11-1073-693 (Kaiserstrasse) and z11-1072-694 (FRA) built again with
the palette (builder label r6-36ecedfd, its other layers a2-r6's), against TASK-712's trial root (the
same build with vertex colours). The whole report: `a2/r2/722/report.txt`.

| | z11-1073-693 | z11-1072-694 |
| --- | --: | --: |
| near tiles | 250 | 207 |
| 3d archive before, bytes | 155,836,253 | 56,532,028 |
| after (index as steps, refs by the table) | 155,988,060 (+0.10 %) | 56,570,615 (+0.07 %) |
| first layout (index as is, refs as strings) | +0.46 % | +0.34 % |
| tiles uncompressed, MB before / after | 700.11 / 696.41 | 198.56 / 198.04 |
| triangles (before = after) | 11,524,278 | 4,453,062 |
| vertices (before = after) | 14,200,780 | 4,698,633 |
| building triangle corners whose colour differs | 0 of 9,999,672 | 0 of 1,845,075 |
| palette entries / owner rows | 327,021 / 109,747 | 81,337 / 27,259 |

The other meshes, the ref tables and the facts files are byte for byte TASK-712's. The bytes do
not fall: the vertex colours gzipped to little (a few colours over and over), and an index into a
palette of a few entries a building, plus the palette, costs as much; the raw tiles shrink by
0.3-0.5 %, the GPU's index (a `Float32` a vertex in the atlas) is a byte more a vertex than the old
three-byte colour.

## Left open

- The guessed roofs (the roofs layer) keep their colours: a lit building's roof is not lit.
- The far buildings keep their vertex colours (above).
- R7 rebuilds the near 3D layer of every unit with the palette; an old page reading the new tiles
  would draw the buildings without colour, so the page and the tiles go up together.
