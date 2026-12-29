# Vehicle labels (TASK-711)

Lead, 2026-12-27, for the owner's request: labels on trains, trams, S-Bahn, metro and aircraft,
a switch a kind, with the label system's overlap handling. D4 was revised and D7 to D10 added for
the owner's follow-up the same day (line badges, no side bar, callsigns and registrations).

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

A train's label is its line's badge (D7) and the last stop it calls at inside the map in the
direction it runs, with no arrow. The bundled plans are synthetic ("Train 2", "Tram 7"), and the
timetable names no destinations (`station-furniture.ts`), so no terminus outside the extract is
invented.

An aircraft's label is its flight's callsign and its registration, then its phase with the
runway or stand where the sim knows them, and the airport it comes from or goes to (D8, D9).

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

## D7 Line badges in the line's real colours

A train's line is a badge: a rounded box with the line's name, as the operators' maps and
departure boards show it ([S8], [RB61], [T17], [U4]). A tram's bare number takes a T ("17" T17).
The plan's generated names become a letter and number: T for a tram, S for an S-Bahn, M for a
metro and R for any other train (the plans' "Train 3" says nothing more about its product).

Its colour comes from the first of:

1. The line's own colour in the data: a feed's `route_color` (with `route_text_color`), or a plan
   line's `color`, unless that is the operations plan's default for its mode (`#bc4647`,
   `#607e99`, `#438b99`, `transit/rail-operations.ts`), which every bundled line has.
2. For the A2 (Rhine-Main) trains, the colour the operator publishes. The DELFI feed of
   2026-12-26 (gtfs.de) has no `route_color`, so these come from Wikipedia's tables, which copy
   the operators' maps (read 2026-12-27, no download):
   - S-Bahn Rhein-Main S1 to S9: en.wikipedia, Module:Adjacent stations/Rhine-Main S-Bahn.
   - U-Bahn Frankfurt U1 to U9: en.wikipedia, Module:Adjacent stations/Frankfurt U-Bahn.
   - Straßenbahn Frankfurt 11 to 21: de.wikipedia, Vorlage:BHF-Parameter/Linientyp:Straßenbahn
     Frankfurt am Main (19 and 20 are white with a coloured number and outline).
   - RMV's RB and RE lines: de.wikipedia, Vorlage:ÖPNV RMV Linie.
3. The product's conventional colour in Germany: the S-Bahn's green `#358f3e` and the U-Bahn's
   blue `#00519e` (de.wikipedia Vorlage:Bahnlinie), a tram's red `#c73a17`, DB's red `#ec0016`
   for ICE, IC, EC, ECE, EN and NJ, Flixtrain's green for FLX, and DB's grey `#646973` for the
   regional trains no table names.

The text is white where it reads at 3:1 or better, as the German operators letter their badges,
else near-black (S4's and U9's yellow, S8's light green, Frankfurt's yellow trams).

Limits: a name is matched without its operator, so another network's S6 or 5 in the A2 area (the
Rhine-Neckar S-Bahn reaches Mainz; Darmstadt's and Mainz's trams) gets the Rhine-Main colour where
the table has that name, else the conventional one. The bundled cities' badges are the
conventional colours, since their plans' lines are generated.

## D8 Generated airlines, flights and registrations

The flight day is synthetic: its schedule (`demand/flight-schedule.ts`) has times, types and
stands, no airline, flight or route. Each aircraft is therefore given an identity drawn from its
airport's ICAO code, its id and its type (`demand/flight-identity.ts`), the same on every run and
in every replay that kept those three (the A2 hour files keep id, type and registration):

- An airline that flies the type, by a share per airport: Frankfurt about half Lufthansa, then
  Condor and some thirty others; Heathrow half British Airways; London City BA CityFlyer, KLM
  Cityhopper, Luxair and others; Zurich over half Swiss; Boston JetBlue, Delta, American, United
  and the regional airlines. A short-haul type comes only from an airline of the airport's
  continent. An airport the tables do not know gets the large international airlines.
- Its arrival's and departure's callsigns: the airline's ICAO code and a number (a low-cost
  airline's a number and two letters, "EZY47HN"). A based airline departs on even numbers and
  arrives on odd ones; a visitor the other way. A long-haul aircraft of a based airline flies
  there and back (DLH846 to ORD, DLH847 from ORD); a short-haul one comes from one city and goes
  on to another.
- The airport at the other end: from the based airline's routes from that airport by haul, else
  the airline's hubs (British Airways at Frankfurt flies from and to LHR).
- A registration in the airline's country and series, filled with the four letters the sim
  draws as before: D-AIX. for a Lufthansa A350, D-ABY. for its 747-8, G-.... for British Airways,
  N...UA for United, HB-J.. for Swiss, A6-E.. for Emirates. Business jets and helicopters have
  the airport's country's series (D-C..., G-...., HB-V../HB-Z.., N...) and no callsign; a business
  jet flies from or to a business airport (LBG, GVA, NCE, TEB).

The snapshot says which flight an aircraft is on (`movement`): the arrival from its approach to
its stand, the departure from its stand (where it stands, readied or not) to its climb; none
under tow. The 'from' or 'to' follows it.

Limits: this is a sample of real airlines and routes, not a timetable. Numbers are not real
flights', an airline may be sent where it does not fly from that airport, a regional jet may go
further than it would (a CRJ to Tel Aviv), and the share of an airline is by aircraft, not by
movements. The page says the traffic is synthetic.

## D9 Two lines for an aircraft, one for a train

An aircraft has more to say than fits one line of 30 characters: "DLH401 D-AIXQ" and "On final
RWY 25R · from ORD" together are 40. Its chip has two lines (30 px high): the callsign and the
registration, the latter quieter, over the status. A train's chip stays one line (18 px): its
badge and destination.

The status says the runway ("On final RWY 25R", "Take-off roll RWY 18", "Taxiing to RWY 18") and
the stand ("Taxiing to stand B23", "At stand B23") where the sim knows them. Each is left out where
it is not known rather than guessed, and the stand where the line would be too long. The layout
keeps its 240 × 140 px area rule and its 40 labels: a two-line chip takes its own height in the
overlap test.

In the A2 replay the hour files keep no stand or runway: the flight is read from the aircraft's
states before and after the clock in its track, and the runway from the airfield tiles' runways it
rolls along, flies the extended centreline of, or (taxiing out) will roll along later in the file.
A taxi the file cannot place shows the registration and "Taxiing" alone.

## D10 No side bar; the leader stays

The bar in the kind's colour is gone, with its `--vehicle-*` tokens: the badge says the line, in
its own colours, and a kind's colour would compete with it. The chip keeps the scrim, a 1 px border
and a 3 px radius like the badge. The 1 px leader stays: it ties a chip to its vehicle when the
chip sits off to one side.

## D11 One description for the labels and the follow panel (round 6)

TASK-710 (follow a vehicle) had its own words for the panel (`ui/vehicle-words.ts`: "S-Bahn to
...", "Aircraft D-AIZB"), written beside this task's `render/vehicle-describe.ts`. Two modules
would say different things of one vehicle: the panel "S-Bahn to Ostbahnhof", the label "[S8]
Wiesbaden Hbf" (the panel took the route's last stop, the label the last stop in the direction the
train runs). The shared module is `render/vehicle-describe.ts`: the renderers call it, and it
needs nothing of the interface. `describeFollowed` gives the panel the label's words for a train
or an aircraft, and the inspector's words for a road vehicle, which has no label. The PR is
stacked on TASK-710's because both edit the panel's words.
