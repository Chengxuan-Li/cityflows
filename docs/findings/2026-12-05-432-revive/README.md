# Car-park aisles that cross a street or have no mouth (TASK-432 revived, sprint group C): parked

2026-12-05, branch `task/432-revive` on main `07797932`. **Parked**: every rule that removes the crossings takes bays, so
it fails the package's condition that parking stock may not drop. The code is on the branch; the archives are not
rebuilt in it (they were rebuilt for the measures below and kept out of the commit).

## What is on main already

PR 25 ("a lot join relocates every entry whose lane it changes", `844a91fa`, `bf8dc978`) is in main through PR 38
(TASK-442). It restored lots the join had dropped; it never touched the four places of group C. There was nothing left
of it to revive.

## The four places, diagnosed on main

| Place | Roads | Does OSM share the node? | Why it is drawn so |
| --- | --- | --- | --- |
| York 30 | aisle `r:4559`/`r:4560` (pk:4463) across the service road `r:1955`/`r:13747` | yes, node 736342077, inside both ways | aisles are split only at nodes the city already has; the street has no node there, so neither is split and the aisle is drawn through the street |
| London City 27 | aisle loop `r:3255`/`r:3256` (pk:3208) across the customers-only access road `r:2219`/`r:2220` | yes, node 1431099502, inside both ways | as York 30 |
| London City 31 | aisle stub `r:3430`/`r:3429` (pk:3213), its end `n:3427` on the service road `r:10091` | yes, node 6520756502 = `n:3427` | the join wants a street vertex exactly at the node; smoothing moved the street 0.42 m, so it is a mapped portal drawn square at the kerb (TASK-432 rule 1) |
| York 34 | aisle `r:4568`/`r:4569` (pk:4465), its end `n:4567` on Leeman Road `r:1764`/`r:1765` (tertiary) | yes, node 760466116 = `n:4567` | the importer keeps the node; the join is refused because Leeman Road is a street, its signal `n:1761` 11 m away. What is left is paint: two KEEP CLEAR legends per lane from the two portals' mouth zones (network `keep-clear.ts`, `render/marking-geometry.ts`) and the aisle's edge line. Not importer work |

The audit's cause ("the importer does not keep the shared OSM node") holds for the two crossings only.

## The rule (attempt 1, on the branch)

A car-park aisle meets a road only at a junction, and a carriageway is never drawn through another without one. In
`joinLotAisles` (`src/importers/osm/lot-junctions.ts`):

1. An aisle that crosses a road of its own level at a node both mapped ways share is split there. Where the road is a
   plain public service road (the existing TASK-144 test: one lane each way, uncontrolled, ungrouped ends, not private),
   the road is split too and the two meet at a junction; otherwise the aisle ends on both sides at the road, which
   `addMappedLotPortals` turns into mapped portals drawn at the kerb.
2. A mapped aisle end on such a road is joined when the node lies on the road's carriageway, not only on an exact
   vertex: smoothing and relaxation moved the line (London City `n:3427`, 0.42 m).

Test: `tests/importers/lot-crossings.test.ts` (an aisle across a service road is joined; across a residential street it
ends at the kerb on both sides). Both cases fail on main.

Attempt 2 (crossings only, ends as on main) was measured on a scratch copy, not committed.

## Bays (stalls) per city

Lots per city are unchanged: no lot is lost and no bay becomes unreachable (Heathrow has 59 fewer unreachable entries).

| City | lots | bays main | attempt 1 | attempt 2 |
| --- | --: | --: | --: | --: |
| Munich | 24 | 478 | 476 (−2) | 478 |
| Sindelfingen | 31 | 486 | 486 | 486 |
| Philadelphia | 48 | 1,150 | 1,150 | 1,150 |
| Lübeck | 49 | 1,023 | 990 (−33) | 995 (−28) |
| York | 62 | 834 | 832 (−2) | 833 (−1) |
| London City | 68 | 1,652 | 1,647 (−5) | 1,649 (−3) |
| Heathrow | 118 | 18,578 | 18,529 (−49) | 18,537 (−41) |
| Zurich | 133 | 4,133 | 4,122 (−11) | 4,125 (−8) |
| Boston | 76 | 3,300 | 3,296 (−4) | 3,296 (−4) |
| Freiburg | 24 | 167 | 167 | 167 |
| **Sum** | | **31,801** | **31,695 (−106)** | **31,716 (−85)** |

Why the bays go: the contract keeps six metres clear at aisle ends and around entry and junction nodes
(`docs/architecture.md`, TASK-104; `src/network/stalls.ts`). A crossing made a junction, or split into two kerb ends,
gets that clearance; the bays that go are the ones that stood in it only because the junction was missing. Lübeck P3
(pk:3349, a public service road down the middle crossed by four aisles 16 m apart) keeps 8 of 36. No rule that fixes a
crossing keeps them under the contract. York 30 costs one bay, London City 31 two.

## Re-shoot of places.json (attempt 1)

All 568 places of the eight cities whose archives change (Munich, Philadelphia, Lübeck, York, London City, Heathrow,
Zurich, Boston), framed at main's coordinates in both trees: 541 pixel-identical, 27 changed.

- **Fixed:** York 30 (`s23` the same), London City 31 (`s24` the same; the stub and its two neighbours meet the road
  with kerb radii, the cut KEEP CLEAR boxes gone).
- **Better:** London City 27 (`s23`): the aisle no longer runs through the access road, but its two kerb mouths face
  each other and paint two KEEP CLEAR legends per lane.
- **Unchanged:** York 34 (`s25`), pixel-identical.
- **Worse:** Boston B06 (`s06` the same): an aisle across a two-way street now ends at both kerbs, and the two mouths
  pile KEEP CLEAR legends on the street. Lübeck P3 (`s23`, `s24`): clean junctions, but the lot keeps 8 of 36 bays and
  shows an "Anlieger frei" sign at each of its ten mouths.
- The other 19: parked cars in other bays, Philadelphia `s15` and Munich `s03`, `s17` a mouth joined with a short hatch
  change; nothing else.

## Airside and pins (attempt 1)

- `bench/airside-delay.ts --checks --vehicles`, LCY d1, ZRH d1, LHR p1, BOS d1, against the `984ebfb8` references:
  Boston identical (its airside is pinned); the other three the same once ids are renumbered. The new nodes and roads
  are allocated before the airport import, so every airside id there moves (LCY +10, Heathrow stands +61).
- `tests/traffic/bundled-airport-load.test.ts`: the flight boards of London City, Zurich and Boston are unchanged;
  Heathrow's differs only in the shifted stand ids. The loaded states of all four change (the lots' bays change), so the
  rule also fails "loaded states stay".
- Traffic mornings and the four tiers were not run on the rebuilt archives: the rule is parked.

## Options for the lead

1. Accept the bays as the clearance every junction already has, and keep attempt 1 without the kerb split of crossings
   (the KEEP CLEAR piles of London City 27 and Boston B06 come from it; those crossings then stay). It needs the
   archives, the four pins and an id-stable allocation after the airport, or the airside ids keep shifting.
2. Leave the compiled city and cut crossing aisles at the kerb in the drawing only, as TASK-432 rule 1 does for ends
   (`src/render/lot-mouths.ts`): no bay, traffic or archive change, but the sim still drives through the crossing.
3. Leave group C to the renderer package that paints lot-mouth legends once (York 34 is only paint).
