# Road geometry of the ten bundled cities (TASK-402)

2026-11-29. Report only: no importer, network, render or archive change. Audit numbers are 402a's at `15ba24cc`, close-ups
are 402b's tool, the judging is 402c1 to 402c3's: [German cities](german.md), [left-hand cities](left-hand.md),
[the others](others.md). The lead read the reports, the worst rows, the fork overlay and four of the images, not every image. Class
guesses come from pictures and a read of the source; none was traced in a run or tested.

| City | visible | minor | not visible | mapped data | unclear | known, parked |
|---|---:|---:|---:|---:|---:|---:|
| Heathrow | 34 | 13 | 23 | 5 | 1 | |
| Freiburg | 28 | 23 | 37 | 0 | 3 | 2 |
| Boston | 15 | 10 | 20 | 0 | 2 | |
| Zurich | 13 | 10 | 24 | 2 | 1 | |
| Sindelfingen | 11 | 22 | 36 | 0 | 0 | 2 |
| Philadelphia | 11 | 12 | 22 | 1 | 0 | |
| Munich | 10 | 18 | 22 | 2 | 0 | |
| York | 8 | 8 | 31 | 3 | 1 | |
| London City | 8 | 6 | 28 | 5 | 0 | |
| Lübeck | 5 | 14 | 22 | 0 | 0 | |
| **Sum** | **143** | **136** | **265** | **18** | **8** | **4** |

Three reviewers judged separately, so counts of neighbouring cities compare better within a file than across files.
Heathrow's count includes private airfield roads the audit lists (each marked in its file).

## Worst first, by class

1. **Forks and merges drawn off the map.** At a fork both arms seem to be held on a straight ray until their lane blocks
   part (`src/network/continuity.ts:430-480`, read, not tested). On a curve the road leaves its mapped line: Boston `r:4212`
   by 120 m and `r:4210` by 30 m ([image](boston-logan/boston-logan-B35.png)), Zurich `n:1063` by 11 m
   ([image](zurich-airport/zurich-airport-Z34.png)), Heathrow `r:1968`/`r:1973` fills a triangle of about 100 m
   ([image](heathrow/heathrow-w12.png)). Lanes more than 2 m outside their block: Boston 45 roads, Zurich 28, Philadelphia 13,
   Lübeck 3. Heathrow has 21 roads whose lane is over 3 m longer than its centreline. Cars drive these lanes, so it is
   also a routing and timing question.
2. **Edge lines of overlapping arms** drawn across each other's lanes (Philadelphia `n:10`, `n:746`, `n:1166`; Boston
   `n:4224`). Most visible in the US theme; no measure sees it.
3. **Car-park aisles drawn into a street without a junction** (York, London City, Philadelphia, Sindelfingen, Munich,
   Boston, Zurich). OSM shares the node at the places checked; `joinLotAisles` leaves some aisles unjoined and they are
   still drawn. Importer, then drawing order.
4. **Acute and lobed junctions**: V-shaped stop lines and broken crossings (Munich `n:635`, `n:27`), kerb lobes and swinging
   dividers (Freiburg `n:651`, `n:717`, `n:744`), gyratories bent outward (Heathrow `r:10050`, London City `r:1016`).
5. **Two parallel ways drawn on each other** (Sindelfingen `n:1028`, `n:926`; importer) and lane fans in a few metres
   (Sindelfingen `n:967` to `n:364`).
6. **Leftover marks**: median bars, stop lines, arrows and keep-clear boxes standing in lanes or cut by aisles; railings and
   parapets in the carriageway.
7. **Width steps** at a `width`-tagged piece (Lübeck `n:1382`, `n:2098`).

Known problems of the contract: Freiburg J3 and Sindelfingen `n:1028` are still visible; Munich `n:27` (J6) is visible for its bent lines and broken crossing, the ramp overlap itself is not. The others are in the files,
with Freiburg widths and crossing positions and Heathrow's mini-roundabout paths unsettled. Munich `n:19`/`n:624`
(0.3 m join) is not visible. The inner-road stub places (TASK-368, 371) are left out.

## What the audit does and does not see

- Good as a pointer to places, not as a size; it does not depend on driving side (402a's mirror test, 402c2's 30 places).
  Of 15 flagged left-hand places 10 are visibly wrong; of 15 unflagged ones none is wrong at map scale.
- Measure 1 leaves out transition zones, so it reads 2.6 m on Boston's 120 m ramp and 0.03 m on Heathrow's `r:1968`.
  Lane length minus centreline length finds the class.
- Measure 8 and `lineOutsideM`/`markingOutsideM` draw the German theme in every city, so they say nothing about York, London
  City, Heathrow, Philadelphia and Boston.
- Voids are nearly all real medians, tram strips or tunnel tubes; most large width readings are tight hairpins.
- Not measured: keep-clear boxes on bends, aisles over boxes, pavement strips in asphalt, railings, crossings in pieces, bent
  stop lines, lobed group kerbs.

Owner: the aerial check and the owner's own list are not part of this; the place to start, if fixes follow, is class 1.
