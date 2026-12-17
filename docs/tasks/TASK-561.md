# TASK-561 — Greenery generation for the Generation lab

Status: built 2026-12-17 on `task/561-gengreen` (Claude subagent for the lead), phase 2 of TASK-556, amounts
reference-first from TASK-562.

**Goal.** The Generation lab's greenery stage: street trees, private gardens and their trees, courtyards, parks,
squares, communal grounds and car-park trees, each a form a morphology lists, planted by rules that keep the
geometry clean, with species and sizes the renderer draws, and amounts set from the reference areas.

## In scope

- `src/citygen/morphology/greenery.ts` (the forms), `greenery-ground.ts` (kerbs, garden bands, open ground, the
  clearance index), `greenery-species.ts` (species, tags, per-morphology profiles and default forms).
- `types.ts`, additive: `GreeneryForm` gains `communal` and `lot-trees`; `Layout.parking?` (the parking stage's
  areas).
- Wiring: `grid.ts`, `medieval.ts`, `sprawl.ts` list `GREEN_FORMS.<id>`. The parking stage (TASK-560) fills
  `Layout.parking` before greenery runs; greenery reads it.
- `tests/citygen/T561-greenery.test.ts`, `tests/citygen/T561-greenery-import.city.test.ts`.

## Out of scope

- The importer and renderer: nothing they do not already read is relied on (see Tags). `src/ui/genlab`.
- Parking forms (TASK-560) and the six other morphologies' files (557-559): they switch their forms on with
  `GREEN_FORMS.<id>`.

## Forms

| Form | What it plants |
| --- | --- |
| `street-trees` | A row each side of each lined street, one species a street; the trunk at the sidewalk edge of the 2 m parking lane, the crown held between the carriageway (the importer's: 3.5 m lanes on classified roads, 3 m else) and the lot line; a second row where the sidewalk holds one; a row down a median (a face too narrow for a lot) wide enough. None within 15 m plus the crown of a junction, a street's end, a wall gate, the plan's cut edge or a drive's nodes (the renderer's rule, and the sight triangle); none before a garage, a driveway pad or a car park (its drive). Beyond TASK-560's kerb bands: the trunk 0.75 m outside the bays (the crown may overhang the cars), none where the crown would then pass the lot line. |
| `garden` | A house plot's front and rear gardens: the plot cut across at its buildings' nearest and farthest points from the street front, split round a drive or parking area; with `yards: 'garden'` the block's yard less any sliver of a plot. Only the profile's `share` is written as areas. |
| `yard-trees` | The profile's trees a house plot, rear gardens first. |
| `courtyard` | In the profile's share of blocks the yard and the apartment plots' rear strips, merged, as a garden with trees and a playground when large; the rest paved, a tree in a few. |
| `park` | Park blocks as `leisure=park`, a playground in a large one, a row a crown and a metre inside the edge; the renderer fills the inside (one tree per 300 m²). |
| `square` | Paved; rows along the long sides of a wide square, the middle open for the market; else one landmark tree. |
| `communal` | Apartment plots that are not perimeter strips: the plot less its buildings (2 m apron) and parking (1 m), split through each building so no piece keeps a hole; trees, a playground, a pool (gated). Open blocks without plots whole. |
| `lot-trees` | Trees a crown and half a metre outside each side of a surface lot, on its plot, where the lot leaves a strip (TASK-560's lots mostly fill their plot and plant their own islands). |

Every tree keeps its crown off buildings (and 0.5 m), carriageways, TASK-560's lots, driveway pads, garage courts
and car park buildings, its drives (6 m) and the 15 m round each of their nodes and entrances, playgrounds and pools,
TASK-560's island trees,
and every other tree; a tree off the street keeps its crown inside its block's lot. Forms share one clearance
per layout, in the morphology's order. Every area is a simple ring inside its lot, off the buildings and parking.

## Tags

Trees: `natural=tree`, `height`, `diameter_crown`, `leaf_type` (read by the importer, drawn by the renderer: size,
broadleaf or needle kit, and in the seasonal looks bare deciduous broadleaves in winter), and `genus`, `species`,
`leaf_cycle`, `denotation` (written for the facts and a later renderer; not read yet). Areas: `leisure=park`,
`garden`, `playground`, `landuse=grass` (all drawn green). `leisure=swimming_pool` is written but neither imported
nor drawn.

## Reference-first amounts

TASK-562's green share counts what OSM maps; the references map few private gardens or courtyards (Leeds is the
exception), so a profile writes as areas only the share its references map, and the rest stays residential ground
(the Model city draws it green anyway). Trees follow the best-mapped reference of each morphology. Measured with
`fingerprintXml` over seeds 1-8 at the references' sizes (grid and medieval 600 m, sprawl 1000 m):

| Morphology | Green share, generated | Target (refs) | Trees /km², generated | Target (refs) | Held |
| --- | --- | --- | --- | --- | --- |
| grid | 0.084-0.124 | 0-0.192 (Manhattan 0.092, Portland 0.022, Philadelphia 0.021) | 439-672 | 38-922 (Manhattan 737) | both |
| medieval | 0.006-0.014 | 0-0.122 (Regensburg 0.012, Siena 0.022) | 131-247 | 56-264 (Regensburg 212) | both |
| sprawl | 0-0.019 | 0-0.201 (Plano 0.101, west Plano 0) | 1,015-1,237 | 0-134 (Plano 107, west Plano 0) | green only |

Measured with TASK-560's parking merged: its kerb bands, pads and drives take some street trees.

Sprawl's references map none of their garden trees (west Plano no tree at all), so its trees are researched: a
street tree every 18 m on 60 % of the streets (Plano's landscape code asks one a lot) and one to three a yard; a
canopy of about 30 % in US suburbs means some 1,000-4,000 trees a km². Profiles for the six unbuilt morphologies
carry their references' values in comments (Paris about 1,000 trees a km² and 54 a street km; Barcelona 1,465 to
2,585; Thamesmead and Aylesbury green 0.23-0.25; Singapore and Suginami map almost no trees, so theirs are
researched); their owners measure them once built.

## Checks

- Unit: every built morphology over seeds 1-8, and every form under every profile with parking wired, keeps the
  invariants above; deterministic; communal grounds and a median on synthetic layouts.
- City tier: every generated tree imports with its size and leaf type; every green ring imports green; the
  renderer's own clearance keeps every tree but those at an entrance the importer infers (its own garages,
  TASK-102; the way into a driveway pad, TASK-560), at most 6 % with TASK-560's island trees; green share (and trees for grid and medieval) in the target range, seeds 1-3.

## Parked and open

- Hedges (`barrier=hedge`) and pools are not imported; bus stops are not in the generated network, so street
  trees cannot skip them yet. Park paths would enter the walk network; not written.
- The lab draws the renderer's own street trees too (`streetTrees` follows `trees`); they fill gaps the rules
  leave (before drives).
- Evergreen broadleaves (gated) go bare in the winter look: the importer keeps no `leaf_cycle`.
