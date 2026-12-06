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

Test: `tests/importers/lot-crossings.test.ts` (three cases: an aisle across a public service road is joined; across a
residential street and across a private drive it is cut at the kerb). It checks the curb radii (≤ 1.5 m), a bay within
6 m of the junction or the cut, no sign at the lot junction, one KEEP CLEAR legend at the residential mouth (`uk`,
`us`) and the German box on both carriageways. It fails without each rule (curb "expected 6 to be ≤ 1.5"; legends "length 1 but got 2"; bays at the cut "expected false
to be true").

## Bays per city

Main code on main's archives against the branch code on the rebuilt archives. Lots per city are unchanged.

| City | lots | bays main | attempt 1 (importer only) | attempt 3 | drive-only variant |
| --- | --: | --: | --: | --: | --: |
| Munich | 24 | 478 | 476 (−2) | 515 (+37) | 493 (+15) |
| Sindelfingen | 31 | 486 | 486 | 584 (+98) | 505 (+19) |
| Philadelphia | 48 | 1,150 | 1,150 | 1,269 (+119) | 1,178 (+28) |
| Lübeck | 49 | 1,023 | 990 (−33) | 1,154 (+131) | 1,065 (+42) |
| York | 62 | 834 | 832 (−2) | 937 (+103) | 855 (+21) |
| London City | 68 | 1,652 | 1,647 (−5) | 1,791 (+139) | 1,691 (+39) |
| Heathrow | 118 | 18,578 | 18,529 (−49) | 20,714 (+2,136) | 19,130 (+552) |
| Zurich | 133 | 4,133 | 4,122 (−11) | 4,468 (+335) | 4,240 (+107) |
| Boston | 76 | 3,300 | 3,296 (−4) | 3,504 (+204) | 3,332 (+32) |
| Freiburg | 24 | 167 | 167 | 177 (+10) | 172 (+5) |
| **Sum** | | **31,801** | **31,695 (−106)** | **35,113 (+3,312)** | **32,661 (+860)** |

"Equal to main" is not reachable with a general rule: the six metres were also keeping bays off every aisle-aisle
junction main already had, so any rule that lets bays reach the corner of the new junctions does so at the old ones
too. The drive-only variant (relaxing only junctions that have a non-aisle road; measured on attempt 2's archives, not
kept) still adds 860. Attempt 3 relaxes all lot-interior junctions, as the owner's rule reads.

What the gain is: in every city, lots whose OSM `capacity` is tagged move towards it (sum of |bays − tag| per city:
Philadelphia 302 → 270, Lübeck 596 → 533, York 1,038 → 940, London City 303 → 274, Heathrow 4,805 → 3,882, Zurich
608 → 565, Freiburg 88 → 85; Munich, Sindelfingen and Boston unchanged). Examples: Lübeck P4 `pk:3364` tag 145,
21 → 54; P2 `pk:3350` tag 204, 43 → 71; P3 `pk:3349` tag 122, 36 → 38; York `pk:4463` tag 276, 133 → 182. No lot
goes over its tag that was not over it on main (five were, and keep their counts).

One lot loses a bay: Lübeck `pk:3391`, 7 → 6. Its single aisle starts at a lot junction, so its first bay now slides
to 5.8 m from it; the row then steps on a phase whose second bay on that side crosses the lot's edge (main's row,
starting at 7.3 m, fit two). It is the grid's phase, not a clearance; it happens with main's archive too.

Attempt 1's losses are all recovered: every lot that lost under attempt 1 now has at least main's count (London City
`pk:3208` 32, the loop cut at its private access road, with the cut rule; it lost three without it).

## Places

All 737 places of `places.json` in the ten cities, framed at main's coordinates; main's code and archives against
the branch's code and the rebuilt archives: 589 pixel-identical, 148 changed. Every changed place was looked at;
none is new or worse. Pairs in this folder (left main `07797932`, right the branch):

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
  rebuilt archives: LCY d1, ZRH d1 (`--daily 730`), LHR p1 (06:00-08:00) and BOS d1 all identical, ids included.
- Rebuild of the ten archives: no airside id moves and no id is lost. New ids, all after the airport's: Munich 8,
  Philadelphia 3, Lübeck 24, York 7, London City 9, Boston 6, Zurich 20, Heathrow 74; Sindelfingen and Freiburg none.
- `tests/traffic/bundled-airport-load.test.ts` on the rebuilt archives: the flight boards of all four airports are
  identical to main's. The compiled graphs and the loaded states change, because the bays change (a loaded state
  holds every lot's stalls); transit is identical once ids are renumbered (bus stops, lines and patterns are allocated
  after the OSM import, so their ids follow the new ones: London City +28). On main's archives (the committed state)
  the test is re-pinned for the new bays; boards and transit unchanged there.

## Traffic mornings (reported, not gated)

TRAFFIC

## Tests

TESTS
