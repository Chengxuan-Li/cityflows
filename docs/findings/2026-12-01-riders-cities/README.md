# Riders on the ten cities (TASK-455 phase 4)

2026-12-01, code `ed792a95` (main `dff40ca4` with the fix below), Node 24, 06:00 to 10:00, demand 0.15, seeds 1 to 3, bus service
off and on: 60 runs, none cut. Synthetic traffic, lines, timetable and riders throughout, not observed. Again:

```
node --experimental-strip-types --import ./bench/register.ts bench/bus-day.ts <runs> --jobs 4 [--free 3]
node --experimental-strip-types --import ./bench/register.ts bench/bus-day.ts <extra> --service on --city philadelphia,luebeck --boarding 0.5
node --expose-gc --experimental-strip-types --import ./bench/register.ts bench/rider-graph.ts <graph.json>
node --experimental-strip-types --import ./bench/register.ts bench/rider-day-report.ts <out> <runs> --main <runs of main> --extra <extra> --graph <graph.json> --unfit heathrow,boston-logan,london-city-airport
```

**The contract's gates pass where they were looked at.** Nothing is turned on. Heathrow, Boston and London City are unfit for the
service (TASK-452 phase 4, being fixed elsewhere); they are measured and marked. Riders are few: 1 to 128 board a bus in four hours,
0.02 to 0.6 a departure of 12 places, and the car share falls by 0 to 2.2 points. `tables.md` has all tables, a value a seed;
`riders.png` (`.svg`) the picture.

| City | Boarded a bus, mean | Boarded a train: off, on | Transit share off, on (%) | Load a departure: mean, most | of | Denied, sum | Gave up, sum (off, on) | Wait for a bus: median, 90 %, worst (s) | Walk to the stop: median, 90 % (m) | Car share off, on (%) | Car delay off, on (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| freiburg | 0.7 | 51.3, 50.7 | 1.4, 1.4 | 0.02, 1 | 12 | 0 | 0, 0 | 81, 81, 81 | 223, 601 | 32.8, 32.7 | 60.5, 62.8 |
| munich | 41.0 | 29.3, 25.7 | 0.6, 1.4 | 0.60, 9 | 12 | 0 | 0, 0 | 134, 381, 566 | 363, 794 | 43.5, 43.1 | 87.5, 93.4 |
| sindelfingen | 0.0 | 0.0, 0.0 | 0.0, 0.0 | - | - | 0 | 0, 0 | - | - | 99.8, 99.8 | 17.0, 17.0 |
| philadelphia | 95.3 | 57.3, 32.3 | 0.5, 1.1 | 0.55, 11 | 12 | 0 | 0, 0 | 83, 326, 640 | 318, 566 | 30.5, 30.3 | 150.8, 154.9 |
| luebeck | 128.0 | 0.0, 0.0 | 0.0, 2.1 | 0.52, 9 | 12 | 0 | 0, 0 | 112, 283, 732 | 458, 916 | 31.5, 31.3 | 130.2, 134.0 |
| york | 23.0 | 0.0, 0.0 | 0.0, 0.8 | 0.09, 2 | 12 | 0 | 0, 0 | 40, 255, 562 | 423, 868 | 53.4, 52.8 | 83.2, 86.2 |
| london-city-airport (unfit) | 33.0 | 12.0, 15.3 | 0.6, 2.2 | 0.51, 7 | 12 | 0 | 0, 1 | 202, 1179, 1615 | 165, 492 | 82.4, 81.4 | 196.3, 273.6 |
| heathrow (unfit) | 45.7 | 0.0, 0.0 | 0.0, 2.5 | 0.21, 8 | 12 | 0 | 0, 323 | 122, 446, 1395 | 99, 1220 | 83.7, 82.2 | 134.9, 178.9 |
| zurich-airport | 101.7 | 18.7, 13.7 | 0.4, 2.5 | 0.43, 12 | 12 | 45 | 0, 3 | 187, 866, 1620 | 388, 861 | 82.7, 80.5 | 144.5, 161.4 |
| boston-logan (unfit) | 45.0 | 0.0, 0.0 | 0.0, 0.9 | 0.12, 9 | 12 | 0 | 0, 9 | 305, 1243, 1694 | 359, 862 | 73.5, 72.9 | 407.8, 489.9 |

Means over the seeds; denied, given up are sums. Capacity is 83 at full population, 12 at 0.15. Waits begin where a rider leaves the walk
network, so the walk to the kerb (a few seconds) is in them. Car delay is reported, not a gate; with riders aboard, some car trips are gone, not late.

## Gates

| Gate | Result |
| --- | --- |
| Persons conserved | pass: at 16 looks a run (each quarter hour) every person on the way was in one place (on foot, at one stop, or in one vehicle), started = completed + failed + active, boarded = alighted + aboard for buses and for trains. Looked at in 48 runs. Not in the 12 without a stop any rider can use (Sindelfingen off and on, Lübeck and York off), where the run has no riders to look for |
| Nobody waits over 30 min uncounted | pass: the longest seen is 1,800 s; every wait the rule ended is a give-up and the other way round (336 of 336). TASK-128's riders: none seen waiting; none walks back to a station before 10:00, so their side of the rule is **not** tried here |
| Off equals main | hash at each hour equal in 28 of 28 runs compared: seven cities, seeds 1 to 3, against main `dff40ca4`; Heathrow and Boston seeds 1 to 3 and Zurich seed 1 against `ec4cbafb` (TASK-452's branch before its merge, off runs made by TASK-470's agent), **not against main itself**. Zurich seeds 2 and 3 not compared. The branch differs from main in `src` by `placesOf` only |

## What was fixed

**The cited 83 places were never used.** They apply where a type "names no places", and every generated type names 70, an assumed
figure (`provenance.inferred`). `placesOf` in `src/sim/transit.ts` now takes assumed places for none; a person's own figure still
holds. T455-riders, "a bus whose places are assumed has those of the data sheet" (fails before: 70). The bus lines panel still writes the
type's 70 (`src/ui/panels/transit.tsx`); the figure itself is `src/transit/generate.ts`. Neither is 455's.

## The open measures of the contract

- **The graph at Heathrow:** 3,249 nodes off, 13,857 on (56 stops, 588 runs); 0.7 MB of heap and 10.5 MB of typed arrays, 10.2 of them the
  walking seconds from each of 21,141 walk nodes to each stop. Built in 1.6 s, 0.07 ms a query, on a loaded machine. The largest
  graph is Freiburg's, 74,718 nodes, for its trams.
- **Who walks to a stop, over the walk network, from home:** within 10 min 98 to 100 % in Freiburg, Philadelphia and Lübeck, 97 % Munich, 93 %
  Boston, 86 % London City, 78 % Heathrow, 77 % York, 65 % Zurich.
- **A bus stop no walk link reaches:** 1 of 34 in Boston (`sp:24168`, on a bridge at grade 1 with walk links at grade 0 only), none of the
  other 168. Nobody can board there. The farthest link is 40.8 m away (Heathrow).
- **Riders on a blocked bus:** one at Heathrow, aboard from 07:26 until the end at 10:00, counted. With every bus held from 08:00 to 08:45 (`--stand`),
  11 in Philadelphia and 3 in Lübeck; 2 of Lübeck's were set down when their bus left the road, the others are aboard at 10:00. At full demand Lübeck
  gridlocks (car delay 1,266 to 1,282 s): 25 and 68 aboard blocked buses, 793 and 837 given up, all sums closed.
- **At 30 min:** 336 give up in the 30 runs: Heathrow 323 (line 1 stands from 06:01), Boston 9, Zurich 3, London City 1.
- **Boarding seconds at half and double** (2 s on, 1 s off), Philadelphia and Lübeck, seeds 1 to 3: the median dwell with persons in the doors is 1.0, 2.0 and
  4.0 s, its 90 % up to 6, 11 and 28 s. All runs are made in each (108 and 144 a seed), riders differ by 3 or fewer from the 88 to 144 at the time of 1, median lateness by
  up to 7 s. Car delay moves both ways (Philadelphia seed 1 150.8 s against 158.6 and 157.1), the noise of small changes, not the dwell.
  At 0.15 a person counts as one, so the dwells are those of a seventh of the riders.

## What breaks elsewhere, reported

1. **A blocked bus keeps its speed limit for ever.** `src/transit/bus-operations.ts`, `step`: a duty that is `ending` goes on before the `speedLimit`
   factors are read, so a bus that gave its block up under a limit keeps it after it ends. Read in the code; it fits the `--stand`
   runs, where riders were still aboard 75 min after the limit, but the jam around them may hold those buses too. No fix tried, no test made.
2. **Someone who gives up where no way leads on by foot fails** (`no_walk_route`): 56 trips at Heathrow, 3 at Zurich. The choice offered transit where walking was
   no alternative. Counted, and as TASK-174 has it; what such a person should do is a question of the contract, not decided here.
3. **Philadelphia's trams carry nobody:** all 7 tram stops are underground (layer -2 and -3) and no walk link is (`streetAccess`, TASK-174's rule "on its grade").
4. **A generated line has no dwell** (TASK-452's point 7): a bus nobody waits for stands 0.1 s, so who comes a second later waits a headway.
5. A bus that stands in a bay for a gap shows as a dwell of up to 1,011 s in the ledger (layover or bay); dwells are given as medians for that.

## Not measured

Riders of TASK-128 at the 30 min (above); trains on their own times (`trains: 'stateful'`, off by default), so the trains' half and
double of question 4; a whole day; demand other than 0.15, but for Lübeck; Heathrow, Zurich and Boston on the main of now (below).

## Main has moved since

Main `173eb60e` has TASK-460 (how cars follow) and TASK-452 phase 5 (drivers let a bus out of its bay), both after the 60 runs above; phase 5
is on where the service is. The branch has it merged (`7c9157a3`), and the seven cities other than Heathrow, Zurich and Boston ran again on it, seeds 1 to 3, off and
on: 42 runs, `tables-merged.md`. The gates hold, and off equals main **itself** in 21 of 21 runs, each hour. The mean number of riders is the same to within 1; car delay on
is nearer to off (Munich 87.3, 88.6 s; London City 231.2, 197.8), London City's worst wait 1,385 s, and nobody gives up. **The figures of Heathrow, Zurich and Boston are
of the code before**: Zurich's waits for a gap out of a bay, which phase 5 is for, are in them.
