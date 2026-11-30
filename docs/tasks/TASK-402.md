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
| 402c | `docs/findings/` | after 402a and 402b | ranking, close-ups, the open-problem list, left-hand check |

Branches `task/402a-...` to `task/402c-...`; the lead merges them into `task/402-geometry-audit`, one PR.

## Gates

- The five cities audited today print identical numbers before and after.
- No bundled archive, pin or hash changes; `git diff origin/main -- src fixtures` is empty.
- `npm run check`, `npm run test:city`.

## Known problems

From the project's log (owner, 2026-11-29: "check log e.g. munich"): open problems only, with their source. The lead
fills this in; 402c checks each place against the audit and a close-up. Pending.
