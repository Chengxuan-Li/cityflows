# TASK-593: Map ids on context features, seeds from them, and a wider source contract

Owner request 2026-12-25 ("Implement TASK-593 on its own branch"), after the owner's decisions of 2026-12-24
(source ids and seeds first, the `Math.sin` hashes replaced in the same change, the provenance contract as schema
only). Lead task. It brings TASK-579 (`139e1941`, never merged) to main with its storey figure corrected.

## Problem

- A context feature did not say which map object it came from. Two imports of one building could not be matched,
  and a correction could not name what it corrects.
- A building's seed was a hash of its outline in the project's frame. Moving the origin, or cutting the outline
  at another import boundary, gave the same building another roof guess, wall colour and balcony style.
- Trees were seeded by their index in the feature list and street trees by the road's id, a counter. One feature
  more renumbered the rest.
- Twelve generators drew from `fract(sin(x) * 43758.5453)`. Its result depends on the platform's `Math.sin`, and
  it is uneven for the large arguments an id gives.

## Change

### 1. Ids

`ref` on a context area, on each building part, on a line and on a point: `<namespace>:<type>/<id>`, with an
optional `#<kind>/<id>` for one piece of an object.

| Made from | `ref` |
| --- | --- |
| an OSM node, way | `osm:node/<id>`, `osm:way/<id>` |
| a ring of an OSM relation | `osm:relation/<id>#node/<lowest node id of the ring>` |
| an object of an extract with no id yet (id 0 or below) | `local:<type>/<id>` |
| a generated town's feature | `gen:<type>/<id>` |

- The namespaces are not a closed list: the schema accepts any lower-case name. `overture` comes next.
- **Every** ring made from a relation carries the `#node` suffix, also when the relation gives one ring. An
  extract cut short can lack a member way, so the same relation gives one ring in one import and two in another;
  with the suffix on all of them the rings that remain keep their refs. The node is the lowest one the ring does
  not share with another outer ring of the relation.
- The runs one way is cut into (a missing node, the import boundary) share its ref.
- A structure point made from a building outline has the outline's ref. Among building outlines a ref is unique,
  and the boundary rejects a city where two share one.
- A gate inferred at the end of a mapped lock is a piece of the lock's way: `osm:way/<id>#node/<end node>`.
- The sea, closed from coastline ways against the import boundary, is no single map object and has no ref.
- Roads and nodes are unchanged: they have `provenance.osmIds`.
- No schema-version bump. Old files have no `ref`.

### 2. Seeds

`src/geo/seed.ts`: `seedOfRef`, `seedOfRefs` (order-free), `childSeed`, `unit`, `stream`, `latticeUnit`,
`sequence`, `featureSeed`.

- `featureSeed` is the hash of the feature's `ref`. Without one (an old project, a local edit) it is the hash of
  the outline, line or position, as before.
- `buildingSeed` takes the feature. The pieces of a building's body that its parts leave are seeded
  `<ref>#rest/<i>`, derived when drawn and not stored.
- Trees: a mapped tree, a tree row and a planted area draw from their own feature's seed, and features are
  visited in the order of their seeds. Street trees are keyed on the road's OSM way and first node, and the side.

### 3. Hashes

All twelve CPU sine hashes are replaced with integer hashes (`mix32`, the finaliser the lit windows already
used): `facade-style`, `roof-finish`, `guessed-roofs`, `rooftops`, `greenery`, `branched-trees`, `crops`,
`ground-cover`, `rail`, `allotments`, `turbines` and `src/render/structures`. `unit(seed, salt)` is written so that a shader
can compute the same number from a 32-bit seed. The sine hashes in GLSL stay: they are per-pixel noise, not
verdicts.

### 4. Source contract (schema only)

On top of TASK-579's `City.sources` and per-field `sources`:

- `sources` can also name `colour`, `material`, `roof.colour` and `roof.material`.
- `others`: the values that lost, per field, each with its source: `{ value, source, confidence? }`. The source
  key `import` means the import (`geo.source`) and is reserved: `City.sources` may not define it.
- `DataSource.how`: `measured`, `mapped`, `observed`, `derived` or `estimated`. `DataSource.by`: who made it;
  required when `how` is `observed`.
- Nothing writes these yet. The LiDAR importer stays on its branch.

## In scope

- `src/schema/city.ts`, `src/schema/city.schema.ts`, `docs/architecture.md`
- `src/geo/seed.ts`, `src/importers/osm/ref.ts` (new)
- `src/importers/osm/{context,buildings,power,landforms,structures,turbines,waterworks}.ts`,
  `src/importers/generated.ts`
- `src/render/{lighting,vegetation,structures}.ts`, `src/render/layers/structures.ts`
- `src/render3d/{allotments,balconies,branched-trees,context,crops,facade-style,garage-doors,greenery,ground-cover,guessed-roofs,rail,roof-finish,roofs,rooftops,structures,turbines}.ts`,
  `src/render3d/themes/extras.ts`
- `dev/specimen/{labels,rules,specimen}.ts`: the specimen town drops its refs, so its plots stay seeded by their
  outline and its nudges still reach each verdict.
- From TASK-579: `bench/withhold.ts` (corrected), `src/project/manifest.ts`, the decision note, `docs/tasks/TASK-579.md`
- `fixtures/projects/*.cityflows.json` rebuilt with `bench/bundled-cities.ts`

## Tests

- `tests/importers/T593-refs.test.ts`: refs of a way, node, part and line; every ring of a relation suffixed; the
  same refs with the members reordered, with a member way missing (a truncated extract) and with one ring only;
  two rings touching at their lowest node; an object listed twice.
- `tests/render/T593-seeds.city.test.ts`, on `fixtures/osm/freiburg-altstadt.osm`:
  - the city moved 512 m: every building keeps its seed and every drawn verdict; without refs over 99% change;
  - two imports with origins 500 m apart: every shared building has one seed, also where a boundary cuts it;
  - one building removed: every other seed holds, and no tree changes more than 60 m from it;
  - the feature list reversed: no verdict and no tree changes;
  - without refs, seeds survive the project file.
- `tests/render/T593-hash.test.ts`: pinned values; chi-square over 65,536 seeds in 64 bins; correlation between
  salts, neighbouring seeds and streams under 0.02; no `Math.sin(` hash left in the TypeScript under `src`.
- `tests/project/T579-sources.test.ts`, extended: `others`, `how`, `by`, the reserved key, a duplicate ref.

## Changed expectations

- Eleven importer tests now expect `ref` on the features they list (`structures`, `T44-context`, `V106-trees`,
  `V107-lamps`, `wind-turbines`, `V274-elevator-points`).
- Six pinned hashes moved because noise and tree seeds changed: flat water and terrain water
  (`water.test.ts`, `waterworks.test.ts`), and the lamps of four places in `V117-visual-fixes` (lamps keep clear
  of trees).
- `V106-vegetation`: Munich's wood trees are 37, not 43 (each forest draws from its own seed; the density is
  the same).
- Archive pins: Freiburg's manifest hash, the four airports' file hashes (`bundled-cities`) and the two
  generated cities' `City` hashes (`T465-same`; their XML is unchanged). With the refs stripped, each of the
  eleven rebuilt cities equals the one before.
- `water.test.ts`: the bank noise's largest step between samples 4 m apart is 0.155 with the new lattice hash;
  its bound moved from 0.15 to 0.2.
- `V107-street`: the grid's generated lamps are 1, not 0. A lamp stands only where street trees leave 8 m free,
  which the trees' new seeds do at one station.
- `V543-roof-clearance`: the test's helper compared spans along edge normals with the clearance, and called
  two footprints 0.22 m apart, corner to corner, nearer than 0.19 m (a roof window and a vent in Freiburg, with
  the new draws). It now measures the distance. The placement code is unchanged and keeps its 0.2 m.

## What is still tied to the project's frame

Found while testing, and not changed here:

- The share of built ground round a building (`builtShare`) is summed in 32 m cells from the project's origin and
  over the buildings of the import. With origins 500 m apart, 21 of 362 whole Freiburg buildings got another
  verdict from it (age, street storey, shutters and what follows from them), with equal seeds.
- Position-keyed noise (crops, ground cover, rail mottle, allotment fences, bank noise) reads local coordinates.
- Planted areas are filled from the project's middle out, which matters only where the tree cap is reached.
- Removing a building from an extract also removes its place and parking in the import, which moves kerbside
  things elsewhere. Seeds are not the cause.

## Not in this task

- No importer of another source, no writer of `sources` or `others`, no reader that ranks them.
- No `ref` on roads, nodes or transit.
- The GLSL noise.
- README pictures and judge baselines are not remade: every Model city look that draws from a seed changes once.
