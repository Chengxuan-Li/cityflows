# Intercity and regional trains as their timetable runs them (TASK-592)

The owner asked (round 5, 2026-12-27) to check the intercity and regional train schedules of the
Frankfurt Rhine-Main tiled view (`?city=a2&tiled`) and make sure they are properly depicted. This
note records the audit, what it found in the live trains (`join.trains` 8e643faad444cf6e, TASK-578,
`docs/decisions/2026-12-26-trains.md`), the fixes and the numbers before and after. TASK-592 holds
the problem and the tests.

## The audit

`bench/a2-trains-audit.ts` reads the gtfs.de long-distance and regional feeds (`fv`, `rv`) for the
service day 2027-01-19 and a trains build (`index.bin.gz`, `geo/`), and matches every ICE, IC, EC,
NJ, FLX, RE and RB trip calling in the region's box (3,302 trips) to the drawn trips: same line and
destination, the drawn calls a run of the trip's stops, the nearest times. Per category it counts
the trips on the network (a call inside a unit's square), placed, whole, split, dropped and running
coupled to another train; per call the drawn arrival and departure against the timetable, where the
standing train's middle is against the stop and whether it is beside an OSM platform (12 m) of the
stop's name; per leg the top speed the train reaches (the page's `legDistance` profile) and the
path's length against the straight line; the trains sampled every 4 s for jumps; reversals at
Frankfurt Hbf; the stations' boards (a departure is listed if a board within 600 m lists that call);
trains standing on the same track at once; and the legs of every category, S, U and tram included.

## What was wrong (live release)

| Finding | Numbers |
|---|---|
| Trains calling once in the region were never in the day | 140 of 320 ICE (ICE 11, 20, 22 Fulda - Frankfurt Hbf - Mannheim; ICE 42, 43, 47 at the airport only; ICE 82/TGV Paris), all 7 EC/ECE, 4 of 10 NJ/EN; 7 to 8 long-distance trains in the region at 08:00 instead of 15 |
| RB and RE standing in Frankfurt Hbf's S-Bahn station below the hall | 130 RB and 41 RE calls at Frankfurt(Main)Hbf in the tunnel (not drawn) |
| ICE at the airport in the Regionalbahnhof, RE in the Fernbahnhof | 13 ICE and 1 IC calls at Fernbf drawn underground at the Regionalbahnhof; 32 RE, 2 RB and 3 ICE calls at Regionalbf drawn at the Fernbahnhof |
| Frankfurt Hbf's platforms crowded out of the candidates | capped at 40, 16 of them the S-Bahn station's and many pieces of one platform track: 7 of its platforms were candidates, those named `Bstg. 12/13` never |
| Trains standing mid-platform at termini | middle at the platform's middle: Frankfurt Hbf 169 m median from the station's point (340 m p95), Wiesbaden Hbf 204 m (405 m p95) |
| Legs faster than the train can run | RB 918 of 17,525 legs over 160 km/h (up to 266), RE 427 of 3,594 (up to 266), S 2,463 over 140 (up to 247): a dwell was taken from legs as if every train ran 288 km/h |
| Trams and U-Bahn jumping stop to stop | 12,187 tram and 2,415 U-Bahn legs of no time (the minute's rounding), drawn as jumps of hundreds of metres |
| Coupled portions drawn twice on top of each other | 78 trips run 371 legs coupled (NJ Amsterdam/Wien portions, EN/NJ to Basel, RB31/RB33, RB41/RB42 to Bad Nauheim, RE1/RE11) |
| Boards missing departures | Frankfurt Süd 1 of 228 (its platforms' tracks unnamed in the unit), Darmstadt Hbf 187 of 215 |
| Trains on top of each other at platforms | 264 standing clashes with a long-distance or regional train (Bad Nauheim 50, Hainburg 29, Frankfurt Hbf 26, Butzbach 11) |
| Termini nearly empty | a train appeared a minute before it left and vanished a minute after it arrived |

What was right: every placed trip's calls are on time (departures within 30 s for 100 % of
long-distance calls, 97 % of RE), every ICE through Frankfurt Hbf reverses there (88 of 88), the
long-distance routes are the right lines (Frankfurt - Mannheim by the Riedbahn via Gross-Gerau and
Biblis, the airport - Siegburg/Bonn on the high-speed line by Niedernhausen), no jumps, no train
over 300 km/h (the fastest leg 280 km/h, airport - Siegburg on the high-speed line), the models
per category (ICE 200 m `ice`, IC/EC/NJ/FLX the Intercity set, RE 130 m and RB 104 m double-deck).
Seven ICE legs average 35 to 40 km/h (Flughafen Regionalbf - Frankfurt Hbf, 11 km in 17 to 19
minutes): that is the timetable's time, not a placement error.

## The fixes

- **Every train through the region** (`bench/a2-trains.ts gtfs`): a trip calling at least once in
  the box (and twice in all) is kept; one calling once runs in from and out to the network's edge
  toward its stops off it (TASK-578's edge runs). The day has 10,287 trips (172 more: 140 ICE,
  7 EC, 4 NJ, 15 RB, 3 RE, 3 S).
- **A station's parts** (`gtfs.ts` `otherStationPart`, `nameKey`): `Fernbf` and `Regionalbf` are
  spelled out; a platform naming a part of the station the stop does not (`tief`, `Fernbahnhof`,
  `Regionalbahnhof`) is not the stop's, nor are its tracks among the stop's near tracks (rail
  only). `Frankfurt(Main)Hbf` is no longer `Frankfurt Hbf (tief)`.
- **One candidate a platform side** for trains other than the S-Bahn (`stopMatcher` `perTrack`):
  the platform's outline gives its long axis, each side keeps its cheapest piece. Platforms named
  by their number alone (`Bstg. 12/13`) within 350 m count for trains at a likeness of 0.55. At
  Frankfurt Hbf, 12 platforms are candidates instead of 7 (OSM has no platform 4/5 there).
- **Termini**: where a train ends, starts or turns back at a platform track ending in a buffer stop
  within 450 m of the candidate and 60 m of the platform's outline (`bufferAhead`), its head
  stands 8 m short of the buffer (or its tail, starting there), not its middle at the platform's
  middle. Trips starting or ending at a buffer stop stand up to 8 minutes there while no other train
  stands on the track, a minute apart (`terminusStands`; S excepted): 1,377 trips, 125 hours.
- **Re-placement** keeps a train off a platform track another stands on: for rail, a candidate is
  busy if any piece within 450 m straight along its track is taken then (a train at the buffer is
  far from the platform's middle).
- **Leg times** (`runTimes`): each category has a top speed (`categoryRuns.topMps`: ICE 300 km/h,
  IC/EC/NJ/FLX 200, RE/RB 160, S 140, U 80, tram 70); a dwell is taken only from what a leg spares
  at the category's acceleration and top speed, no more than 30 s either way of the minute; a leg
  still too short leaves no earlier than the timetable and arrives up to 30 s late
  (`LATE_S`), keeping a third of the dwell at the next call. Shared by every category: it removes
  the trams' and U-Bahn's jumps.
- **Coupled portions** (`coupledLegs`, `uncouple`): rail trips sharing at least two consecutive
  legs (same stops, the same departure and arrival) run coupled; trips in order (long distance
  first, then the longer) keep their legs, a later trip is cut to its own parts, each with the
  trip's destination (`GtfsTrip.dest`, bench only). Trams and the U-Bahn are never coupled.
- **Boards beside a train** (`build.ts` `boardBesideBody`): a call whose platform has no board, or
  whose track no platform names, is listed on the board of the platform whose outline lies within
  8 m of the standing train's body.

No format change: the index and geometry files are as TASK-578 wrote them (the stands, positions
and times are the build's). `categoryRuns` gains `topMps` (page code reads it with the rest).

## Results (2026-12-27, the audit; before = live 8e643faad444cf6e, after = 684e8bb2b1cf0fd5)

| Category | Feed trips | On network | Placed before / after | Split | Dropped before / after | Departure error (mean, p95, max s) after | Stand from stop p50 / p95 m before / after | Legs over top speed before / after (max km/h) |
|---|---|---|---|---|---|---|---|---|
| ICE | 320 | 316 | 180 / 316 | 0 | 136 / 0 | 0.2, 0, 30 | 68 / 345, 54 / 218 | 0 / 0 (280 / 280) |
| EC | 7 | 7 | 0 / 7 | 0 | 7 / 0 | 0, 0, 0 | -, 95 / 140 | - / 0 (159) |
| NJ | 10 (4 coupled) | 10 | 8 / 10 | 1 / 0 | 2 / 0 | 0, 0, 0 | 41 / 202, 80 / 126 | 0 / 0 (137) |
| IC | 7 | 7 | 7 / 7 | 0 | 0 / 0 | 0, 0, 0 | 88 / 215, 80 / 108 | 0 / 0 |
| FLX | 5 | 5 | 5 / 5 | 0 | 0 / 0 | 0, 0, 0 | 63 / 88 | 0 / 0 |
| RE | 662 (4 coupled) | 506 | 503 / 506 | 8 / 13 | 3 / 0 | 5.4, 20, 30 | 33 / 204, 34 / 156 | 427 / 101 (266 / 237) |
| RB | 2,291 (42 coupled) | 1,966 | 1,952 / 1,966 | 38 / 42 | 14 / 0 | 4.8, 15, 30 | 28 / 152, 29 / 126 | 918 / 177 (266 / 198) |

Calls on the network drawn: ICE 449 / 585 before, 585 / 585 after; RE 3,706 / 3,706, RB 18,469 /
18,469 after. Arrivals: within 30 s except a part's first call after a split (a minute before it
leaves, by design). Splits left: RE19 at Kamp-Bornhofen and RB56 at Schimborn (no path on the
network), RB69's two network areas, and the coupled portions' own parts.

| Station | Departures listed on its boards, before / after | Standing train from the stop p50 / p95 m, after |
|---|---|---|
| Frankfurt(Main)Hbf | 595 / 595, 651 / 651 | 64 / 224 (169 / 340 before) |
| Flughafen Fernbf | 128 / 130, 184 / 184 | 51 / 55 (55 / 215) |
| Flughafen Regionalbf | 66 / 66, 65 / 65 | 14 / 14 (40 / 232) |
| Frankfurt(Main)Süd | 1 / 228, 228 / 228 | 5 / 95 |
| Mainz Hbf | 302 / 302, 298 / 298 | 79 / 104 |
| Wiesbaden Hbf | 147 / 147, 147 / 147 | 99 / 246 (204 / 405) |
| Darmstadt Hbf | 187 / 215, 217 / 217 | 28 / 73 |
| Frankfurt-Höchst | 264 / 264, 231 / 264 | 56 / 163 |

Höchst: 33 departures stand at platform 7/8 (named `7;8` alone), which has no board in the unit.
All stations: 9,033 of 20,852 departures on a board before, 10,636 of 20,843 after (most halts have
no board). Standing clashes with a long-distance or regional train: 264 before, 4 after (single
platform halts: Groß-Umstadt Mitte 2, Laudenbach, Budenheim). All trains' standing clashes: 1,071
before, 832 after (mostly trams at shared stops).

Every category's legs: tram legs of no time 12,187 / 0, over 70 km/h 10,995 / 7,489 (max 136 /
91 km/h); U-Bahn of no time 2,415 / 0, over 80 km/h 2,036 / 988 (max 116 / 90); S over 140 km/h
2,463 / 174 (max 247 / 229). In service in the region at 08:00: 378 / 394 trains, long distance
7 / 15, RB 76 / 85; at 17:30 380 / 397, long distance 12 / 19.

S, U and trams (shared fixes): the S-Bahn gains 3 trips calling once in the region; its times
change by 0.85 s on average (at most 30 s, the speed fit); half of its trips stand elsewhere than
before (re-placement off a taken platform track, buffer stops at termini such as Wiesbaden Hbf,
Frankfurt Hbf's S7 kept above ground). U-Bahn and trams keep their placement; their times change
by 0.1 and 0.2 s on average (at most 5 and 25 s), and where a stop is shared a tram or U-Bahn waits
behind another in other places than before (the clashes are found at the new times).

Frame times (the page at 1600 by 900, 2 px/m, pitch 55, 08:00, the live release and the test
root alternating, the GPU shared with other agents), medians in ms: Frankfurt Hbf 26.9, 28.5,
26.6 before against 24.9, 27.6, 29.0 after; Offenbach Hbf 28.6, 41.0, 32.5 against 29.6, 39.5,
30.2; Frankfurt West 25.0, 26.0 against 24.9, 25.1 (two more pairs; the first three were 27.5,
29.5, 36.9 against 30.1, 30.0, 41.4 while another job loaded the GPU). Frames over 50 ms came in
runs of both. The layer's own work is 0.7 to 1.1 ms a frame in both; downloads at Frankfurt Hbf
1.21 MB against 1.17 MB.

## Left open

- The free feeds have no platform codes: platforms are the placement's. Frankfurt Hbf's 316 ICE calls
  stand at 10 places (180 at 10 before), its RB and RE at 11 each; some platforms (10/11) see few
  trains.
- 177 RB and 101 RE legs (1 % and 3 %) still run over 160 km/h where the timetable's minute leaves
  less than the train needs even 30 s late (RE55 Aschaffenburg - Kleinostheim, RE70 Bürstadt -
  Lampertheim, RB26 Mainz-Mombach - Budenheim); the 30 s bound is the brief's tolerance.
- 209 RB and 50 RE legs run more than 1.6 times the straight line (Hanau Nord - Hanau Hbf by the
  east junction, the Hunsrück line's climb at Boppard, Mainz - Hochheim by the Südbrücke): the lines'
  own shapes as far as checked, not verified one by one.
- A trip ending at a through station still vanishes a minute after it arrives; trains do not
  change ends at a terminus (a push-pull's locomotive stays where it was).
- The airport's Regionalbahnhof is underground: its trains are not drawn while they stand there.
