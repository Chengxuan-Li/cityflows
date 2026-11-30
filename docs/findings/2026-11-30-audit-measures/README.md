# Audit measures that TASK-402 found missing (TASK-438)

2026-11-30. Bench only. `npm run geometry-audit -- out.json --bundled all` on the ten committed archives, on branch
`task/438-audit-measures` from `origin/main` `f18b8963`, 279.9 s on a loaded machine. The default five-city run is
byte-identical to `origin/main`'s (text and JSON; only the run-time line is left out): the JSON's sha256 is
`750347eae02566f29f97650d38136235d0a45dad46a54fe992ddd93ec8b90cf2` on both.

## Measure 8 and the two `OutsideM` totals, in each city's own theme

With `--bundled`, `markingLines` takes the lane and centre lines of `roadMarkingGeometry(net, road, city, theme)` for
`theme = markingThemes[cityMarkingTheme(city)]`, and `markingLengths` the same source and theme. The default run draws
the German theme without a source, as before. No other measure changes: a second run of all ten cities with and without
the theme differs in these four columns only.

| City         | Theme | 8 max m, German | own   | lines over 5 cm, German | own | `lineOutsideM`, German | own   | `markingOutsideM`, German | own    |
| ------------ | ----- | --------------: | ----- | ----------------------: | --- | ---------------------: | ----- | ------------------------: | ------ |
| Freiburg     | de    |           0.224 | 0.224 |                       2 | 2   |                  14524 | 14201 |                     15033 | 14710  |
| Munich       | de    |           0.011 | 0.011 |                       0 | 0   |                  35091 | 34714 |                     35334 | 34957  |
| Sindelfingen | de    |           0.009 | 0.009 |                       0 | 0   |                  43902 | 43707 |                     43924 | 43728  |
| Philadelphia | us    |           0.368 | 0.368 |                       2 | 2   |                  22503 | 20495 |                     24084 | 80252  |
| Lübeck       | de    |           0.010 | 0.010 |                       0 | 0   |                  36603 | 36603 |                     37006 | 37006  |
| York         | uk    |           0.014 | 0.004 |                       0 | 0   |                  36723 | 7838  |                     37072 | 28703  |
| London City  | uk    |           0.013 | 0.168 |                       0 | 2   |                  50592 | 13867 |                     50761 | 58114  |
| Heathrow     | uk    |           0.065 | 0.059 |                       2 | 1   |                 209218 | 49807 |                    209823 | 355474 |
| Zurich       | de    |           0.013 | 0.013 |                       0 | 0   |                 222599 | 221568 |                    222882 | 221851 |
| Boston       | us    |           0.010 | 0.010 |                       0 | 0   |                  96911 | 93836 |                     97363 | 284371 |

(`OutsideM` are painted line metres outside the junction outlines, rounded.) Reading:

- The German theme drew UK cities with German dividers: `lineOutsideM` was 4.2 times too large in Heathrow and 4.7 in
  York. `markingOutsideM` was 1.7 to 3.3 times too small in Heathrow, Philadelphia and Boston (London City 1.1), because
  only the US and UK themes draw edge lines; York's was 1.3 times too large.
- London City's own-theme maximum, 0.168 m with two lines over 5 cm, is new (0.013 m before). Not looked at in a
  close-up.
- Source and theme also move the German cities by 1 to 3 per cent of `lineOutsideM` (Freiburg, Munich, Sindelfingen,
  Zurich): the source carries the crossings the app draws. Lübeck does not move.
- The US centre line is drawn 0.15 m inside the median edge on purpose (a double line), which this measure would read as
  an error on every US road, so it is left out of measure 8 in the US theme. So are the UK zig-zags (lane shapes with no
  dash pattern). Philadelphia's and Boston's measure 8 therefore covers lane dividers only.
- Measure 8 still skips roads with tapering lanes, as before.

## Measure 13: lane extent (`--bundled` only)

Per road: the longest lane less the road's centreline, and the largest distance a drawn lane centre (sampled every metre)
is outside the road's own block, that is beyond `|lateralOffsetM| + roadWidth / 2` from the centreline. This is
`bench/fork-lanes.ts`'s (branch `task/431-forks`) `overCenterlineM` and `outsideM`, without its own-line and off-map
columns. It is not part of `auditGeometry` or `totals`; the run prints this table and the five worst roads of each
column, and writes `laneExtent: { totals, rows }` per city into the JSON.

| City         | Roads | Outside over 2 m | over 3 m | Largest outside m | Lane over centreline, over 2 m | over 3 m | Largest m |
| ------------ | ----: | ---------------: | -------: | ----------------: | -----------------------------: | -------: | --------: |
| Freiburg     |  1017 |               10 |        4 |               3.4 |                              2 |        2 |       4.9 |
| Munich       |   886 |                8 |        5 |               4.1 |                              2 |        0 |       2.6 |
| Sindelfingen |   926 |                4 |        2 |               5.9 |                              3 |        2 |       5.7 |
| Philadelphia |  1067 |               14 |        9 |               5.7 |                              5 |        2 |       3.4 |
| Lübeck       |  1513 |                3 |        1 |               5.5 |                              4 |        1 |       5.1 |
| York         |  2107 |                2 |        2 |               6.4 |                              0 |        0 |       1.3 |
| London City  |  1506 |                3 |        2 |               3.8 |                              2 |        1 |       4.5 |
| Heathrow     |  6718 |              106 |       63 |              71.9 |                             28 |       20 |      80.7 |
| Zurich       |  4032 |               27 |       18 |              10.9 |                             12 |        6 |      10.3 |
| Boston       |  1885 |               42 |       21 |             119.6 |                             15 |       10 |     172.5 |

Worst roads (outside, lane over centreline): Boston `r:4212` 119.6 m and 172.5 m, `r:4210` 29.5 and 35.4; Heathrow
`r:9294` 71.9 m outside, `r:1968` 55.3 outside and 80.7 over, `r:1973` 44.8 and 66.6; Zurich `r:1064` 10.9 outside,
`r:1102` 10.3 over. Every other city's worst is under 7 m. The large cases agree with 402's findings (Boston `r:4212` by
120 m, `r:4210` by 30 m, Heathrow `r:1968`/`r:1973`). On the small ones the counts differ: 402's README had 45 Boston,
28 Zurich and 13 Philadelphia roads with a lane over 2 m outside; this run counts 42, 27 and 14. The difference was not
traced.

## Not checked

- No close-up or eye check of any road named here, and no look at the 0.168 m London City lines.
- Measure 13 compares a lane with its own road's block only, so a road whose block is itself wrong is not seen, and a
  lane over a very short centreline (Lübeck `r:2023`, 2.6 m long, 5.1 m over) counts as a defect without a judgement.
- Whether a lane outside its block is wrong on the ground, or only drawn so, is not decided here.
- The US centre line is not audited by measure 8 at all.
