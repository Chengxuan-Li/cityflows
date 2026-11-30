# Car-park aisles drawn into streets without a junction (TASK-432, Phase 1)

2026-11-30, counted on the ten committed archives at `dc52024e`. An aisle **end** counts when its node lies on the drawn
surface of a road it is not joined to; a **crossing** when the two centre lines cross with no node of both.

| | Fre | Mun | Sin | Phi | Lüb | York | LCY | LHR | ZRH | BOS | Sum |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| **Ends on a road of the same level** | 2 | 10 | 16 | 18 | 16 | 10 | 7 | 82 | 35 | 36 | **232** |
| of them on a street (not a service road) | 2 | 3 | 6 | 15 | 11 | 9 | 4 | 5 | 16 | 20 | 91 |
| Reason: street | 2 | 3 | 6 | 15 | 11 | 9 | 4 | 5 | 16 | 20 | 91 |
| Reason: private or closed service road | 0 | 0 | 10 | 0 | 1 | 0 | 0 | 26 | 12 | 16 | 65 |
| Reason: service road with a controlled or grouped end | 0 | 2 | 0 | 0 | 2 | 0 | 0 | 30 | 1 | 0 | 35 |
| Reason: public service road, vertex rounded | 0 | 5 | 0 | 3 | 2 | 1 | 3 | 21 | 6 | 0 | 41 |
| of these 41, the join rule accepts | 0 | 4 | 0 | 3 | 2 | 1 | 1 | 16 | 6 | 0 | 33 |
| **Crossings of a road of the same level** | 0 | 0 | 0 | 0 | 4 | 1 | 1 | 14 | 2 | 2 | **24** |
| of them of a public service road | 0 | 0 | 0 | 0 | 4 | 1 | 0 | 11 | 1 | 0 | 17 |
| Other level (bridge, not a defect): ends / crossings | | 9/7 | | | | 1/1 | | | | 2/7 | 12/15 |

- **OSM shares the node in all 232 + 24 cases.** Nothing is an unshared node. No end is kept apart by
  `unreachableLotEntry` (a mouth that would consume a place's connector). One more place is an aisle on another aisle
  (Sindelfingen `n:1569`, shared node).
- **Reported how:** 231 of the 232 as `parking_mapped_portal` (TASK-149: the car leaves the street at a connector and drives
  on inside the lot, the street stays unsplit). They are reachable, only drawn wrongly. The other one is Zurich `n:7622` on
  Rohrstrasse (`access=no`), `parking_entry_unreachable`. So reachability keeps none of them unjoined.
- **Why unjoined:** `joinLotAisles` splits only public one-lane service roads with uncontrolled, ungrouped ends (TASK-144).
  113 of the 232 fail before that test: it wants a street vertex exactly at the node, and smoothing rounds a vertex with a
  slight bend. Of the 113, 109 lie within 0.16 m of the street line (83 within 1 mm), the farthest 0.65 m.
- **Crossings:** aisles are split only at nodes the city already has, so an interior node shared with a street that has no
  node there is never a candidate, and the join looks only at aisle ends.
- 221 of the ends are dead ends of one aisle; 11 (all Heathrow) join two aisles in the middle of a street.

## Candidate rule

1. **End at the kerb, in the drawing** (`src/render/lot-mouths.ts`, in the view `paintedCity` that 2D and 3D draw): where a
   mapped portal's node has one aisle only, its pavement and lines stop where both edges have left the drawn street, and a
   flush strip replaces the round end. The compiled city is not touched, so archives and saved projects get it as they are.
2. **Relocate entries** (importer): a join also moves cuts of roads beyond the split; a lot entry left past such a lane's end
   dropped its lot from the city. On main that drops one lot in York, one in London City and two at Heathrow.

Rule 1, sum of the ten archives: aisle pavement on the street 589 to 34 m² (ends over 0.5 m²: 119 to 10, all Heathrow's
two-aisle nodes), round ends on the street 1,688 to 185 m² (216 to 31, 147 m² at Heathrow). Mouths drawn: Freiburg 2, Munich
10, Sindelfingen 16, Philadelphia 19, Lübeck 16, York 10, London City 7, Heathrow 75, Zurich 35, Boston 36.

A first version cut the compiled lanes. It failed the gate (Munich actuated, choice on: delay +3.2%, respawns 16 to 28) and
is replaced. The compiled city of each archive is now byte-identical to main's (`dc52024e`), also after drawing.

Fresh import with rule 2 changes York (lot pk:4476 back), London City (pk:3206, +6 bays) and Heathrow (pk:11501, pk:11502, +57 bays);
the other seven import byte-identical to main.

## Joins, measured, not in the candidate

The join rule with 0.25 m tolerance and with crossings joins 37 ends (33 of the table's and 4 of a lot rule 2 restores) and
15 crossings (Munich 4/0, Philadelphia 3/0, Lübeck 2/4, York 1/1, London City 1/0, Heathrow 20/9, Zurich 6/1; private streets, controlled and grouped ends stay). Bays fall, as
the 6 m around a new entry stay clear: Munich -2, Lübeck -33 (car park P3), York -2, London City -2, Heathrow -33,
Zurich -8. Lane departures rise (Zurich 1,065 to 2,130, Heathrow 7,254 to 8,092, Munich 120 to 191), so lots change from
portal to lane traffic and it needs the traffic gates. Branch `task/432-aisles-joins`.

## Pictures

| Before | After |
|---|---|
| [Vine Street, Philadelphia `n:2937`](philadelphia-n2937-before.png) | [after](philadelphia-n2937-after.png) |
| [Leeman Road, York `n:4567`](york-n4567-before.png) | [after](york-n4567-after.png) |
| [Lübeck `n:3798`](luebeck-n3798-before.png) | [after](luebeck-n3798-after.png) |

Left: KEEP CLEAR and edge lines in the street are the street's own (the mouth's keep-clear zone) and stay; the kerbside
parking band still runs across Vine Street's mouth; 24 crossings and the 11 Heathrow nodes are drawn as before.
