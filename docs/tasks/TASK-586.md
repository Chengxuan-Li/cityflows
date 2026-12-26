# TASK-586: Jet bridges dock to the aircraft in the tiled view of Frankfurt airport

Follow-up of TASK-579 (A2 round 3, lead, 2026-12-26). Decision note:
`docs/decisions/2026-12-26-fra-jet-bridges.md`.

## Problem

- **The bridges stood still.** The tiled view replays Frankfurt's day (TASK-579), but the jet
  bridges were baked into the static `airport` layer, parked. A parked aircraft at a contact gate
  had no bridge at its door.
- **The bridges at Terminal 1 were buried.** The layer drew them at the airfield's elevation (the
  middle of the first runway). The apron at Terminal 1 lies some 10 m above it, so the bridges
  there were under the paving. The replay already lifts each aircraft by the ground under it.

## Change

- **The docking is a pure function of the day's files.** `dockBridges`
  (`src/tiled/layers/aircraft/bridges.ts`) takes the app's bridge layout (`apronLayout`) and the
  day's aircraft keyframes:
  - A parked aircraft is matched to the bridged stand its nose stands at (within 3 m).
  - The app's `JetBridgeStates` is updated at every time an aircraft parks, becomes ready for
    pushback or leaves. Each bridge's transitions are recorded.
  - An aircraft parked under a minute is not offered to the bridges. The sim parks aircraft it tows
    off at once for a second, and the bridge would twitch.
  - `bench/fra-jet-bridges.ts` runs it on a day's folder. It compiles the unit (`--rederive-codes`
    as the day's run) and writes `bridges.bin.gz` and the manifest at format 2.
- **The replay format grows, additively.** The manifest's `format` is 2 and it names the bridges'
  file (`bridges`: file, format, bytes, sha256, count, figures). The hour files are format 1 as
  before. The bridges' file (kind `cityflows-tiled-airport-bridges`, format 1) holds each bridge's
  rotunda, fixed link, tunnel length and parked cab, and its transitions: time, starting progress,
  target and docked cab. It is 2.8 kB for the day.
- **The page draws the bridges.** `ReplayBridges3D` (`bridges-view.ts`) draws them with `Apron3D`'s
  parts: two instanced meshes, so two draw calls. Only a bridge whose cab moved rewrites its
  instances. Each bridge stands on the ground under its rotunda, and its cab docks at the door's
  sill above the ground under the cab. The bridges cast shadows within 600 m of the camera, as the
  aircraft do. They are hidden where a tunnel would be under 0.4 px wide.
  `window.cityflowsTiled.airport().bridges` gives the bridge count and how many are docked and
  moving.
- **The airport layer leaves the bridges out** (format 2, `airport@2` in the build cache).
  `Apron3D` takes `{ bridges: false }`. The masts, boards and glazing stay. Two pieces of
  `Apron3D` are now shared functions: `bridgeFixedParts` and `bridgeMovingParts`. In
  `src/render/apron.ts`, `bridgeProgress` and `bridgePose` are now shared functions too, and
  `JetBridgeStates` gains `transition(i)`. City mode draws the same as before.
- **Data.**
  - Unit z11-1072-694's airport layer was rebuilt and its pack repacked:
    `packs/11-1072-694.acd8b23ba10b7aac/`. Only `airport.pmtiles` is new; the other archives are
    hard links to the online pack's.
  - The day was docked into `airport/e964754dacb0e4eb/`. Its hour files are hard links to TASK-579's
    day.
  - Both are listed in the test root `a2/r2/586/tiles/a2-lite` (release `2a4124a9f880ef38`).

## Tests

`tests/tiled/T586-jet-bridges.test.ts`:

- Arrive, park, ready, push: the bridge starts docking at parking and starts retracting when the
  aircraft becomes ready. It is parked again 4 s later, before the pushback.
- At every second the docking matches `JetBridgeStates` run on live snapshots.
- An aircraft parked under a minute gets no bridge.
- An aircraft parked off a stand's point gets no bridge.
- The bridges' file round trip holds every pose to 2 cm.

`tests/city/T586-jet-bridges.city.test.ts`:

- At Zurich, each bridged gate's reference aircraft is spawned parked by the sim. Matched from its
  keyframes, it docks where `JetBridgeStates` docks it from the snapshot, to the same cab pose.
- `Apron3D` with `{ bridges: false }` draws masts and boards only.

## Left open

- **Terminal 2 has no bridges.** The import has no contact stands there: piers D and E are all
  remote.
- **Most contact gates at Terminal 1 have no bridge.** The app's rule bridges 10 of Terminal 1's
  contact gates: 4 at A, 6 at B, none at C.
  - Pier C's buildings carry no height tag.
  - At 20 A and B gates the docked cab is under 9 m from the facade, so the tunnel would be under
    4 m.
  - Terminal 3 has 22 bridges: 9 at H, 13 at J.
  - Changing the rule changes city mode, so the rule is unchanged here.
- **The stand boards in the layer follow the stored stand codes.** They are placed for 27 bridges.
  The replay's 32 bridges follow the re-derived codes.
