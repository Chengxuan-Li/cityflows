# TASK-518: bridge profiles over lowered water

Branch `task/518-bridge-profile`, from main `61831261`.

The owner's report (2026-12-10, `owner-figure-1.webp`, `owner-figure-2.webp`, Freiburg in 3D): with river
banks and height differences, some bridges need not be lifted. Figure 1's bridge should be lifted but its
shape fixed. Figure 2's should be lifted only a little, if at all. The owner asked for a general rule, not a
fix per bridge.

Result (round 2, after the lead's review of round 1):

- **Figure 2 (Kronenbrücke): fixed.** Its carriageways and the two footbridges beside it now lie 1.29 m above
  the bank. That is 2.8 m above the water, which is 2 m of `boat=no` freeboard plus the deck. On main they were
  5 m humps.
- **Figure 1 (Schnewlinstraße): one level 5.50 m deck now (rule (2) below), but its carriageway ramps are
  about 1:3.** Rule (1), lowering the bank trunk roads under the deck, ran and lowers nothing: the water bound
  lets them dip 0.91 m at most, not the 4.5 to 4.8 m they need. Even ignoring the water, the best split
  between the deck's rise and the road's dip leaves the north side at 1:6.6 (see "Figure 1: the split"). That
  is steeper than the lead's 1:8, so it waits for the lead's decision.
- **No place is worse than main over the width**: Heathrow 5 → 4, Zurich 4 → 2 (round 1: 13 and 5).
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
  grade profile (`heldBy`). Where a road beneath, not the water, asks for the wall, its need is capped instead
  (round 2, rule (2)). A road bridge and the footways beside it are held together, so they stay one deck.
- **A smooth crest.** Kinks are rounded by a ±5 m mean. The mean is never below what the sample must hold,
  carried down at the grade, and never above the caps, so rounding never makes a ramp steeper. Ramp feet on
  the approaches are rounded too.
- **Stairs stay stairs.** Steps are not re-profiled, and a walk node where steps land holds its height (it
  joins more than two liftable links or fewer).
- **Walkers use the new profile.** Walkers on a re-profiled footbridge or on the sidewalk of a lifted road
  walk on it (`bridgeWalkAt`, `walkers.ts`).
- **Lowering.** A bridge whose layer put it higher than it needs is lowered to the envelope. Only the 3D view
  changes: `RoadHeight.lift` replaces the grade profile in `gradeAt`.

- **The water's edge.** A deck is held at its water need out to the first sample past the water's drawn
  edge, so a deck lowered to exactly its need is not short between two samples. Where a structure, or the
  deck beside it, is held, it is solved again without that carry.

## Round 2

### Rule (1): lower the road beneath (none can be lowered)

The lead's rule: lower a road under the deck at its own grade (8%, 4% on a motorway), deep enough for 4.7 m
plus the deck with the deck raised as far as its pins allow, never below the water level plus the freeboard
beside it, and never through its own pins.

Vehicles, labels and picking were checked first: they read `heightAt` / `gradeAt` (render), so a lowered road
would carry its traffic in 3D. A dip would also need an opening in the ground: the ground stencil
(`groundFootprint`) cuts only water and rail cuttings today.

Every structure held by a road beneath it was probed. The dip each needs and its bounds:

| Road beneath (structure) | Dip needed, deck at its grade | Water bound (water level + freeboard) | Its own pins |
|---|---|---|---|
| Freiburg r:1496 (figure 1, south) | 4.77 m (the footway's walk junction 4.9 m from it) | 0.91 m, 26 m from the water | n:447 50 m, n:242 161 m |
| Freiburg r:1505 (figure 1, north) | 4.6 m | 0.91 m | n:537 157 m, n:1206 19 m |
| Lübeck r:1307 | 4.5 to 4.6 m | 1.40 m, 52 m from the water | a junction 17.6 m away |
| Lübeck r:911 / r:912 | 4.5 to 4.9 m | 72 to 75 m from the water | 110 m between junctions |
| York r:1518 | 4.54 to 4.59 m | 1.40 m, 19.9 m from the water | — |

The rule was evaluated with a probe on every such structure before building it: within the water bound no
dip lets the deck reach the road's clearance without a ramp past 1:2, so it would lower nothing and was not
added to the code. Lowered roads: 0 in every place (counts column below).

### Rule (2): cap the road need, keep one profile

Where clearing a road beneath would take a ramp steeper than 1:2 (`wallGrade`) from a pin, the structure is
solved again with the road's need capped at what a 1:2 ramp from that pin reaches (`cappedBy`, `cappedM` on
the crossing). Water still holds a structure (`heldBy`). In figure 1 this gives one level 5.50 m deck over
the river and both trunk roads (held on main and in round 1). Its steepest ramps:

| Way | Steepest grade |
|---|---|
| r:369 (carriageway, to a place entrance 17.1 to 17.8 m from the trunk road) | 0.326 (1:3.1) |
| r:2128 | 0.311 (1:3.2) |
| r:1017 | 0.175 (1:5.7) |
| r:1220 | 0 (level) |
| footway wl:10625 (walk junction 4.9 m from r:1496, capped) | 0.500 (1:2) |
| footways wl:10633 / wl:10634, wl:9346 / wl:9347 | 0.295 to 0.326 |
| the other footways | 0.06 |

### Figure 1: the split between the deck's rise and the road's dip

The carriageway needs 5.50 m over the trunk road (4.7 m + 0.8 m deck). The deck rises h from its place
entrance pin, and the road dips D = 5.50 − h from its nearer pin; the split that minimises the steeper of the
two grades makes them equal.

| Side | Deck pin to the road | Road room to its pin | Best split (both grades) | Road at its 8% | Water bound (D ≤ 0.91 m) |
|---|---|---|---|---|---|
| South, r:1496 | 17.5 m | 50 m (to n:447) | h 1.43 m, D 4.07 m: 8.1% (1:12) | D 4.00 m, deck 1.50 m: 8.6% (1:11.7) | deck 4.59 m: 26% (1:3.8) |
| North, r:1505 | 17.1 m | 19 m (to n:1206) | h 2.61 m, D 2.89 m: 15.2% (1:6.6) | D 1.52 m, deck 3.98 m: 23% (1:4.3) | deck 4.59 m: 27% (1:3.7) |

- South: the carriageway can reach about 1:12 if the road dips 4.07 m, 2.56 m below the water surface beside
  it. The footway's junction 4.9 m from r:1496 then still needs 0.99 m: 1:5 (1:8 would need a 4.45 m dip,
  8.9% on the road).
- North: n:1206 is 19 m from the deck, so the best split is 1:6.6 on both, with the road 1.38 m below the
  water surface.
- So the place entrance pin forces more than 1:8 on the north side even after the dip, and every split that
  helps breaks the water bound. Not built; the numbers are for the lead's decision.

### Load time

`cityHeights`, first call / median of four warm calls, in ms (a quiet run; separate processes for main and
branch):

| Place | Main | Branch | Added |
|---|---|---|---|
| Freiburg | 18 / 12 | 57 / 31 | +39 / +19 |
| London City | 16 / 11 | 49 / 33 | +33 / +22 |
| Zurich | 34 / 27 | 77 / 56 | +43 / +29 |
| Heathrow | 85 / 65 | 162 / 111 | +77 / +46 |
| York | 21 / 17 | 51 / 44 | +30 / +27 |
| Lübeck | 23 / 17 | 86 / 65 | +63 / +48 |

Every place stays within the lead's +0.2 s (at most +77 ms on the first call).

At Zurich `cityHeights` took about 130 ms a call before the line box filter: `profileBridges` about 65 ms,
`waterUnder` about 60 ms. Each body's waterway lines are now filtered by bounding box first.

## Counts, main → branch

Every raised way (road or footbridge walk link) over a waterway line, checked against the branch's need over
the drawn water within the waterway's width. "Short" means more than 1 cm below the need.

| Place | Crossings | Short, centre | Short, width | > 1 m too high | Mean excess m | Ways with a sag | Ways steeper than permitted | Ways lowered / raised | Road crossings steep / held / capped | Roads lowered beneath |
|---|---|---|---|---|---|---|---|---|---|---|
| Freiburg | 38 (10 road / 27 footbridge ways) | 1 → 1 | 5 → 5 | 26 → 20 | 2.07 → 1.64 | 0 → 0 | 32 → 31 | 10 / 13 | 6 / 0 / 0 | 0 |
| York | 25 (16 / 9) | 0 → 0 | 3 → 3 | 15 → 13 | 1.60 → 1.60 | 2 → 0 | 17 → 19 | 6 / 7 | 7 / 9 / 0 | 0 |
| Lübeck | 42 (22 / 20) | 3 → 3 | 10 → 10 | 23 → 9 | 0.92 → 0.09 | 0 → 0 | 39 → 37 | 19 / 19 | 8 / 12 / 0 | 0 |
| Heathrow | 52 (20 / 23) | 0 → 0 | 5 → 4 | 37 → 7 | 2.38 → 0.56 | 0 → 0 | 37 → 34 | 38 / 28 | 19 / 0 / 0 | 0 |
| Zurich | 25 (16 / 9) | 1 → 1 | 4 → 2 | 17 → 4 | 1.99 → 0.39 | 0 → 0 | 25 → 14 | 17 / 12 | 4 / 2 / 0 | 0 |
| London City | 8 (6 / 2) | 0 → 0 | 0 → 0 | 8 → 4 | 2.90 → 1.52 | 0 → 0 | 6 → 7 | 4 / 3 | 2 / 2 / 0 | 0 |
| Munich, Boston, Philadelphia, Sindelfingen | 0 | — | — | — | — | — | — | — | — | 0 |

- **Short over the width** is now no worse than main anywhere (Heathrow 5 → 4, Zurich 4 → 2; round 1 had
  13 and 5). Decks are held at their water need out to the first sample past the drawn edge.
- **Capped.** No road crossing is capped. Rule (2) caps only figure 1's southern footway (wl:10625) over
  r:1496; the carriageways beside it clear the trunk roads at 5.50 m.
- **Freiburg** has no held structure now (round 1: 2); its 6 steep road crossings include figure 1's.
- **Decks still short, as on main.** These are held by a junction or entrance, as TASK-515 listed: Lübeck
  r:590/591 and wl:8114 (the 10.52 m `maxheight`), r:305/574 and their footways, r:1485/1488; York r:1752 and
  wl:10859/10870.
- **Sags** (dips over 0.25 m) fall from 2 to 0: York's Skeldergate Bridge.
- **Ways steeper than permitted** fall in four places. They rise at York (17 → 19) and London City (6 → 7),
  where pins make a ramp steeper than its grade to reach the clearance (at most 1:2).
- **cityHeights time**: see "Load time" above (+30 to +77 ms per place).

## Pictures (3D, main → branch)

| View | Main | Branch | What changed |
|---|---|---|---|
| Owner figure 1 | `owner1-main.jpg` | `owner1-branch.jpg` | main's cubic hump and short-ramped deck become one level 5.50 m deck over the river and both trunk roads; behind it, the footways under the rail viaduct (wl:6341, wl:6355, wl:6462) take one level deck at 5.06 m |
| Owner figure 1, from the side | `owner1-side-main.jpg` | `owner1-side-branch.jpg` | the level deck and its steep ramp onto the western approach (r:369, about 1:3) |
| Owner figure 1, low side view | `owner1-low-main.jpg` | `owner1-low-branch.jpg` | the ramp grades seen from near the ground: level deck, ramps to the place entrances |
| Owner figure 1, low and far | `owner1-low-far-main.jpg` | `owner1-low-far-branch.jpg` | the whole structure from downstream, under the rail viaduct |
| Owner figure 2 | `owner2-main.jpg` | `owner2-branch.jpg` | the Kronenbrücke's humps and both footbridges' arches become one level deck 1.29 m above the bank |
| Owner figure 2, from the side | `owner2-side-main.jpg` | `owner2-side-branch.jpg` | the same, from upstream |
| Owner figure 2, low side view | `owner2-low-main.jpg` | `owner2-low-branch.jpg` | the low flat deck with gentle ramps |
| York, Skeldergate Bridge (r:2702/2703) | `york-skeldergate-main.jpg` | `york-skeldergate-branch.jpg` | TASK-515's raised deck sagged 0.4 m between its two crossings; now one level deck over the Ouse and the bank road |
| Heathrow, r:864/865 and r:894/895 | `heathrow-r864-main.jpg` | `heathrow-r864-branch.jpg` | two humps up to 10 m over small untagged channels become low decks 0.8 m above the bank (round 2 keeps this with the edge carry) |
| Zurich, r:4320/4321 | `zurich-r4320-main.jpg` | `zurich-r4320-branch.jpg` | main's steep hump becomes a low deck with gentle ramps, 0.8 m above the bank over the untagged river |
| Lübeck, Trave bridge (r:305/574) | `luebeck-trave-main.jpg` | `luebeck-trave-branch.jpg` | unchanged: held by its junctions, short of the class clearance as on main |

### Footbridge piers, railings and canopies (PR CI city tests)

PR CI's city job failed three Freiburg pins: walk-height, V262 and V275. What changed, and why:

- **Walk heights.** 36 of 17,850 walk links move, all in TASK-518 structures:
  - the re-profiled footbridges;
  - the sidewalks of the roads TASK-518 re-profiles (r:268/269, r:1025/1026, r:1028/1029, r:2188/2189);
  - flight wl:6225, whose top lands on Schnewlinstraße's raised deck.
- **Piers, 71 → 61.** Piers stand only where a deck is more than 1.5 m above the ground (TASK-262).
  - 11 go from four Dreisam footbridges (wl:3313, wl:6157, wl:8796, wl:8807/8809). Their decks now lie 1 to
    1.4 m above the bank over the water alone, so they span it from bank to bank.
  - wl:6341's level deck under the rail viaduct takes one more.
  - No deck over a road or track lost a pier.
- **Railings (fixed).** A railing stands on an open edge 1 m up. Measured from the bank, the low decks
  (0.99 m) had lost their railings over the river, where they stand 2.5 m above the water. The drop is now
  measured to the drawn water surface where that is lower (`waterAt` on the heights). Railing length is
  4,710 m on main and 4,738 m on the branch. The mapped handrails are unchanged (58 links, 15 m of centre
  rail).
- **Light canopies (fixed).** Four covered bank paths at grade (wl:9170, wl:9179, wl:9181, wl:9190) pass under
  re-profiled footbridges, whose decks are now less than 1 m above them. TASK-275 counted only a floor more
  than 1 m up as cover, so the light canopy, 3 m up, ran through the decks. A footbridge deck whose underside
  is above a way now covers it. The raised Schnewlinstraße also covers more of wl:9151/9154. Result: 90 → 89
  canopies, 534 → 483 m².
- **Open: headroom.** These bank paths sit at the bank's height under the bridges. On main the decks above
  them were already only 0.7 to 2.1 m up, too low to walk under. On the river, these paths run down by the
  water under the bridges. No rule lowers them yet (a walk profile change).

## Checks

- `npm run check` (round 2, `CITYFLOWS_TEST_WORKERS=3`, the machine was loaded): typecheck, lint, format and
  build clean; unit tests 406 files passed, 1 skipped; 2943 tests passed, 5 skipped.
- `tests/render/T518-bridge-profile.test.ts`, `tests/network/road-grade.test.ts` (TASK-515's tests) and
  `src/render3d/heights.test.ts`: 17 passed. Round 2 adds a test for the water's edge between two samples, and
  one for a road beneath capped at 1:2 instead of holding the structure. No V515 spec exists.
- `test:city` and the light e2e are left to PR CI (the owner's rule).

## Open questions

1. **Figure 1's ramps (the lead's decision).** The branch gives one level 5.50 m deck with carriageway ramps
   up to 1:3.1 (r:369) and the footway at 1:2. Within the water bound nothing better exists. Options:
   - keep it;
   - let the trunk roads dip below the water level beside them (south 1:12 at a 4.07 m dip; north 1:6.6 at
     2.89 m, still past 1:8), which also needs a ground opening for a road;
   - lower the deck's need over the trunk roads (for example cap at 1:8 from the pins: about 2.1 to 2.2 m over
     the roads, about main's 2.0 to 2.5 m, so traffic passes through the deck as on main).
2. **Steep ramps up to 1:2.** Clearance currently wins up to 1:2. Should the limit be lower (for example
   1:4 or 1:8), capping or holding more decks?
3. **Untagged river 0.6 m and stream 1 m.** A stream asks more than an untagged river. The brief kept the
   tagged classes as they were.
4. **Heathrow r:864/865 and r:894/895 (the road at (1252, 1170))** were humps up to 10 m above the bank over
   two small untagged channels on main. They now lie 0.8 m above the bank, their need. If a layer-2 tag meant
   something else there (a road crossing below that OSM does not map), the deck is now too low.
5. **Steeper than permitted** still rises at York (17 → 19) and London City (6 → 7): pins make ramps steeper
   than their grade to reach the clearance (at most 1:2).
6. **`owner-figure-2.webp`** lost one byte (a `
`) to a line-ending clean-up of the untracked files in this
   folder. It was restored by re-inserting the byte at offset 14114. The RIFF size matches (86,644 bytes) and
   the image decodes clean. `owner-figure-1.webp` was not changed.

## Owner, 19 Dec: short crossings, piers in the water, docks

- **Short crossings keep their approaches' level.** A layer-1 way over water for no more than
  `shortSpanM` (20 m) in one stretch asks nothing of the water (`need` in `profileBridges`), and nor does
  the water's edge beside it, so the deck lies at the bank as most canal and stream bridges do. A
  navigable waterway (a tagged class or clearance over the small craft's 3 m) keeps its clearance, and a
  road or track under the deck still sets one. In the bundled cities 19 crossings change: Freiburg 4,
  Lübeck 8 (the Holstenbrücke from 3.7 m to 0), York 7. A level road deck over the lowered water keeps its
  0.8 m slab, and a level footbridge its 0.5 m deck and fascia (they were drawn only above the ground).
- **Piers stand in the water.** Road, footbridge and rail piers stand on `foundationAt`: the ground, or
  over the drawn water its surface less `pierEmbedM` (0.6 m), in every water look. TASK-512's pier feet,
  which only road piers had and only the reflective look showed, are gone.
- **Docks.** Every `man_made=pier` area is a deck on piles (`dockDecks` in `src/render3d/water.ts`): the
  water runs on under it (it was cut out and walled), a 0.3 m slab at the bank's level clipped to the
  water and 1 m beyond, and a 0.28 m pile every 3 m along its edges, 0.25 m in, down to 0.6 m below the
  water. Lübeck draws 66 decks on 1384 piles. Beaches are still cut out of the water.
