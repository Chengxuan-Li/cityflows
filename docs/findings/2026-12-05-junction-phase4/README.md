# TASK-437 phase 4: lobes from side-by-side blocks, needles between arms (2026-12-05)

Sprint batch 3d. The TASK-492 re-audit's group D (31 acute and lobed junctions) and H (2 stub inner roads), shot on
main (`07797932`) and on the branch at the same frame, grouped by cause. One rule is kept (B); one is parked after two
attempts (A, `junction-fill.patch`).

## Rule B: a side-by-side block whose ease turns lanes like a turn is not laid

TASK-080 lays the branches of a split or merge outside the continuation rule side by side in one block along their
mean line, up to where they part, then eases each onto its own line over the group's taper (`sideBySide`,
`src/network/continuity.ts`). Where the taper is short and a branch's own line lies far off the block, that ease is
not a lane shift but a turn: the lanes swing out of the block and back (Freiburg `r:396` 72 degrees off its mapped
line, Heathrow `n:4874` 2.5 times the taper), the outline follows them and the kerb bulges (the lobes of Heathrow
w20, 13 and 26, Philadelphia P15, Freiburg `n:403`, the Gallions Roundabout at London City).

The rule: the ease is `smoothstep`, whose steepest slope is 1.5 times the shift over the taper. Where that slope would
turn a branch's lanes by more than 30 degrees, the block is not laid and the branches keep their places, as where the
taper is under a metre. Reason: 30 degrees is the limit the layout already uses for a branch to run on rather than
turn (the continuation rule's branches within 30 degrees of the trunk; `sideBySide` itself lays no block where a branch
leaves more than 30 degrees off the mean line); a lane turned harder than that inside the block is a turning movement
and belongs to the junction. Geometric argument, with MUTCD as a bound (from memory: section 6C.08, shifting tapers of
L = WS^2/60 below 45 mph and L = WS at 45 mph and over, US units): standard lane shifts turn a lane by a few degrees,
so 30 degrees only removes blocks that no design would lay. Phase 1's `side-by-side-steep.patch` was the same idea with
a cruder step measure.

Seven cities' compiled networks change, at these nodes only: Freiburg `n:390`, `n:403`; Lübeck `n:1592`, `n:1594`;
Philadelphia `n:696`; London City `n:1185`; Boston `n:3439`; Zurich `n:1641`; Heathrow `n:2241`, `n:2731`, `n:4874`,
`n:4924`. Munich, Sindelfingen and York are identical to main. Test: `tests/city/T437-side-by-side.city.test.ts`
(Freiburg `r:396`'s lanes stay within 30 degrees of its line; 72 degrees without the rule).

## Rule A (parked): pave the needles between a junction's arms

The renderer would pave, with a junction's own colour, the slivers its surface, its arms and the junctions at their far
ends leave open within 30 m: narrower than 2 m (no refuge or median one can build; RASt 06 asks about 2 m for a
crossing island, from memory), an enclosed island kept whole where it is 2 m wide somewhere.

- Attempt 1 removed Freiburg's needles (`n:1152`, `n:403`, the `n:651` splinter) but paved real narrow medians
  (Sindelfingen `n:453`, the grass median at Freiburg `n:776`).
- Attempt 2 paved a sliver only where the roads close in to under a metre (a needle's tip or a wedge). It kept those
  medians and passed the group, but the 737-place re-shoot showed it blunting the pointed noses of real islands
  (Freiburg s11/`n:1234`, Boston B13/s12, Philadelphia P23/s10/s28).

Parked after two attempts; the code is `junction-fill.patch` (against `07797932`). A third attempt, if the lead wants
one: pave a sliver only if the open ground it belongs to never widens to 2 m within the reach (needles and closed
lenses), never the narrow end of a wider island.

## Places

Main `07797932` against the branch (Rule B only), same frame, `CITYFLOWS_TREES=0`, test mode.

| Group | City | Place | Result | Cause, or why it stays |
| --- | --- | --- | --- | --- |
| D | Heathrow | w20 | fixed | side-by-side block at `n:4874` (Rule B) |
| D | Heathrow | 13 | better | blocks at `n:4874`/`n:4924` (Rule B); the gyratory links run on their own lines |
| D | Heathrow | 26 | better | block at `n:4924` (Rule B) |
| D | Philadelphia | P15 | fixed | block at `n:696` (Rule B) |
| D | Freiburg | n403 | fixed | block `r:405`/`r:460` (Rule B): the needle, the lobe and the stray stop-line piece go |
| D | Freiburg | r1171-r1174 | unchanged | needle between `r:1171` and `r:1174` at `n:1152`: Rule A (parked) |
| D | Freiburg | n651 | unchanged | 10 m splinter: Rule A (parked); phase 3 fixed its lobe |
| D | Heathrow | w21 | unchanged | median sliver between `r:9624` and `r:3990`/`r:401`: Rule A (parked) |
| D | Heathrow | w07 | unchanged | continuation fork at `n:3835` (`fitContinuations`/`forkLine`, hold and taper 15.8 m), not a side-by-side block |
| D | Heathrow | w22 | unchanged | not traced in this phase |
| D | Freiburg | n799, n2168 | unchanged | continuation pairs (phase 3's finding); not reached |
| D | Zurich | Z25, Z09 | unchanged | X-crossing carriageways (importer or continuity); not reached |
| D | Zurich | Z07 | unchanged | not traced in this phase |
| D | Munich | n27 | unchanged | crossing in pieces: `crossings.ts`, outside this package's files |
| D | Freiburg | n18 (`n:39`), n900, r1364-r433 (`n:430`) | unchanged | crossings in pieces: `crossings.ts`, outside this package's files |
| D | York | 33 | unchanged | give-way line inside Fishergate: stop-line placement, for batch 3b |
| D | Boston | B51 | unchanged | pavement spear: the walk layer, outside this package's files |
| D | Munich | r1304-r1306 (`n:124`), n212 | unchanged | not traced in this phase |
| D | Freiburg | r1177-r1078 (`n:744`), n1234, n413, n1713 | unchanged | not traced in this phase |
| D | Sindelfingen | n87, n453 | unchanged | not traced (`n:453`'s medians are real, 1.5 m to a rounded nose) |
| D | London City | 13 | unchanged | not traced in this phase |
| D | Lübeck | L13 | unchanged | not traced in this phase |
| H | Freiburg | n776 | unchanged | lane drop in a group surface (phase 3: class G) |
| H | Philadelphia | P17 | unchanged | signalised inner node (TASK-371 owner decision) |

Group D: 3 fixed, 2 better, 26 unchanged, none worse (5 of 31, short of the half the package aimed at). Group H: both
unchanged.

The whole `places.json` list (737 places, ten cities) was shot on main and on the branch with both rules; the 115
places that changed and the 33 group places were shot again with Rule B alone. 39 differ visibly (over 250 changed
pixels), all better or the same: the lobes and bulges at Heathrow (s03, s10, s11, s22, s30, s50, s63, s65, s66, w05),
the Gallions Roundabout at London City (43, 44, s01, s11, s31, s49), Lindenplatz in Lübeck (L28, s21, s30, s50),
Zurich s02 and s17 (`r:3915` and `r:1642` on their own lines at `n:1641`), Boston s24, Philadelphia s14 and Freiburg
(`n:717`, s03, s10, s15, s34, s61, `n:828`). Heathrow s37 and 42 change only a label's place. The rest differ by under
100 pixels (antialiasing). None is new or worse.

## Traffic (reported, not gated)

Mornings 07:00 to 10:00 at 0.15, seeds 1 to 3, `day-run --jobs 2 --limit 60`, main `07797932` against the branch, on
the seven cities whose networks change. Seeds separated by slashes.

| City | Completed, main | Completed, branch | Mean delay s, main | Mean delay s, branch | Gridlocked main; branch | Drains main; branch |
| --- | --- | --- | --- | --- | --- | --- |
| Freiburg | 1528 / 1508 / 1522 | 1528 / 1507 / 1522 | 59.8 / 57.8 / 61.2 | 60.2 / 58.9 / 61.9 | 0 0 0; 0 0 0 | yes; yes |
| Lübeck | 2511 / 2570 / 2502 | 2509 / 2575 / 2502 | 120.3 / 140.7 / 132.9 | 122.8 / 134.7 / 134.6 | 0 0 0; 0 0 0 | yes; yes |
| Philadelphia | 4682 / 4578 / 4670 | 4682 / 4578 / 4670 | 154.7 / 157.5 / 153.6 | 154.7 / 157.5 / 153.6 | 0 0 0; 0 0 0 | yes; yes |
| London City | 1938 / 1946 / 1908 | 1938 / 1937 / 1905 | 120.0 / 565.2 / 258.0 | 115.7 / 822.1 / 273.4 | 0 1 0; 0 6 0 | seed 2 no; seed 2 no |
| Boston | 4309 / 4287 / 4329 | 4314 / 4297 / 4304 | 645.2 / 546.9 / 445.1 | 621.4 / 419.8 / 471.5 | 0 0 0; 0 0 0 | yes; yes |
| Zurich | 4222 / 4225 / 4295 | 4222 / 4225 / 4301 | 138.6 / 157.3 / 156.1 | 138.6 / 157.3 / 148.1 | 0 0 0; 0 0 0 | seeds 1, 2 no; same |
| Heathrow | 4200 / 4217 / 4228 | 4201 / 4217 / 4228 | 131.6 / 135.9 / 134.4 | 132.9 / 137.3 / 135.9 | 0 0 0; 0 0 0 | no; no |

No stalled heads anywhere. Every run finished. Zurich's seeds 1 and 2 and Heathrow's three seeds do not drain on main
either; the failures there are the same in number (11/6/5 and 36/31/39).

London City seed 2, traced with `day-jam` on both trees (07:00 to 09:00): main's one gridlock and the branch's six are
the same defect. Heads of `r:1105` (Hartmann Road) stand at the `n:1106` signal and are removed as gridlocked. On main
this happens once, at 08:37. On the branch it happens five times, plus one at `n:811` behind them, because the
morning's airport queues are heavier there (406 cars driving at 09:00 against 249). The changed node, `n:1185` (the
merge of the Gallions Roundabout and Royal Docks Road, 780 m away), has no standing car on either tree. So no defect is
shown at the rule's nodes; the `n:1106` hold is main's. Seeds 1 and 3 are equal within noise.

## Pins, archives

- Freiburg's gate hash (`tests/city/freiburg.city.test.ts`) and V217 M5's list of stepped crossings (`n:403` leaves
  it) move; the four bundled airports' graph pins move (`tests/traffic/bundled-airport-load.test.ts`): loaded states
  and flight boards unchanged.
- The Heathrow and Zurich archives are rebuilt (the lead gave this package their rebuild rights): the importer places
  connectors and roadside strips on compiled lanes. Zurich: `c:6604` (`p:6603`/`pk:7039`) on `r:3915` moves from
  28.5 m to 19.5 m. Heathrow: `p:10691`'s connector, and three roadside strips (`pk:29161` 5 to 6 bays, `pk:29164` 3 to
  1, `pk:29226` 1 to 2, its strip on `r:4139` from 20.1 m to 15.0 m). Nothing else in either archive changes. Bays are
  equal to main: Heathrow 85,351 (roadside 4,019 in 483 strips), Zurich 82,685 (roadside 6,643 in 595). Their byte pins
  and the airport graph pins move; airside days for ZRH d1 and LHR p1 on the rebuilt archives are identical to the
  references.
- Merged with TASK-440 phase 2 (lane-gain tapers, main a7975143): Heathrow is rebuilt again on the merged code from
  main's archive; the same four changes land on it, and bays equal main's 85,350. Zurich's rebuild is byte-identical
  to this branch's. Freiburg's gate hash, the four airports' graph and bus-line pins and Heathrow's and London City's
  states are re-derived on the merged code; airside ZRH d1 and LHR p1 stay identical.
