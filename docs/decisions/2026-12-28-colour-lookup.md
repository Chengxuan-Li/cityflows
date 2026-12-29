# Building colour as a lookup: a colour index a vertex and a palette texture

Date: 2026-12-28. Branch `task/713-colour-lookup`, on `claude/basis-base` (94f70173). TASK-713,
the globe's ask 3. Contract change approved by the owner (2026-12-28, round 6b): a per-building
colour index and a palette in the render3d building material instead of baked vertex colours,
provided main's city view looks the same. Nothing in `src/schema` or `docs/architecture.md`
changes.

## Decision

1. **What carries the index.** The two building geometries `buildContext` returns (`buildings`, the
   plain blocks drawn with building details off, and `detailedBuildings`) lose their `color` and
   gain `colourIndex`, one unsigned integer a vertex: `Uint16` while the palette has under 65,536
   entries, else `Uint32` (the shader reads either as a float, exact to 2^24). Everything else in
   them (positions, normals, `windowInfo`, `windowSeed`, `facade`, `uv`, the floodlight) is as it
   was, vertex for vertex in the same order.
2. **A palette per owner.** The owners are the building outlines (an outline with its parts, as
   `buildingPieces` cuts it, is one owner), the city walls and gates, and the elevators mapped as
   nodes. Each owner has consecutive entries, one for each colour its surfaces were painted (walls,
   roof, infill, canopy slab, elevator glass, frame, door and cap, plinth, the plain block's top and
   sides), in the order they first occur. `context.palette.owners[i]` is `{ feature, first, count }`
   in build order; entry 0 is none. To recolour a building an app writes its `count` texels from
   `first` and sets `texture.needsUpdate`; the geometry is untouched. A theme recolours every
   entry; a highlight one owner's.
3. **A data texture, not a uniform table.** The palette is a `DataTexture`, `RGBA` 32-bit floats,
   rows of up to 2,048 texels (the side WebGL 2 guarantees), read with `texelFetch` (no filtering, so no float-filtering
   extension; `NearestFilter` keeps it complete). A uniform table cannot hold it: the bundled
   cities have 561 to 20,832 entries (below) and WebGL 2 guarantees 256 vertex uniform vectors.
   Floats, not bytes: the entries are the very 32-bit linear values the vertex colours held, so
   the lookup gives each vertex the colour it had, bit for bit; an 8-bit sRGB or a half-float
   palette would round some of them. At 16 bytes a texel (rows padded to 2,048) the texture is
   0.39 MB for the largest bundled city.
4. **The material looks it up.** `buildingMaterial(windowColour, palette)` adds, after three's
   `color_vertex` chunk: an index above 0 sets `vColor.rgb` to its texel. The texture is a uniform
   held in the material's closure, not in `userData`, which a material clone copies through JSON.
   Every drawn style's copy of the material (style-pass.ts `make`) runs the source's
   `onBeforeCompile` first, so the styles, the wet and snowy looks (wet-snow.ts) and the church
   lights read the same `vColor` as before. Shadow and depth passes read no colour.
5. **Index 0 keeps a vertex's own colour.** The drawn styles' guessed roofs (guessed-roofs.ts,
   built round the camera as it moves) share the building material and keep their vertex colours,
   with a zero `colourIndex` on their merged geometry. They are rebuilt every 500 m the camera
   moves and their colours are the finishes' (`facade.z`); a palette that grows and shrinks with
   them buys nothing now.
6. **Where the index is written.** `buildContext` paints the pieces as before and, after merging,
   turns each geometry's colours into indices (`buildingPalette`), knowing each vertex's owner from
   the runs it recorded as it pushed the pieces. One conversion point keeps every builder (roofs,
   elevators, city walls, plinths, the plain blocks) as it was and makes the equality exact by
   construction; the colour arrays live only until the merge.

## What stays vertex-coloured, and why

- The guessed roofs, as above (index 0).
- The context ground (`groundMaterial`), the 2D map, and every mesh outside the building material:
  rooftop props, balconies, structures, trees, vehicles, water. They are not buildings' bodies or
  roofs, and the task leaves them.
- Facade styles, roof finishes, windows and lit windows are not vertex colours: the model city's
  finish and wall style travel in `facade` and `uv`, the window colour is a uniform. They keep
  their paths.

## Numbers

Bundled cities, light palette. Vertices: the plain blocks' and the detailed buildings' together.
Colour bytes before: 12 a vertex (three floats). After: the index (2 bytes a vertex: every bundled
city is under 65,536 entries) plus the texture.

| City | Owners | Entries | Vertices | Before, MB | After, MB | After / before |
| --- | --: | --: | --: | --: | --: | --: |
| Freiburg | 2,779 | 10,863 | 440,424 | 5.29 | 0.88 + 0.20 | 20 % |
| Munich | 1,406 | 5,479 | 182,565 | 2.19 | 0.37 + 0.13 | 23 % |
| Sindelfingen | 147 | 561 | 25,149 | 0.30 | 0.05 + 0.01 | 20 % |
| Philadelphia | 1,528 | 5,991 | 241,929 | 2.90 | 0.48 + 0.13 | 21 % |
| Lübeck | 5,169 | 20,192 | 527,808 | 6.33 | 1.06 + 0.33 | 22 % |
| York | 1,528 | 5,825 | 262,179 | 3.15 | 0.52 + 0.13 | 21 % |
| London City Airport | 1,148 | 4,467 | 134,334 | 1.61 | 0.27 + 0.13 | 25 % |
| Heathrow | 1,359 | 5,249 | 161,658 | 1.94 | 0.32 + 0.13 | 23 % |
| Zurich Airport | 1,993 | 7,647 | 249,312 | 2.99 | 0.50 + 0.13 | 21 % |
| Boston Logan | 5,358 | 20,832 | 529,872 | 6.36 | 1.06 + 0.39 | 23 % |
| Lübeck-Wulfsdorf | 2,517 | 9,834 | 207,933 | 2.50 | 0.42 + 0.20 | 25 % |

About four entries an owner (at most 17, a Lübeck building of many coloured parts): the plain
block's top and sides (the same two colours for every building, kept per owner so a plain block
recolours with its building), the walls and the roof. Every vertex of both geometries resolves to
the colour the base wrote (T713 city test, the hashes of the base's colour arrays).

## Look: before and after

Playwright, `a2/r2/713/shots.mjs` (outside the repository): the base and this branch built in the
test mode, the same GPU (RTX A5000, ANGLE D3D11), 1280 x 800, reduced motion (the wall clock
frozen), external tiles refused. The 13 bundled cities (the ten real places, Lübeck-Wulfsdorf,
the town and the grid; the last two have no buildings), each in 2D, and in 3D in Standard and the
model city, at day and at night, from two poses (the city's opening 3D view, and a near one at its
centre: four times the zoom, pitch 50°, bearing 35°). A shot is taken once two screenshots in a row
are identical. 117 shots a run; the base was shot twice, to measure what differs from one run to
the next with nothing changed.

| Views (shots) | Base against base: shots, pixels, step | Base 1 against branch | Base 2 against branch |
| --- | --- | --- | --- |
| 2D (13) | 6, 239, 4 | 7, 93, 7 | 6, 270, 7 |
| Model city, day (26) | 5, 15, 1 | 5, 23, 1 | 5, 26, 1 |
| Model city, night (26) | 7, 16, 1 | 7, 20, 1 | 3, 14, 1 |
| Standard, day (26) | 12, 167, 18 | 13, 206, 6 | 13, 195, 18 |
| Standard, night (26) | 18, 524, 6 | 17, 440, 6 | 18, 502, 6 |
| All (117) | 48, 961, 18 | 49, 782, 7 | 45, 1,007, 18 |

(Shots that differ, pixels that differ, largest step of one channel out of 255, at 1280 x 800, so
1.0 M pixels a shot.) The base differs from itself as much as from the branch: the same few
scattered pixels, mostly a step of 1, in the 2D map (which this change does not touch) and in the
town (which has no buildings) as often as anywhere. Counted against three runs, the pixels where one
run differs while the other two agree number 368 for the first base run, 593 for the second and 414
for the branch. Looked at, the branch's odd pixels lie on the ground, along hedges and tree lines at
field edges, on taxiway and road edge lines and in the 2D map; none on a building wall or roof. They
are this GPU's run-to-run noise in drawing vegetation, lines and lawns, not this change. The
difference this change makes to a picture is 0, as it must be: the T713 city test and the unchanged
geometry digest in `building-parts.test.ts` show that every building vertex gets the same 32-bit
colour as before, and the shader passes it on through the same `vColor`.

## Frankfurt's near 3D tiles

`src/tiled/geometry3d.ts` on `claude/a2-round2` stores a near tile's `buildings` and
`detailedBuildings` with every attribute their geometry carries, `color` quantised to `Uint8`
(1/255, linear), vertices welded by equality of all attributes. A later port (not this task) would
carry the index so:

- **A tile palette.** The tile's owners are the buildings it holds. The bake renumbers their entries
  from 1 within the tile (first use order, as here) and stores the palette as one more array,
  `<mesh>:palette`, `Uint8` RGBA quantised as `color` is today (or the tile's colours shared by both
  meshes), with the owner table beside it: each owner's `ref`, `first` and `count`.
- **The index** as a `Uint8` attribute under 256 entries, else `Uint16`; `colourIndex` takes
  `color`'s place in `MATERIAL_ATTRIBUTES` and in the welding key. Within one building the same
  colour is the same index, so the welding finds the same vertices, except where two buildings
  shared a vertex with every other attribute equal (their `windowSeed` differs, so practically
  never).
- **Bytes.** Three bytes a vertex of colour become one or two, plus four bytes an entry (about four
  entries a building, as here); not measured on a tile.
- **The view** makes a `RGBA8` (`UnsignedByteType`, normalised) texture of a tile's palette and
  gives each tile's building mesh its own material uniform (or one atlas of the loaded tiles'
  palettes, the index offset per tile). An 8-bit texel normalised reads as the same value the
  `Uint8` normalised attribute gave, so Frankfurt's look does not change either.
- **With TASK-712's ref table** (ref to triangle ranges, the same tile), the owner table makes a
  picked building's highlight one texel write per entry.

`geometry3d.ts`'s quantiser rejects any array type but `Float32Array` and `Uint8Array`, so until the
port a bake that takes main's builders reads the colours back through `vertexColours`
(building-palette.ts), which returns the per-vertex colours this note's lookup gives.

## Left open

- Roles: an entry does not say whether it is a wall or a roof; an app colouring roofs alone would
  need the role per entry (one byte, from the piece that painted it).
- An appearance change (light and dark) still rebuilds the context; with the palette it could
  rewrite the texels instead.
- The guessed roofs in the palette, if an app needs to recolour them.
