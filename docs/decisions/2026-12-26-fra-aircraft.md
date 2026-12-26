# Aircraft at Frankfurt in the tiled view, the whole day (TASK-579)

Status: test version on `task/579-fra-aircraft`, A2 round 2. Nothing pushed or merged. The tiled
page shows the aircraft only from a release that lists `join.airport` (the test root under the
round's scratch folder); without it the page is as before.

## What the owner asked

Aircraft at Frankfurt airport (EDDF) in the Frankfurt Rhine-Main tiled view: taxiing, arrivals,
departures, ground handling, the whole day (cars keep the 07:00-10:00 morning peak). Real schedule
data where it can be had openly, else synthetic.

## Decisions

- F1. **Synthetic day.** OpenSky Network's REST API answers an anonymous request for EDDF's
  historical arrivals with HTTP 403 ("You cannot access historical flights"), its terms page
  refuses automated reads, and the brief allows no account. No other source offers a day of a
  major airport's movements openly without an account. The day is the EDDF profile
  (`frankfurtSchedule`, src/demand/flight-schedule.ts), seeded; nothing was downloaded, so
  `E:\cityflows-data\manifest.json` is unchanged.
- F2. **Runway use** (`airportRunwayConcepts.EDDF`): westerly from 05:00 to 23:00 (arrivals 25R,
  25C, 25L; departures 25C, 25L, 18), easterly as the wind's alternative (arrivals 07L, 07C, 07R;
  departures 07C, 07R, 18), closed in the curfew. The day runs the prevailing 240/8 wind, so it is
  westerly throughout.
- F3. **Offline, not in the page.** The airside stack (fleet, flight operations, ground vehicles)
  needs the compiled unit (3.8 GB, 3 minutes) and about 10 minutes to plan its stands' routes; the
  page cannot run it. `bench/fra-flight-day.ts` runs the day once (0.1 s steps, seed 1) on the unit
  that holds the airport (z11-1072-694) and records it.
- F4. **Keyframes.** Every simulated second each aircraft, ground vehicle and baggage cart is
  sampled; a sample is kept where a straight blend between the kept ones either side would miss
  it by more than 0.25 m, 0.5 degrees of heading (aircraft; 1.1 for vehicles), 0.3 m of height,
  0.25 degrees of pitch or roll, 3 % of gear or 0.5 m/s, where the state or flags change, and at
  least every 10 minutes (format.ts `KeyframeRecorder`). The page blends between keyframes; the
  state and flags hold from a keyframe to the next.
- F5. **The air legs to 20 km.** The sim flies a 10 km final and a 10 km climb-out. Each arrival's
  first keyframe is drawn back along its heading to 20 km from the runway on the 3 degree glide
  path, gear up; each departure's last is drawn on to 20 km at its last climb gradient (5 to 15 %),
  gear up. Straight in and straight out: no turns onto final or after take-off.
- F6. **The format** (src/tiled/layers/aircraft/format.ts): the tiled format (`encodeTiled`), kind
  `cityflows-tiled-airport`, one file per hour, `airport/<hh>.bin.gz`, plus `airport/manifest.json`
  (the origin, the hours with their sizes, the run's figures). An hour's file holds every track
  seen in that hour with its keyframes in the hour and the one either side, so any time is read
  from one file. Per keyframe: time (decisecond), position (cm from the origin), height (dm),
  heading (1e-4 rad), all delta-coded within the track; pitch, roll, steering (1e-4 rad), gear
  (1/255), speed (cm/s), state and flags (aircraft); speed and the aircraft a tug holds (vehicles).
  Carts are tracks of their own (`parent`, `slot`) and joined to their tractor in the page.
- F7. **Always on, not tiled.** The airport is one place a region view can see whole; its day is
  a few MB. The release lists it as `join.airport: { path, sha256, files }` (additive: a page that
  does not know it ignores it); a place folder has it under `airport/`. The page reads the
  manifest and the hour the clock is in, and the next 5 minutes before it starts; earlier hours
  are let go.
- F8. **Drawn by the app's own classes.** `Aircraft3D` (glTF models at LOD0 and LOD1, the
  procedural mesh far, gear, lights, drop lines) and `GroundVehicles3D`, given poses built from the
  keyframes ten times a second, as the app's snapshots come; the classes' own tracks blend between
  them. Heights are the sim's (above the ground under the first runway's middle) lifted by the
  ground under each pose: Frankfurt's apron lies up to some 10 m off that one elevation, and the
  aircraft at Terminal 1 were drawn under the paving (`GroundVehicles3D` takes an optional height
  function for the same; the app passes none). They join the drawn style as `aircraft` and
  `vehicle` through a new optional `LayerViewContext.tag` (look.ts `tag`), since the view adds
  them itself rather than as a tile's objects.
- F9. **Level of detail.** Below 12 px long an aircraft gets a dot 7 px across (white in a dark
  ring), whole below 6 px, and below 6 px no model is drawn: from a region view the approaches,
  departures and parked aircraft read as dots. Aircraft cast sun shadows while the camera is within
  600 m of its target; ground vehicles show while a 10 m vehicle would be 1.5 px long.
- F10. **The clock** is the layer frame's `dayTimeS`, TASK-577's whole-day clock (`&day=HH:MM`,
  `window.cityflowsTiled.setDayTime(s)`, the Time of day slider; merged before the final checks,
  which replaced a stand-in of the layer's own). After dark the aircraft's and vehicles' lights
  follow the look's artificial light (`TiledLook.light.airfieldLights`), as the airfield's do.
- F11. **Jet bridges stay parked.** The bridges are baked into the static `airport` layer's
  apron with the masts and boards; docking them would mean rebuilding that layer without them and
  drawing them in the page. Left open.
- F12. **The day is capped at 800 movements** (`frankfurtSchedule.dailyMovements`), against
  Frankfurt's 1,200 to 1,400: see "Does FRA saturate".

## Does FRA saturate (2026-12-26)

Yes. Whole days, seed 1, the airside with its ground vehicles (bench/fra-flight-day.ts; the
aircraft never see the vehicles, and an airside-only run gives the same aircraft to the second):

| A day of | Completed | Held for a stand / diverted | Mean / worst delay | Go-arounds | Deadlock |
|---|---|---|---|---|---|
| 600 | 310 by 16:00, then stalled | 4 / 0 | 243 / 1,761 s | 18 | from 10:30 |
| 800 | **788 of 800** | 14 / 2 | 805 / 5,642 s | 71 | none (at most 8 aircraft still 5 min) |
| 900 | 695 by 21:00, then stalled | 38 / 8 | 972 / 8,611 s | 49 | from 17:30 |
| 1,000 | 941 of 1,000 | 76 / 18 | 1,356 / 8,073 s | 106 | none |
| 1,300 | 1,143 of 1,300 | 217 / 69 | 2,616 / 35,016 s | 95 | none |

Why:

1. **Stands.** Of the mapped airport's 440 stands, 193 take a code C aircraft (an A320) outside
   the maintenance area; only about 84 of those have a turn route an A320 can use (a landing route
   in, a pushback and taxi route out, its parked body clear of every taxiway: `standTurnCost`),
   20 for a 777 and 4 for an A380. Neighbouring stands exclude each other (`standPairSafe`), and at
   06:30 on a 1,300 day no free routed stand was pair-safe: the airport holds some 80 aircraft
   parked at once (peak occupied 78 to 80 at every volume from 1,000 up). The importer infers
   stand codes from their spacing (most contact gates come out code C or less), so the terminals'
   contact stands are hardly used and the day lives on the remote aprons (south and west). At
   1,300 the overnight aircraft alone (12 %, 78) fill the stands by 05:00 and arrivals hold and
   divert from the first wave.
2. **Arrival flow.** Even with stands free the airside completes about 50 to 60 movements an
   hour (Frankfurt's hourly peak is near 100): arrivals queue to appear (up to 25 waiting),
   mixed-mode 25C and 25L give the go-arounds. A segregated use (arrivals 25R and 25L, departures
   25C and 18) cut the go-arounds but raised the mean delay (1,148 s against 710 s by noon at
   800), so the brief's use stays.
3. **Deadlocks** are a matter of the day, not of the volume (600 and 900 stall, 800 and 1,000 do
   not). The 600 day's: a 777 taxiing to its stand waits for a business jet parked across its
   way; the jet is ready to push but its departure is refused while it would wait for the 777,
   which has started (TASK-329's rule); two tows then queue behind the 777. The waits form no ring
   in the wait graph (the jet is not admitted), so the 60 s ring breaker never acts.

Nothing of this is cheap and safe to fix here: the stand codes and positions are the import's
(rebuilding the unit), the admission and pair rules are the aircraft model's core (shared with
every airport's tests). The day is capped at 800, the largest volume run whose seed-1 day
completes without a deadlock; the cap and the reasons are in the profile's comment.

The offline run: compile 3 minutes (3.8 GB), the flight operations' stand routes 6 to 10
minutes (`standTurnCost` for 440 stands, 18 types and 9 end pairs, mostly airside route search
and garbage collection), the day 25 minutes at 0.1 s steps.

## Follow-up: why so few stands, and what was fixed (2026-12-26)

The lead asked why only about 84 of the 440 mapped stands had a route for an A320, and to fix it
where the fault is generic. Each stand's reason (`standTurnCost` failing, A20N, 25C both ways, the
airside alone): the stand's code too small for code C (201), no way out of the lead-in (53), no
departure plan (25), the parked body across a taxiway (27), no landing reaching it (4). The codes
are the import's inference (`src/network/airside-codes.ts`), and two of its rules read Frankfurt's
apron wrong:

- **A MARS stand's positions** (one widebody or two smaller aircraft on overlapping lines, D5 and
  D5A 16 m apart, refs `C16` and `C 16a`, two lines both `B22`) held each other to code B: only
  positions too close for two code A aircraft were alternatives. Now positions whose refs share a
  base (spaces, case and a trailing letter suffix off) are alternatives too where two code C
  aircraft could not stand together. The runtime's pair safety keeps the aircraft apart as before.
- **A taxiway's colour-coded alternative centre lines** (`N`, `N BLUE`, `N ORANGE`, 30 m apart)
  held each other to code A by the parallel-taxiway separation, and with them the lead-ins' roots
  had no way out. Refs of one first word that differ only by words without a digit are alternative
  lines and do not limit each other (`Link 5` and `Link 6` still do).
- **Nose-in stands at the terminal** read as code B or none: the whole aircraft had to keep the
  stand clearance from the building its nose stands under. Annex 14 3.13.7 lets the nose come
  closer at a nose-in stand; the nose's first 12 m (its centre line) need only stay out of the
  building.

The A2 units were imported before these rules; the day bench derives their codes again
(`--rederive-codes`, the editor's `derivedAirsideCodes`; generated stands keep theirs). With the
three rules an A320 has a route at 149 stands (84 before; contact 42, 24 before), a 777 at 29 (20),
an A380 at 7 (4). The rest fail on the import's lead-in and taxilane geometry (lead-ins chained to
lead-ins with no taxi edge at their root, parked bodies across taxilanes), which is the data's.

The flight operations also spread arrivals over the arrival ends in use (`arrivalFor`): the
cheapest by taxi distance plus a runway slot per arrival cleared to that end, as departures already
were. With one arrival end in use (London City, Zurich, Boston, Heathrow) nothing changes; at
Frankfurt 25C had taken 70 % of the arrivals.

Whole days with the three rules and the arrival spread (the airside alone, which gives the same
aircraft as with the ground vehicles to the second):

| A day of | Seed 1 | Seed 2 | Seed 3 |
|---|---|---|---|
| 800 | 790 of 800, mean delay 561 s | stalled from 07:30 | |
| 850 | stalled from 15:00 | 710 by 20:00 | |
| 900 | stalled from 13:00 | 886 by 23:00 | 882 of 900, 708 s |
| 1,000 | stalled from 07:30 | 826 by 20:00 | 805 by 20:00, 14 aircraft still |
| 900 without the spread | 670 by 19:00, 1,195 s | 720 by 20:00, 1,318 s | 807 by 22:00, 1,040 s |

So the stands are no longer what holds the day: arrivals queue past about 60 movements an hour,
and a deadlock the ring breaker misses stalls some days at every volume from 800. It is the one of
the first day: a taxiing aircraft waits for one parked in its way (`predM` Infinity) whose admitted
movement (a push or a tow) waits for it in turn; `breakRing` never lets one started give way to one
not started, and the parked-in-the-way wait cannot be dropped. Letting the started one give way
there (it cannot pass before the other leaves) changed nothing on the stalled days: it stands
inside the other's push sweep, so it cannot wait short of it (`yieldWaits` gives none), and the
change was taken back. Untangling it needs the stopped aircraft to back off or a tug, a change to
the airside model's admission rules beyond this task. The day stays at 800 movements; the seed-1
day completes, with more stands in use (below).

The replayed day now (`--rederive-codes`, 800, seed 1, with the ground vehicles): 788 of 800
completed, mean delay 637 s (805 before), none diverted (2 before), no gridlock; 104 stands used in
the day (84 before), 36 of them contact gates (26), 21 at Terminal 1's A, B and C gates (11), at
most 18 contact gates occupied at once (15). 3.1 MB of files.

**Jet bridges** still do not dock: they are part of the static `airport` layer's apron (Apron3D's
instanced boxes, cut by tile with the masts and boards). Docking needs (1) the airport layer built
without the bridges (`src/tiled/layers/transit/prepare.ts` and `build.ts`), (2) that layer rebuilt
for unit z11-1072-694 and its pack repacked into the release, and (3) the replay to carry the bridge
layout (`apronLayout`'s bridges) and each bridge's docking times (`JetBridgeStates` run offline on
the recorded poses) and draw them as Apron3D does. Left for a task that may rebuild the layer.

City mode: London City and Boston (pinned airside) archives unchanged; Zurich rebuilt (13 E and T
gates and their lead-ins larger, by the nose rule), Heathrow rebuilt (MARS stands such as 544 and
544R and nose-in gates larger); nothing else in them moved. The large-airports pins follow. Zurich's
and London City's flight days and the vacating test pass as before.

## Results (2026-12-26)

The day (800, seed 1): 514 aircraft tracks with 241,930 keyframes, 1,214 vehicle and cart
tracks with 261,999; 466 approaches drawn back and 390 climb-outs drawn on to 20 km; peak 73
aircraft and 36 ground vehicles at once; 283 turnarounds, 569 of 793 vehicle visits served (the
ground vehicles' own figures). The files: 3.05 MB for the day, 1.5 kB an hour in the curfew (the
parked aircraft), 104 to 224 kB an hour by day (07:00: 73 aircraft, 165 vehicle and cart tracks).
A session downloads the manifest (3.8 kB) and the hour it is in, about 0.2 MB, and 0.2 MB an hour
after that.

Frame times at 1600 by 900 on the shared RTX A5000 (other agents' runs on it too), the frame
cap off, 09:00, the base release (no airport) against the test root at the same pose, back to
back, median of 150 frames, final build:

| Pose | Base | With the airport | Aircraft (models) | Layer's own work |
|---|---|---|---|---|
| South apron, 1.5 px/m, pitch 55 | 11.5, 13.5, 14.8 ms | 16.3, 15.1, 14.8 ms | 32 (32) | 0.6 ms |
| Region, 0.06 px/m, pitch 55 | 11.8 ms | 11.9 ms | 32 (0: dots) | 0.14 ms |

At the apron the pairs differ by 0 to 4.8 ms (with the two earlier pairs of the same build but for
the 6 px rule: +2.8 and +3.4), median +2.8 ms: drawing 32 models, 118 more draw calls; the
layer's own work is 0.6 ms. Before the level-of-detail rules (F9) the region view cost 4.6 ms
more and the apron 3.3 to 3.5 ms. No frame over 50 ms in any run. The pictures (06:00, 09:00,
14:00, 22:30 and 02:00 at the south apron, Terminal 1 and the region view; close-ups of a short
final, a lift-off and a serviced 737) are in the round's scratch folder, `579/shots`.

## Left open

- Jet bridges docking (F11); turns onto final and after take-off (F5); the stand inventory and
  the deadlock above; a 2D view of the aircraft.
