# What branching, platform choice and coupling would find (TASK-457 phase 1)

2026-12-01, `2b62e8b4`, Node 24. Read-only. Tables and pictures (about 9 minutes; `--no-runs` a few seconds without the two
tables of runs; `--detail` adds the parallel map edges):
`node --experimental-strip-types --import ./bench/register.ts bench/rail-count.ts docs/findings/2026-12-01-rail-count`.
The service is synthetic, not observed operation. Routes are numbered as in `railTimetable`.

**Branching has a place in service only in Freiburg's trams. A second platform track matters at one place, Freiburg
Hauptbahnhof, and a fixed track for each direction settles it there. No city shows a split or a join.**

## The count

Switches: one track in service that parts into (facing) or comes from (trailing) several, same direction of travel. "Could
branch": another end, over 60 m from the route's own or a track end at a platform, reached over running tracks within the
direction rules of `routesFor`. "Two tracks": stops with a second platform track for the same direction. "Fits": drawn platform
beside the route against the train of 135 m (mainline 200 m, tram 36 m). Terminals: ends in service, and with a free second track.

| City | Routes train, tram | Switches facing, trailing | Could branch, not in service | Stations with two tracks of one direction | Stops where one, two trains fit | Terminals in service, free second track |
| --- | --- | --- | --- | --- | --- | --- |
| Boston Logan | 2, 0 | 0, 0 | none | none | 0, 0 of 3 | 0, 0 |
| Freiburg | 5, 8 | 3, 3 | trams at Stadttheater, Bertoldsbrunnen, Europaplatz, Schwabentor | Hauptbahnhof, trains of all five routes | trains 5, 5 of 6; trams 18, 3 of 42 | 0, 0 |
| Heathrow | 1, 0 | 0, 0 | Piccadilly to Terminal 5 at `rn:29742` (174 to 369 m against the inferred direction) | none (the other track of T2&3 is the opposite one) | 0, 0 of 3 | 0, 0 |
| London City | 6, 0 | 0, 0 | none | none | 0, 0 of 11 | 0, 0 |
| Lübeck | 3, 0 | 0, 0 | none (a 78 m aside, parallel) | none: no stop is served | - | 0, 0 |
| Munich | 20, 4 | 0, 0 | S-Bahn at Donnersbergerbrücke, `rn:9634` and `rn:9640` (294 and 299 m against the inferred direction) | Donnersbergerbrücke, one direction, 294 m against the inferred direction | trains 2, 0 of 2; trams 12, 0 of 14 | 0, 0 |
| Philadelphia | 7, 1 | 0, 0 | into the stub tracks of Suburban Station; the Broad Street spur (no way back) | Race-Vine, City Hall, Walnut-Locust; Suburban (both tracks in service) | trains 4, 0 of 14; trams 0, 0 of 7 | 0, 0 |
| Sindelfingen | 2, 0 | 0, 0 | none | none: no platform | - | 2 works spurs of one track, 0 |
| York | 4, 0 | 0, 0 | none (a join 77 m aside) and a bay | platforms 5 and 6, 10 and 11 passed, not called at | 6, 0 of 10 passed | 0, 0 |
| Zurich | 5, 2 | 1, 1 | none | Flughafen 1;2 and 3;4 (162 m against the inferred direction); tram stop Fracht | trains 4, 4 of 4; trams 8, 2 of 16 | 0, 0 |

Train routes never share a direction of a track (`routesFor` drops a route that would), so no train switch has two branches in service;
only trams share. Zurich's one switch is the platform loop at Fracht: two routes of one line, not a branch.

### Places by name

- **Freiburg trams.** Facing `rn:12769` (Stadttheater, routes 6 and 11), `rn:12985` (Europaplatz, 8 and 10), `rn:11928`
  (Schwabentorschleife, 7 and 12); trailing `rn:12306` (5 and 6), `rn:13033` (9 and 11), `rn:12719` (5 and 6 with 12). At
  Bertoldsbrunnen no two routes part, though the tracks would let routes 5, 7, 8 and 9.
  Departures are hashed, not interleaved:

  | Trunk | Length | Gaps in 720 s | Even |
  | --- | ---: | --- | ---: |
  | 5, 6, 12 | 358 m | 152 72 136 153 72 135 | 120 |
  | 5, 6 | 757 m | 224 136 153 207 | 180 |
  | 6, 11 | 607 m | 121 239 121 239 | 180 |
  | 7, 12 | 306 m | 243 49 384 45 | 180 |
  | 8, 10 | 112 m | 318 42 318 42 | 180 |
  | 9, 11 | 112 m | 276 84 276 84 | 180 |
  | Zurich 5, 6 (one line) | 5,204 m | 158 202 158 202 | 180 |

  By arithmetic five of the six Freiburg trunks can be even at once (offsets of 5 to 11 and of 7 and 12 and 8 and 10 are free); 5, 6 and 12
  cannot be while 5 and 6 are (90 90 180 at best). Whether the crossings allow it is not checked.

- **Munich.** Route 0 comes from the Maximiliansbahn, route 1 leaves along the main line, so the S-Bahn runs out of one branch
  and into the other. Both pass against the direction inferred from geometry on the parallel pair.
- **Heathrow.** Not in service: the Heathrow Link Line (Terminal 4 and Terminal 5, two tracks each, a junction between), and the Piccadilly
  branch to Terminal 5. `routesFor` keeps the Link Line out by two rules: a terminal way over tracks of a tagged direction is refused,
  and terminals serve only where a mode has no through route in the city. The Piccadilly branch ends in plain track ends, not buffers, which are no
  terminal to it. Three of the Link Line's four ends have a way in and a way out within the directions. This is a service to add, not a choice to make.

  ![Heathrow](heathrow.png)

## Terminals

A free second track at a terminal in service: **none**. Sindelfingen's two spurs end at one track each. Ends that could use one if
a service came: Heathrow Terminal 4 (`rn:29777`, `rn:29787`), Terminal 5 (`rn:29800`, `rn:29802`; Piccadilly `rn:29737`, `rn:29739`),
Philadelphia Suburban's four stub tracks (324 and 393 m; each needs 393 to 597 m against the direction, in or out) and PATCO (`rn:10361`,
`rn:10366`), York's bays (five tracks, platforms 1, 2 and 4, 6, 7, and beside 8). Yard and siding ends (Munich 20, Freiburg 3, and others) are not counted.

## Platform length

Two of today's trains fit (270 m) at Freiburg Hauptbahnhof (307 to 407 m), Zürich Flughafen (402, 430 m) and Rümlang (333 m). Philadelphia Suburban is
258 m, Munich 209 and 212 m, York's through platforms 231 to 343 m (for a 200 m train). **The train does not fit at all** at Boston Wood
Island (91 m), all of London City's stops (41 to 86 m, platforms not cut by the map edge), the Broad Street Line (128 to 132 m) and Market-Frankford (109 m), and
Heathrow (128 to 130 m, by 5 m). A real "two units" reading (the 135 m train as two halves of 67 m) fits wherever one train fits.
Most tram stops are generated islands of 13 to 35 m, so a 36 m tram does not fit by the drawn shape either.

![Platform lengths](platform-lengths.png)

Platforms of a station that no track serves (layers differ, so trains pass without a call): Heathrow 9 (Terminal 5 among them),
London City 4 (its own station), Lübeck 4 (the whole Hauptbahnhof), Zurich 2. York's 13 belong to no station. An importer question, out of this task.

## Freiburg Hauptbahnhof

Routes 1 and 2 (`rn:12150>rn:12827`, `rn:12827>rn:12160`) run head-on over 767 m, `rt:12705` at the platform, one train every 120 s.

- **`rt:12460` works.** It is the other edge of the same platform (rp:13202), a siding that leaves route 1 at `rn:12094`
  and comes back at `rn:12820`; no metre against the inferred direction, used by nothing. `routesFor` passes it over because its search
  charges 100 km for a siding. Head-on 767 m to 202 m, in two short ends.
- **`rt:13145` does not, as a track for a direction.** It is the edge of the next platform (6;7), and it runs to other map edges
  (`rn:12358` 433 m, 175 m against the inferred direction, and `rn:12102` 777 m). Route 1 barred from the other two finds no way within the 15% rule and is lost.

| Service | Trains in two hours | Off the table by 1 s or 5 m | Worst | Route 1 held 120 s: hit, sum, recovered | Route 2 |
| --- | ---: | ---: | ---: | --- | --- |
| as now | 154 | 47 | 232 s | 28, 3,228 s, not in two hours | 25, 3,198 s, not in two hours |
| route 1 over `rt:12460` | 152 | 0 | 0 s | 2, 129 s, 228 s | 1, 120 s, 53 s |

No overlap in these runs; trams left out. The bench bars route 1 from `rt:12705` by dropping one connection and rebuilds the timetable, which
keeps the same 15 train departures every 720 s. This is TASK-454 phase 5's "separate track for each direction", and it needs no choice at run time.

![Freiburg Hauptbahnhof](freiburg-hauptbahnhof.png)

## What a free track could save

One train held 120 s at each stop, without any other delay. The others it hits bound what a second track there could save.

| Where | Others hit, their sum |
| --- | --- |
| Freiburg Hauptbahnhof, routes 1 and 2 | 27 and 24 trains, about 3,000 s; not recovered in two hours |
| Freiburg trams | 1 to 5 trains, 11 to 272 s; one track a direction, so no choice |
| Heathrow | 1, 120 to 127 s |
| Philadelphia Suburban and Market-Frankford; Boston; London City; Zurich Fracht and the tram line | 0 or 1, 7 to 47 s |
| Freiburg route 0 | 2, 64 s |
| Munich, Philadelphia Broad Street, Zürich Flughafen, Freiburg routes 3 and 4 | 0 |

Outside Freiburg's routes 1 and 2, where there is another track of the direction it saves at most one train and 47 s (Freiburg route 0: two, 64 s).
Heathrow's other track is the opposite one.

## By phase

| Phase | Would it change anything? | Where |
| --- | --- | --- |
| 2 Branching | Yes, in one city: trunk gaps of 42 to 384 s could be near even (not simulated); three facing and three trailing switches would carry runs of one line | Freiburg trams (Stadttheater, Europaplatz, Schwabentorschleife). Munich Donnersbergerbrücke only by accepting 294 to 299 m against an inferred direction |
| 3 Platform choice | No, at run time. Freiburg Hauptbahnhof needs a fixed second track, not a choice. Philadelphia Broad Street has free tracks and saves 0; the rest is at most one train | Freiburg Hauptbahnhof routes 1 and 2 (through 454 phase 5); Heathrow and Philadelphia terminals only with a service added |
| 4 Split and join | No | Only Freiburg Hauptbahnhof, Zürich Flughafen and Rümlang hold two trains. Zurich has no fork after them; Freiburg's lines part only outside the map (parallel tracks, 5 m apart at the edge, about 430 m on). Munich's fork has a platform for one train |
| 5 Shown | Partly, without 2 to 4 | "The train does not fit" warnings: Boston, London City, Heathrow, Philadelphia subways; trains that cannot stop at their platform for their layer |

## Recommendation

The contract's rule: branching and platform choice likely, splitting only where shown.

1. **Build phase 2, for Freiburg's trams only**, if even gaps are wanted: six switches at three places carry it. Better offsets alone would even the gaps too, without
   branches; a branching line adds that a late branch train keeps its order. Leave Munich out until the direction of those tracks is known, not guessed.
2. **Do not build phase 3 as written.** The count finds one place where a second track matters, and a fixed track answers it. Give the Freiburg track to
   TASK-454 phase 5: route 1 over `rt:12460`. Choosing at run time was not simulated; after the fixed track one held train there hits at most one other. Reopen platform choice with a service that has terminals (Heathrow), which first needs the layer and through-route rules changed.
3. **Do not build phase 4.** No city shows it.
4. **Take the length warning out of phase 5 and build it on its own**, or first let a train's length follow the platforms it calls at: 135 m is longer than the
   platform at 28 of the 43 train calls.

## Limits

- Direction is tagged in Boston, London City, Heathrow's Link Line and partly in Philadelphia, Munich and Zurich; elsewhere inferred from the spacing of parallel tracks, so "against the direction" may mean a wrong guess (TASK-423). Zürich Flughafen's and Munich's second tracks hang on it.
- "Could branch" keeps to running tracks and crossovers; a yard way is not counted. The 60 m cut is mine: parallel edges of one line are no branch. Trams keep 0 m wrong way.
- A platform's length is its outline within 6 m of the route's tracks; a stray piece misleads (Freiburg rp:13223, 24 m, the second record of one station call).
- The held-train table is one held train each, from the start of minute 30, no jitter. It bounds a saving, it does not measure one; the Freiburg runs have no randomness, and one held train each.
- `rt:12460` and its siding are taken at the tagged 60 km/h; storage or shunting on it is not modelled, and whether the real station uses it so is not checked.

Also [freiburg-trams.png](freiburg-trams.png), [munich.png](munich.png),
[philadelphia-broad-street.png](philadelphia-broad-street.png); each has its SVG beside it.
