# TASK-705: The facts format, per tile, keyed by ref

Round 6 of the A2 tiled pilot, batch B1 (lead, 2026-12-27), on `claude/basis-base`. Spec:
`docs/decisions/2026-12-28-shared-basis.md`, "The facts format". Decision note:
`docs/decisions/2026-12-28-facts-format.md`.

## Problem

- **No app can say what a drawn building is.** Frankfurt's tiles carry no ids, and the globe keeps
  its own `BuildingFacts` and `Pick` with fields the schema does not have. Neither can show a
  building's values and where each came from.
- **The schema already has the pieces** (TASK-579, TASK-593): `ref` on context features, `City.sources`,
  a `SourceRef` per field and `others`. Nothing writes them into a tile.

## Change

- **The format** (`src/tiled/facts.ts`, version 1): one facts file per owning tile,
  `{ kind: 'cityflows-facts', version: 1, frame, tile, import, sources, objects }`. Each object has
  its `ref`, `class`, `parent` (a part's building), `values` under the schema's field names plus
  `name`, `sources`, `others`, `box` and `topM`. Footprints are a sibling file keyed by `ref`
  (`cityflows-footprints`). No seeds, no values a rule fills in.
- **The validator** (zod, as `src/schema`): refs on the schema's pattern and unique, sources named by
  an object are the file's, `import` reserved, parents are buildings of the file, no unknown field.
- **Encode and decode**: canonical JSON (objects by ref, keys in a fixed order), gzip by
  `CompressionStream`.
- **`factsOf(city, inTile)`**: the facts of a City's buildings, building parts and points with refs
  that a predicate says the tile owns, copied from the City, never filled in. A part goes with its
  building.
- Nothing imports the module yet: main's app is unchanged.

## In scope

- `src/tiled/facts.ts` (new), `tests/tiled/T705-facts.test.ts` (new)
- `docs/tasks/TASK-705.md`, `docs/decisions/2026-12-28-facts-format.md`

## Out of scope

- `src/schema` (read only), the other `src/tiled` files of the basis (TASK-702/703), any view,
  bake or fixture.

## Tests

`tests/tiled/T705-facts.test.ts`: good and bad files, a round trip through the gzip bytes, `factsOf`
on a bundled city with refs and on a small City with sources and others, ownership by a predicate
(each object in exactly one tile of a split), no rule-filled values, the same bytes from the same
input.
