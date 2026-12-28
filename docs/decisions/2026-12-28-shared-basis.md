# A shared basis for the tiled apps: Frankfurt and the globe

Date: 2026-12-28. Branch `task/700-shared-basis`, on `claude/basis-base` (main `d64f124f` plus the
globe line's TASK-579 and TASK-593: sources beyond OSM, refs, seeds from refs). Round 6 of the
Frankfurt A2 pilot (lead session). Inventories: TASK-700 (what `claude/a2-round2` adds over main)
and TASK-701 (what `prototype/globe` adds over main), kept outside the repository.

## Owner decisions (2026-12-27)

- Frankfurt (`claude/a2-round2`, the full demonstration: replayed cars, timetables, the FRA airport
  day) and the globe (`prototype/globe`: the whole world, street to continent, nothing heavy
  hosted) are separate apps, built and hosted in parallel. Frankfurt is not drawn inside the globe.
- They share one code and schema basis, and that basis lives on main.
- The globe line's refs, seeds and sources work lands on main first. Frankfurt does not wait for
  it: the basis branches start from it.
- Frankfurt's tasks are numbered 700-799 from now on (both lines used 576-595 in round 5).

## What the basis is

1. **The schema** (`src/schema`): one version for both apps, the city features as TASK-579 and
   TASK-593 define them: `ref` (`<ns>:<type>/<id>`, at most one `#<kind>/<id>` suffix), `City.sources`
   (`DataSource` with `how`), `sources` (a `SourceRef` per field), `others` (the values that lost).
   Where the TASK-593 note lists `how` as including `derived`, the code is right: the values are
   `measured`, `mapped`, `observed`, `estimated`, `generated`.
2. **One generator.** Buildings, roofs, trees and street detail are drawn by `src/render` and
   `src/render3d` (`buildContext`, `guessedRoofs`, `buildRoof`, the vegetation placers), seeded from
   refs as TASK-593 has it. Frankfurt's bake and the globe's browser generation both call it; neither
   app keeps a fork. Frankfurt's changes to these builders (the tiled build steps, a tile's
   ownership of a feature) come to main in a later step, after Frankfurt has taken the seeds work.
3. **The tiled core**: `src/tiled/` on main, at the same paths Frankfurt uses, so Frankfurt takes it
   by a merge. 17 files (about 4,300 lines, with their tests), copied from `claude/a2-round2` at
   `2fcfa04f` and cut so they import nothing outside the set but `geo/projection` (types):
   - grid, levels and blocks: `grid.ts`, `lod.ts`;
   - fetching: `tiles.ts` (the request queue and loader), `pmtiles.ts`, `file-cache.ts`,
     `pack-open.ts`;
   - formats: `format.ts` (the container), `geometry3d.ts` (near and far 3D tiles), `layers/format.ts`
     and `layers/tile.ts` (layer tiles), `coarse.ts` (the coarse levels), `far-roofs.ts`,
     `place-names.ts`, the terrain heights format and stream (`layers/terrain/heights.ts` and the
     pure half of its view);
   - the release: `release.ts`, generic, with an extension point;
   - the pure half of `stream3d.ts` (which tiles are wanted, in what order, covering).
4. **A decode worker** (new): tile files decoded and their buffers built off the main thread, as a
   protocol either app's view uses.
5. **A facts format** (new): per tile, the facts of the objects it owns, keyed by `ref`.

Frankfurt only, not in the basis: the car day and its traffic core, trains and timetables, the FRA
airport day, the A2 build benches and release data, the airfield layer. The looks (weather,
seasons, clouds, night glow) stay Frankfurt's until the globe wants them.

## Rules

### The cuts (so the core imports only itself)

1. `coarse.ts` stops importing `coarse-ground.ts` (a cycle that pulled in `render3d/context` and
   about 127 files): `GROUND_TEX`, the sRGB tables, `shrinkGround`, `ROOF_SEEN` and `ROAD_GAIN` move
   into `coarse.ts`; painting the ground picture stays on the build side.
2. `pack-open.ts` stops importing the airfield layer: the layers that open at every level are a
   parameter (written by the packer into the release's layer entry).
3. `COARSE_LAYER` moves to `format.ts`.
4. `stream3d.ts` is split: car placement and `pointOnLine` stay with Frankfurt's traffic display.
5. `layers/types.ts` is split into the tile contract (`layers/tile.ts`, core), the build contract
   and the view contract (per app).
6. three leaves the formats: `layers/format.ts` checks a geometry by its fields, not
   `instanceof BufferGeometry`; `toBufferGeometry` and `cutFarLayer` move to an adapter file the
   views import.
7. `coarse-view.ts` stays per app for now (it draws with Frankfurt's night glow and seasons).

### The frame

A tile's coordinates come from a **frame**, passed to the grid and stored by id in every release and
pack file. Frankfurt's frame is today's: one local Web Mercator frame a place, scaled by
cos(lat0) round its origin, its z16 side rounded to a 1/1024 m lattice anchored at the z16 tile
holding the origin, positions stored from the tile corner and snapped to the lattice. Its
arithmetic stays bit-identical (`grid.test.ts` pins it); every A2 tile key and byte depends on it.
The globe's frame is world z14 integer units (4,096 a z14 tile, 2^26 round the world), one frame a
z14 tile, placed into the session's frame by a translate and a scale. The core implements both; a
frame carries: tile squares and `tileAt` in its coordinates, `sizeAt`, the placement of a tile
into a scene frame, the snap quantum, whether positions are from the corner or the middle, lon/lat
conversion, and a serialisable id. A release or pack names its frame; a reader refuses a frame it
does not know.

### Formats and versions

- No format had a byte test; the live A2 release (42 GB) is the only reference. Before any format
  changes, each gets golden vectors: a small fixed input whose encoded bytes are pinned by hash,
  checked against the encoder that built the live release.
- A reader accepts its version and the versions it lists as readable. A change that only adds a
  field does not bump the version. A bump is a decision, named in a note.
- The container stays `CFT1`, version 2.

### The release

- Generic: packs, groups, opening bundles, wanted tiles, synthesised manifests, retries, the coarse
  join and the derived layers.
- Each app registers what else it ships (`join.ext` in the release, `TileSource.register({ name,
  mount, isPath, priorityClass, keep })` in the page): Frankfurt registers traffic, trains, the
  airport and its side files. The typed `join.traffic`, `join.trains` and `join.airport` of release
  version 2 stay readable, so the live release keeps working.

### The request queue

`tiles.ts` gains an `AbortSignal` for requests in flight: a tile no longer wanted is cancelled, not
only dropped from the queue. The queue's order, its cap and its cache rules are unchanged.

### The decode worker

A tile's file is fetched, gunzipped and decoded, and its buffers are built, in a worker; the main
thread receives transferable buffers and makes the GPU objects. The name is `tile-worker.ts`
(`worker.ts` is Frankfurt's traffic worker). Shader compilation ahead of time stays as it is
(Frankfurt compiles each kind's programs at the start and joins a tile once its programs are
ready). The globe's generation worker (`dev/globe/pack.ts`, `unpack.ts`) is the starting point for
the transfer; its shader-text trick stays with the globe until both need it.

### The facts format

One file per owning tile: `{ kind: 'cityflows-facts', version: 1, frame, tile, import, sources,
objects }`, `import` the city's `GeoSource` and `sources` the `City.sources` the objects name. Each
object: `ref`; `class`; `parent` (a part's building); `values` under the schema's own field names
(`sub`, `heightM`, `levels`, `minHeightM`, `roof`, `colour`, `material`, plus `name`); `sources`
(a `SourceRef` a field) and `others`; `box` and `topM` for picking. Footprints are a separate
stream keyed by `ref`. Seeds are not stored (they come from the `ref`). Values a rule fills in
(a storey height, a roof shape by building type) are not stored, as the 2026-12-21 data-sources
note has it: each app computes them when it draws. Open for version 2: `alias` (another source's
id, e.g. an Overture GERS id) and a per-object date.

### Ownership

- The core files on main change only by PRs; the Frankfurt session keeps them; the globe reads
  them and asks for changes through the owner.
- Neither app edits the other's code (`dev/globe` is the globe's; Frankfurt-only modules are
  Frankfurt's).

## Consequences

- Taking the seeds work changes almost every generated value in Frankfurt (TASK-593 replaced the
  sine hashes by `mix32` streams): every guessed roof, its finish and colour, facade style, balcony
  and rooftop prop, every generated tree (size, species, the placed ones' positions), structure
  turns, crop and ground-cover patterns. Footprints, mapped heights and roofs, roads, terrain, cars,
  trains and the airport day are unchanged. Frankfurt is therefore rebuilt whole when it takes
  main's builders (TASK-7xx, round 6 batch B2); a byte-identical pack is expected only for the
  layers that draw nothing seeded.
- For the globe, from this note: its relation buildings write `osm:relation/<id>` without the
  `#node/<lowest node>` suffix the schema requires (one building, two refs); its `#<index>` and part
  `#<n>` suffixes fail the schema's pattern; its detail features carry hashed ids in the `osm`
  namespace; it does not read Overture's per-property sources; it calls five builders by the names
  main has (`placeTreesParts`, `placeStreetParts`, `buildGeometryParts`, `greeneryParts`,
  `buildWalkParts`), which Frankfurt has renamed `*Steps`; its request loop has no in-flight cap,
  priority or cancel, which the core's queue has.
- Frankfurt's page keeps running on its own copies until batch B2 merges the basis.
