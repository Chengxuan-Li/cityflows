# Forks and merges drawn off the map (TASK-431, Phase 1)

Diagnosis at `dc52024e`. The ten committed archives, compiled with each rule by a switch. With both rules off the
refactored code gives every lane length and distance bit-identical to main. No archive or pin is rebuilt.
`bench/fork-lanes.ts` makes the counts.

## Cause

The audit's suspicion (arms held on a straight ray from the node until their lane blocks part, `continuity.ts`) is
right, in two halves. A long hold is harmless on a line that follows the road, and the ray is harmless over a short hold;
each half alone also makes places the other does not.

1. **The hold ends at the last overlap, not where the blocks part** (`separation`, `chainSeparation`, the scan in
   `sideBySide`). Boston `r:4212`/`r:4210` part 57 m out, run side by side and meet again at 350 m: held for 294 m.
   Heathrow `r:1968`/`r:1973` part at 6 m and meet again at 125 to 140 m: held 66 m. `sideBySide` has the same fault (`n:3012`,
   `n:4981`, `n:60`, Zurich `n:3340`: both arms of a loop between the same two nodes).
2. **The held block follows a straight ray.** Where the blocks do overlap for long and the road curves, the ray leaves it:
   Zurich `n:1063` (105 m), `n:2092`, `n:2356`, `n:1098`, Sindelfingen `n:433`. At a lane shared by two branches the hold is also at least the taper, past
   the parting (Zurich `n:3404`, `n:2726`, York `n:61`).

Controlled experiment, one switch each; metres outside the road's block / lane less centreline:

| Road | main | only 1 changed | only 2 changed (widest branch) | both (mean) |
|---|---|---|---|---|
| Boston `r:4212` | 119.6 / 172.5 | 1.1 / -2.6 | 1.5 / 3.0 | 1.1 / -2.6 |
| Boston `r:4210` | 29.5 / 35.4 | 0 / 5.6 | 0.9 / 3.4 | 0 / 5.6 |
| Heathrow `r:1968` | 55.3 / 80.7 | 2.0 / 3.7 | 2.9 / 3.4 | 2.0 / 3.7 |
| Heathrow `r:1973` | 44.8 / 66.6 | 0 / 0.4 | 4.2 / -3.9 | 0 / 0.4 |
| Heathrow `r:9294` (side by side) | 71.9 / -7.5 | 0 / -7.5 | 71.9 / -7.5 | 0 / -7.5 |
| Zurich `r:1064` | 10.9 / 6.2 | 10.9 / 6.2 | 0 / 0.8 | 0.3 / 0.5 |
| Zurich `r:4810` | 7.7 / 3.4 | 7.7 / 3.4 | 2.4 / 0.6 | 1.8 / 0.3 |
| Sindelfingen `r:435` | 5.9 / 4.9 | 5.9 / 4.9 | 0.7 / -1.6 | 0.7 / -1.6 |

Cause proved for these; the two synthetic tests (T33.4 here, T33.5 in the patch) each fail with their own switch off.

## Counts

Roads, as main / rule 1 / rules 1 and 2. "Outside": a lane centre over 2 m outside the road's block (TASK-402's measure).
"Off": over 1 m off its own line beyond the road's end offset. The last two: lane over 3 m longer than the centreline, or
than its own offset line.

| City | outside | off | over centreline | over own line |
|---|---|---|---|---|
| Freiburg | 12 / 10 / 10 | 9 / 7 / 7 | 2 / 2 / 2 | 0 / 0 / 0 |
| Munich | 8 / 8 / 8 | 5 / 5 / 5 | 0 / 0 / 0 | 0 / 0 / 0 |
| Sindelfingen | 4 / 4 / 3 | 10 / 10 / 7 | 2 / 2 / 1 | 2 / 2 / 1 |
| Philadelphia | 14 / 14 / 13 | 5 / 5 / 4 | 3 / 3 / 3 | 4 / 4 / 4 |
| Lübeck | 3 / 3 / 3 | 7 / 7 / 5 | 1 / 1 / 1 | 3 / 3 / 3 |
| York | 3 / 3 / 2 | 6 / 6 / 5 | 0 / 0 / 0 | 0 / 0 / 0 |
| London City | 3 / 3 / 2 | 9 / 9 / 9 | 1 / 1 / 1 | 2 / 2 / 2 |
| Heathrow | 107 / 85 / 51 | 188 / 166 / 142 | 22 / 17 / 9 | 41 / 32 / 15 |
| Zurich | 28 / 25 / 14 | 47 / 44 / 37 | 6 / 6 / 1 | 12 / 10 / 3 |
| Boston | 45 / 43 / 29 | 47 / 46 / 34 | 10 / 9 / 6 | 7 / 5 / 2 |

By kind ("outside", all cities): forks on a ray 117 / 108 / 44; side-by-side blocks and chains 84 / 68 / 68; a lane gain
or drop with one branch 9 / 5 / 5; neither 9 / 9 / 9. The rest, not the ray:

- Side-by-side blocks keep the trunk's median edge while the reference is the branches' mean line, so at the parting the whole
  block lies up to half a block to the curb (Boston `r:494` 8.4 m, `r:691`, `r:2403`; most of the 68). TASK-080's own rule.
- Converging shifts of 6 to 8 m on Heathrow's `r:3613`, `r:8508`, `r:8523`, `r:8526` (gyratory).
- Heathrow `r:8095`/`r:8096`: the reference line itself is 40 m off at a sharp corner (`corridor.ts`), no transition.
- Two windows on a short road (Zurich `r:1642`, Heathrow `r:2732`).

Cusps follow the same causes (Boston `r:4212#0`, `#1`, Heathrow `r:1968#0`, `r:1973#0`: gone with rule 1).

## Rules

**Rule 1 (candidate, committed).** The branches have parted once their blocks stay clear for the length of the taper (plus the
cuts, side by side). Later meetings are not this node's fork. Changes 35 roads at Heathrow, 4 at Zurich, 3 at Boston,
4 in Freiburg, none in the other six. No road is worse than main by 0.5 m in either distance.

**Rule 2 (`rule-2.patch`, on top of rule 1, not committed).** Where a branch leaves the strip between the ray and its held place by
more than a lane width (3.5 m) during the hold, the fork follows the ray bent by a smootherstep onto the mean of the
branches' lines (TASK-221's `bentRay`), and is held only to the parting. The mean was measured against "the branch with
most lanes": fewer roads worse (10 against 13) and fewer left outside.

Not committed because three committed archives then fail to compile (a parking entry beyond a lane that got shorter:
Heathrow `c:30738`, Zurich `c:21092`, Boston `c:21770`), and it trades: new cusps at Heathrow `r:9730#0` (3.7 m) and Boston
`r:4276#0` (2.1 m), small increases at shared-lane forks (largest Boston `r:1879`/`r:4390` 16 to 22 m²), one Zurich marking step of 0.09 m.

A threshold of 1.75 m instead (measured with the widest branch, before the mean) brings Heathrow to 48, Zurich to 12, Boston to 31
outside, and moves Munich `n:27`, `n:320` and Freiburg `n:1709`, `n:1130`, which 3.5 m leaves alone.

| Audit, main / rule 1 / both | Heathrow | Zurich | Boston |
|---|---|---|---|
| width max (m) | 47.8 / 28.5 / 28.5 | 12.6 / 12.6 / 5.9 | 22.5 / 6.8 / 5.3 |
| overlap (m²) | 893 / 762 / 697 | 1402 / 1336 / 1029 | 930 / 423 / 423 |
| lane overlap (m²) | 5163 / 4864 / 4574 | 2214 / 2088 / 1674 | 2551 / 1456 / 1397 |
| bulge (m²) | 342 / 242 / 242 | 184 / 184 / 154 | 355 / 355 / 355 |
| fold cusps | 12 / 9 / 9 | 0 / 0 / 0 | 3 / 1 / 2 |
| joins over 5 cm | 214 / 216 / 216 | 43 / 43 / 45 | no change |

Rule 1 leaves Munich, Sindelfingen, Philadelphia, Lübeck, York and London City identical in every measure. Freiburg: voids
3443 to 3158 m², sharp corners 60 to 59, through nodes over 10 cm 28 to 30 (near 1.5 m at `n:1259`, 0.2 m at `n:1261`: a
road no longer in a transition zone the measure leaves out). "Both" for Heathrow, Zurich and Boston is on archives rebuilt in the
working tree and then restored.

## History

- TASK-080: side by side until the blocks part, then one taper. Rule 1 is what it says; rule 2 keeps it on another line.
- TASK-214: `r:1262` (S4) is the one named case that moves with rule 1, still straight (its block from `n:1261` ended at
  `n:1259`, 88 m on). J6 `n:27`, `n:194`, S1, S2, S3 do not. Rule 2 moves none.
- TASK-221/235: carried windows with more lanes on one branch unchanged; ties now pass `forkLine` (none in Freiburg or Munich
  moves at 3.5 m). TASK-364 (one branch), TASK-085 and 385 (placement) not touched.
- `splits-merges`, `carry-tapers`, T25 and T33 city tests pass with rule 1 and with both.

## Pictures

Before is main; after is both rules. Boston and Heathrow are rule 1's change, Zurich is rule 2's.
Munich `n:27` is unchanged (identical files, one kept).

`boston-logan-r4212`, `heathrow-r1968`, `zurich-airport-n1063` (`-before`, `-after`), `munich-n27`.
