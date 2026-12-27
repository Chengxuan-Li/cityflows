# TASK-594: Labels on moving trains, trams and aircraft, a switch a kind

Round 5 (lead, 2026-12-27), a main task. Decision note: `docs/decisions/2026-12-27-vehicle-labels.md`.

Owner: "allow train, tram, s-bahn, metro and aircraft popup display as a part of label system that
can be turned on/off each type individually and has built in label overlap/collision handling".

## Problem

- **Nothing names a moving vehicle on the map.** A train, a tram or an aircraft says what it is
  only in the inspector, after a click. The map's labels name streets, places, stations and stops,
  all of which stand still; they are placed when the camera settles and not while it moves.

## Change

- **What a vehicle is, in words** (`src/render/vehicle-describe.ts`): `describeTrain` and
  `describeAircraft` give a vehicle's kind, line and destination and a short text.
  - A train's kind is its route's: tram, S-Bahn or main line (Train), or Metro where most of the
    route's length is on subway or light rail tracks (Philadelphia's subway, the DLR at London City,
    the Piccadilly line at Heathrow).
  - Its line is the operations plan's line name where the plan drives it ("Train 2", "Tram 7"),
    else none. The timetable has one route per plan line, trains first, then trams.
  - Its destination is the last stop of its route inside the map in the direction it runs; a route
    that turns at buffers has one destination out and one back. A train that calls nowhere has none.
  - An aircraft is named by its registration and phase ("HB-IPPC · Taxiing"). The bundled airports'
    flights have no codes.
  - The aircraft phase words move here from `ui/flight-board-data.ts`, which re-exports them.
- **The layout** (`src/render/vehicle-labels.ts`, `VehicleLabelLayout`) runs every frame on
  screen. A label is a chip held over its vehicle on a short leader: 12, 26 or 40 px, centred,
  or off to the right or left.
  - It keeps clear of what is placed before it: the station and stop icons, the callouts, and the
    station, stop, place and major street names. It never overlaps another vehicle label.
  - It may cover a minor street's or a landform's name, which rank below it.
  - A label shown keeps its slot while that slot stays free, and shown labels are laid out first.
  - A new label shows after its vehicle has had a free slot for 250 ms. A label that loses every
    slot hides at once and may not show again for 700 ms.
  - Nearer vehicles come first. There is at most one label per 240 × 140 px of the view, and 40 in
    all.
  - A label shows up to a distance in metres per pixel set per kind (trams 1.6, trains 2.5,
    aircraft 6), and is kept up to 1.25 times that.
  - While the user holds the 3D camera, no new label shows (da3fe374's rule for the map's labels).
    The labels already shown go on following their vehicles.
- **On screen** (`src/ui/vehicle-labels.ts`, `app.css`): the chips are interface elements over
  the canvas, as the callouts are. Each has a 4 px bar in its kind's colour (new tokens
  `--vehicle-*`, checked for 3:1 in both appearances) and Geist Mono text. Chips move every frame
  at sub-pixel steps, fade in, and never take the pointer.
- **3D** (`render3d/scene.ts`, `trains.ts`, `labels.ts`):
  - A train's label hangs over its middle drawn car, at its roof; trains in tunnels are not drawn
    and carry none. An aircraft's label hangs 6 m over its drawn origin.
  - A vehicle hidden by a building or a road deck carries none. This is tested at most every
    200 ms a vehicle.
  - `Labels3D.obstacles` gives the boxes the labels keep clear of, each moved with its anchor
    since it was placed.
- **2D** (`render/scene.ts`): a train's label hangs over its middle car that is not in a tunnel
  or under a roof. An aircraft's label shows within the airside's bounds, as the aircraft are
  drawn. The obstacles are the visible names that rank above the labels.
- **The switches** (`render/types.ts`, `ui/layers.tsx`): Show → Vehicle labels has Trains,
  S-Bahn, Metro, Trams and Aircraft, each shown only where the city has that kind. They are off by
  default and kept for the session like the other label layers. No label layer has a URL
  parameter, so these have none either.

## Measured

These were measured on the shared lab machine (RTX A5000, other agents' jobs holding the CPUs
near 90 %), with test builds at 1600 × 900, playing. Each figure is the median frame interval, and
the two runs of each case are given in turn.

- Munich Donnersbergerbrücke, 3D at 1.2 px/m, 9 trains, about 4 labels:
  - main: 6.9 and 5.7 ms;
  - labels off: 8.0 and 6.9 ms;
  - labels on: 7.5 and 7.8 ms.
- Zurich airport's apron, 1 px/m, about 50 aircraft and 7 trains, 5 labels:
  - main: 10.6 and 12.2 ms;
  - labels off: 10.2 and 11.6 ms;
  - labels on: 13.8 and 9.7 ms.
- The labels' own work, as the frame's moving mean (`data-ms` in test builds), is 0.11 to 0.35
  ms a frame. At Zurich, up to 8 frames in 15 s took over 50 ms, on main as well as with the labels
  off or on; Munich had none. No two labels overlapped in any frame.

## The tiled view (A2 port, `task/594-vehicle-labels-a2`)

- **Trains** (`tiled/layers/trains/view.ts`): each posed train's middle car, where it is drawn
  (not in a tunnel, at least 1.2 px long), carries the label.
  - Its kind comes from its GTFS category: ICE, IC, EC, NJ, FLX, RE and RB are Train, S is
    S-Bahn, U is Metro and Tram is Tram.
  - Its text is the feed's line and destination ("S8 → Offenbach(Main)Ost", "U4 → Bockenheimer
    Warte", "Tram 11 → Zuckschwerdtstraße"). A tram's bare line number gets "Tram", and the local
    feed's town prefix ("F ", "OF ", "FF ") is dropped.
- **Aircraft** (`tiled/layers/aircraft/view.ts`): each aircraft drawn as a model carries its
  registration and phase. FRA's replay files carry no flight codes, origins or destinations, so the
  label cannot name them.
- **Layout** (`tiled/view3d.ts` `vehicleLabels`): the same layout as the app's, clear of the
  tiled labels' icons and higher-ranked names (`sceneLabels(scene).obstacles`). Vehicles hidden
  by the tiles' buildings and decks are dropped, and no new label shows while the camera is held.
  The chips sit over the 3D canvas (`tiled/view.ts`, `tiled/app.tsx`); the tiled 2D map has none.
- **Switches**: the tiled interface gets the Show page with the Vehicle labels group alone
  (`top-bar.tsx`, `layers.tsx`).
- **Measured on the live release root** (round 4b, `a2-lite`, the page built as RULES.md says,
  1600 × 900, 08:00, playing; the median frame interval of two runs each, off then on):
  - Frankfurt Hbf, 1.5 px/m, 21 trains posed, about 9 labels: off 24.2 and 27.9 ms, on 24.6 and
    25.2 ms.
  - FRA's aprons, 0.8 px/m, 65 aircraft, 8 labels: off 18.5 and 18.6 ms, on 17.8 and 19.0 ms.
  - No frame took over 50 ms, and no two labels overlapped in any frame.

## Not done

- Buses: a bus's line is not in the snapshot (only `inspect` of one vehicle gives it), so naming
  every bus would need a new snapshot field. Left for a later task.

## Tests

- `tests/render/T594-vehicle-labels.test.ts` (unit):
  - A label shows after `showMs` and follows its vehicle in one slot.
  - Twelve moving vehicles over 600 frames: labels never overlap each other or a taken box.
  - A label moves to a free slot rather than hiding, then keeps that slot.
  - Two vehicles passing: the label shown first never blinks, and the other stays off at least
    `holdMs` each time.
  - Nearer vehicles come first, the count is capped by area, and the distance limit has
    hysteresis.
  - No new label shows while the camera is held.
  - The texts, and a tram to buffers: its last stop out as destination, then its first stop back.
- `tests/render/T594-vehicle-describe.city.test.ts` (city tier): the kinds, lines and destinations
  of Freiburg's, Philadelphia's and London City's routes.
- `tests/e2e/T594-vehicle-labels.spec.ts`:
  - Freiburg: only the city's kinds are offered, all off. With S-Bahn and Trams on, near the
    Hauptbahnhof in 3D, labels show. Over 120 frames they never overlap, each follows its vehicle
    without a gap, and the texts read "Train n → …" or "Tram n → …".
  - Switching Trams off leaves S-Bahn labels only, and all off leaves none. The 2D map labels its
    vehicles too.
  - The synthetic airport: aircraft labels read "registration · phase".
