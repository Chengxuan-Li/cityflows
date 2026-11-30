# TASK-402 — Geometry: a fresh audit of every bundled city, and the owner's list

Status: approved 2026-11-29 (owner; scope and number; airside geometry out). Direction stage 1, second track. Nothing
has been run yet. Runs beside TASK-401; the two share no file.

## Goal

One ranked list of where road geometry is wrong across all ten bundled cities, with pictures, and the owner's own places
in it. A report only: no importer, network or render change, no archive rebuild. Fixes come later as their own
contracts, worst first.

## Finding

`bench/geometry-audit.ts` runs on the grid, the town, Sindelfingen, Munich and Freiburg. It does not run on Philadelphia,
Lübeck, York, London City, Heathrow, Zurich or Boston. For Munich and Sindelfingen it re-imports the extract; the app
opens the committed archive.

## Work

1. Let the audit take any bundled city by its committed archive (`openBundled`), keeping today's five unchanged.
2. Run it on all ten at one commit, with its run time. Check the measures on the three left-hand cities (York, London
   City, and Heathrow) before trusting them, by eye on at least five flagged and five unflagged places each.
3. Rank by class (overlaps, gaps, folds, sharp corners, voids, markings, joins) and by place, worst first. State for
   each measure how it was chosen to count as a defect, since today's totals have no threshold.
4. Render close-ups of the worst places and send them as they land: up to 10 per city, fewer where the list is short.
5. Add the owner's places. For each: does a measure see it? A place no measure sees is a gap in the audit, reported.
6. Say for each class whether it is an importer rule, the compiler, the renderer, or mapped data (OSM edits and per-id
   curation stay ruled out: owner, 2026-11-20).

## Left out

Parked geometry work, marked "known, parked" in the list and not followed up: TASK-368 and TASK-371 (inner-road stub
lane blocks), and any other geometry row parked in `docs/plan.md` on the day. The audit counts them apart, so they do
not crowd out new findings. Also out: helipads (TASK-399), airside pavement and stands, 3D
buildings and terrain, and any fix.

## Scope

In: `bench/geometry-audit.ts` (cities by archive; nothing about the measures), its tests, `bench/geometry-shots.ts`
(close-ups of any bundled city), `docs/findings/` (one dated folder). Out: `src/`, archives, fixtures, schema, the
audit's thresholds and measures.

## Packages

| Package | Files | Starts | Owns |
|---|---|---|---|
| 402a | `bench/geometry-audit.ts`, its tests | now | all ten cities by archive, numbers and run time |
| 402b | `bench/geometry-shots.ts` | now | close-ups of any bundled city by place id or coordinate |
| 402c1 | `docs/findings/2026-11-29-geometry-audit/german.md`, images | after 402a and 402b | Munich, Freiburg, Sindelfingen |
| 402c2 | the same folder, `left-hand.md`, images | with 402c1 | York, London City, Heathrow; the left-hand check |
| 402c3 | the same folder, `others.md`, images | with 402c1 | Philadelphia, Lübeck, Boston, Zurich |
| 402d | the same folder, `README.md` | after 402c1 to 402c3 | one ranking over all cities (lead) |

Each package has its own branch; the lead merges them into `task/402-geometry-audit`, one PR.

## How 402c judges

Screening has no threshold: for each measure, look at the city's five largest entries, every place in "Known problems"
for that city, and the five flagged and five unflagged places of step 2 (left-hand cities). A close-up is taken of each, and
the reviewer records **visible** (wrong at map scale), **minor** (seen only when looked for), **not visible**, or
**mapped data** (OSM says so). The measure's number and the image are both kept. Measure 8 and the two `OutsideM`
totals are not used in York, London City, Heathrow, Philadelphia and Boston: they draw the German theme
(402a's finding). Voids are not counted where a median, tram strip or verge is real. Up to ten images a city are
committed, the rest stay outside the repository.

## Gates

- The five cities audited today print identical numbers before and after.
- No bundled archive, pin or hash changes; `git diff origin/main -- src fixtures` is empty.
- `npm run check`, `npm run test:city`.

## Known problems

From the project's log, searched 2026-11-29 (owner: "check log e.g. munich"). A read of the log only: nothing was
re-measured, ids may have moved with rebuilds, and "unclear" means the log does not settle it. The owner's own list, if
any, goes here too. 402c checks each place against the audit and a close-up. `P` is `docs/plan.md` at `749b6af8`.

| City | Place | What looks wrong | Reported by | Source | State |
|---|---|---|---|---|---|
| Munich | `n:27` `r:29`/`r:958` (J6) | ramp drawn over its parent, 51.2 m² | audit | P:5188 | open |
| Munich | `r:259`/`r:694` near `n:257` | lane overlap, 71.4 m² same-corridor total | audit | P:5189 | open |
| Munich | `n:19`, `n:624` | 0.315 m join step | audit | P:6240 | open |
| Munich | `n:838` `r:875` to `r:839` | kerb kink | agent | `ca10a084` | open |
| Munich | 15 sharp corners; 3 nodes with crossings stepped over 1 m | no kerb radius; stepped bands | audit | TASK-385:82, TASK-386:126 | open, ids unclear |
| Munich | `n:823` | through edge 0.8 to 1.4 m out | agent | P:2457 | unclear |
| Munich | `n:440`, `n:570`, `n:894`, `n:1091` | coincident service ways drawn on each other | agent | T42 test | unclear |
| Munich, Sindelfingen | acute approaches, 10 m set-back cap | stop lines far back, lanes overlap | owner (B21, B26) | P:695 | unclear |
| Freiburg | `n:430`/`n:289`, `n:889`, `n:1146`, `n:900` (J3) | acute side roads over the main road, 8 to 17 m² | audit | P:4668 | open |
| Freiburg | `n:108` | through road 1.78 m out | audit | P:4657 | held by B43, owner decision |
| Freiburg | `r:405`/`r:460`, `r:1055`/`r:1337` at Hbf | lane overlap 5.6, 5.2 m² | audit | TASK-375:87 | open |
| Freiburg | `n:717`; `n:900`, `n:1130`; `n:1713`, `n:182` | joins; plain nodes drawn as junctions | audit | TASK-375, P:5052 | open |
| Freiburg | 60 sharp corners; `n:403`, `n:552`, `n:94` | no kerb radius; stepped crossing bands | audit | TASK-385:93, TASK-386:133 | open |
| Freiburg | `r:1179`, `r:261`, `r:1590`, `r:225`/`r:226`, `r:1251`/`r:2215` | drawn width off the ground | aerial | P:5336, 5591 | open or unclear; no rule (data) |
| Freiburg | Hbf box crossings; `n:473`; `n:651`; `n:1310` | crossings off mapped ones; swinging dividers; lobes | aerial, audit | recheck README, P:5053 | unclear |
| Sindelfingen | `n:1028` `r:1029`/`r:1178` (J6) | overlapping ways, 213 m² | audit | P:4668 | open (importer) |
| Sindelfingen | `n:78`; `r:873`/`r:874`; `r:1538#0`; 25 sharp corners | crossing carriageways; gap; cusp; kerbs | audit | T42 test, TASK-385 | open, some unclear |
| Lübeck | OSM node 1475068583 | 10.2 m² junction overlap | agent | `2026-11-20-more-cities.md`:208 | unclear |
| Heathrow | `n:4104` | mini-roundabout paths circle too tightly | agent | TASK-397:111 | open |
| York, all minis | mini-roundabouts | truck and bus bodies may cross the island | agent | TASK-397:110 | open |
| Zurich | `n:3041` | default loopback movement | agent | TASK-388:74 | unclear |
| Philadelphia, London City, Boston | | nothing logged; the audit never ran there | | | |

Known, parked (368, 371): stub lane blocks on 69 / 30 / 121 inner roads in Munich, Sindelfingen and Freiburg. Closed, not
relisted: aerial D2, D4, D6, D7, N1, N2; J4; Munich `n:194`; A 81 mapped medians; Munich's corridor voids (owner-amended
B54); doubled crossings (owner declined the rule).
