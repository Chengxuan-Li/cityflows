# TASK-711: Labels on moving trains, trams and aircraft, a switch a kind

Round 5 (lead, 2026-12-27), a main task. Decision note: `docs/decisions/2026-12-27-vehicle-labels.md`.
Numbered TASK-711 when written; renumbered 711 because the globe line uses 579-593 and Frankfurt
tasks use 700-799 from round 6.

**Stacked on TASK-710** (follow a vehicle, branch `task/593-follow-vehicle`): this branch merges
it, so that the follow panel and the labels share one description of a vehicle (below, "One
description"). TASK-710 goes first; this PR then shows only its own changes.

Owner: "allow train, tram, s-bahn, metro and aircraft popup display as a part of label system that
can be turned on/off each type individually and has built in label overlap/collision handling".

Owner, after the first version: "why airicraft has only 4 letter reg? can we 1. remove side emphasis
bar 2. show callsign, reg, status/destination e.g. BAW01 G-YABC On Final RWY 14R at JFK (just an
example) 3. Tram and s-bahn etc. should also show line name instead of vehicle name like RBxx;
remove the arrow; make the line number an icon e.g. [T12] [RB18] [S12] where [ ... ] is a rounded
corner rectangle with realistic (like real conditions) coloring".

## Problem

- **Nothing names a moving vehicle on the map.** A train, a tram or an aircraft says what it is
  only in the inspector, after a click. The map's labels name streets, places, stations and stops,
  all of which stand still; they are placed when the camera settles and not while it moves.
- **The first labels named the vehicle, not the service** ("Tram 17 → Rebstockbad"), with a bar
  in the kind's colour. An aircraft showed its registration and phase only, and a registration
  had its country's prefix only at EG*, LS* and K* airports: Frankfurt's read "ZZKT". The flight
  day is synthetic: no airline, flight number, origin or destination existed anywhere.

## Change

- **What a vehicle is, in words** (`src/render/vehicle-describe.ts`): `describeTrain` and
  `describeAircraft` give a vehicle's kind, line and destination and what its label shows
  (`VehicleLabelContent`: a line badge, a first line, a quieter aside and a second line).
  - A train's kind is its route's: tram, S-Bahn or main line (Train), or Metro where most of the
    route's length is on subway or light rail tracks (Philadelphia's subway, the DLR at London City,
    the Piccadilly line at Heathrow).
  - Its line is the operations plan's line name where the plan drives it ("Train 2", "Tram 7"),
    else none. The timetable has one route per plan line, trains first, then trams.
  - Its destination is the last stop of its route inside the map in the direction it runs; a route
    that turns at buffers has one destination out and one back. A train that calls nowhere has none.
  - A train's label is its line's badge and its destination, with no arrow: [S1] Freiburg
    (Breisgau) Hauptbahnhof, [T3] Bertoldsbrunnen. The badge (`src/render/line-badges.ts`) is a
    rounded box in the line's colour, its text white where that reads at 3:1, else dark. Its name is the line's ("S8", "RB61",
    "U4"; a tram's bare number takes a T: "T17"); the plan's generated names become a letter and
    number ("Tram 7" T7, an S-Bahn's "Train 2" S2, a metro's M2, any other train's R2). Its
    colour is the line's own where the data has one, else the published colour of the line in
    the Rhine-Main area, else its product's conventional colour (decision D7).
  - An aircraft's label has two lines: its flight's callsign and its registration, then what it
    does and the airport at the other end: "SWR908 HB-JIP / At stand A03 · to DUB" (Zurich),
    "DLH1136 D-AIRS / Take-off roll RWY 25L · to AMS" (the A2 replay of FRA).
    The runway is the sim's (`runwayEnd`) and the stand its name (`ref`); each is left out where
    it is not known, and the stand where the line would be too long. A towed aircraft has no
    flight: its registration and "Under tow".
  - **Airlines, flights and registrations** (`src/demand/flight-identity.ts`, decision D8): each
    aircraft is given, from its airport, its id and its type, an airline that flies the type and
    serves the airport (Frankfurt about half Lufthansa, then Condor and some thirty others), the
    callsigns of its arrival and departure, the airport each comes from or goes to, and a
    registration in its airline's series (D-AIX.. for a Lufthansa A350, G-.... for British
    Airways, N...UA for United, HB-J.. for Swiss). Business jets and helicopters have the
    airport's country's registrations and no callsign. The sim's registrations use it (the four
    letters drawn as before), and the snapshot says which flight an aircraft is on (`movement`).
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
  the canvas, as the callouts are: Geist Mono text on the scrim, a line badge where the vehicle
  has a line, no bar (the `--vehicle-*` tokens are gone). An aircraft's chip has two lines, 30 px
  high; a train's one, 18 px. The leader stays. Chips move every frame at sub-pixel steps, fade
  in, and never take the pointer.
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
- **One description** (round 6): the follow panel (TASK-710) names the vehicle it follows in its
  label's words, from the same module (`render/vehicle-describe.ts`). TASK-710's
  `ui/vehicle-words.ts` is gone; its road-vehicle words, speed and end-of-follow notes moved there
  unchanged.
  - `describeFollowed` describes the followed train from the run's snapshot (or the timetable at
    its time) with `describeTrain`, and an aircraft from the snapshot's pose with
    `describeAircraft`: the badge, the destination, the callsign, the registration and what it
    does are the label's. A road vehicle, which has no label, keeps its inspector's words ("Bus 52
    next stop ...", "Car 12 to ...").
  - `map-view.tsx` gives the panel these words four times a second (`followWords` in the store),
    so an aircraft's phase and runway change in the panel as on its label.
  - The panel (`FollowWhat`) shows the badge in the line's colours, the text, the registration
    quieter (left out on a phone-wide map) and what the aircraft does. The aircraft's type is the
    title. `data-words` holds the words as `plainLabel` writes them, for the scripts.
  - The end-of-follow note names a train by its badge and destination ("S8 to Wiesbaden Hbf left
    the city") and an aircraft by its callsign.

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

The restyle (badges, two-line aircraft chips, no bar) against the first version, back to back on
test builds at the same poses, labels on, 1600 × 900, playing; the median frame interval of two
runs each:

- Freiburg Hauptbahnhof, 3D at 1.6 px/m, 3 labels: before 5.9 and 6.0 ms, after 5.9 and 6.8 ms.
  The labels' own work: 0.11 ms a frame before, 0.11 and 0.15 ms after.
- Zurich airport's apron, 1 px/m, 5 two-line aircraft labels: before 9.6 and 9.7 ms, after 9.5
  and 9.3 ms. The labels' own work: 0.11 to 0.13 ms before, 0.15 to 0.18 ms after.
- One frame of about 0.5 s came in each Zurich run, before as after (not the labels); no two
  labels overlapped in any frame.

## Contract changes (additive)

- `AircraftPoseSnapshot.movement` and `render/types.ts` `AircraftPose.movement` (optional):
  `'arrival' | 'departure'`, absent while towed.
- `CTransitLine.color` (optional): the plan line's colour, compiled from `Line.color`.
- Registrations change format at every airport (the same drawn letters, the airline's prefix and
  series); the generic liveries are hashed from the registration, so an aircraft's livery may
  differ from before. No fixture changes.

## The tiled view (A2 port, `task/594-vehicle-labels-a2`)

- **Trains** (`tiled/layers/trains/view.ts`): each posed train's middle car, where it is drawn
  (not in a tunnel, at least 1.2 px long), carries the label.
  - Its kind comes from its GTFS category: ICE, IC, EC, NJ, FLX, RE and RB are Train, S is
    S-Bahn, U is Metro and Tram is Tram.
  - Its label is the feed's line as a badge and the destination, with no arrow: [S8]
    Offenbach(Main)Ost, [U4] Bockenheimer Warte, [T11] Zuckschwerdtstraße, [ICE 4] Flensburg. A
    tram's bare number takes a T, and the local feed's town prefix ("F ", "OF ", "FF ") is dropped.
    The DELFI feed has no route colours, so the badges take the Rhine-Main operators' published
    colours (decision D7): S1 to S9, U1 to U9, Frankfurt's trams 11 to 21, RMV's RB and RE lines;
    DB red for ICE, IC and EC, grey for the other regional lines.
- **Aircraft** (`tiled/layers/aircraft/view.ts`, `flight-words.ts`): each aircraft drawn as a
  model carries its callsign and registration over its phase, runway and other airport ("DLH1136
  D-AIRS / Take-off roll RWY 25L · to AMS", "DLH2664 D-AJLE / Taxiing to RWY 18 · to BER").
  - The airline, callsigns, other airports and registration come from `flightIdentity` with the
    aircraft's id and type, as the sim now gives them; the replay's bare four letters ("ZZKT")
    get the airline's series (D-AIZK). The live day files need no rebuild.
  - The flight (arrival or departure) is read from the states before and after the clock in the
    hour's track; a taxi the file cannot place keeps the previous hour's, else shows the
    registration and "Taxiing" alone.
  - The runway is the airfield tiles' (`airfield/view.ts` adds each tile's runways to
    `replayRunways`): the one rolled along or whose extended centreline is flown, or for a taxi
    out the one its later take-off roll uses. None where nothing fits. The stand is not in the
    files, so "Taxiing to stand" and "Parked" have no stand name.
  - `window.cityflowsTiled.airportFlights()` gives the scripts the runways and each posed
    aircraft's flight and runway.
- **Layout** (`tiled/view3d.ts` `vehicleLabels`): the same layout as the app's, clear of the
  tiled labels' icons and higher-ranked names (`sceneLabels(scene).obstacles`). Vehicles hidden
  by the tiles' buildings and decks are dropped, and no new label shows while the camera is held.
  The chips sit over the 3D canvas (`tiled/view.ts`, `tiled/app.tsx`); the tiled 2D map has none.
- **Switches**: the tiled interface gets the Show page with the Vehicle labels group alone
  (`top-bar.tsx`, `layers.tsx`).
- **The follow panel** (round 6; TASK-710's port is merged here, as on main): the tiled panel
  (`app.tsx` `TiledFollowPanel`) shows the selected vehicle in its label's words through the
  app's `FollowWhat`. The trains layer's `vehicle` gives the train's label description (its
  badge and destination), the aircraft layer's the aircraft's (callsign, registration, what it
  does, from or to where; its type as the title); a replayed car stays "Car 63945".
  `TiledVehicle` (`layers/types.ts`) carries `words` in place of `name` and `detail`; the view's
  `followState().ridden` keeps `name` and `detail` for the scripts.
- **Measured on the live release root** (round 4b, `a2-lite`, the page built as RULES.md says,
  1600 × 900, 08:00, playing; the median frame interval of two runs each, off then on):
  - Frankfurt Hbf, 1.5 px/m, 21 trains posed, about 9 labels: off 24.2 and 27.9 ms, on 24.6 and
    25.2 ms.
  - FRA's aprons, 0.8 px/m, 65 aircraft, 8 labels: off 18.5 and 18.6 ms, on 17.8 and 19.0 ms.
  - No frame took over 50 ms, and no two labels overlapped in any frame.
- **The restyle, measured** against the first port (349a7e45), back to back on the round-4 release
  (`a4fde9622002488b`, a test root of junctions: the round-5 root's car slices do not decode with
  this branch's code), 1600 × 900, 08:00, labels on; the median frame interval of two runs each:
  - Frankfurt Hbf, 1.5 px/m, about 8 labels: before 28.7 and 26.6 ms, after 26.6 and 28.1 ms.
  - FRA's aprons, 0.8 px/m, about 11 two-line labels: before 24.3 and 23.7 ms, after 24.5 and
    24.5 ms. One frame of about 0.2 s came in every FRA run, before as after (not the labels);
    none other took over 50 ms, and no two labels overlapped.

## Not done

- Buses: a bus's line is not in the snapshot (only `inspect` of one vehicle gives it), so naming
  every bus would need a new snapshot field. Left for a later task.

## Tests

- `tests/render/T711-vehicle-labels.test.ts` (unit), besides the layout:
  - A train is its badge and destination with no arrow; badges' names (generated, numeric,
    operators'), published and conventional colours, a line's own colour over the plan's default,
    and every published badge's text at 3:1 or better.
  - Flight identities: Frankfurt is mostly Lufthansa with D-A registrations, British Airways G-,
    United N...UA; callsigns' form; a based airline's even departures and odd arrivals; each
    bundled airport's private and helicopter prefixes; the two-line words for an approach, a taxi
    out and a tow; the runway and stand left out where unknown or too long.
- The layout:
  - A label shows after `showMs` and follows its vehicle in one slot.
  - Twelve moving vehicles over 600 frames: labels never overlap each other or a taken box.
  - A label moves to a free slot rather than hiding, then keeps that slot.
  - Two vehicles passing: the label shown first never blinks, and the other stays off at least
    `holdMs` each time.
  - Nearer vehicles come first, the count is capped by area, and the distance limit has
    hysteresis.
  - No new label shows while the camera is held.
  - The texts, and a tram to buffers: its last stop out as destination, then its first stop back.
  - The follow panel's words for a train (out and back), a train gone from the snapshot, an
    aircraft (with its type) and a road vehicle: the label's words, by `plainLabel` and badge.
- `tests/render/T711-vehicle-describe.city.test.ts` (city tier): the kinds, lines and destinations
  of Freiburg's, Philadelphia's and London City's routes.
- `tests/e2e/T711-vehicle-labels.spec.ts`:
  - Freiburg: only the city's kinds are offered, all off. With S-Bahn and Trams on, near the
    Hauptbahnhof in 3D, labels show. Over 120 frames they never overlap, each follows its vehicle
    without a gap, and the texts read "[Sn] …" or "[Tn] …", with no arrow.
  - Switching Trams off leaves S-Bahn labels only, and all off leaves none. The 2D map labels its
    vehicles too.
  - The synthetic airport: an aircraft label reads "callsign registration / phase …", and no
    label has the old bar. Followed, the panel's words are its label's.
