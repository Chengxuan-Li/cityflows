# TASK-494 — Road paint: other carriageways, lane splits, whole glyphs, gores, keep-clear legends

Status: built 2026-12-05 (Claude subagent), branch `task/494-paint` from main `e31cf7b9`; not merged (the lead reviews).
Package 2c of the geometry sprint (`D:/cityflows-wt/sprint-rules.md`), a follow-up to TASK-436. Findings, pictures and the
changed-roads list: `docs/findings/2026-12-05-paint/README.md`.

**Worklist (TASK-492's re-audit).** Class 2, edge lines across lanes: Philadelphia P22 (`n:814`), P30 (`n:1258`), s36;
Boston B40 (`n:4233`), B29 (`n:541`); Zurich Z38 (`r:2462`); Heathrow 19 (`n:1846`). Class 6, the renderer's half
(hatching, arrows, legends): Boston B33 (`n:493`), B13 (`n:3490`), B08 (`n:1897`), s25; Philadelphia s54; Heathrow 45
(`n:5143`); Lübeck L53 (`r:2417`). Marks on short inner links (Freiburg, Sindelfingen `n:910`) are batch 3's.

## Rules (each with its reason in the code and the findings; each holds in de, uk and us)

1. An edge line ends where another carriageway of its level crosses or lies on its lanes (`otherLanes` in
   `clearOfArms`); the road a carriageway carries on into, and roads of one street group or corridor, are not other
   carriageways (MUTCD 3B.06, TSRGD diagram 1012.1).
2. A lane that splits into two roads has no lane-drop hatch or merge arrow (MUTCD 3B.09 and figure 3B-14, TSRGD
   diagram 1014, RMS 1).
3. A merge arrow is drawn whole before its taper (or at the widest point of a lane that opens and closes), and not on
   another carriageway's lanes; a lane-drop hatch is cut by a carriageway that crosses it away from the road's nodes.
4. A turn arrow is drawn whole: moved forward to fit before the stop line, else left out.
5. A gore's chevrons end at the first stop or give-way line drawn on a branch lane beside it (MUTCD 3B.16, TSRGD
   diagram 1040).
6. US and UK keep-clear legends of one mouth stand abreast across its lanes (TSM chapter 5 on diagram 1026, MUTCD
   3B.20; cited from memory).

No id lists, no OSM edits; nothing compiled changes. Rules 3 (the hatch cut) and 5 took two attempts each (findings).

In scope: `src/render/marking-geometry.ts`, `src/render/road-paint.ts`, `tests/render/T494-paint.test.ts`, the paint pins
of `tests/render/V114-themes.test.ts` and `V117-visual-fixes.test.ts`, `docs/findings/2026-12-05-paint/`. `src/render3d`
draws the same marks through these functions, unchanged. Out of scope: `src/network`, `src/importers`, archives, the
airside lead's files.

## Result

- Worklist: **3 fixed** (B40, B29, B33), **5 better** (s36, s25, s54, Heathrow 45, L53), **6 unchanged** (P22, P30, Z38,
  Heathrow 19, B13, B08), **0 worse**.
- Places list (737 places, ten cities): 644 identical, 44 within 0.05% of pixels, 49 changed and viewed; none new or
  worse.
- Paint pins: Munich (de: `n:27`'s gore ends at `r:958`'s stop lines; us: also 12 roads' edge lines, 17 roads'
  keep-clear legends) and Sindelfingen (de: no merge arrow on `r:137`'s 7.8 m taper; us: also 22 roads' edge lines, 8
  roads' legends) re-pinned in V114 and V117. Their compile, lamp and curb pins are unchanged.
- Simulation identical: mornings 07:00 to 10:00, 0.15, seed 1, state hashes Philadelphia 394325222 and Boston
  3371742164 on main and the branch.
- Airside identity: LCY d1, ZRH d1 (`--daily 730`), LHR p1 (06:00 to 08:00) and BOS d1 at `dead5dea` (run.sh of
  `D:/cityflows-wt/330-pilot/R/roads1204m`) equal the main `984ebfb8` references in every field but `wallS`.
