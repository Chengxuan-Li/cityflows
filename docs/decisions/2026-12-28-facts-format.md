# The facts format, version 1: what the spec left open

Date: 2026-12-28. TASK-705, branch `task/705-facts-format`, on the shared-basis spec
(`2026-12-28-shared-basis.md`, "The facts format"). Code: `src/tiled/facts.ts`.

## Decisions

1. **Footprints are a sibling file**, `{ kind: 'cityflows-footprints', version: 1, frame, tile,
   footprints: [{ ref, rings }] }`, each ring `[x0, y0, x1, y1, ...]` and closed. Picking and the
   facts panel need the values, `box` and `topM` and never the rings; generating buildings in the
   browser (B3, 3c) needs the rings. On the bundled cities the footprints are 1.1 to 2 times the
   facts when gzipped (Freiburg 116 KB against 74 KB), so one file would make a click fetch 2 to 3
   times the bytes. The rings can also move to a binary stream later without touching the facts version. Both files
   carry the same frame and tile, and the footprints check against their facts file.
2. **Frame and tile are plain values**: `frame` the frame's id, `tile` its `{ z, x, y }` key and its
   `square` `[minX, minY, maxX, maxY]`. `box`, `square` and footprints are in the frame's units,
   from the frame's origin (not from the tile's corner). `factsOf` writes the City's local metres,
   or what its `toFrame` gives.
3. **The objects** are building outlines with a `ref`, their parts with a `ref` (`class:
   'building'`, `parent` the outline's ref, owned with their building) and points with a `ref`.
   Other areas, lines and features without a ref are left out. A structure point the importer makes
   from a building outline carries the outline's ref (TASK-593): it is the same map object, so the
   outline gives the facts and the point is not written. Any other ref two features share is an
   error.
4. **Values** are the schema's own fields: a building's or part's `sub`, `heightM`, `levels`,
   `minHeightM`, `roof`, `colour`, `material`; a point's `sub`, `heightM`, `crownM`; `name` on
   both. `crownM` is added for points, because the schema can name a source for it. Areas have no
   `name` in the schema, so `factsOf` never writes one for a building.
5. **`topM`** is the highest `heightM` the City stores for the object (with its parts), and is
   absent when none is stored. A bake may pass the top it draws instead. That top is used only for
   picking and is not a fact.
6. **Reading a newer file.** The checker drops fields it does not know, so a field added without a
   version bump still reads. Inside `sources` and `others` it is as strict as the schema.
7. **The same input gives the same bytes**: objects and footprints in ref order (code units), keys
   in a fixed order, no whitespace. The canonical JSON text is pinned by hash in the test. The
   gzip bytes are the same on one engine.

## Found, left to the owner

The City already stores a few values that the importer fills in by rule, and does not mark them:
`minHeightM` as `building:min_level` × 3 m and as 3 m for `building=roof`, a cooling unit's 5 m
`heightM`, and roof shape `flat` when only other roof tags are given (`importers/osm/context.ts`,
`structures.ts`). `factsOf` copies them as the City has them. To keep them out of the facts, the
importer must stop storing them or mark them, which is a change to the schema or the importer.

## Open for version 2

As the spec says: `alias` and a per-object date. Also: `architecture`, the other areas and lines
(both have refs), a point's `diameterM`, `structure` and `eleM`, and a `name` on the schema's areas.
