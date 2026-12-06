# Car-park aisles: lot junctions with tight curbs (TASK-432 revived, sprint group C, attempt 3)

2026-12-05, branch `task/432-revive` on main `07797932`. Attempt 3 follows the owner's reading of the Lübeck P3
picture: the lot's own road network uses normal junction rules with a smaller minimum radius. The code and the moved
pins are on the branch. **The archives are not committed** (batch 3e holds the rebuild): they were rebuilt in scratch
for every measure below. Until they are rebuilt on the merged tree, `test:city`'s staleness test ("the bundled archive
is a fresh build of its extract") and its archive byte pins fail for the ten cities.

Attempt 1 (the importer joins crossings or cuts them at the kerb) is unchanged and still in the branch; attempt 3 adds
the rules below on top of it. Attempt 1's finding (diagnosis of York 30, York 34, London City 27 and 31; why bays went)
is in git history at `f9b194aa`.

## The rules and their reasons

1. **Tight curbs at a lot's own junctions** (`src/network/junctions.ts`, `LOT_CURB_RADIUS_M = 1.5`). Where a car-park
   aisle is the lower-ranked road at a corner (or of equal rank), the curb radius is 1.5 m instead of the service
   road's 6 m. Reason, geometric: a passenger car at walking speed turns on its minimum circle, kerb-to-kerb about
   5.5 m in radius; the inner rear wheel then runs on about √(5.5² − 2.7²) − 1.5 ≈ 3.3 m (2.7 m wheelbase, 1.5 m
   track). A car turning out of a 3 m lane with its side 0.6 m off the edge clears a corner of radius r when
   (3.3 − 0.6 − r)·√2 + r ≤ 3.3, that is r ≥ 1.25 m; 1.5 m keeps a margin. The radius rests on this argument,
   not on a cited table: car-park guidance (EAR 05 in Germany; the UK and US design manuals alike) sizes the aisle
   (about 6 m two-way beside 90° bays), and it is that width, not a kerb radius, that makes the turn. The corner bay
   then stands 0.75 m past the crossing aisle's edge. Street junctions keep their class radii.
2. **Bays up to the corner** (`src/network/stalls.ts`). At a junction of the lot's own network inside the lot
   (`CNode.lotInterior`, set in compile: a node an aisle of a polygon lot reaches, inside the polygon and more than
   3 m from its edge), the junction outline is the clearance; at an aisle cut at a private drive's kerb inside the lot
   (attempt 1's kerb cut), the drive's surface is. A row starting there slides its first bay 0.25 m at a time up to
   the corner and goes on at pitch. Reason: TASK-104's six metres keep bays out of a street junction's turning and
   sight area; inside a lot the turning area is the tight corner of rule 1 and drivers expect bays up to it. Six
   metres stay where the lot meets the street (entries, nodes on or within 3 m of the lot's edge) and at dead ends.
3. **No signs or legends inside a lot.** `render/street.ts` puts no access sign ("Anlieger frei") on a road leaving a
   lot-interior node that only service roads reach (the lot's aisles and drive): the sign belongs where the lot is
   entered from the street. A street through a lot keeps its signs.
   `render/marking-geometry.ts` paints no KEEP CLEAR on a road both of whose ends are lot-interior (the lot's drive).
   A mouth's legend is painted once: where a lot's mouth zones lie on both carriageways of one street (the same
   street group, within 10 m of each other along it), only the carriageway nearer the lot's centroid keeps its
   KEEP CLEAR text (`us`, `uk`: Boston B06, London City 27, York 34). The German hatched box is one area across the
   street, not a stacked legend, and keeps both carriageways as on main. Mouth zones now carry their facility
   (`network/keep-clear.ts`).
4. **No airside id moves** (`src/importers/osm/index.ts`, `lots.ts` `restoreLotCrossings`). The aisles' crossings
   of a street (attempt 1) are joined or cut in a late pass after `importAirport`, so every id they allocate comes
   after the airside's. The early pass keeps only the joins at a street's own vertex, as on main. A split aisle's
   mapped portal at the far end now follows the far half (Heathrow lost two portals without it).
5. **No bay cuts a bay or an entry off** (`network/lot-paths.ts` `circulationBlockers`, called from `stalls.ts`).
   A bay within 6 m of a lot-interior junction (one rule 2 admits) is left out where it stands on the circulation
   the lot has without those bays (an entry's approach or link, an aisle, a bridge, another bay's link) or where
   no entry then reaches it; where an entry is still lost, a bay of a row from such a junction that stands on that
   entry's way in, as the empty lot has it, is left out too. Reason: a bay on the lot's way in, or on another bay's
   way out, makes them unusable. A reachability census (bays an entry reaches, main against the branch, per lot)
   found it: Sindelfingen's courtyard lot `pk:1476`, entered through a building passage beside one of its own
   junctions, went from 81 reachable bays to none; Heathrow `pk:11454` from 570 to none; Lübeck `pk:3391` lost its
   entry.
6. **A late join is also the lot's way out** (`importers/osm/lots.ts`). The join replaces the aisle end's mapped
   portal; the re-inferred exits gave each aisle leaving the join an entry at its start but none to an aisle
   arriving there. Each aisle lane arriving at a late join gets an `out` connector at its end, where its portal
   stood. Reason: there the cars leave the lot for the drive; without it a one-way aisle ending at the join led
   nowhere (Heathrow long-stay `pk:11438`: 412 of 912 bays unreachable).
7. **A one-way aisle's dead end keeps its bridge** (`network/lot-paths.ts`). In a lot where an aisle meets the drive
   at a junction inside the lot, a dead end of a one-way aisle (nothing leads into its start, or out of its end)
   takes its own shortest clear bridge to another aisle end. Reason: before the join that aisle was a separate piece,
   and the bridges between pieces reached its ends; the join attaches it to the rest, so no bridge formed
   (`pk:11438`'s other 76).

Test: `tests/importers/lot-crossings.test.ts` (three cases: an aisle across a public service road is joined; across a
residential street and across a private drive it is cut at the kerb). It checks the curb radii (≤ 1.5 m), a bay within
6 m of the junction or the cut, no sign at the lot junction, one KEEP CLEAR legend at the residential mouth (`uk`,
`us`) and the German box on both carriageways. It fails without each rule (curb "expected 6 to be ≤ 1.5"; legends "length 1 but got 2"; bays at the cut "expected false
to be true"). A fourth case, a one-way aisle between two joined service drives, checks the exit at the aisle's end
and that its bays are reachable; it fails without rule 6 ("expected false to be true"). Rule 5 is checked by T54's
courtyard lot (`tests/network/T54-lot-cities.city.test.ts`, city tier: "expected 0 to be greater than 0" without
it); `tests/importers/lot-access.city.test.ts` now expects Munich's six joins (four where its lot aisles cross its
service drives) and the lot's other mouths.

## Bays per city

Main code on main's archives against the branch code on the rebuilt archives. Lots per city are unchanged. "Reachable"
counts the bays an entry reaches in and out (the facility's capacity; `lot_stalls_unreachable` reports the rest).

| City | lots | bays main | attempt 1 | attempt 3 before rules 5-7 | attempt 3 | reachable main | reachable attempt 3 |
| --- | --: | --: | --: | --: | --: | --: | --: |
| Munich | 24 | 478 | 476 | 515 | 509 (+31) | 423 | 454 (+31) |
| Sindelfingen | 31 | 486 | 486 | 584 | 582 (+96) | 463 | 559 (+96) |
| Philadelphia | 48 | 1,150 | 1,150 | 1,269 | 1,244 (+94) | 990 | 1,083 (+93) |
| Lübeck | 49 | 1,023 | 990 | 1,154 | 1,142 (+119) | 949 | 1,067 (+118) |
| York | 62 | 834 | 832 | 937 | 937 (+103) | 724 | 827 (+103) |
| London City | 68 | 1,652 | 1,647 | 1,791 | 1,791 (+139) | 1,510 | 1,649 (+139) |
| Heathrow | 118 | 18,578 | 18,529 | 20,714 | 20,543 (+1,965) | 15,289 | 17,577 (+2,288) |
| Zurich | 133 | 4,133 | 4,122 | 4,468 | 4,463 (+330) | 3,665 | 3,995 (+330) |
| Boston | 76 | 3,300 | 3,296 | 3,504 | 3,503 (+203) | 3,017 | 3,220 (+203) |
| Freiburg | 24 | 167 | 167 | 177 | 177 (+10) | 93 | 103 (+10) |
| **Sum** | | **31,801** | **31,695** | **35,113** | **34,891 (+3,090)** | **27,123** | **30,534 (+3,411)** |

Before rules 5-7 the branch had 35,113 bays but only 29,056 reachable (Heathrow `pk:11438` and `pk:11454`,
Sindelfingen `pk:1476`); now every lot reaches at least main's count of bays but one (below).

"Equal to main" is not reachable with a general rule: the six metres were also keeping bays off every aisle-aisle
junction main already had, so any rule that lets bays reach the corner of the new junctions does so at the old ones
too. The drive-only variant (relaxing only junctions that have a non-aisle road; measured on attempt 2's archives, not
kept) still added 860. Attempt 3 relaxes all lot-interior junctions, as the owner's rule reads.

What the gain is: lots whose OSM `capacity` is tagged move towards it (sum of |bays − tag| per city: Philadelphia
302 → 270, Lübeck 596 → 543, York 1,038 → 940, London City 303 → 274, Heathrow 4,805 → 3,943, Zurich 608 → 565,
Freiburg 88 → 85; Munich, Sindelfingen and Boston unchanged). Examples: Lübeck P4 `pk:3364` tag 145, 21 → 54; P2
`pk:3350` tag 204, 43 → 63; York `pk:4463` tag 276, 133 → 182. No lot goes over its tag that was not over it on
main.

Losses, each explained:

- Lübeck `pk:3391`, 7 → 5 bays, all reachable. Its one entry is a 34 m link from the street across the lot; the row
  from its inner corner (rule 2) slides onto that link, and rule 5 leaves the two bays on the empty lot's way in out
  so the entry stays (main's row, starting 7.3 m off, left a gap the link ran through).
- Philadelphia `pk:2820`, 40 → 39 bays: none of them is reachable on main or on the branch (its one entry reaches no
  aisle); the corner bays no entry reaches are left out (rule 5).

Attempt 1's losses are all recovered (London City `pk:3208` 32 with the cut rule).

## Places

All 737 places of `places.json` in the ten cities, framed at main's coordinates; main's code and archives against
the branch's code and the rebuilt archives: 589 identical, 148 changed (pixel threshold 24). Every changed place was
looked at; none is new or worse. Rules 5-7 changed four places against the earlier attempt-3 shots: Lübeck s23, s24
and s25 (parked cars in other bays) and Sindelfingen s10 (its German hatched box on Wolfgang-Brumme-Allee is back,
as on main). Pairs in this folder (left main `07797932`, right the branch):

- **Lübeck P3** (`luebeck-s23.png`, `luebeck-s24.png`): the aisles meet the drive at ordinary T-junctions with tight
  corners instead of rounded lobes; bays stand up to the corners (the parked cars show it); no "Anlieger frei" at the
  lot's inner mouth and no hatched boxes on the drive. The sign where the lot meets the street stays.
- **Fixed:** York 30 (`york-30.png`; the aisle joins the service road, no access sign inside the lot), London City
  31 (`london-city-airport-31.png`; the lot's four piles of KEEP CLEAR on its own roads are gone, the stub is joined).
- **One legend per mouth:** York 34 (`york-34.png`; one KEEP CLEAR instead of two overlapping at the centre line),
  London City 27 (`london-city-airport-27.png`; one legend, the loop's corners tight), Boston B06
  (`boston-logan-B06.png`; one legend; main drew the aisle through the street, attempt 1 piled four), Boston B16, s14,
  s17 (`boston-logan-B16.png`; Bremen Street's lot mouth, one legend instead of two), York s24, s03, s53, 33, s25,
  Philadelphia s41, s06, London City s08 the same.
- **No signs inside lots:** Philadelphia s52 (`philadelphia-s52.png`; LOCAL TRAFFIC ONLY plaques at the lot's own
  junctions), Heathrow s18 (`heathrow-s18.png`), s12, s14, s15, w22, Zurich s38, Z35, Munich s47, Lübeck s08, s33:
  access signs at lot junctions reached only by service roads.
- **Changed, not worse:** Philadelphia s15 (`philadelphia-s15.png`): the aisles' mouths on North Watts Street (a
  service road) are now junctions (attempt 1's join); the kerb mouth's KEEP CLEAR gives way to the lot's access plaque
  at the junction, as at the lot's other street junctions, and its inner corners are tight. London City s16: an
  "Except for access" sign that stood under the DLR viaduct now stands clear of it, its label hidden by the one
  beside it.
- **The rest:** tight corners at lot junctions and more bays (`luebeck-s14.png`, Media Docks), parked cars in other
  bays. The German hatched boxes on streets are as on main (an intermediate version that marked one carriageway only
  was rejected for that).

## Airside and pins

- `bench/airside-delay.ts --checks --vehicles` against the `984ebfb8` references (`D:/cityflows-wt/330-pilot/R/roads1204m/`), on the
  rebuilt archives (with rules 5-7): LCY d1, ZRH d1 (`--daily 730`), LHR p1 (06:00-08:00) and BOS d1 all identical,
  ids included.
- Rebuild of the ten archives: no airside id moves and no id is lost. New ids, all after the airport's: Munich 8,
  Philadelphia 3, Lübeck 24, York 7, London City 9, Boston 6, Zurich 20, Heathrow 74; Sindelfingen and Freiburg none
  (rule 6's exits add connector ids after them: Heathrow 12, Zurich 3, London City and Munich 1).
- `tests/traffic/bundled-airport-load.test.ts` on the rebuilt archives: the flight boards of all four airports are
  identical to main's. The compiled graphs and the loaded states change, because the bays change (a loaded state
  holds every lot's stalls); transit is identical once ids are renumbered (bus stops, lines and patterns are allocated
  after the OSM import, so their ids follow the new ones: London City +28). On main's archives (the committed state)
  the test is re-pinned for the new bays; boards and transit unchanged there.

## Traffic mornings (reported, not gated)

Seeds 1-3, 07:00-10:00 at 0.15, choice on; main (`07797932`, main archives) against the branch (rebuilt archives).
Sums over the three seeds; delay is the mean of the three seeds' mean delays.

| City | completed main / branch | failed | unfinished | respawns | mean delay s main / branch | drains |
| --- | --: | --: | --: | --: | --: | --- |
| Munich | 7647 / 7644 | 0 / 0 | 0 / 0 | 14 / 18 | 88.2 / 88.9 (+0.8%) | yes |
| Sindelfingen | 1333 / 1333 | 0 / 0 | 0 / 0 | 0 / 0 | 17.1 / 17.1 (0.0%) | yes |
| Philadelphia | 13930 / 13975 | 0 / 0 | 0 / 0 | 23 / 30 | 155.3 / 158.2 (+1.9%) | yes |
| Lübeck | 7583 / 7575 | 1 / 1 | 1 / 1 | 0 / 1 | 131.3 / 133.9 (+2.0%) | yes |
| York | 5409 / 5405 | 74 / 74 | 2 / 1 | 1 / 1 | 82.9 / 83.9 (+1.2%) | yes |
| London City | 5792 / 5794 | 1 / 0 | 1 / 1 | 82 / 20 | 314.4 / 213.0 (-32.2%) | main s2 no; branch yes |
| Freiburg | 4558 / 4555 | 0 / 0 | 0 / 0 | 0 / 0 | 59.6 / 59.8 (+0.4%) | yes |
| Boston | 12925 / 12932 | 0 / 0 | 0 / 0 | 323 / 236 | 545.7 / 487.8 (-10.6%) | yes |
| Zurich | 12742 / 12738 | 22 / 22 | 7 / 7 | 2 / 7 | 150.7 / 155.1 (+3.0%) | s1, s2 no on both |
| Heathrow | 12645 / 12648 | 106 / 106 | 1911 / 1909 | 0 / 2 | 134.0 / 137.1 (+2.3%) | no on both (as on main) |

London City's gain is one seed: main's s2 gridlocked (565 s, 60 respawns), the branch's drains (174 s); s1 and s3 go
the other way (120 → 139 s, 258 → 326 s). Boston gains on all three seeds (645 → 508, 547 → 535, 445 → 421 s; fewer
respawns), Heathrow loses 1-5 s per seed, Munich's s3 7 s. Single-seed mornings are noisy; no city loses completed
trips beyond a few in thousands, and no city that drains on main stops draining.

## Tests

On the committed tree (branch code, main's archives):

- `npm run check`: typecheck, lint, format and build pass; unit `Test Files  394 passed | 1 skipped (395)`,
  `Tests  2854 passed | 5 skipped (2859)`.
- `npm run test:city`: 101 files, then the 22 failing files re-run after the re-pins: 17 pass, 5 fail, all on the
  archives (`Tests  33 failed | 108 passed | 1 skipped (142)`): T451 (an archive differs only in transit, ten
  cities), T457 (state hashes, ten cities, and Freiburg's trams), T465 (pinned hashes), `bundled-cities` (a fresh build
  of the extract, nine cities) and `freiburg.city` (its gate and curated build). They compare the committed archives
  with a fresh build or pin states that hold the lots' stalls; they pass only once the archives are rebuilt, which
  batch 3e owns.
- `npm run test:traffic:light`: `Test Files  2 passed (2)`, `Tests  5 passed | 1 expected fail (6)`.
- `tests/traffic/bundled-airport-load.test.ts`: `Tests  4 passed (4)` after the re-pin above.
- `CITYFLOWS_TEST_PORT=5394 npm run test:e2e:light`: `80 passed (6.3m)`, 1 skipped.
