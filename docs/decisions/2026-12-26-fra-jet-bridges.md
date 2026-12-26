# Jet bridges docking at Frankfurt in the tiled view (TASK-586)

Status: test version on `task/586-jet-bridges`, A2 round 3. Nothing pushed or merged. Follows
`2026-12-26-fra-aircraft.md` (TASK-579, F11 "Jet bridges stay parked").

## Decisions

- B1. **The layout is the app's.** The bridges are `apronLayout`'s, placed on the airside the day
  ran (bench `--rederive-codes`, with the unit's buildings for the terminal heights). Frankfurt
  maps no bridge ways, so the rule places them (TASK-315): 32 bridges.
  - Terminal 1: 4 at pier A, 6 at pier B, none at pier C.
  - Terminal 3: 9 at pier H, 13 at pier J.
  - Terminal 2: none. The import has no contact stands there; piers D and E are all remote.
  - The rule is unchanged: changing it changes city mode. See "Left open".
- B2. **The docking is offline and a pure function of the day's files.** `dockBridges`
  (`src/tiled/layers/aircraft/bridges.ts`) works from the layout and the aircraft keyframes alone:
  - Each run of parked or ready keyframes is matched to the bridged stand whose point (the
    compiled stand's `pos`, where the nose stands) lies within 3 m of the aircraft's nose.
  - The app's `JetBridgeStates` is updated with the aircraft at stands at every time one parks,
    becomes ready or leaves. A bridge docks over 45 s from parking and retracts in 4 s from ready.
    The sim prepares 5 to 10 s before the pushback, so the bridge is parked again before the
    aircraft moves.
  - Each bridge's transitions are recorded as the class holds them: progress from, target, since,
    docked cab.
  - One rule is the replay's own: a stay parked under 60 s is not offered to the bridges. The sim
    parks an aircraft it tows off at once for a second (Terminal 1 B26: five times a day), and
    live, the bridge would start out and come back.
  - `bench/fra-jet-bridges.ts` runs the docking on a day's folder in 2 minutes, most of it
    compiling the unit. A new day (TASK-585's higher volume) is docked with one command after its
    `fra-flight-day.ts` run:

    ```
    node --max-old-space-size=16000 --experimental-strip-types --import ./bench/register.ts \
      bench/fra-jet-bridges.ts --project <a2>/projects/z11-1072-694 --airport <day>/airport \
      --rederive-codes [--out <dir>]
    ```

  - The day bench is untouched. Its code re-derivation is repeated in the bridges bench, so
    TASK-585's changes to the day bench merge cleanly. Merge the two copies once both have landed.
- B3. **The format, additive.**
  - The manifest's `format` is 2 (`AIRPORT_MANIFEST_FORMAT`). Its new `bridges` names the file:
    `{ file, format, bytes, sha256, bridges, figures }`.
  - The hour files stay format 1 (`AIRPORT_FORMAT`), byte for byte. A day without bridges keeps
    its format 1 manifest, and the page reads both.
  - The bridges' file `bridges.bin.gz` uses the tiled format, kind
    `cityflows-tiled-airport-bridges`, format 1:
    - per bridge: the rotunda, the tunnel length and the parked cab, plus the stand id in the
      meta;
    - the fixed links' points;
    - each bridge's transitions: decisecond, starting progress x 65535, target, whether it has a
      door, and the docked cab's centre, facing and floor (centimetres and 10^-4 rad from the
      manifest's origin).
  - The page computes a bridge's pose at any time from its last transition with the class's own
    functions (`bridgeProgress`, `bridgePose`, now exported from `src/render/apron.ts`).
  - 2.8 kB for the day: 142 dockings by 16 of the 32 bridges, at most 10 docked at once.
- B4. **The layer change.**
  - The `airport` layer is format 2 (`airport@2` in the build cache) and has no jet bridges.
    `Apron3D` takes `{ bridges: false }`; the masts, the stand boards and the terminal glazing
    stay.
  - A place whose airport has no replay now shows no bridges in the tiled view. A2 is the only
    tiled place with an airport replay or rule-placed bridges.
  - The page draws all the bridge parts, fixed and moving (`ReplayBridges3D`, from `Apron3D`'s
    `bridgeFixedParts` and `bridgeMovingParts`). Two instanced meshes, two draw calls; a bridge's
    eight moving boxes are rewritten only when its cab moves.
  - Heights follow the ground, as the aircraft's do. A bridge stands on the ground under its
    rotunda. Its cab docks at the door's sill above the ground under the cab.
  - The old layer put the bridges at the airfield's elevation, so Terminal 1's were under the
    paving and not seen.
- B5. **The data.** Unit z11-1072-694's airport layer was rebuilt with the A2 builder version pinned
  (`--builder 5d71c3761742c9fa`), into a cache of its own. The other layers are junctions to the
  shared cache. The unit was then packed with `bench/tiles-pack.ts --pack-only`.
  - New pack: `packs/11-1072-694.acd8b23ba10b7aac/`, replacing `11-1072-694.228593e2386badfe`.
    Every archive but `airport.pmtiles` (12,848,695 bytes, sha256 `480721de...`) has the same hash
    as the online pack's, and is a hard link to it.
  - The pack's opening bundles: `open-near` and `open-coarse` as online, and a new
    `open-detail.b8000913affb961f.bin`.
  - The day: `airport/e964754dacb0e4eb/`, the TASK-579 day's 24 hour files (hard links) plus the
    format 2 manifest and `bridges.bin.gz`.
  - Release `releases/2a4124a9f880ef38.json`: the online current release (`44d4050e15e68c34`) with
    `join.airport` and that pack's entry replaced. It is in the test root `a2/r2/586/tiles/a2-lite`.

## Results (2026-12-26)

Frame times at 1600 by 900 on the shared RTX A5000, frame cap off, 09:00. Old is TASK-579's
root: the parked bridges in the layer and the replay without bridges. New is this root. The two ran
back to back, three pairs, median of 150 frames:

| Pose | Old | New |
|---|---|---|
| South apron, 1.5 px/m | 16.2, 15.4, 17.0 ms | 14.9, 16.0, 17.5 ms |
| Terminal 3 pier H, 3 px/m | 15.6, 15.7, 17.6 ms | 14.6, 17.2, 17.4 ms |

- The difference is within the GPU's noise: mean -0.1 ms at the apron, +0.1 ms at pier H.
- Draw calls: +2 at the apron, +4 at the pier (the shadow pass).
- The replay's own work per frame, bridges included: 0.72 to 0.83 ms, against 0.70 to 0.85 ms
  old.
- No frame over 50 ms in any run.
- With a bridge moving (12:50:35, A50 docking), two pairs, old then new:
  - pier A50 at 7 px/m: 20.0 and 18.8 ms old, 20.2 and 19.1 ms new;
  - south apron: 19.6 and 19.9 ms old, 21.7 and 20.1 ms new;
  - the replay's own work: 1.0 to 1.14 ms, against 0.87 to 1.0 ms old;
  - worst frame 40.8 ms (new), against 34.7 ms (old).

The pictures are in the round's scratch folder, `586/shots`:

- Terminal 1 A, B and C, Terminal 3 H and J, and Terminal 2 at 09:00 and 14:00 (`set/`). At those
  times every docked bridge is at Terminal 3; Terminal 1's bridges dock 7:38 to 7:47 at B and 12:50
  to 13:40 at A.
- Two sequences of an aircraft arriving, docking, undocking and pushing back: A21N at A50, 12:50
  to 13:41 (`seq-a50/`), and A21N at H8, 08:10 to 09:01 (`seq-h8/`).

## Left open

- **The bridge rule at Frankfurt.** The rule bridges 10 of Terminal 1's 59 contact stands. Of the
  33 others of code C or larger at A, B and C:
  - 8 stand at buildings with no height tag (all 7 at pier C).
  - 20 fail the rule's later checks. In all but one the docked cab stands within 9 m of the
    facade, so the tunnel would be under the rule's 4 m.
  - 5 have no facade to port ahead of the wing.
  - Terminal 2's stands are all remote in the import.
  - All of this is the importer's data or city mode's rule (TASK-315). Changing either changes the
    other airports and city mode.
- **The stand boards** stay in the layer, placed for the stored stand codes' 27 bridges. The
  replay's 32 follow the re-derived codes, so five bridged stands have no board.
