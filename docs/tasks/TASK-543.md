# TASK-543 — Facade variety, windows at real scale and industrial buildings (Model city)

Status: built 2026-12-15 on `task/543-facades` from main `1ec2c78d` (Claude subagent for the lead), six phases, waiting
for the lead's review; owner request of
2026-12-15 (more facade variety in the Model city, windows at a fixed real-world scale, industrial buildings with their
own roof look).

**Goal.** In the Model city (`model` in code), facades that read as real buildings of their region and age, with
windows of a real size wherever they stand, and industrial estates that look like sheds and works rather than offices.
Display only and deterministic by each building's seed; rules, never per-OSM-id lists; mapped tags first; Standard, the
diorama and the other drawn styles and 2D unchanged.

## In scope

- `src/render3d/facade-style.ts` (new): a building's wall finish, colour, age and street storey from its tags, its size,
  the land it stands on and the city's region (as `roof-finish.ts` does for roofs).
- `src/render3d/context.ts`: the facade's wall runs (segments meeting at a shallow corner share one run) and the facade
  style, carried in the walls' `uv` (no style reads it but the Model city).
- `src/render3d/style-looks.ts`: the Model city's building shader (`modelBuilding`): storeys and bays at real size,
  street storeys, palettes, age character, window details, industrial walls; a ribbed metal roof finish.
- `src/render3d/style-pass.ts`: the walls' style reaches the seeded styles' shader.
- `src/render3d/roof-finish.ts`: metal roofs on industrial buildings and big retail sheds.
- `src/render3d/guessed-roofs.ts`: sawtooth (north-light) roofs on large near-rectangular industrial footprints; gables in
  their walls' finish.
- `src/render3d/rooftops.ts`: skylight strips, vents and plant on industrial roofs (Model city only).
- Tests next to these units; `docs/plan.md` row.

## Out of scope

- Balconies or any other facade geometry; Standard's lit windows (`buildingMaterial`), which keep their 2.8 m cells.
- New imported tags: `shop`, `amenity`, `start_date` and `building:architecture` are not in the city data (the importer
  keeps a building's `building`, `building:levels`, `height`, `building:colour`, `building:material` and roof tags only);
  street storeys and ages are guessed from what is imported. `src/schema` and `docs/architecture.md` do not change.

## Acceptance

1. Windows keep a fixed size in metres whatever the wall: upper storeys 2.8 to 4.2 m, a taller street storey (3.8 to 5 m)
   under shops; mapped levels that imply storeys outside that range give real storeys plus an attic band, never
   stretched or squashed windows. A whole number of evenly spaced bays per wall run, inset from its corners: no window
   is cut at a corner or an edge.
2. Street storeys: shopfronts (tall glazing, a fascia, doors) on retail and commercial buildings and on the mixed blocks
   of commercial land and dense centres; a darker stone base with doors on residential buildings.
3. Facade palettes by the roofing region of `roof-finish.ts`: central Europe pastel render, Britain London stock and red
   brick, North America red brick and brownstone, a neutral mix elsewhere; mapped `building:colour` and
   `building:material` win. The glass towers stay.
4. Age character guessed from height, footprint and type: older buildings with narrow tall framed windows, a cornice and
   string courses; post-war ones with wide or ribbon windows and panel joints; new ones with large glazing and fins.
5. Close up: shutters (central Europe), blinds at varied heights, sills and the odd planter, fading out with distance
   as the window grid does.
6. Industrial and warehouse buildings: metal walls (corrugated or panel), loading doors, high strip windows; metal roofs
   (ribbed sheet), sawtooth roofs on suitable large footprints, skylight strips and rooftop units within the extras'
   distance limit.
7. Standard, the diorama and the other styles pixel-identical; Model city frame time within about 0.1 ms of main; the
   extras' build time reported. `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light` and the render unit
   tests pass.

## Results

Commits, one per phase: windows at real scale (`3f74e177`), street storeys (`598b8e3a`), palettes by region
(`69cd0586`), age character (`3efb3da6`), window details (`b9ef7688`), industrial buildings (`81c3fc82`).

- The walls' style rides in `uv` (x: the colour, packed sRGB; y: code bits, `facade-style.ts` `styleBits`); every other
  surface's `uv` is zero. Standard has no map on its building material, so it never reads it: Standard, the diorama,
  line, low-poly and cartoon render pixel-identical to main (15 views, Freiburg, Munich and Philadelphia).
- Standard's lit windows (`buildingMaterial` in `context.ts`) keep their 2.8 m cells; only the Model city's shader
  changed.
- No `shop`, `amenity` or `start_date` in the city data: street storeys come from `building=*`, commercial land and the
  built share round a building; ages from the mapped finish, roof shape, density, footprint and height.
- A TASK-541 slip fixed on the way: a wall without windows (a shed without mapped levels) read its height as a roof
  finish and drew navy, solar or glass in the Model city.
- Timings, this machine. GPU time per frame (bench/model-city-fx.ts, 1920 x 1080, two passes of five rounds, Model
  city at Balanced, before and after): Freiburg 1.81 / 1.81 ms to 1.79 / 1.83 ms, Munich 1.54 / 1.53 ms to 1.56 / 1.55 ms;
  at night Freiburg 1.55 / 1.63 to 1.56 / 1.65 ms, Munich 1.33 / 1.31 to 1.35 / 1.38 ms: within 0.07 ms, mostly
  0.02. The context's build (`buildContext`, interleaved medians of 11): Freiburg 292 to 316 ms, Munich 105 to 118 ms,
  Lübeck 354 to 385 ms, Philadelphia 130 to 143 ms. The Model city's extras (guessed roofs and roof props, 1.5 km round
  the centre): Freiburg 232 to 237 ms, Munich 74 to 81 ms, Lübeck 283 to 312 ms, Sindelfingen 10 to 18 ms.
- Known limits: the awnings of `rooftops.ts` stay at 3.2 m on the taller shop storeys and on homes with a stone base
  (sheds no longer get them); the snow lies on a sawtooth shed's flat roof under the teeth.

