# Ways drawn on each other (TASK-439, phase 1)

2026-11-30, committed archives at `f18b8963`. `bench/parallel-ways.ts` lists same-level pairs of roads (a two-way street is one) whose
drawn surfaces overlap by 0.3 m or more over 20 m or more while within 30 degrees of each other. The same overlap is measured on the OSM
lines with the importer's widths, on the imported lines and on the compiled surfaces, so the stage that makes it shows.

| City | pairs | fork of one node (TASK-431) | fork hold reaching a third road | other compiler | guessed width | tagged lanes |
|---|---:|---:|---:|---:|---:|---:|
| Munich | 3 | 1 | 1 | | | 1 |
| Sindelfingen | 6 | 2 | | | 3 | 1 |
| Philadelphia | 4 | 3 | | | 1 | |
| London City | 1 | | | | 1 | |
| Heathrow | 25 | 12 | 2 | 2 | 7 | 2 |
| Zurich | 21 | 7 | 5 | 1 | 7 | 1 |
| Boston | 8 | 6 | 1 | | | 1 |
| Freiburg, Lübeck, York | 0 | | | | | |
| **Sum** | **68** | **31** | **9** | **3** | **19** | **6** |

Without the forks 37 pairs, 2,003 m. "Fork" is a shared node with less than 50 degrees between the two ends.

## What each class is

- **Guessed width, 19 pairs (importer's widths on mapped lines).** OSM maps two separate roads, most 3 to 5.5 m apart (service roads beside a street,
  two airside roads, a driveway) and no `lanes` or `width`; the importer draws each 6 m wide (3 m one-way). Lines are as mapped: imported and
  drawn overlaps equal the OSM one, so no widening, relaxation or `placement` pushes them together (`relaxRoads` is off). All are at grade but
  Heathrow's `r:5145`.

  | Pair | ways | overlap m | what it is | tags |
  |---|---|---|---|---|
  | Sindelfingen `r:1029`/`r:1178` (`n:1028`) | 767771118 / 1231631251 | 224 x 2.0 | service road beside a street | unclassified, service, both private |
  | Sindelfingen `r:140`/`r:1227` | 29072504 / 1234479803 | 39 x 1.4 | driveway beside a street | unclassified, unclassified driveway |
  | Sindelfingen `r:1061`/`r:966` | 683684881 / 683684879 | 30 x 0.7 | bus lane beside a 4-lane exit | `lanes=4`; none |
  | Philadelphia `r:784`/`r:1859` | 62202858 / 1534645665 | 58 x 3.0 | service road beside Commerce Street | residential `building_passage`, service |
  | London City `r:1131`/`r:855`+`r:2527` | 222884197 / 52581344 | 28 x 2.3 | service road beside Barge House Road | residential, service |
  | Heathrow `r:4242`/`r:5145`, `r:5145`/`r:8996` | 158865182, 1202201010 / 269561258 | 222, 95 x 3.1 | covered lane on another level, same layer | `layer=2` all; `level` 3 and 2.5; lines 1 m apart |
  | Heathrow `r:4375`/`r:10409`, `r:3042`/`r:10288`, `r:2928`/`r:4378`, `r:9065`/`r:7626`, `r:8302`/`r:6922` | | 65, 59, 44, 39, 31 | two service roads (most airside) | none |
  | Zurich `r:880`/`r:1309`, `r:880`/`r:1306`, `r:5898`/`r:1306`, `r:3701`/`r:4129`, `r:5560`/`r:2823`, `r:4074`/`r:4123`, `r:5288`/`r:2597` | | 130, 51, 106, 63, 49, 46, 35 | two service roads (most airside) | none, `lanes=1` on Mettlenweg |
- **Tagged lanes, 6 pairs (mapped data).** Lines closer than the tagged lanes: Sindelfingen `r:927`/`r:997` (`n:926`: two one-way ways 2.9 m
  apart with `lanes` 1 and 2, the first goes on only as an indoor aisle the import leaves out, hence the cap); Heathrow `r:7930`/`r:7931`/`r:7932`
  (2 pairs, three `lanes=3` passages 5 m apart, `layer=-1`); Munich `r:1030`/`r:416` and Boston `r:1242`/`r:2400` (tunnel beside tunnel, both `layer=-1`);
  Zurich `r:5846`/`r:5848` (A 51, importer already pushes it from 110 m to 41 m).
- **Compiler, 12 pairs.** 11 do not overlap on the OSM or the imported lines. Holding the forks 5 m instead of `holdM` (an experiment, not kept) removes 5
  of them and shrinks 3 (Munich `r:259`/`r:694` 40 to 17 m, Zurich `r:5839`/`r:5934` 68 to 25 m, `r:2982`/`r:3019` 32 to 13 m); Boston
  `r:4173`/`r:4212` goes with `n:4201`. So Munich's tunnel is a fork case: the hold at the fork pushes `r:259` 3 m into the other carriageway.
  Turning the converging shifts off changes none of Munich's or Zurich's. Of the other three, Heathrow `r:8421`/`r:8423` goes with `carryTransitions`
  off; Heathrow `r:10591`/`r:6240` and Zurich `r:5846`/`r:5850` (0.8 m) were not traced. All in `continuity.ts`: TASK-431.
- **Drawing order: none.** The pavement strip in the asphalt at `n:1028` is the B55 edge line (`side-by-side.ts`), which is meant: a
  kerb between two streets mapped side by side. It looks wrong because both carriageways' lines lie inside the other.
- **Lane fan, Sindelfingen `n:967` to `n:364`.** No ways on each other there. `r:595` (`lanes=1`) ends at `n:594` and OSM tags `lanes=4` from that node
  (way 983910197); `r:1058` is 20 m long and `n:364`'s mouth takes the rest, so 9 m are gained in 8 m. Mapped step, drawn by the compiler.
  Three or more lanes gained or lost at a plain node: 5 in the ten cities (Freiburg `n:1146`, `n:1169`, Boston `n:699`, `n:3481`); the others have 32 m or more or
  were worked on before. Not changed.

## Rule

A width nobody mapped gives way to the spacing that is mapped (`fitGuessedWidths`, `corridors.ts`, the candidate commit on this branch). Where a
service or residential way without `lanes` (or with `lanes=1`), `width` or arrows runs beside another street of its layer, no shared node, for 20 m or
more, the guessed carriageways are narrowed in proportion to fit the median spacing, to no less than 3 m two-way or 2.5 m a one-way lane; where that
does not fit, nothing changes. Under two 2.5 m lanes it is a shared lane (no centre line or keep-clear box, TASK-233). Lines, lanes, nodes and tagged widths stay. It runs after the
junction groups form, so no id moves (before them, Heathrow lost a group and its airport ids).

Measured by importing all ten cities and comparing with the committed archives (not rebuilt, no pin moved):

| | before | after |
|---|---:|---:|
| Pairs, forks left out (of 37) | 37 | 24 |
| Their length, m | 2,003 | 1,056 |
| of these guessed width | 19 | 6 |
| Lane overlap, m²: Sindelfingen | 578 | 308 |
| Philadelphia | 610 | 431 |
| London City | 204 | 158 |
| Zurich | 2,214 | 1,605 |
| Heathrow | 5,163 | 4,870 |
| Sharp corners: Sindelfingen, Philadelphia | 25, 19 | 25, 19 |
| London City, Zurich, Heathrow | 56, 103, 297 | 57, 106, 296 |
| Bulge, m²: Zurich, Heathrow | 184.1, 341.6 | 187.2, 340.9 |

- Roads changed: Sindelfingen 8, Philadelphia 4, London City 4, Zurich 23, Heathrow 24, Boston 1 (directed). Freiburg, Munich, Lübeck and York
  import identical. Lane and movement counts are unchanged; connector positions move and parking capacity is +1 at London City and Heathrow.
- The six left: Heathrow `r:4242`/`r:5145`, `r:5145`/`r:8996` and Sindelfingen `r:1061`/`r:966` (one lane already), Heathrow `r:3042`/`r:10288`
  (under 3 m apart) and, reduced, Heathrow `r:4375`/`r:10409` (65 to 26 m) and Zurich `r:880`/`r:1309` (130 to 35 m, 0.5 m wide).
- It costs sharp corners (Zurich +3, London City +1: the audit's tolerance is one that is not sharp) where a narrowed road meets a wide one, and it narrows the whole road, also where
  only part runs beside another (Zurich `r:5898`, 735 m for a 106 m run).

- `npm run check` with the candidate: 17 Sindelfingen tests fail. 14 are hash pins (T44, T47, T49, T50, T55, T61, T62, T75, V106, V107, V108 twice, V114, V117). Three
  are limits: T38.4 (20 lanes lose over 2 m of storage, limit 19), T42.1 (a new sharp nose at `n:139` `r:476>r:140`), and two `road_too_short` warnings (`r:1031`,
  `r:1032`, 12 m, between `n:1028` and `n:655`: the cut at `n:655` grows to the 10 m cap where the narrowed arm meets the wide one). Without the candidate the check passes.
  Phase 2 has to settle these three: leave a narrowed road its guess near a wide arm (a taper) or narrow the 12 m rest of the way too.

Further rules, not made: the B55 edge line also between two service roads that share no node (Zurich `r:880`/`r:1309` reads as one road); `level` read where
`layer` is equal (Heathrow `r:5145`).

## Images

Before and after, trees off: [n1028](sindelfingen-n1028-before.png), [after](sindelfingen-n1028-after.png); [Commerce Street](philadelphia-r784-r1859-before.png),
[after](philadelphia-r784-r1859-after.png); [Barge House Road](london-city-airport-r1131-r2527-before.png), [after](london-city-airport-r1131-r2527-after.png);
[Zurich](zurich-airport-r880-r1309-before.png), [after](zurich-airport-r880-r1309-after.png). Munich's tunnel as it is: [r259](munich-r259-r694.png).

## Not checked

Traffic of any kind (no gate, capacity table or drain), Heathrow and Zurich airside vehicles on the narrowed service roads, 3D, aerial imagery (whether the
roads are really that narrow), overlaps under 20 m, rail and walk, and whether other rules' pins move beyond the ones named in the candidate commit.
