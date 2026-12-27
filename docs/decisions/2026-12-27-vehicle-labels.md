# Vehicle labels (TASK-594)

Lead, 2026-12-27, for the owner's request: labels on trains, trams, S-Bahn, metro and aircraft,
a switch a kind, with the label system's overlap handling.

## D1 Chips over the canvas, laid out every frame

The map's labels are placed when the camera settles (TASK-183, da3fe374) because a placement
costs tens of milliseconds. A vehicle moves every frame, so its label cannot wait for a settle.
Vehicle labels therefore have a layout of their own, `VehicleLabelLayout`, which runs on screen
each frame. Its cost is linear in the vehicles near the view.

The labels are interface chips (HTML) over the canvas, in the callouts' manner: the app's type and
tokens, sharp at any size, one code path for 2D and 3D. The map's labels in 3D lie on the ground,
and a vehicle's label floating with it does not.

## D2 One overlap rule, with a rank

A vehicle label keeps clear of everything the map placed that ranks above it, and those boxes
follow their anchors on screen between settles. That means the station and stop icons, the
callouts, and the station, stop, place and major street names.

Minor street names and landform names rank below a vehicle label, and a label may cover them.
Vehicle labels never overlap one another.

The map's labels are not placed again around the vehicle labels, which would mean placing them
every frame (D1).

## D3 Stability over coverage

Several rules keep the labels from blinking or jumping, at the cost of sometimes showing fewer
labels:

- A label shown is laid out before any new one, and keeps its slot while that slot stays free.
- A new label waits 250 ms with a free slot before it shows.
- A label that loses every slot hides at once, because overlap is never allowed. It then waits
  700 ms before it may show again.
- The distance limit has a 1.25 hysteresis.
- While the 3D camera is held, no new label shows.

Chips move at sub-pixel steps with their vehicles' drawn positions, so a label moves exactly
as smoothly as its vehicle.

## D4 Kinds and words

There are five kinds:

- **Train** is the main line.
- **S-Bahn** is the S-Bahn.
- **Metro** is any route that runs mostly on subway or light rail tracks. Main has no metro mode;
  the plan calls these lines S-Bahn or main line.
- **Tram** is the tram.
- **Aircraft** is the aircraft.

Buses are not labelled: a bus's line is in no snapshot.

A train's text is the plan's line name and the last stop it calls at inside the map in the
direction it runs. The bundled plans are synthetic ("Train 2", "Tram 7"), and the timetable names
no destinations (`station-furniture.ts`), so no terminus outside the extract is invented.

An aircraft's text is its registration and phase. The bundled airports have no flight codes.

The words come from one small module, `render/vehicle-describe.ts`, so a follow camera or an
inspector can name a vehicle the same way.

## D5 Off by default, session switches

The owner asked to "allow" the labels: they are off by default, and turning them on is one switch
per kind in Show → Vehicle labels.

The map's other label layers are not persisted and have no URL parameter. These follow them, so
the label settings behave as one set.

## D6 Caps

There is at most one label per 240 × 140 px of the view, and 40 in all.

A vehicle carries a label up to a distance in metres per pixel set per kind. The values are
chosen so a label shows only where its vehicle is visible as more than a dot: trams 1.6, trains
2.5 and aircraft 6. An aircraft is larger, and is seen from further away at an airport.

In 3D a vehicle hidden by a building or a road deck carries no label. That test runs at most
every 200 ms per vehicle.
