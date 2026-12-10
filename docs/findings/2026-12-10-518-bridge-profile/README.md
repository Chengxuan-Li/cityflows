# TASK-518: bridge profiles over lowered water

Branch `task/518-bridge-profile`, from main `61831261`.

The owner's report (2026-12-10, `owner-figure-1.webp`, `owner-figure-2.webp`, Freiburg in 3D): with river
banks and height differences, some bridges need not be lifted. Figure 1's bridge should be lifted but its
shape fixed. Figure 2's should be lifted only a little, if at all. The owner asked for a general rule, not a
fix per bridge.

Result:

- **Figure 2 (Kronenbrücke): fixed.** Its carriageways and the two footbridges beside it now lie 1.29 m above
  the bank. That is 2.8 m above the water, which is 2 m of `boat=no` freeboard plus the deck. On main they were
  5 m humps.
- **Figure 1 (Schnewlinstraße): not fixed after two attempts.** It keeps main's shape. Its footway must clear
  the bank trunk road at 5.06 m, but that point is 4.9 m from a ground junction. The rise would need a 1:1
  ramp, which is a wall, so the structure is held whole (see "Figure 1" below). A third rule is proposed under
  open questions.
- **Render only.** The network grade profile the simulation reads is unchanged. No archive or pin moves, and
  traffic and airside stay identical.

## Diagnosis (main 61831261)

The Dreisam in Freiburg is drawn 1.51 m below its banks (TASK-488: 0.1 times its mean width). It is tagged
`boat=no`. Heights below are above the bank (0 m).

| Figure | Way (OSM id) | What it is | Deck height on main, and the rule that set it | Over the water | What it crosses besides |
|---|---|---|---|---|---|
| 1 | r:369 (Schnewlinstraße, one carriageway) | layer-1 road, 97 m, ground nodes at both ends | one TASK-175 cubic hump, 5.0 m at the middle only (`network/heights.ts`: deck extremum ramped over min(60, L/2)) | 6.5 m | the bank trunk roads r:1496 and r:1505, at only 2.0 to 2.5 m: the deck passes through their traffic |
| 1 | r:1017 / r:1220 / r:2128 (the other carriageway) | 29.6 m ramp, 35 m flat deck at 5.0 m, 31.8 m ramp | TASK-175: a flat 5 m deck between ramps | 6.5 m | the same trunk roads, partly under the ramps |
| 1 | footways 1479625852 (5 links) and 861252208 / 864700339 | layer-1 footways beside the carriageways | TASK-111 walk profile: flat 5.1 m (layer x 5 + paving), 12 to 13 m ramps at the ends | 6.6 m | the same trunk roads; steps 48279040 land on one |
| 1 | TASK-515 | — | not raised: r:1220's 5 m base is above its 2 m (`boat=no`) + 0.8 m, and r:369's 4.0 m base is clear too | — | — |
| 2 | r:1571, r:2162, r:1703, r:1861 (Kronenbrücke carriageways) | layer-1 roads, humps up to a raised signal junction n:2159 at grade 1 (4.6 m ramps r:2160/2161) | TASK-175: 5 m per layer | 6.5 m | nothing below but the river and its banks |
| 2 | 698068287 (wl:8796), 698068290 (wl:8807/8809) | footbridges beside the bridge | TASK-111: one 5.1 m hump each | 6.6 m | nothing |
| 2 | tram (rt:13071/13078) | rail bridge | rail profile: 1.66 m, held by the stop | 3.2 m | — |

So the heights in both figures come from the layer (5 m), not from what the bridge clears.

- In figure 1, the carriageways and footways of one bridge get different shapes: a cubic hump next to flat
  decks with short ramps. The deck is also lower over the trunk roads under it than they need.
- In figure 2, no rule asks for 5 m: nothing but the water lies under the bridge.
- TASK-509/515's clearance never lowered a deck, and it measured from the bank, not from the water.

## The rules (render, `profileBridges` in `src/render3d/heights.ts`)

### (a) Clearance from the obstacle's surface

- **Water.** The clearance is measured from the drawn water surface (TASK-488's drop, `waterLevels` in
  `water.ts`, holes excluded). AGN measures headroom from the highest navigable water level, not from the bank.
  The soffit needs `max(0, level + clearance)` above the bank (`soffitM`); a soffit is never below the bank, so
  a deck does not dam the channel. Add the deck: 0.8 m for a road (TASK-515), 0.36 m for a footbridge.
- **Untagged river: 0.6 m freeboard** (`freeboardM`), replacing TASK-509's 3 m small-craft default. This is the
  600 mm that UK land-drainage consent guidance for bridges asks above the design flood level (Devon County
  Council). The drawn surface is the only level the 3D view knows, so it stands for the design level.
- **Kept as they were:** `maxheight`, the CEMT class, `boat=yes` and untagged canals (3 m: canals are built
  for boats), `boat=no` 2 m, stream 1 m.
- **Roads and rail under a deck.** These keep the existing clearance: the road's surface + 4.7 m (TASK-175's
  overpass clearance), over the span where the deck crosses that surface. A deck that only runs beside a lower
  road asks nothing.
- **Rail.** The rail (`compileRail`, network) still measures from the bank. The network has no water level.
  No rail deck changes: every bundled rail bridge's 5 m deck is above these values except a class.

### (b) One clean profile per bridge structure

- **The structure.** The road and walk samples (1 m) and nodes from every sample over the water, within 200 m
  (`structureM`). It grows across continuation nodes: a raised road node with two through links, or a walk
  node joining exactly two liftable links. It stops at pins: a junction, an end, a stop, a place entrance,
  rail on the road, an overpass, a footbridge over it, a tunnel, and a viaduct past 200 m (TASK-515's pins).
  The carriageways crossing the same water and the footways beside them (TASK-515's grouping) are one
  structure.
- **The deck: an upper envelope, no sag.** Each sample needs its water or road clearance. Between the first
  and last obstacle, the deck holds the highest need it passes: a spanning tree cut at its highest raised
  edges (`upperEnvelope`). A deck over two obstacles therefore stays level between them instead of dipping. A
  node links only its through pairs (more than 120 degrees apart).
- **Ramps at the permitted grade.** From the envelope the ramps fall onto the approaches:
  - 6% on footways and on carriageways carrying a footway (DIN 18040);
  - otherwise 515's road grade: 8%, or 4% on a motorway (DMRB CD 109).

  A pin caps the ramp at the same grade. If clearing the need asks for more, the ramp goes as steep as
  clearing asks (reported as `steepBy`).
- **A wall is not a ramp.** A structure whose ramp from a pin would be steeper than 1:2 (`wallGrade`) keeps its
  grade profile (`heldBy`). A road bridge and the footways beside it are held together, so they stay one deck.
- **A smooth crest.** Kinks are rounded by a ±5 m mean. The mean is never below what the sample must hold,
  carried down at the grade, and never above the caps, so rounding never makes a ramp steeper. Ramp feet on
  the approaches are rounded too.
- **Stairs stay stairs.** Steps are not re-profiled, and a walk node where steps land holds its height (it
  joins more than two liftable links or fewer).
- **Walkers use the new profile.** Walkers on a re-profiled footbridge or on the sidewalk of a lifted road
  walk on it (`bridgeWalkAt`, `walkers.ts`).
- **Lowering.** A bridge whose layer put it higher than it needs is lowered to the envelope. Only the 3D view
  changes: `RoadHeight.lift` replaces the grade profile in `gradeAt`.

### Figure 1: why the rule holds it

Schnewlinstraße's southern footway crosses the bank trunk road r:1496 within 4.9 m of the walk
junction (-570, 320) where it meets the ground crossing. Over r:1496 the footway must stand at 5.06 m (the
road's surface + 4.7 m + 0.36 m deck). From the junction that is a grade of 1.04, so the structure (r:369,
r:1220 and their footways) is held and keeps main's profile. On main the deck passes the trunk roads at only
2 to 2.5 m, so in the city either they lie lower than the bank or the landing is further out than OSM maps
it. OSM maps the trunk roads at layer 0 with no cutting, and the simulation's profile keeps them at the bank.
No rule within "render only" can lower them.

Attempt 1 (no wall limit) let ramps run as steep as clearing asked. That gave cliffs of 0.9 to 5 (a 5 m rise
in 1 to 5 m) across the places, Figure 1 included. Attempt 2 added the wall limit and holds those structures.

## Counts, main → branch

Every raised way (road or footbridge walk link) over a waterway line, checked against the branch's need over
the drawn water within the waterway's width. "Short" means more than 1 cm below the need.

| Place | Crossings | Short, centre | Short, width | > 1 m too high | Mean excess m | Ways with a sag | Ways steeper than permitted | Ways lowered / raised | Road crossings steep / held | cityHeights ms |
|---|---|---|---|---|---|---|---|---|---|---|
| Freiburg | 38 (10 road / 27 footbridge ways) | 1 → 1 | 5 → 5 | 26 → 20 | 2.07 → 1.57 | 0 → 0 | 32 → 31 | 10 / 9 | 4 / 2 | 735 → 1529 |
| York | 25 (16 / 9) | 0 → 0 | 3 → 3 | 15 → 13 | 1.60 → 1.60 | 2 → 0 | 17 → 19 | 6 / 7 | 7 / 9 | 225 → 753 |
| Lübeck | 42 (22 / 20) | 3 → 3 | 10 → 10 | 23 → 11 | 0.92 → 0.18 | 0 → 0 | 39 → 37 | 15 / 15 | 6 / 14 | 135 → 414 |
| Heathrow | 52 (20 / 23) | 0 → 0 | 5 → 13 | 37 → 7 | 2.38 → 0.55 | 0 → 0 | 37 → 32 | 38 / 28 | 19 / 0 | 2007 → 2641 |
| Zurich | 25 (16 / 9) | 1 → 1 | 4 → 5 | 17 → 4 | 1.99 → 0.39 | 0 → 0 | 25 → 12 | 17 / 12 | 2 / 2 | 749 → 1596 |
| London City | 8 (6 / 2) | 0 → 0 | 0 → 0 | 8 → 4 | 2.90 → 1.52 | 0 → 0 | 6 → 7 | 4 / 3 | 2 / 2 | 37 → 752 |
| Munich, Boston, Philadelphia, Sindelfingen | 0 | — | — | — | — | — | — | — | — | |

- **Short over the width** rises at Heathrow (5 → 13) and Zurich (4 → 5). Each new short is a deck lowered to
  exactly its need that misses it by 2 to 9 cm at the water's drawn edge, between 1 m samples (Heathrow
  r:2124/2125 0.71 of 0.80 m, r:894/895 0.76, r:2109/2110 0.76; Zurich r:916 0.77, r:1049 1.46 of 1.50). None
  is short at the centre line.
- **Decks still short, as on main.** These are held by a junction or entrance, as TASK-515 listed: Lübeck
  r:590/591 and wl:8114 (the 10.52 m `maxheight`), r:305/574 and their footways, r:1485/1488; York r:1752 and
  wl:10859/10870.
- **Sags** (dips over 0.25 m) fall from 2 to 0: York's Skeldergate Bridge.
- **Ways steeper than permitted** fall in four places. They rise at York (17 → 19) and London City (6 → 7),
  where pins make a ramp steeper than its grade to reach the clearance (at most 1:2).
- **cityHeights time** grows by 0.05 to 0.8 s per place (single runs on a loaded machine).

## Pictures (3D, main → branch)

| View | Main | Branch | What changed |
|---|---|---|---|
| Owner figure 1 | `owner1-main.jpg` | `owner1-branch.jpg` | the bridge unchanged (held, above); behind it, the footways under the rail viaduct (wl:6341, wl:6355, wl:6462) take one level deck at 5.06 m over the road below them (main: 3.9 to 5.0 m) |
| Owner figure 1, from the side | `owner1-side-main.jpg` | `owner1-side-branch.jpg` | unchanged |
| Owner figure 2 | `owner2-main.jpg` | `owner2-branch.jpg` | the Kronenbrücke's humps and both footbridges' arches become one level deck 1.29 m above the bank |
| Owner figure 2, from the side | `owner2-side-main.jpg` | `owner2-side-branch.jpg` | the same, from upstream |
| York, Skeldergate Bridge (r:2702/2703) | `york-skeldergate-main.jpg` | `york-skeldergate-branch.jpg` | TASK-515's raised deck sagged 0.4 m between its two crossings; now one level deck over the Ouse and the bank road |
| Heathrow, r:864/865 and r:894/895 | `heathrow-r864-main.jpg` | `heathrow-r864-branch.jpg` | two humps up to 10 m over small untagged channels become decks 0.8 m above the bank |
| Zurich, r:4320/4321 | `zurich-r4320-main.jpg` | `zurich-r4320-branch.jpg` | main's steep hump becomes a low deck with gentle ramps, 0.8 m above the bank over the untagged river |
| Lübeck, Trave bridge (r:305/574) | `luebeck-trave-main.jpg` | `luebeck-trave-branch.jpg` | unchanged: held by its junctions, short of the class clearance as on main |

## Checks

CHECKS

## Open questions

1. **Figure 1.** Proposed third rule: a road-under need that no ramp from the structure's pins can reach at
   up to 1:2 is lowered to what the pins allow, rather than holding the whole structure. The deck would then
   take one clean shape over the water and give up clearance over the bank road (as main does, at 2 to 2.5 m).
   The alternative is to treat a road along the bank inside the river's corridor as lowered. That is a sim
   profile change, so it was not tried.
2. **Steep ramps up to 1:2.** Clearance currently wins up to 1:2. Should the limit be lower (for example
   1:4), holding more decks at their grade profile?
3. **Untagged river 0.6 m and stream 1 m.** A stream asks more than an untagged river. The brief kept the
   tagged classes as they were.
4. **Heathrow r:864/865 and r:894/895 (the road at (1252, 1170))** were humps up to 10 m above the bank over
   two small untagged channels on main. They now lie 0.8 m above the bank, their need. If a layer-2 tag meant
   something else there (a road crossing below that OSM does not map), the deck is now too low.
5. **Performance.** `cityHeights` costs 0.05 to 0.8 s more per place.
6. **`owner-figure-2.webp`** lost one byte (a `\r`) to a line-ending clean-up of the untracked files in this
   folder. It was restored by re-inserting the byte at offset 14114. The RIFF size matches (86,644 bytes) and
   the image decodes clean. `owner-figure-1.webp` was not changed.
