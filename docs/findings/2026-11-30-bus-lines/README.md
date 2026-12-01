# Generated bus lines on the ten bundled cities (TASK-421)

Synthetic lines, seed 1, from the committed archives and extracts. Nothing in the app uses them. Again:
`node --experimental-strip-types --import ./bench/register.ts bench/bus-lines.ts --out <dir> [--seed n] [--svg] [city ...]`.

## Table

"Mapped" counts poles, platforms and stop positions; several make one stop, and stops of one name one place. "Legs legal": a
second `routing` call for a bus, per stop-to-stop leg; the generator's own movements are checked lane by lane too. No leg has a
U-turn. "Detour": length over straight line, of whole lines (each direction) and of legs. "Both ways": places of a line that both
directions call at. People: residents and jobs within 400 m straight line. The generator takes 0.1 to 1 s, Heathrow 6 s.

| City | Mapped (used) | Not used, why | Stops / places | On a line | Lines, km one way | Legs legal | Spacing m | Detour line / leg | Overlap with earlier lines | Both ways | Ends | People: all stops / lines |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Freiburg | 56 (50) | 3 outside, 3 no road | 20 / 7 | 6 / 4 | 2: 1.3, 2.4 | 9/9 | 792 | 1.79 / 1.36 | 0, 46% | 88% | 3 same stop, 1 streets | 94 / 81% |
| Munich | 30 (24) | 5 outside, 1 no room | 12 / 6 | 7 / 5 | 1: 2.2 | 6/6 | 635 | 1.51 / 1.42 | 0 | 60% | 1 same stop, 1 gateways | 68 / 65% |
| Sindelfingen | 13 (8) | 3 cut off, 1 no bus access, 1 outside | 6 / 6 | 0 / 0 | none | - | - | - | - | - | - | 100 / 0% |
| Philadelphia | 31 (20) | 10 unnamed, 1 no room | 17 / 17 | 8 / 8 | 3: 1.2, 1.2, 1.5 | 13/13 | 750 | 2.32 / 2.24 | 0, 46, 41% | 92% | 6 same stop | 94 / 92% |
| Lübeck | 162 (140) | 9 no road, 8 outside, 3 wrong side, 1 no room, 1 unnamed | 50 / 24 | 22 / 15 | 4: 1.6, 2.1, 1.8, 0.8 | 27/27 | 472 | 1.54 / 1.39 | 0, 41, 70, 47% | 71% | 3 same stop, 2 U-turn, 2 streets, 1 gateways | 98 / 88% |
| York | 90 (83) | 4 no room, 1 unnamed, 1 no bus access, 1 no road | 60 / 35 | 25 / 19 | 4: 1.9, 0.8, 1.7, 1.3 | 29/29 | 378 | 1.75 / 1.54 | 0, 36, 57, 62% | 43% | 4 streets, 2 same stop, 1 gateways, 1 U-turn | 100 / 91% |
| London City | 72 (56) | 7 outside, 5 no road, 2 no bus access, 1 no room, 1 cut off | 28 / 16 | 22 / 13 | 2: 2.5, 2.6 | 23/23 | 427 | 1.24 / 1.04 | 0, 27% | 78% | 3 streets, 1 same stop | 78 / 77% |
| Heathrow | 172 (146) | 8 no road, 8 wrong side, 5 unnamed, 2 outside, 1 each no bus access, cut off, no room | 103 / 49 | 53 / 33 | 6: 6.4, 4.0, 8.6, 2.0, 4.5, 2.2 | 59/59 | 938 | 1.54 / 1.41 | 0, 4, 37, 8, 58, 44% | 60% | 8 streets, 3 same stop, 1 gateways | 44 / 40% |
| Zurich | 151 (89) | 22 cut off, 15 outside, 13 no bus access, 10 no road, 1 unnamed, 1 no room | 46 / 17 | 26 / 13 | 4: 0.8, 0.8, 8.5, 5.0 | 30/30 | 1028 | 1.80 / 1.36 | 0, 0, 14, 63% | 93% | 6 streets, 1 U-turn, 1 gateways | 57 / 55% |
| Boston | 91 (49) | 37 no road, 2 wrong side, 1 each no room, unnamed, cut off | 46 / 33 | 29 / 21 | 4: 1.1, 2.3, 3.1, 1.9 | 35/35 | 471 | 1.55 / 1.19 | 0, 14, 14, 59% | 42% | 4 streets, 2 gateways, 2 same stop | 94 / 85% |

"Ends": how a bus gets from the last stop of one direction to the first of the other: over streets within 1.5 km, by a U-turn
where `routing` has no other way, out by one gateway and in by another, or from the same stop, so the line goes on as a
loop (mostly where the place has a pole in one direction only).

Candidates tried and dropped, most: Heathrow 119 overlap, 85 too long, 43 no turn; Boston 88 indirect, 72 overlap; York 51 no
route, 50 too short, 44 uneven. Reasons are in `DropReason`.

## Where the lines look silly

- **Sindelfingen: no line.** Five of the six usable stops are works stops; one-way gates and private works roads leave no pair with a
  bus route both ways.
- **Philadelphia.** 17 usable stops in a grid of 1.2 by 1.4 km, ten more poles have no name, and one-way streets put the two
  directions on different streets: three lines of 3 or 4 stops, 2.3 times the straight line, all meeting at one pole by City Hall. Line 2 goes
  round two blocks north and south to turn.
- **Munich, Freiburg.** The extracts are 1.3 to 1.5 km wide: one and two lines of 3 or 4 stops. Munich's line is a ring in its
  southern half. Freiburg's ZOB, the hub by rule, is on no line: on the map a bus can reach it but not leave it
  for another stop.
- **Heathrow, terminals 2 and 3.** The central bus station is a hub on no line: the ways there on the map are 6 to 13 km
  for most pairs, and through lines pass the 12 km limit. Eight of its stands are on the wrong side of the mapped lane. Line 3 is
  8.6 km with 6 stops.
- **Zurich.** Lines 1 and 2 are 0.8 km; line 4 has 63% on streets of earlier lines, and 3 and 4 loop at the interchanges. All of
  Rümlang (22 elements) is cut off: about 569 roads a bus can drive there reach no gateway in the bundled city (an importer question, not followed up).
- **York.** A line to Monk Bar existed while routes could turn round between stops; without that the north-east and the NRM
  road have no line: 35 places, 19 served, though 91% of people are in reach. Both directions share 43% of their places, as
  each side of a street often has its own name.
- **Boston.** MBTA Airport station is a hub on no line; most of the 37 without a road are on the South Boston and
  Winthrop shores the city does not import.
- **Everywhere.** Headways are 10 to 30 minutes by people in reach, so three-stop lines in dense cores get 10. Airport passengers
  are not counted as people; only a station's fixed weight (8% of the city) pulls lines to a terminal.

## Images

One per city, `<city>.png`: roads grey, lines coloured and drawn side by side, stops, hubs. Ends are clipped at the terminal stops.

## Phase 3 (TASK-453, 2026-12-01): hub floor, terminals, private roads

Seed 1, the archives' stops. Before: main at e739e6b6. Pictures of the panel: `docs/findings/2026-12-01-bus-lines/`.

| City | Lines before | Lines after | Hubs on no line before | After |
|---|---|---|---|---|
| Freiburg | 1 | 1 | ZOB: no route | ZOB: no way out |
| Munich | 1 | 1 | none | none |
| Sindelfingen | 0 | 0 | Hst. B, Hst. K: no route | Hst. B: no route; Hst. K: no way in |
| Philadelphia | 3 | 3 | none | none |
| Lübeck | 3 | 4 | Fleischhauerstraße, Koberg: no route | none (line 4) |
| York | 4 | 5 | Museum Street: no route | none (line 5) |
| London City | 2 | 2 | none | none |
| Heathrow | 7 | 6 | Terminal 3: too long | Central Bus Station, Terminal 3: only over private roads |
| Zurich | 4 | 4 | none | none |
| Boston | 4 | 6 | MBTA Airport, Maverick Street: no route | none (lines 5 and 6) |

- **Private roads.** A drive of a line uses no road with `access[bus]` = `private` but those its own two stops stand on; the same
  for turns. `routing` opens a whole zone to a trip that starts or ends in it or in a pocket only it reaches: line 7 drove 3.2 and
  4.9 km of private roads to Heathrow's central area. Its public way in, the tunnel, enters by gateways. No other line changes.
- **Hub floor.** After the lines by worth, a hub without one gets a line over streets of other lines, with two stops in one direction,
  called at in one direction if there is no other way, and above the limit of lines. Length, detour and turn rules stay.
- **Freiburg ZOB.** Roads lead out, but `routing` finds no lanes over the exits' links of 3 to 20 m (`lane_infeasible`), so a
  bus cannot leave for any stop.
- **Passengers.** `passengersPerMovement`, off by default. The schedules give movements a day (Heathrow 1300, Boston 1000, London
  City 150, Zurich 150 of some 700), not seats or loads, so the number per movement is nobody's. At 50 London City has 3 lines,
  Heathrow 7 and Boston 5, most of them others than without; at 100 others again. The owner's number is needed before a default.
- **Mapped routes.** `readBusRoutes` reads `type=route` relations, two directions of one `ref`, into lines that a generation keeps.
  No extract has one, and the app's import keeps none.
