# TASK-741: Platforms, signs and station brands

Owner, 2026-12-30: "more detailed platform, infographic, and geometry, and brands", for the
Frankfurt Rhine-Main tiles first, then `main`. Sister task: TASK-740 (trains).

## Problem

Rail platforms are flat paint at ground level while the trains' floors are 0.35 to 1.26 m over the
rail. Their furniture is a teal name board, a plain box roof on posts, benches, bins and one
monospaced screen, the same in every country, with no sign of the operator.

## Change

- **Platform geometry.** Mapped rail platforms (and lines, 2 m wide) stand up from the ground as
  slabs: paved top, edge coping, side walls, the safety line and the tactile guide strip set back
  from the edges beside a track, ramps or steps at the ends where they fit. Height over the rail 0.76 m, and
  0.96 m where the S-Bahn calls and nothing else does; lower where a platform is shared with a tram.
  A slab never enters a train's envelope: where OSM's outline comes closer to a track than the
  clearance, the slab is cut back. Furniture, people, picking, lights and labels on a platform stand
  on its top. Platforms in tunnels, on bridges and on terrain follow the rail's height there.
- **Canopies**: steel columns, beams and a folded roof with a fascia and lights under it, over the
  same bays as now; mapped roofs still get columns only.
- **Furniture**: glass wind shelters, steel mesh benches, four-part recycling bins, ticket machines
  and validators, timetable cases, a station clock running on the day clock, help point, lamp
  posts, section signs A to E, platform number signs.
- **Information**: name boards, number signs, wayfinding with pictograms and exits, train
  destination displays (time, line badge, via or destination, platform, delay or note), line
  diagrams and timetable posters. Readable, and in the operator's layout.
- **Brands.** A station's brand decides colours, board layout, furniture and the entrance sign:
  `db` (white on dark blue boards, DB sign, S-Bahn and U-Bahn signs where such lines call), `vgf`
  for Frankfurt's U-Bahn and tram stops, and `generic` (today's teal) elsewhere. In the app the
  brand follows the city's place on the map (Germany or not) and the kinds of trains that call; the
  Frankfurt tiles use `db` and `vgf`.
- **Tram stops** get the same quality: shelter with glazing, stop pole with the H sign, display.

## Rules

- Placement stays a pure function of the city (T70, T73). New placed things are new optional fields
  of the furniture records. The tiled view must still draw records baked before this task, without
  the new fields: boards, displays, canopies and entrances then get the new look, and slabs, edge
  lines and new furniture appear once the station tiles are built again.
- Budgets: a busy station (Munich Donnersbergerbrücke, or Frankfurt Hbf's 24 platforms) adds at most
  40 draw calls against now: instanced meshes and shared atlases, no texture per sign where an atlas
  serves. Displays repaint at most every 30 simulated seconds and only in view.
- Marks and pictograms are drawn by our own code, nothing copied; Arimo is the only typeface. NOTICE
  states that the marks belong to their owners and are shown only to depict the real places.
- No schema or simulation change.

## In scope

- `src/render/station-furniture.ts`, `src/render/tram-stops.ts`, their 2D layers where needed,
  new `src/render/rail-brands.ts`
- `src/render3d/stations.ts`, `tram-stops.ts`, new `src/render3d/station-*.ts`, `platforms.ts`
- the platform paint in `src/render/rail-geometry.ts` and `src/render3d/rail.ts`, and the wiring in
  `src/render3d/scene.ts`
- `src/tiled/layers/transit/`, `src/tiled/layers/trains/boards.ts`, `NOTICE`
- `dev/rail-station.html`, `dev/rail-station.ts`: a station by itself for screenshots

## Out of scope

- The train files of TASK-740, `src/sim`, `src/network`, `src/schema`

## Tests

- `tests/render/T70-station-furniture.test.ts`, `T73-tram-stops.test.ts` still hold; new
  `tests/render3d/T741-platforms.test.ts`: slabs clear every track by the envelope, furniture stands
  on the slab, records without the new fields still draw, draw call budget, brand by place.
- `tests/e2e/T70-station-furniture.spec.ts`; light tiers at merge.
