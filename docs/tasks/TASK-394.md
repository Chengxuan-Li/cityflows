# TASK-394 — TASK-386 follow-ups: M7 solid lines by country; Sindelfingen crossing links 349 → 347

Status: merged 2026-11-29 (Codex): M7 by `City.country` (gb broken to the stop line: York 26, London City 17, Heathrow 58 solid approaches to 0; de, ch, us unchanged); Sindelfingen 349 to 347 traced to M5 at `n:32` arm 2, correct. Render-only; compiled graphs and state pins unchanged.

## Finding (TASK-386)

1. **M7** draws solid lane lines, not dashes, on the approach to a signal stop line (StVO Anlage 2, Zeichen 295; RMS-1).
   It is theme-agnostic: UK and US maps get it too.
   - US practice matches: MUTCD (2009) section 3B.04 allows solid white lane lines to discourage lane changes near
     intersections, and they are common on signal approaches.
   - UK practice does not: lane lines stay broken up to the stop line (Traffic Signs Regulations and General Directions
     2016, diagrams 1004 and 1005; Traffic Signs Manual chapter 5). Solid lane lines are rare.
2. **Sindelfingen crossing links** went from 349 to 347 with TASK-386 (M3/M5); TASK-386 did not trace why.

## Goal

1. Lead default: M7 by the city's `country` (TASK-372/373): `de`, `ch` and `us` keep it; `gb` gets broken lane lines up
   to the stop line; absent or other countries keep today's behaviour. Render-only: no network, walk or sim change.
2. Trace the two Sindelfingen crossing links TASK-386 removed: which nodes, which rule (M3 trunk ends, M5 bands or
   something else), and whether the removal is right by the rule's own source. Fix by rule only if wrong.

## Scope

`src/render/**` (markings), tests; for item 2, `src/network/walk.ts` only if the trace shows a wrong rule (then the
traffic merge rule applies). Out of scope: OSM edits, per-id curation, gate floors, `bench/traffic-baseline.json`.

## Gates

- A test for M7 per country (de solid, gb broken, us solid) that fails without the change.
- Marking counts before and after for York, London City, Heathrow (M7 solid metres to 0 on approaches) and unchanged for
  de, ch and us cities; compiled graphs and state pins unchanged everywhere (render-only).
- Close-ups (2D and 3D) of one UK and one US signal approach before and after, in `docs/findings/2026-11-29-m7/`.
- Item 2: the two links with node ids, the rule and the verdict; if anything changes in the network, the traffic merge
  rule against main.
- `npm run check`, `test:city`, `test:traffic:light`, `test:e2e:light`.

## Result

**Pass.** Render-only change on `task/394-m7-country`, verified against main `8fea2e45`.

M7 now reads the canonical `City.country` (TASK-372/373), independently of driving side and the
selected marking style. The ordinary and tapered approach dividers use the same condition in
2D and 3D. Stop lines, arrows and crossing paint are unchanged by the rule.

| Country | Signal approach rule | Source or basis |
| --- | --- | --- |
| `gb` | Broken lane lines up to the stop line | Traffic Signs Regulations and General Directions 2016, diagrams 1004 and 1005. Traffic Signs Manual, chapter 5. |
| `de` | Retain the M7 solid approach segment | StVO Anlage 2 zu § 41 Abs. 1, Abschnitt 9, Zeichen 295 and 340. FGSV RMS-1, Teil 1. |
| `ch` | Retain the M7 solid approach segment | TASK-394, Goal. Swiss Signalisationsverordnung, Art. 73 (Sicherheitslinie 6.01). This is a CityFlows default, not a claim that every Swiss approach has one. |
| `us` | Retain the M7 solid approach segment | MUTCD (2009), § 3B.04 (solid white where lane changes are discouraged). |
| Absent or other | Retain the M7 solid approach segment | TASK-394, Goal (preserve the previous default). |

The 30 m cap, half-length on short approaches, and lane gain and drop limits remain the
TASK-386 defaults. Stop-sign approaches still use dashes. A synthetic regression covers normal
dividers and a lane gain, including GB with German paint and DE with UK paint. On the old
renderer the GB case failed and the five unchanged cases passed.

### Marking counts

Main `8fea2e45` → TASK-394, using the ten bundled projects and each project's normal theme.
The probe labels the solid strokes emitted by M7 before clipping, then counts the resulting
paint pieces. It therefore includes short solid segments and clipped fragments, which
TASK-386's length heuristic could miss. A single value means identical before and after.

| City | Country | Signal approaches with M7 solid | M7 solid pieces | M7 solid metres | Divider pieces on signal approaches with stop lines | All road-divider pieces |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| York | gb | 26 → 0 | 33 → 0 | 239.3 → 0 | 95 → 107 | 506 → 518 |
| London City | gb | 17 → 0 | 25 → 0 | 195.4 → 0 | 114 → 123 | 1,137 → 1,146 |
| Heathrow | gb | 58 → 0 | 95 → 0 | 1,389.8 → 0 | 801 → 951 | 6,173 → 6,323 |
| Freiburg | de | 58 | 111 | 880.5 | 274 | 1,376 |
| Munich | de | 24 | 41 | 871.8 | 221 | 1,216 |
| Sindelfingen | de | 0 | 0 | 0 | 0 | 902 |
| Lübeck | de | 37 | 47 | 741.1 | 190 | 399 |
| Zurich | ch | 27 | 38 | 472.0 | 128 | 1,815 |
| Philadelphia | us | 172 | 278 | 4,703.2 | 918 | 2,120 |
| Boston Logan | us | 40 | 53 | 868.5 | 207 | 3,315 |

The road and transition marking geometry matched exactly in all seven non-GB projects.
All ten stop-line counts were unchanged. In GB the increases in total road marking pieces
were exactly the increases in lane divider pieces.

### Compiled graphs and state

All ten full compiled graph SHA-256 digests and all ten 07:10 engine state hashes match
main. The paired replays use seed 1, demand 0.15, mode choice on and a 07:00 start.
The two replay reports are byte-identical, including completed trips and mean delay.

| City | Shared compiled SHA-256 (prefix) | Shared 07:10 state hash |
| --- | --- | ---: |
| York | `69ce855b6f53` | `3996340317` |
| London City | `a034895bcf65` | `1792461095` |
| Heathrow | `0b20426e4abf` | `1780359928` |
| Freiburg | `8b17706e2a51` | `261672045` |
| Munich | `b63b9bc850af` | `3600657319` |
| Sindelfingen | `26e397182f5b` | `2309284693` |
| Lübeck | `de0442ca6366` | `3541256775` |
| Zurich | `de148c849d15` | `194714396` |
| Philadelphia | `26fb3ce3b7de` | `1352642595` |
| Boston Logan | `5ebd393ef926` | `776386175` |

The three changed cities also match main through 10:00, with the same completed trips
and mean delays. Shared 10:00 state hashes are York `3815411623`, London City
`2664201431` and Heathrow `1582989271`.

### Close-ups

Playwright's test server on port 5394, at 07:00 with the same fixed camera, layers and crop
on both revisions, using TASK-386's paired approach method. Visually checked all eight
500 × 340 PNGs (12–75 KB). Both Philadelphia pairs also matched byte for byte.

| Approach | 2D | 3D | What changes |
| --- | --- | --- | --- |
| St. Maurice's Road, York, `r:51` → `n:46` | [Before](../findings/2026-11-29-m7/york-before-2d.png) · [After](../findings/2026-11-29-m7/york-after-2d.png) | [Before](../findings/2026-11-29-m7/york-before-3d.png) · [After](../findings/2026-11-29-m7/york-after-3d.png) | The continuous divider becomes dashes up to the same stop line. |
| Chestnut Street, Philadelphia, `r:1001` → `n:1000` | [Before](../findings/2026-11-29-m7/philadelphia-before-2d.png) · [After](../findings/2026-11-29-m7/philadelphia-after-2d.png) | [Before](../findings/2026-11-29-m7/philadelphia-before-3d.png) · [After](../findings/2026-11-29-m7/philadelphia-after-3d.png) | The solid divider and the stop line are unchanged. |

### Sindelfingen crossing trace

The 349 → 347 count is entirely from **one** generated unmarked crossing, arm 2 of `n:32`
(OSM node 77630883, Melli-Beese-Straße at Erika-Naumann-Straße). Comparing TASK-386's
`7322c8da` → `451e424d`, `crossing:n:32:2/2` and `crossing:n:32:2/3` disappear as IDs
and `/1` becomes a single curb-to-curb link. There is no second affected road node.

**Rule and verdict.** This is M5, not M3. Both road ends are residential (`r:725` end and
`r:726` start) and kept their crossings and three stripe positions per end. No crossing is
painted or mapped there. The near edges were at 6.160 m and 5.903 m along the arm, a
0.257 m step above M5's 0.25 m threshold. The accepted band puts both at 6.293 m. This
follows TASK-215, Goal M5, and Architecture, § 11 (TASK-386's straight-band rule, both
ends keep their stripes and the walk centreline follows the band).

The old centreline hit `sidewalk:r:726:right` twice inside the link, at stations 1.425 m
and 5.171 m, after starting on that same sidewalk. Neither cut had a mapped walk node.
The old `/1` and `/2` had no lane spans and `/3` had both. The new link hits each
outer sidewalk only at its endpoint, with both lane spans still present (`r:725#0` and
`r:726#0`) and the same unmarked control. A scratch-only run of TASK-386 with M5's band
disabled (M3 still active) recovered exactly 349 links and both cuts. Current main
reproduces 347. The removed pieces were redundant subdivisions of one crossing, so no
walk fix or traffic merge-rule tables are warranted.

### Verification

| Command | Final lines |
| --- | --- |
| `npm run check` | `Test Files 316 passed \| 1 skipped (317)` · `Tests 2298 passed \| 2 skipped (2300)` · `✓ built in 1.34s` · exit 0 |
| `npm run test:city` | `Test Files 77 passed (77)` · `Tests 300 passed \| 1 skipped (301)` · `Duration 1911.01s` · exit 0 |
| `npm run test:traffic:light` | `Test Files 2 passed (2)` · `Tests 5 passed \| 1 expected fail (6)` · `Duration 158.80s` · exit 0 |
| `npm run test:e2e:light`, port 5394 | `65 passed (3.9m)` · exit 0 |
| `npm run test:traffic -- tests/traffic/bundled-airport-load.test.ts` | `Test Files 1 passed (1)` · `Tests 4 passed (4)` · `Duration 60.38s` · exit 0 |
| Close-up Playwright spec, port 5394 | `2 passed (42.5s)` before · `2 passed (43.0s)` after · exit 0 each |

No graph, state, archive or flight-board pins changed. Beyond `src/render/**` and the
regression test, `src/render3d/markings.ts` passes the same source metadata to the shared
paint builder. The only other changes are this Result and the close-up PNGs. No project
or OSM data, dependencies, gate floors or traffic baselines changed. Raw comparisons and
tier logs are in `D:/cityflows-wt/330-pilot/R/t394/`.
