# TASK-446 the fork rules against open aerial imagery (2026-11-30)

Main `01a49dda` against `origin/task/442-land-431-432` `f754db17` (PR 22), at the places where their
drawings differ. Main is ahead of the branch's base in `src/sim` only, so every difference is the
branch's. Each tree draws its own bundled project. Read-only: no source, archive or OSM tag changed.

## Imagery

| City | Service | Licence, as the service states it | Flown | Pixel |
|---|---|---|---|---|
| Freiburg | LGL-BW WMS `IMAGES_DOP_20_RGB` | capabilities: Datenlizenz Deutschland Namensnennung 2.0 | 2025-08-25 (layer `v_dop_20_bildflugkacheln`) | 0.2 m |
| Zurich | swisstopo WMS `ch.swisstopo.swissimage-product` | terms for free geodata: "may be used, distributed and made accessible", source mandatory | year 2025 (`ch.swisstopo.images-swissimage-dop10.metadata`); no day given | 0.1 m |
| Boston | MassGIS `Massachusetts_Aerial_Imagery_2025`, level 20 | item and metadata use limit: "No restrictions apply to these data" | 2025-03-18 to 04-23 | 0.11 m |
| Heathrow | none found, skipped | Environment Agency vertical photography is OGL, but its index (WFS `Vertical_photography_index_catalogue`) has no tile over the project's area; the nearest is 2.5 km east, 2008, 40 cm | | |

- Skipped: all 18 Heathrow places. One search found no other OGL source at 25 cm; none was worked around.
- The attribution is in every picture. MassGIS's service is hosted on ArcGIS Online; the imagery and the
  item are MassGIS's own. mass.gov refuses automated reading (403), so its pages were not read. The OSM wiki
  reports a ban on redistributing MassGIS's 2015 imagery; the 2025 item and its metadata state none.
- OSM snapshots: Freiburg 2026-11-18, Zurich and Boston 2026-11-22: about a year after the flights.
- Crops: 120 m a place (Zurich `n:1063` 160 m), outside the repository.

## Registration

`register`: the painted lane line across OSM centrelines on two-lane roads that both trees draw the same.

| City | Lines | Shift of the imagery (x east, y south) | Residuals |
|---|---|---|---|
| Freiburg | 4 tram stretches (TASK-216; its tile is byte-identical today) and one lane line at the places (0.00 m) | 0.27 m (-0.23, -0.15) | 0.03 to 0.12 m |
| Zurich | 6 of 8 in three crops; two dropped (-1.5 m a lane painted elsewhere, -1.0 m a roundabout link) | 0.21 m (-0.14, -0.16) | 0.01 to 0.20 m |
| Boston | 6 in three crops | 0.39 m (0.32, 0.23) | 0.01 to 0.09 m |

No shift is applied below. Boston's test roads are on viaducts, and an orthophoto displaces a deck by its height;
the fit's lines cannot show that, so 1 to 3 m on those decks is not a finding.

## Verdicts

Distance of the drawn lane block's left / right edge from the visible one (marking or kerb), m, read by eye off the
straightened strips (`-stations.jpg`; about 0.3 m). The drawn values are computed. "Off" is beyond 10 m; "-" hidden.

| Place | Road | Station: main / branch | Verdict |
|---|---|---|---|
| Freiburg `n:1259` | `r:1262` | 20 m: 4.0, 4.9 / 0.3, 0.6. 40 m: -, 4.5 / -, 0.4. 60 m: -, 4.5 / -, 0.8 | Branch. Main paves the planted bed, 2.6 m off the garage ramps too |
| Freiburg `n:1261` | `r:1262` | 70 m: -, 4.5 / -, 0.8. 78 m: 3.6, 4.4 / 0, 0.7. 85 m: 1.5, 3.0 / 0.4, 0.8 | Branch. West kerb in tree shade at 70 m |
| Zurich void `r:2982`/`r:3044` | `r:2982` | 30 m: 0.3, 0.3 / same. 45 m: 0.1, 0.6 / same. 55 m: 1.1, 0.8 / 0, 0.1 | Branch. It also draws the bus lane `r:3078` (edges 0.6, 0.1 at 55 m), which main lays over the car lanes; both leave a 2 m gap where the ground is one surface |
| Zurich overlap `r:2091`/`r:2093` | `r:2093` | 250 m: 5.8, 5.8 / 0.1, 0.3. 270 m: 2.6, 2.6 / 0.9, 1.0. 295 m: 0.2, 0.3 / 1.6, 1.7. 310 m: 1.3, 1.3 / 1.6, 1.6 | Branch overall; **main closer at 295 m** (29 m before the node), where the branch reaches over the median barrier (the +1.4 m² overlap); no difference at 310 m |
| Zurich `n:1063` | `r:1064` | 205 m: off / 0.1, 0.2. 230 m: 9.6, 9.1 / 0.1, 0.4. 270 m: 1.7, 1.7 / 1.6, 1.6. 285 m: 0.2, 0.1 / 2.0, 2.0 | Branch overall (main crosses the barrier into oncoming lanes); **main closer at 285 m**, where its ray crosses the true place |
| Boston `n:2041` | `r:4179` divider / carriageway's right edge | 385 m: 3.1, 1.1 / 2.2, 0.3. 400 m: 5.8, 4.2 / 2.3, 0.5. 415 m: -, 4.2 / -, 3.2 | Branch; **both far** |
| Boston `r:4212` (two crops) | `r:4212` against the deck's parapets | 90 m (both ramps): 3.3, 1.6 / 0.5, 0.4. 125 m: 8.4, 8.2 / 0.9, 1.4. 160 m: off / 1.2, 1.8. 225 m: off / 1.3, 2.9. 250 m: off / 1.5, 3.9. 275 m: 7.1, 4.9 / 0.7, 2.4 | Branch. Deck shoulders and lean are in the branch's figures |
| Boston `r:4210` | against the gore line, then the parapets | 115 m: 2.4, 0.6 / 1.2, 0.8. 150 m: off / 0.9, 1.2. 200 m: 1.3, 1.2 / 1.4, 1.5 | Branch; no difference at 200 m |

Branch closer at all 8 places (9 crops); main closer at no place as a whole, but at 2 of the 8 stations of the two Zurich motorway
forks. None undecidable as a whole; hidden edges are marked.

## Both far from the ground

- **Zurich `n:1063` and the `r:2093` fork, the last 30 to 50 m before the node: 1.6 to 2.0 m.** The ground keeps
  the two main lanes straight and adds the third beside them; the OSM line of the trunk follows the main lanes'
  divider. The app centres the three-lane trunk on that line (edges at ±5.25 m; ground about -3.5 and +7.2 m,
  mirrored at `n:1063`), so the through lanes jog by half a lane. Suspected rule: placement of a trunk without a
  `placement` tag at a lane gain or drop (`src/network/continuity.ts`; the width-step placement of TASK-385): it should
  share the through branch's edge and take the added lane on the ramp's side. Rule 2 settles on the centred trunk earlier than main's
  ray did, so it shows over a longer stretch.
- **Boston `n:2041`: 2 to 3 m (branch).** Drawn over the north-west parapet. OSM's line lies 2 to 3 m from the painted lanes here,
  more than half a lane explains, and the next viaduct fits within 0.45 m: deck lean, OSM's geometry or the rule above; not decided.
- Zurich void: bus lane and car lanes are drawn 2 m apart where the ground has paint only (the one-surface rule for parallel ways).

Not compared with a reading: the branch moves lot entries (Zurich `pk:7252`: ten of its connectors on `r:2982` at 57 m, with a
keep-clear box; Freiburg `pk:2719` to the ramp `r:1764`). The aerial shows a give-way mouth beyond the bus lane at `pk:7252`'s new place.

## Pictures and reproduction

`<place>.jpg`: aerial, main over aerial, branch over aerial; `<place>-stations.jpg`: the strips. `bench/aerial-places.ts`
(`fetch`, `dump` in each tree, `register`, `diff`, `render`) over TASK-216's `bench/aerial-overlay.ts`, whose `register`
gives the same figures as in TASK-216.
