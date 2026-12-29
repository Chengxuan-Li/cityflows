# The labels' gaps on Frankfurt's tiled page (TASK-719)

Lead, 2026-12-28 (round 6b), on top of TASK-710 and TASK-711
(`docs/decisions/2026-12-27-vehicle-labels.md`, D1 to D11).

## G1 Every flight has a callsign; no flight says so

FRA's labels without a callsign had three causes.

- **A business jet's flight had none.** `flightIdentity` gave private aircraft no callsign (D8:
  "the callsign is its registration"), and the label then showed the registration alone, as for
  an aircraft on no flight.
- **An arrival taxiing in from the hour before had no flight.** Each hour file starts with the
  keys from the hour's start. An A359 that landed at 07:52 starts the 08 file with its taxi and
  goes on to the stand, where the sim's turnaround makes it "ready for pushback" at once, with no
  "parked" in between. `movementAt` read a taxi followed by "parked" as an arrival, but not one
  followed by ready for pushback or pushback.
- **A tow has no flight** and showed its registration and "Under tow", with nothing saying that
  it is on no flight.

The changes:

- A business jet flies for an operator of its registration's country where the table has one:
  Air Hamburg (AHO) and DC Aviation (DCS) for German registrations, NetJets (EJA) and Flexjet (LXJ)
  for American ones. The callsign is the operator's code and a number, for example AHO188. Each
  country also has an extra slot, drawn as often as one operator, in which the jet flies
  privately under its registration. ICAO writes such a callsign as the registration without its
  hyphen, so the label shows "DAODQ D-AODQ". A US registration has no hyphen and is the
  callsign as it is.
  - Only operators whose ICAO codes are well known are listed. Britain and Switzerland have no
    operator in the table, so their jets fly privately.
  - The registration is drawn as before. The sim's registrations, the liveries hashed from them
    and the A2 day files therefore do not change.
- A taxi that ends at the stand (parked, ready for pushback or pushback next) is an arrival.
- A pushback, or the wait for it, that ends in a tow is a positioning move and on no flight. In
  the sim's turnaround an aircraft is often pushed back and towed to another stand before it
  departs. Its departure callsign belongs to the later pushback that leads to the taxi.
- An aircraft on no flight shows its registration and what it does with "· no flight" after it,
  for example "D-AIEM / Under tow · no flight". The words take the place of "· to NCE" and fit
  the same line.

Measured on the a2-r6 root's airport day: every posed aircraft's label words, as the page gives
them on a fresh load at that time (`a2/r2/719/probes/callsigns.ts`):

| Clock | Aircraft | No callsign before | No callsign after | Of those, on no flight |
| --- | --- | --- | --- | --- |
| 08:00 | 62 | 8 (5 taxiing arrivals, 1 business jet, 2 tows) | 5 | 5 (2 tows, 3 pushbacks for a tow) |
| 13:00 | 19 | 2 (1 taxiing arrival, 1 tow) | 1 | 1 (tow) |
| 23:30 | 53 | 5 (1 business jet, 4 tows) | 4 | 4 (tows) |

After the change, every aircraft on a flight has a callsign, and every label without one says
"no flight".

## G2 Buses: a design, not built

A bus's line is not in the traffic snapshot, so naming every bus needs data that neither of
the views has today.

- **Frankfurt's tiled page has no buses.** The traffic join is the day's cars
  (`cityflows-tiled-day`, no vehicle class or line), and the trains join is the timetable's rail
  and trams. The DELFI feed's bus trips are left out when the trains join is built. There is
  nothing to label without a rebuild.
- **The city view** (main) runs buses (`busService`, `sim/bus.ts`), but `VehicleSnapshot` gives
  only their class (`vclass` 3). Their line, next stop and terminus come from `inspect`, one
  vehicle at a time.

What each would take:

- **City view.** An additive, sparse snapshot field for the buses in service:
  `VehicleSnapshot.bus?: { index: Uint32Array; line: Uint16Array; to: Uint16Array }`, holding the
  vehicle's index in the snapshot's arrays, the plan's line and the stop its run ends at.
  - Cost: 8 bytes a bus in service a snapshot. A road vehicle already takes 34 bytes
    (id, x, y, heading, speed, lateralM, lane, state, vclass, fade), so a city where one vehicle
    in twenty is a bus grows by about 1.2 %.
  - The labels: a `bus` kind under the Vehicle labels switches, with the badge from
    `line-badges.ts` ([52] in the operator's bus colour), the destination, the layout, the
    collision handling and the distance limit as for trams (1.6 m a pixel).
  - Cost a frame: as the trams' (TASK-711 measured 0.11 to 0.35 ms a frame for the labels' own
    work at up to 40 labels).
  - `VehicleSnapshot` is a frozen contract (docs/architecture.md), so the field needs the owner's
    approval. TASK-719 stops here.
- **Frankfurt.** One of two rebuilds.
  - A buses join from the DELFI feed (trips, `route_short_name`, headsigns), placed on the OSM
    road network as the trains join places rail trips on OSM rail, drawn by a bus layer, and
    labelled like the trams from the feed. This rebuilds the trains join or adds a join. It is
    the timetable's buses, not simulated ones.
  - Or the traffic join run with the bus service and a line per bus in the day slices. This is a
    format change to `cityflows-tiled-day` and a rebuild of the traffic join, a heavy build.

## G3 Place names sized by screen and importance, with a cap

The region's place names (`tiled/place-names.ts`) had a fixed em on screen inside each kind's
band of map scales. A main station's band runs from 0.015 to 8 px a metre, so its name showed at
13 px at street level.

The size the lead saw at the Hauptbahnhof, "Frankfurt (Main) Hauptbahnhof" across a third of
the screen, came from the labels lying on the ground. A label keeps the metres it was placed at
until the camera settles and the labels are placed again. The names placed for the opening view
(0.6 px a metre) were drawn 2.5 times as large after `setView3D` jumped to 1.5 px a metre, until
the next placement. The round-6 probe's screenshot (`r6b/probes/follow/hbf-labels.png`) caught
that moment; a settled frame shows the name at 13 px.

The changes:

- **Sized on screen while the camera moves** (`render3d/labels.ts` `glyphsOnGround`). A region
  place name keeps the size on screen that the rule gives it for the camera now, not the metres
  it was placed at. A zoom or a jump no longer lays a name across the scene until the next
  placement. Other labels keep their metres, as before.
- **By scale and importance, for settlements.** A settlement's name keeps its kind's em from
  far. Nearer than its kind's `nearZoom` the em shrinks with the scale's ratio to the power 0.4,
  down to its kind's `minEmPx`:
  - city: 24 px, from 0.15 px/m, down to 17 px;
  - town: 19 px, from 0.2 px/m, down to 14 px;
  - suburb and village: 16 and 15 px, from 0.25 px/m, down to 12 px.

  The small kinds (station, summit, quarter, hamlet and neighbourhood, 13 or 14 px) keep their
  em at every scale. A first version shrank them too, a station to 10 px at street level. The
  italic serif lying on the ground is foreshortened further, so "Frankfurt (Main) Hauptbahnhof"
  drew about 8 px high and did not read (lead, round 6b follow-up). Their size was never the
  fault; the passing state after a jump was, and the on-screen sizing above removes that.

  The table is the core's (`PLACE_NAME_KINDS`, `placeNameNear`). The tiled labels add the two
  values to each candidate (`emNearZoom`, `emMinPx`). `placeNameCandidates` itself is unchanged
  because T703 pins its output.

  The scale is the one at the label's own depth. In a tilted view the names nearest the camera,
  over what it looks at, are therefore the smallest among the settlements. The region and city
  views (under 0.15 px/m for a city) keep their sizes.
- **A cap.** A name is never wider than 40 % of the view, and none shows with an em under 8 px.
  This matters on narrow views: on a phone-wide view, "Frankfurt (Main) Hauptbahnhof" shows at
  about 9 px.

## G4 The followed vehicle's label always shows

On the round-6 builds, the tram followed in `follow-words.mjs` (T17, trip 1870) showed its label
in only 15 of 53 samples. The tram is at the middle of the view, where the map's names lie, and a
label that lost its slot then waited out `holdMs` and `showMs`. It could not show again at all
while the camera was held.

`VehicleLabelLayout.place` now takes the followed vehicle's key (`first`). Its label always shows
while the vehicle is drawn in view:

- It is laid out first and at once, whatever its distance, the count or a held camera.
- It takes its slot, or the first free one. If none is free, it takes its slot over what is
  there (a map name may lie under it).
- The other vehicle labels keep clear of it.
- Neither view drops the followed vehicle as hidden by a building or a deck.

A vehicle in a tunnel is not drawn and has no label.

The label shortens a long destination with an ellipsis (`vehicleLabelText`), and the follow
panel shows it whole. That is intended. The scripts count a label as the panel's words when each
line is the panel's line, or that line shortened.
