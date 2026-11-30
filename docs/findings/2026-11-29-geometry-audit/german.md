# TASK-402c1: road geometry by close-up, Munich, Freiburg, Sindelfingen

Report only, at `b63111d0`. Archives and audit numbers are 402a's (commit `15ba24cc`); the close-ups are
`npm run geometry-shots` with trees off (`CITYFLOWS_TREES=0`). Every image was looked at, the remaining sharp corners nine to a sheet.

How it was done: for each measure the five largest entries (gaps and markings down to a few millimetres, noses and
through-kerbs apart from corners), every place of "Known problems", every other sharp corner and nose of the audit, and
places found by two counts of my own, marked so (acute arms by distance from node to stop line; crossings by their step
along the lane). Entries at one place share a row, so a row can hold several measures. Verdicts: visible (wrong at map
scale), minor (seen only when looked for), not visible, mapped data, unclear (needs imagery or a check I did not make),
known, parked (TASK-368/371). Classes are guesses from the picture, not traced in code. The order of the rows is how bad
each place looks, worst first. 10 images a city are committed; the other image names are in the shared notes folder's
`402c1-shots`.

| City | places | visible | minor | not visible | mapped data | unclear | known, parked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Munich | 52 | 10 | 18 | 22 | 2 | 0 | 0 |
| Freiburg | 93 | 28 | 23 | 37 | 0 | 3 | 2 |
| Sindelfingen | 71 | 11 | 22 | 36 | 0 | 0 | 2 |

A "not visible" count includes the sharp corners listed under each table as looking right.

## Munich

| # | Place | Measure and value | Verdict | What looks wrong | Class | Image |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | `n:635` Arnulf-/Marsstraße | bulge 10.69 `n:635`; acute approach 24°, stop line 13.4 m out | visible | The stop line of two arms 24 degrees apart bends into a V and the crossing lies in pieces each side of it; the north kerb bulges over the parking bay. | compiler (acute arms), marking | [munich-n635](munich/munich-n635.png) |
| 2 | `n:28`, `n:2069`, `n:2070` lot under the bridge | acute approach; overlap 8.63 `r:2072/r:639`; lane overlap 8.42 `r:2072/r:639` `n:2069`; overlap 7.81 `r:2071/r:639`; lane overlap 7.63 `r:2071/r:639` `n:2069` | visible | The aisle `r:2071`/`r:2072` of the parking lot under the bridge reaches across ramp `r:639`: its round end is painted over the keep-clear box beside the ramp, leaving a notch, a white splinter and half cars under the deck edge. | importer (lot aisle), renderer order | [munich-n28](munich/munich-n28.png) |
| 3 | `n:27` / `n:647` ramp `r:29` | join 0.133 `r:717#1`>`r:29#0`; known: J6 `r:29/r:958`; lane overlap 32.05 `r:29/r:958` `n:27`; through near 1.953 `r:958>r:648`; through lane 2.094 `r:958>r:648` | visible | Arnulfstraße swings into a funnel: the four lane lines bend, two stub dashes lie loose, and at `n:647` the crossing is drawn as four shifted pieces; the ramp overlap itself is not seen (one asphalt). | compiler, marking | [munich-n27](munich/munich-n27.png) |
| 4 | `r:588/r:589` loop | width 4.76 (p95 0.848) `r:589` | visible | The keep-clear box is drawn as one straight-sided quad on a bend: its border cuts across the other lane and its stripes splay. | marking | [munich-r589](munich/munich-r589.png) |
| 5 | `n:124` group, Arnulfstraße | corner 112° `r:1304>r:1306` group; corner 35.6° `r:1306>r:1304` `n:1303` | visible | A 4 m splinter of grass is left standing on the tracks inside the junction, with loose centre-line bits around it and a corner without a radius. | compiler (group surface), marking | [munich-r1304-r1306](munich/munich-r1304-r1306.png) |
| 6 | `n:670` | bulge 1.06 `n:670` | visible | The carriageway jumps about 4 m sideways where one lane layout becomes another: the west kerb and the dashes make an S. | compiler (lane block) | [munich-n670](munich/munich-n670.png) |
| 7 | `n:168` Lilli-Palmer-Straße | through far 1.123 `r:173>r:170`; through lane 2.347 `r:173>r:170` | visible | Pavement is scalloped along the kerb over the underpass, and a thin asphalt spike sticks out to the west. The through pair's `r:173` is a stub inner road: that reading is known, parked. | renderer (pavement band), compiler | [munich-n168](munich/munich-n168.png) |
| 8 | `n:734` / `n:924` bridge | overlap 7.13 `r:735/r:925`; end overlap 6.06 `r:1189/r:735` `n:734` 10.5° | visible | The deck's railings and dashes make a 2 m wave past the diverge. | compiler, renderer (railing) | [munich-r1189-r735](munich/munich-r1189-r735.png) |
| 9 | `n:212` Westendstraße | through 31.1° `r:213>r:1173` `n:212`; known: stepped crossing | visible | Between a two-way and a one-way street the kerb makes a lump on the north side and the pavement is cut off. | compiler (junction polygon) | [munich-n212](munich/munich-n212.png) |
| 10 | `n:305` Donnersbergerbrücke | acute approach 12° | visible | The bridge's railings stop for 15 m or more at the merge and its east edge swings 2 m. | renderer (railing), compiler | [munich-n305](munich/munich-n305.png) |
| 11 | `r:553` / `n:549` | width 4.954 (p95 3.635) `r:553`; corner 93° `r:551>r:579` `n:549`; gap 0.037 `r:552/r:553` | minor | The end cap of a courtyard way makes a bulb over the building, with a kink where it starts. | compiler | munich-r553 |
| 12 | `n:257` tunnel `r:259`/`r:694`, `r:1030`/`r:416` | overlap 70.38 `r:259/r:694`; lane overlap 67.68 `r:259/r:694` `n:257`; known: `r:259/r:694`; overlap 15.81 `r:1030/r:416`; lane overlap 14.51 `r:1030/r:416` `n:320` | minor | The overlapping tunnel carriageways show only as a darker strip in the see-through tunnel; the tangle round it is real decks. | importer | munich-r259-r694 |
| 13 | `n:294` Westendstraße | through far 0.53 `r:301>r:296` | minor | The north kerb steps in by about 2 m over 5 m where the approach loses a lane. | compiler | munich-n294 |
| 14 | `n:366` Marsstraße | through near 3.655 `r:480>r:713`; through lane 4.057 `r:480>r:713`; acute approach 37°, stop line 11.6 m out | minor | The east crossing's dashes are wavy; Marsstraße's stop line lies far back, but the wide mouth is real. | compiler (acute arm), marking | munich-n366 |
| 15 | `n:823` Marsstraße/Weiglstraße | known: through near | minor | The west arm meets in a funnel with a needle tip and the median end is cut square; no through-edge error is seen. | compiler | munich-n823 |
| 16 | `n:854` | nose 101.1° `r:857>r:855` `n:854` | minor | A 2 m splinter is left as an island in a turning loop. | compiler | munich-n854 |
| 17 | `n:838` `r:875`>`r:839` | nose 84° `r:875>r:839` `n:838`; known: kerb kink `r:875>r:839` | minor | A 0.5 m nick in the inner kerb of the bend. | compiler | munich-n838 |
| 18 | `n:201` Trappentreustraße | end overlap 14.86 `r:1275/r:730` `n:201` 9.2°; bulge 1.63 `n:201` | minor | The lane lines kink and the kerb swells where the ramp joins. | compiler | munich-r1275-r730 |
| 19 | `n:180` Westendstraße | corner 55.9° `r:762>r:181` `n:180` | minor | The east arm is 2 m narrower: the far kerb makes a soft S. | compiler | munich-n180 |
| 20 | `n:817` | through far 0.318 `r:824>r:819` | minor | The far kerb swells by about 0.5 m opposite the side street. | compiler | munich-n817 |
| 21 | `n:208` Trappentreustraße | through near 0.407 `r:844>r:255` | minor | The pavement ends are cut diagonally where the street widens over the tunnel. | renderer (pavement band) | munich-n208 |
| 22 | `n:40` Klarastraße | bulge 0.56 `n:40` | minor | Two-way to one-way: the kerb steps in within 4 m. | compiler | munich-n40 |
| 23 | `n:2083` / `n:2086` parking loop | through far 4.116 `r:2084>r:2092`; through lane 2.981 `r:2084>r:2092`; through far 3.728 `r:2138>r:2089`; through lane 2.838 `r:2138>r:2089` | minor | Two loose dashes lie in the mouth of the lot's ring; the ring itself is fine. | compiler, marking | munich-n2083 |
| 24 | `n:1089`, `n:1091`, `n:1096`, `n:1098` | degree two, arms 3; known: coincident service | minor | Ends of parking-bay lines stick out over the asphalt at the mouths; the junctions look right and no overlap is seen. | marking | munich-n1089 |
| 25 | `n:2073` | corner 32.4° `r:2117>r:2074` `n:2073` | minor | A kink in the kerb and a white splinter beside the bridge's deck. | compiler | munich-sc04 |
| 26 | `n:376` group | corner 32.2° `r:623>r:1248` `n:376` | minor | Two opposite corners without a radius. | compiler | munich-sc05 |
| 27 | `n:108` group, Guldeinstraße | corner 30.7° `r:1134>r:1131` `n:108` | minor | Corners without a radius. | compiler | munich-sc07 |
| 28 | `n:215` | corner 30.4° `r:1068>r:220` `n:215` | minor | A 10 m stub beside the street's own end cap. | compiler | munich-sc09 |
| 29 | `r:2084/r:2085`, `r:2090` | gap 0.035 `r:2084/r:2085`; marking 0.008 `r:2085`; marking 0.006 `r:2090` | mapped data | The loop is mapped as a polygon and drawn as one. | mapped data | munich-r2084-r2085 |
| 30 | `r:1001` | gap 0.015 `r:1001/r:1002`; marking 0.006 `r:1001` | mapped data | Two mapped vertices show as kinks in a service way. | mapped data | munich-r1001-r1002 |
| 31 | `r:600`, `r:601` | width 4.983 (p95 3.981) `r:600`; corner 65.1° `r:609>r:574` group | not visible | A wide, smooth hairpin; the corner at `n:573` is hidden between buildings. |  | munich-r600 |
| 32 | `r:2104` | width 4.923 (p95 0.857) `r:2104` | not visible | Looks right. |  | munich-r2104 |
| 33 | `r:2114` | width 4.76 (p95 0.551) `r:2114`; marking 0.006 `r:2114`; gap 0.03 `r:2113/r:2114` | not visible | Looks right. |  | munich-r2114 |
| 34 | `r:1264/r:1265` | gap 0.062 `r:1264/r:1265` | not visible | Looks right. |  | munich-r1264-r1265 |
| 35 | `n:650` | through near 0.857 `r:651>r:715` | not visible | Looks right. |  | munich-n650 |
| 36 | `n:771` | through near 0.283 `r:2152>r:1198` | not visible | Looks right. |  | munich-n771 |
| 37 | `n:726` | bulge 2.06 `n:726` | not visible | Looks right. |  | munich-n726 |
| 38 | `n:19` / `n:624` Kiliansplatz | join 0.315 `r:627#0`>`r:21#0`; known: join; join 0.307 `r:625#0`>`r:627#0` | not visible | A 0.3 m join step cannot be seen in the bend. |  | munich-n19 |
| 39 | `n:1051` | join 0.076 `r:1057#0`>`r:1053#0` | not visible | Looks right. |  | munich-n1051 |
| 40 | `n:740` | join 0.055 `r:746#0`>`r:1263#0` | not visible | Looks right. |  | munich-n740 |
| 41 | `r:36` | marking 0.011 `r:36` | not visible | Looks right. |  | munich-r36 |
| 42 | `n:2102` | degree two, arms 3 | not visible | Looks right. |  | munich-n2102 |
| 43 | void `r:1279/r:724` | void 1162.65 max 8.61 len 178.5 `r:1279/r:724` | not visible | Tram track between the carriageways (real). |  | munich-r1279-r724 |
| 44 | void `r:476/r:978` | void 1009.64 max 9.97 len 113.5 `r:476/r:978` | not visible | Tram track (real). |  | munich-r476-r978 |
| 45 | void `r:1354/r:981` | void 817.72 max 9.05 len 144 `r:1354/r:981` | not visible | Tram track (real); one rail runs on the road's asphalt edge. |  | munich-r1354-r981 |
| 46 | void `r:392/r:402` | void 772.41 max 8.82 len 94.5 `r:392/r:402` | not visible | Grass tram track (real). |  | munich-r392-r402 |
| 47 | void `r:644/r:964` | void 702.22 max 6.67 len 126.5 `r:644/r:964` | not visible | Tram track (real); one rail runs on the road's asphalt edge. |  | munich-r644-r964 |
| 48 | `n:440` | known: coincident service | not visible | One asphalt; nothing drawn twice. |  | munich-n440 |
| 49 | `n:570` | known: coincident service | not visible | One asphalt; nothing drawn twice. |  | munich-n570 |
| 50 | `n:894` | known: coincident service | not visible | Nothing drawn twice. |  | munich-n894 |
| 51 | `r:414` Astallerstraße | stepped crossing 0.50 m (own count) | not visible | Painted nothing there. |  | munich-r414 |

Other sharp corners, looked at and right: `n:938`. (`n:2102` and the rest of `n:124`'s group are in the table.)

## Freiburg

| # | Place | Measure and value | Verdict | What looks wrong | Class | Image |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | `n:651` group, Schnewlinstraße (J2) | known: lobes; through lane 1.73 `r:663>r:2237`; through 124.8° `r:795>r:647` group; through 102.3° `r:1222>r:2155` group | visible | The whole group is lobed: kerbs bulge 2 to 3 m on both sides, all dividers swing in an S, and a 10 m splinter lies in the middle. Plain at 120 m. | compiler (group surface, short inner roads), marking | [freiburg-n651](freiburg/freiburg-n651.png) |
| 2 | `n:289` / `n:430` Greiffeneggbrücke (J3) | known: J3; lane overlap 17.03 `r:1364/r:433` `n:289`; end overlap 17.24 `r:1364/r:433` `n:430` 16.6°; overlap 8.06 `r:2129/r:291`; lane overlap 7.97 `r:2129/r:291` `n:2110` | visible | The acute side road still lies on the main road: crossing pieces at three angles among the arrows, lane lines through them, and two loose railing pieces on the asphalt. | compiler (acute arm), marking, renderer (railing) | [freiburg-r1364-r433](freiburg/freiburg-r1364-r433.png) |
| 3 | `n:717` group, Schnewlinstraße | join 1.704 `r:718#0`>`r:838#0`; known: join; marking 0.08 `r:838`; corner 161.1° `r:838>r:719` group; through 79.3° `r:391>r:838` group | visible | The carriageway jumps 2 m sideways: a stepped kerb on the west, lumps on the east, dividers that end in hooks and a corner without radius. | compiler (lane block), marking | [freiburg-n717](freiburg/freiburg-n717.png) |
| 4 | `n:744` group, Stefan-Meier-Straße `r:1179` | nose 148.6° `r:1177>r:1078` group; known: width | visible | The west kerb is wavy and the dividers swing by a lane width; the carriageway's drawn width cannot be judged without imagery. | compiler (group surface), marking | [freiburg-r1177-r1078](freiburg/freiburg-r1177-r1078.png) |
| 5 | `n:1152/n:1169` group, Bismarckallee | through 87.2° `r:1171>r:1174` group | visible | Dividers fan out, the kerb has a hook and the median is a 20 m needle. | compiler, marking | [freiburg-r1171-r1174](freiburg/freiburg-r1171-r1174.png) |
| 6 | `n:1172` group, Bismarckallee/Rosastraße | nose 90.5° `r:1262>r:2241` `n:1172` | visible | The two carriageways' dividers swing by a lane width, one ends in a hook, and a needle median starts in mid-road. | compiler (group surface), marking | [freiburg-sc13](freiburg/freiburg-sc13.png) |
| 7 | `n:1146` Friedrichstraße | known: J3; width 10.49 (p95 9.934) `r:1175` | visible | The north kerb makes two waves, and the dashes break and bend where two lanes become five. | compiler (several lanes gained at once) | [freiburg-n1146](freiburg/freiburg-n1146.png) |
| 8 | `n:1234` group, Bismarckallee | through lane 1.707  | visible | The side road joins in a hook of three corners with a lumpy end, and the noses beside it are blunt. | compiler | [freiburg-n1234](freiburg/freiburg-n1234.png) |
| 9 | `n:413` Schnewlinstraße | through 76.1° `r:417>r:414` `n:413` | visible | A 3 m blob on the east kerb and a stepped west kerb. | compiler | [freiburg-n413](freiburg/freiburg-n413.png) |
| 10 | `n:799` group, Wilhelmstraße | join 0.355 `r:1899#1`>`r:802#1`; marking 0.006 `r:802` | visible | Both kerbs of Wilhelmstraße are lumpy where the carriageways join; the dashes slant. | compiler | freiburg-n799 |
| 11 | `n:1713` / `n:2159` Kronenbrücke | degree two, arms 2; known: plain as junction | visible | The stop line is bent in two, the kerb has a wedge and the bridge railings run into the junction. | compiler (acute lanes), renderer (railing) | [freiburg-n1713](freiburg/freiburg-n1713.png) |
| 12 | `n:18` / `n:39` / `n:44` Kaiser-Joseph-Straße | known: `r:1055/r:1337`; through near 0.243 `r:1285>r:1059` | visible | Stop lines cross at an angle on the tracks, a railing piece stands on the road, and the west arm's crossing is two pieces 1.5 m apart among the stop lines. | compiler, marking, renderer (railing) | freiburg-n18 |
| 13 | `n:403` / `n:404` Bismarckallee | known: stepped crossing; known: `r:405/r:460` | visible | At the slip road the kerb makes a 3 m hook, the outer divider ends in a corner and the median is a needle; the 5.6 m² overlap itself is one asphalt. | compiler, marking | freiburg-n403 |
| 14 | `n:303/n:468` group, Bismarckallee | fold `r:1563#0`: back 0 m, 1 cusp; marking 0.224 `r:1563` | visible | Loose dashes and hooks lie in the group and the kerb has a nub. | marking, compiler | freiburg-r1563 |
| 15 | `n:900` / `n:94` Dreisam-/Luisenstraße | join 0.39 `r:901#1`>`r:1381#0`; known: J3; lane overlap 11.25 `r:1381/r:2083` `n:900`; known: stepped crossing | visible | The crossing is cut in two at different angles, the island is a splinter, a pavement strip lies in the lane and Luisenstraße's stop line floats inside the junction. | compiler (acute arm), marking | freiburg-n900 |
| 16 | `n:1132` Bismarckallee | through far 0.957 `r:1479>r:1478`; lane overlap 7.92 `r:1560/r:1562` `n:1256` | visible | Two short stop lines at odd angles, two crossing scraps and a pavement strip lie in the carriageway. | compiler (inner links), marking | freiburg-n1132 |
| 17 | `r:2192` dead end | width 3.078 (p95 0.894) `r:2192`; gap 0.01 `r:2192/r:2193` | visible | The keep-clear box is a straight quad on a bend: its border runs outside the road. | marking | freiburg-r2192 |
| 18 | `r:1014` | marking 0.005 `r:1014` | visible | The same: border lines leave the road at the bend. | marking | freiburg-r1014 |
| 19 | `n:607` bus station | bulge 0.63 `n:607` | visible | Two keep-clear boxes on the bend overlap and cross. | marking | freiburg-n607 |
| 20 | `r:2910`; `r:2180/r:2847` Faulerstraße | width 3.257 (p95 1.075) `r:2910`; overlap 1.81 `r:2180/r:2847`; overlap 1.44 `r:2180/r:2846` | visible | A lot aisle's round end is painted over the street's keep-clear box and leaves teeth. | importer (lot aisle), renderer order | freiburg-r2910 |
| 21 | `n:2168` Kronen-/Schreiberstraße | join 0.482 `r:2169#0`>`r:2170#0` | visible | The splitter is a ragged 12 m strip with a pinched kerb beside it. | compiler | freiburg-n2168 |
| 22 | `n:1310` / `n:1313` Dreisamstraße (S5) | through lane 1.72 `r:1314>r:1315`; known: S5 dividers | visible | The dividers shift by part of a lane at each node and the kerbs wave. | compiler (chained gains) | freiburg-n1313 |
| 23 | `n:1787` Friedrichring | through far 1.335 `r:1937>r:1789` | visible | An 8 m U-turn link carries a stop line, a crossing and a centre line, drawn across each other. | compiler (inner link), marking | freiburg-n1787 |
| 24 | `n:14` Friedrichstraße | through near 1.499 `r:1305>r:16`; acute approach, stop 14.1 m out | visible | A short stop line at 45 degrees floats in the middle of Friedrichstraße. | compiler (inner link) | freiburg-n14 |
| 25 | `n:108` Belfortstraße | through far 1.778 `r:344>r:110`; through lane 1.576 `r:344>r:110`; known: B43 | visible | The through street jumps about 4 m sideways across the side street's mouth. | compiler (B43) | freiburg-n108 |
| 26 | `n:1232` group, Bismarckallee | bulge 3.75 group | visible | Two kerb steps of 1 to 2 m on one carriageway. | compiler | freiburg-n1232g |
| 27 | `n:1584` Rotteckring | join 0.5 `r:1690#0`>`r:1586#0`; void 537.63 max 7.51 len 89.5 `r:1568/r:1690` | visible | The carriageway widens by 0.5 m on both sides in one square step; the void beside it is tram track (real). | importer (width tags) | freiburg-n1584 |
| 28 | `n:776` group | through far 0.965 `r:831>r:777`; corner 145.3° `r:836>r:838` group | visible | The west kerb makes a 2 m spur between two arms. The pair's roads are stub inner roads: the lane-block side is known, parked. | compiler | freiburg-n776 |
| 29 | `n:361` Faulerstraße | bulge 0.88 `n:361` | minor | Two-way to one-way: the kerb steps in within 4 m. | compiler | freiburg-n361 |
| 30 | `n:1555` | bulge 0.69 `n:1555` | minor | A lump where the street narrows; the stop line on the tracks is real. | compiler | freiburg-n1555 |
| 31 | `n:23` Leopoldring | through near 1.441 `r:1414>r:25` | minor | The median tips are ragged and a U-turn link's centre line lies loose. | compiler, marking | freiburg-n23 |
| 32 | `n:1130` Leopoldring | known: join | minor | A nub in the kerb and a pavement strip in the lane; the 0.25 m join is not seen. | compiler | freiburg-n1130 |
| 33 | `n:552` Schlossbergring | known: stepped crossing | minor | The crossing is slightly wavy and the mouth's corners are square. | marking, compiler | freiburg-n552 |
| 34 | `n:11` / `n:66` Wallstraße | through near 0.286 `r:12>r:1066`; corner 135.4° `r:2108>r:67` `n:66` | minor | The slip road's zebra is two half rows. | marking | freiburg-n11 |
| 35 | `n:710` Greiffeneggring | through lane 1.744 `r:711>r:1359` | minor | A lump in the island's kerb. | compiler | freiburg-n710 |
| 36 | `n:128` | corner 166.3° `r:872>r:130` `n:128` | minor | A nub at the tip of the acute loop. | compiler | freiburg-n128 |
| 37 | `n:182` | degree two, arms 2; known: plain as junction | minor | The street is mapped with a 70 degree kink; its inside is drawn with a notch. | mapped data, compiler | freiburg-n182 |
| 38 | `n:473` / `n:1147` Friedrichstraße | known: swinging dividers; known: Hbf crossings | minor | The four dividers bend by 1 to 2 m before the stop line; the north corner has no radius. | compiler, marking | freiburg-n473 |
| 39 | `n:211` / `n:1139` (Hbf box) | known: Hbf crossings | minor | The zebras are drawn (they were missing); at `n:1139` the centre line runs over the bars. | marking | freiburg-n211 |
| 40 | `r:2127` | marking 0.005 `r:2127` | minor | Two nubs where the curbs meet the road edge. | compiler | freiburg-r2127 |
| 41 | `n:214` group, Friedrichstraße | nose 165.2° `r:674>r:2219` group; nose 127.5° `r:729>r:676` group | minor | No nose there at all; the pavement bands end in steps. | renderer (pavement band) | freiburg-r674-r2219 |
| 42 | `n:889` / `n:37` Kaiser-Joseph-Straße (J3) | known: J3; overlap 0.25 `r:38/r:891`; lane overlap 7.78 `r:1322/r:891` `n:37`; end overlap 7.87 `r:1322/r:891` `n:889` 16.7° | minor | The acute overlap lies under the tram tracks and is not seen; the pavement ends in steps. | renderer (pavement band) | freiburg-n889 |
| 43 | `r:261` Zur Unterführung | known: width | minor | The keep-clear box lies across a swinging lane; the width cannot be judged without imagery. | marking | freiburg-r261 |
| 44 | `n:255` group, Friedrichstraße | nose 135.4° `r:16>r:258` group | minor | No nose; a nub at the side street's corner. | compiler | freiburg-r16-r258 |
| 45 | `n:899` Dreisamstraße | acute approach, stop 13.4 m out | minor | The crossing bends round an acute arm. | compiler, marking | freiburg-n899 |
| 46 | `n:1093` Raustraße | bulge 1.31 `n:1093`; degree two, arms 3 | minor | The street widens with a notch on each side and one bent dash. | compiler | freiburg-n1093 |
| 47 | `n:364` / `n:300`, Bismarckallee | corner 79.5° `r:411>r:2226` `n:364` | minor | A stop line and a centre line of a 5 m link stand as a loose L in the carriageway; the island ends are cut square. | compiler (inner link), marking | freiburg-sc17 |
| 48 | `n:1123` group, Holzmarkt | corner 59.5° `r:1424>r:1124` `n:1123` | minor | Nubs in the kerb beside the tram track. | compiler | freiburg-sc27 |
| 49 | `n:357` | corner 40.9° `r:359>r:1700` `n:357` | minor | A fan of lines under the rail bridge's path. | marking | freiburg-sc48 |
| 50 | `n:2228` Bismarckallee | corner 37.9° `r:2231>r:2229` `n:2228` | minor | The median ends in a cut face, not a nose. | compiler | freiburg-sc52 |
| 51 | `n:1457` | corner 135.3° `r:1636>r:1458` `n:1457` | minor | A nub at the outside of a bend. | compiler | freiburg-sc01 |
| 52 | `r:1590` Rotteckring | known: width | unclear | The width needs imagery. | data | freiburg-r1590 |
| 53 | `r:225/r:226` promenade | known: width | unclear | The width needs imagery. | data | freiburg-r225 |
| 54 | `r:1251/r:2215` Bismarckallee | known: width | unclear | The width needs imagery; the double line opening to a median looks right. | data | freiburg-r1251 |
| 55 | `n:1784` | through far 1.202 `r:1789>r:1935` | known, parked | The pair's `r:1935` is a stub inner road. |  | freiburg-n1784 |
| 56 | `n:828` | stepped crossing 8.75 m (own count) | known, parked | The stepped crossing is on stub `r:833` and is not painted; only its signal heads show. |  | freiburg-n828 |
| 57 | `r:1463` | width 4.764 (p95 2.666) `r:1463` | not visible | Looks right. |  | freiburg-r1463 |
| 58 | `r:1942` | width 4.172 (p95 0.274) `r:1942` | not visible | A tunnel ramp's hairpin. |  | freiburg-r1942 |
| 59 | `r:1795/r:1796` | gap 0.015 `r:1795/r:1796` | not visible | Looks right. |  | freiburg-r1795-r1796 |
| 60 | `r:351/r:352` | gap 0.009 `r:351/r:352` | not visible | Looks right. |  | freiburg-r351-r352 |
| 61 | `r:1401/r:1402` | gap 0.008 `r:1401/r:1402` | not visible | Looks right. |  | freiburg-r1401-r1402 |
| 62 | `r:807/r:808` | gap 0.008 `r:807/r:808` | not visible | Looks right. |  | freiburg-r807-r808 |
| 63 | `r:1185` | fold `r:1185#4`: back 1.461 m, 1 cusp | not visible | Under the group surface; the fold is not drawn. |  | freiburg-r1185 |
| 64 | `n:768` | through near 0.376 `r:1277>r:770` | not visible | Looks right. |  | freiburg-n768 |
| 65 | `r:725/r:729` | overlap 0.25 `r:725/r:729` | not visible | Looks right. |  | freiburg-r725-r729 |
| 66 | `n:1281` | end overlap 0.19 `r:1577/r:1581` `n:1281` 19.6° | not visible | The roads end at the extract edge. |  | freiburg-r1577-r1581 |
| 67 | `n:1349` group | corner 148.7° `r:2141>r:1826` group | not visible | An acute mouth. |  | freiburg-r2141-r1826 |
| 68 | `n:1303` group | nose 134° `r:2199>r:2211` group | not visible | No nose there. |  | freiburg-r2199-r2211 |
| 69 | void `r:2175/r:2176` | void 462.54 max 6.86 len 74.5 `r:2175/r:2176` | not visible | Grass tram track (real). |  | freiburg-r2175-r2176 |
| 70 | void `r:2177/r:681` | void 462.4 max 6.65 len 77 `r:2177/r:681` | not visible | Grass tram track (real). |  | freiburg-r2177-r681 |
| 71 | void `r:1262/r:2241` | void 426.86 max 6.61 len 76.5 `r:1262/r:2241` | not visible | A real island. |  | freiburg-r1262-r2241 |
| 72 | void `r:35/r:38` | void 381.62 max 7.59 len 58.5 `r:35/r:38` | not visible | Tram stop (real). |  | freiburg-r35-r38 |
| 73 | `n:1095` | degree two, arms 3 | not visible | Looks right. |  | freiburg-n1095 |

Other sharp corners and noses, looked at and right (an acute mouth, a real island, or nothing there): `n:1`, `n:65`,
`n:68`, `n:131`, `n:133`, `n:165`, `n:210`, `n:254`, `n:407`, `n:421`, `n:444`, `n:480`, `n:501`, `n:703`,
`n:804`, `n:909`, `n:1117`/`n:560`, `n:1154`, `n:1287`, `n:2848`. Those at the groups of `n:303`, `n:364`, `n:404`,
`n:640`, `n:717`, `n:1172`, `n:1234`, `n:2159`, `n:2168` and `n:2236` are in the table.

## Sindelfingen

| # | Place | Measure and value | Verdict | What looks wrong | Class | Image |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | `n:967` to `n:364` Daimlerwerk Tor 5 | through lane 7.483 `r:1058>r:1060`; join 0.254 `r:968#0`>`r:1090#0`; join 0.131 `r:595#0`>`r:1058#0` | visible | One lane opens to four in 8 m: the arrows and dividers fan out by 60 degrees and overlap, and the kerb sweeps round them. Plain at 100 m. | compiler (several lanes gained at once), marking | [sindelfingen-n364](sindelfingen/sindelfingen-n364.png) |
| 2 | `n:1028` `r:1029`/`r:1178` (J6) | known: J6 `r:1029/r:1178`; lane overlap 212.79 `r:1029/r:1178` `n:1028` | visible | Two parallel ways overlap for 70 m: a pavement splinter and converging lines lie in the asphalt and the kerb has a lump. | importer (two ways on each other) | [sindelfingen-r1029-r1178](sindelfingen/sindelfingen-r1029-r1178.png) |
| 3 | `n:294` `r:296`, `r:299` | nose 167.8° `r:1198>r:298` `n:294` | visible | Two lot aisles' round ends are painted over the keep-clear boxes, leaving teeth; a pavement strip lies between two acute arms. | importer (lot aisles), renderer order | [sindelfingen-n294](sindelfingen/sindelfingen-n294.png) |
| 4 | `n:512` `r:515` | through near 0.349 `r:513>r:515`; acute approach, stop 10.2 m out | visible | The same along `r:515`: one aisle after another erases part of the hatching. | importer (lot aisles), renderer order | [sindelfingen-n512](sindelfingen/sindelfingen-n512.png) |
| 5 | `n:926` `r:927`/`r:997` | overlap 96.56 `r:927/r:997`; lane overlap 95.39 `r:927/r:997` `n:926` | visible | A dead-end way overlaps the road for its whole length and ends in a cap with a spike. | importer (way beside another), compiler (dead end) | [sindelfingen-r927-r997](sindelfingen/sindelfingen-r927-r997.png) |
| 6 | `n:910` / `n:1047` Benzstraße | join 0.155 `r:1049#0`>`r:912#0` | visible | Two arrows are drawn on each other, the link's corners have nubs and steps, and the stub's cap has a spike. | compiler, marking | [sindelfingen-n910](sindelfingen/sindelfingen-n910.png) |
| 7 | `n:87` | corner 175.4° `r:645>r:88` `n:87` | visible | The west kerb is a row of steps, a square notch and a lump. | compiler | [sindelfingen-n87](sindelfingen/sindelfingen-n87.png) |
| 8 | `n:433` `r:435`/`r:1004`; `n:10` `r:13`/`r:439` | width 6.279 (p95 3.806) `r:435`; lane overlap 22.47 `r:13/r:439` `n:10`; end overlap 22.47 `r:13/r:439` `n:10` 6.3° | visible | Where two one-way ways part at 6 to 8 degrees, a pavement strip lies in the asphalt and the kerb steps at its end. | renderer (pavement band), importer | [sindelfingen-r435](sindelfingen/sindelfingen-r435.png) |
| 9 | `n:741` group | nose 55.6° `r:971>r:1156` `n:741` | visible | Pavement scraps and broken railing pieces lie along the split and on the asphalt. | renderer (pavement band, railing) | [sindelfingen-sc03](sindelfingen/sindelfingen-sc03.png) |
| 10 | `n:453` Daimlerwerk Tor 5 | through lane 2.82  | visible | Median ends with nubs and square notches and a lumpy south corner. | compiler | [sindelfingen-n453](sindelfingen/sindelfingen-n453.png) |
| 11 | `n:554` Daimlerwerk Tor 18 | corner 88.9° `r:1223>r:1221` `n:554` | visible | Ways of 1 to 2 m make bulbs with torn pavement; at the extract's north edge, so part is the cut. | compiler (short roads), renderer (pavement band) | sindelfingen-n554 |
| 12 | `n:78` / `n:158` / `n:573` | overlap 19.69 `r:1061/r:966`; overlap 4.75 `r:965/r:975`; overlap 7.19 `r:1055/r:80`; known: crossing carriageways | minor | Two sets of dashes and a stray centre line lie over each other; the carriageways themselves do not look crossed. | importer (parallel ways), marking | sindelfingen-r1061-r966 |
| 13 | `n:472` `r:1228`/`r:140` | overlap 42.94 `r:1228/r:140`; lane overlap 42.21 `r:1228/r:140` `n:472` | minor | The median's pavement covers an overlapping lane: one faint line shows through. | renderer (pavement band), importer | sindelfingen-r1228-r140 |
| 14 | `n:12` / `n:436` | corner 137.9° `r:437>r:13` `n:12`; corner 113.8° `r:437>r:444` `n:436` | minor | Nubs at the link's ends and pavement cut off on the south. | compiler (short cross link) | sindelfingen-n12 |
| 15 | `r:873/r:874` Benzstraße | gap 0.37 `r:873/r:874`; known: gap; known: gap `r:873/r:874` | minor | The centre line doubles and opens by 0.4 m for 25 m, then kinks. | compiler | sindelfingen-r873-r874 |
| 16 | `n:867` Benzstraße | nose 156.9° `r:1065>r:871` `n:867` | minor | The median's pavement tip is ragged; a kerb nub north-east. | renderer (pavement band), compiler | sindelfingen-n867 |
| 17 | `n:580` / `n:581` | nose 90° `r:582>r:583` `n:581`; void 111.85 max 3.54 len 62 `r:582/r:583` | minor | The island between the two directions starts with a blunt square face. | compiler | sindelfingen-n581 |
| 18 | `n:1535` / `r:1538` | nose 133.9° `r:1538>r:1537` `n:1535`; known: cusp | minor | The centre line breaks into bits on the bend. | marking | sindelfingen-n1535 |
| 19 | `n:1157` / `n:1161` | end overlap 51.11 `r:1159/r:1170` `n:1157` 8.1° | minor | A 2 m triangle is left as an island between three ways; the 51 m² overlap is one asphalt. | compiler | sindelfingen-r1159-r1170 |
| 20 | `n:306` | through far 1.726 `r:310>r:313` | minor | The through street makes a 1.5 m S across the side street. | compiler | sindelfingen-n306 |
| 21 | `n:156` | through far 3.056 `r:157>r:520`; through lane 2.916 `r:157>r:520` | minor | The south kerb bows out at the link and the pavement breaks off. | compiler | sindelfingen-n156 |
| 22 | `n:522` | through near 0.524 `r:526>r:524` | minor | A pavement tongue lies between two touching roads. | renderer (pavement band) | sindelfingen-n522 |
| 23 | `n:371` Benzstraße | through near 0.292 `r:428>r:888` | minor | A nick in the kerb at the mouth. | compiler | sindelfingen-n371 |
| 24 | `r:1080/r:1088`, `r:1082` | gap 0.016 `r:1080/r:1088`; gap 0.015 `r:1081/r:1082`; marking 0.005 `r:1082` | minor | A stripe leaves its box and the island's pavement ends are ragged. | marking, renderer (pavement band) | sindelfingen-r1080-r1088 |
| 25 | `r:667` | marking 0.006 `r:667` | minor | A pavement splinter between the double lines. | marking | sindelfingen-r667 |
| 26 | `n:587` | through lane 2.448 `r:591>r:1033` | minor | The centre line kinks at the node. | marking | sindelfingen-n587 |
| 27 | `n:915`; void `r:412/r:461` | corner 109.2° `r:999>r:917` `n:915`; void 205.97 max 4.77 len 49.5 `r:412/r:461` | minor | At the extract edge, the road ends have a spike on their caps; the void is the real median. | compiler (dead end) | sindelfingen-n915 |
| 28 | `n:918` | lane overlap 21.66 `r:920/r:997` `n:918`; end overlap 21.66 `r:920/r:997` `n:918` 12.4°; join 3 `r:1000#1`>`r:920#0` | minor | The dash jumps where the ramp joins; the 3 m join is a real merge. | marking | sindelfingen-r920-r997 |
| 29 | `n:440` | nose 173.3° `r:740>r:442` `n:440` | minor | A pavement strip ends square between the carriageways; no bad nose. | renderer (pavement band) | sindelfingen-n440 |
| 30 | `n:443` | acute approach, stop 10.4 m out | minor | The merge swells by about 1 m; no stop line is drawn. | compiler (acute) | sindelfingen-n443 |
| 31 | `n:139` group | nose 73.2° `r:182>r:178` `n:139` | minor | A pavement tongue lies between two touching roads. | renderer (pavement band) | sindelfingen-sc02 |
| 32 | `n:924` | corner 47.7° `r:925>r:1020` `n:924` | minor | Two edge lines run into the mouth. | marking | sindelfingen-sc04 |
| 33 | `n:355` | corner 30.4° `r:359>r:732` `n:355` | minor | A 4 m stub with corners without a radius. | compiler | sindelfingen-sc18 |
| 34 | `n:198` | through far 2.432 `r:203>r:200` | known, parked | The pair's `r:203` is a stub inner road; nothing is seen. |  | sindelfingen-n198 |
| 35 | `n:241` / `n:846` | through far 1.879 `r:849>r:851`; join 0.087 `r:851#0`>`r:847#0` | known, parked | The pair's `r:851` is a stub inner road; nothing is seen. |  | sindelfingen-n241 |
| 36 | `r:597` | marking 0.008 `r:597` | not visible | Grey specks beside a centre line at the left edge only. |  | sindelfingen-r597 |
| 37 | `r:1695` | width 4.723 (p95 2.104) `r:1695` | not visible | Looks right. |  | sindelfingen-r1695 |
| 38 | `r:1576` | width 4.624 (p95 0.6) `r:1576` | not visible | Looks right. |  | sindelfingen-r1576 |
| 39 | `r:1521` | width 4.569 (p95 0.897) `r:1521` | not visible | Looks right. |  | sindelfingen-r1521 |
| 40 | `r:1133` | width 4.538 (p95 1.399) `r:1133` | not visible | Looks right. |  | sindelfingen-r1133 |
| 41 | `r:175/r:176` | gap 0.028 `r:175/r:176` | not visible | Looks right. |  | sindelfingen-r175-r176 |
| 42 | `r:28/r:29`, `n:27` | gap 0.017 `r:28/r:29`; marking 0.007 `r:28`; degree two, arms 3 | not visible | Looks right. |  | sindelfingen-r28-r29 |
| 43 | `r:1541` | fold `r:1541#0`: back 0 m, 1 cusp; known: cusp | not visible | The cusp is under the junction. |  | sindelfingen-r1541 |
| 44 | `n:1115` | through far 1.628 `r:1121>r:1117` | not visible | Looks right. |  | sindelfingen-n1115 |
| 45 | `n:1132` | through near 0.697 `r:1133>r:1136` | not visible | Looks right. |  | sindelfingen-n1132 |
| 46 | `n:696` | through near 0.183 `r:1002>r:1003` | not visible | Looks right. |  | sindelfingen-n696 |
| 47 | `n:1675` | through lane 2.257 `r:1686>r:1683` | not visible | Looks right. |  | sindelfingen-n1675 |
| 48 | `n:1162` | end overlap 23.49 `r:1164/r:1169` `n:1162` 13.4°; bulge 9.94 `n:1162` | not visible | A smooth acute merge. |  | sindelfingen-r1164-r1169 |
| 49 | `n:7` | end overlap 21.42 `r:695/r:9` `n:7` 16° | not visible | A smooth acute merge. |  | sindelfingen-r695-r9 |
| 50 | `n:1157` | bulge 69 `n:1157` | not visible | 69 m² of bulge is a smooth acute merge. |  | sindelfingen-n1157 |
| 51 | `n:8` | bulge 12.63 `n:8`; acute approach | not visible | A smooth acute merge. |  | sindelfingen-n8 |
| 52 | `n:902` | bulge 8.06 `n:902` | not visible | A normal widening. |  | sindelfingen-n902 |
| 53 | `n:68` | bulge 2.31 `n:68` | not visible | Looks right. |  | sindelfingen-n68 |
| 54 | `r:275` | marking 0.009 `r:275` | not visible | Looks right. |  | sindelfingen-r275 |
| 55 | voids `r:1244/r:705`, `r:1244/r:1245` | void 635.53 max 5.59 len 128 `r:1244/r:705`; void 301.24 max 5.64 len 63.5 `r:1244/r:1245` | not visible | A real verge between the carriageways. |  | sindelfingen-r1244-r705 |
| 56 | `r:1252/r:545` | void 10.83 max 0.96 len 34 `r:1252/r:545`; mapped median 218.17 `r:1252/r:545` | not visible | A 81, mapped medians: closed in the log. |  | sindelfingen-r1252-r545 |
| 57 | `r:464/r:543` | mapped median 590.02 `r:464/r:543` | not visible | A 81, mapped medians: closed in the log. |  | sindelfingen-r464-r543 |
| 58 | `n:1687`, `n:1688` | degree two, arms 3 | not visible | Looks right. |  | sindelfingen-n1687 |
| 59 | `n:321`, `n:322` | degree two, arms 3 | not visible | Looks right. |  | sindelfingen-n321 |
| 60 | `r:1205` | stepped crossing 7.13 m (own count) | not visible | Not painted. |  | sindelfingen-r1205 |
| 61 | `r:69` | stepped crossing 4.75 m (own count) | not visible | Not painted. |  | sindelfingen-r69 |
| 62 | `r:664` | stepped crossing 4.71 m (own count) | not visible | Not painted. |  | sindelfingen-r664 |

Other sharp corners, looked at and right: `n:123`, `n:167`, `n:217`, `n:396`, `n:1069`, `n:1083`, `n:1102`, `n:1105`,
`n:1237`. Those at `n:134`, `n:198`, `n:241`, `n:306`, `n:1047`, `n:1161` and `n:1167` are at places in the table.

## Known problems

| City | Place | Still visible? | Does a measure see it? |
| --- | --- | --- | --- |
| Munich | `n:27` J6 ramp | yes, as bent lines, stub dashes and a crossing in pieces; the overlap is one asphalt | yes the overlap (measure 9, 32.05 m² `r:29/r:958`), no the lines and the crossing |
| Munich | `n:257` `r:259/r:694` | minor: a darker strip in the see-through tunnel | yes (70.38 and 67.68 m²; corridor total 71.4) |
| Munich | `n:19`, `n:624` | no | yes (joins 0.315, 0.307 m) |
| Munich | `n:838` | minor | yes (nose 84°) |
| Munich | 15 sharp corners | one clear place (`n:124` group); `n:376`, `n:108` minor; the others right or hidden by buildings | yes; most flagged turns are 30 to 36° and look right |
| Munich | crossings stepped over 1 m | yes at `n:647` (four pieces); also `n:635` (pieces each side). The third was not found: ids unclear | no measure; my count's only step over 1 m (2.29 m, `r:1172/r:213` at `n:212`) is not painted |
| Munich | `n:823` | minor (funnel and cut median end), no through-edge error | no: it reads 0.00 there now |
| Munich | `n:440`, `n:570`, `n:894`, `n:1091` | no, one asphalt | no lane overlap at these nodes now |
| Munich, Sindelfingen | acute approaches (B21, B26) | Munich `n:635` yes (13.4 m, V stop line); `n:366` minor (11.6 m); `n:28` and `n:305` (11.3 m) only other defects. Sindelfingen `n:443`, `n:512`, `n:8`, `n:1157`, `n:1162` (10.1 to 10.4 m): no stop line painted, no overlap seen | no measure for the stop line's distance; end overlap sees some |
| Freiburg | `n:430`/`n:289` | yes, the worst of the J3 cases | yes (17.03, end 17.24 m²), not the loose crossing pieces and railings |
| Freiburg | `n:889` | not as an overlap (under the tram tracks) | yes (7.78 m²) |
| Freiburg | `n:1146` | yes, but as a waved kerb and bent dashes; no overlap left | width 10.49 m at `r:1175` flags the spot; no measure says wave |
| Freiburg | `n:900` | yes (crossing cut in two, splinter island) | overlap 11.25 m² and join 0.39 m point at it |
| Freiburg | `n:108` | yes | yes (far 1.778, lane 1.576 m) |
| Freiburg | `r:405/r:460`, `r:1055/r:1337` | not as overlaps; both places are visible for other reasons | yes (5.6, 5.17 m²) |
| Freiburg | `n:717` | yes | yes (join 1.704 m, corner 161°) |
| Freiburg | `n:1130`, `n:1713`, `n:182` | `n:1713` yes; the others minor | joins and degree two |
| Freiburg | 60 sharp corners (and 26 noses) | all looked at; the visible ones are the groups in the table | yes, but many are acute mouths or noses where there is no median |
| Freiburg | `n:403`, `n:94`, `n:552` stepped bands | `n:403` and `n:94` visible, `n:552` minor | no measure for crossings |
| Freiburg | `r:1179`, `r:261`, `r:1590`, `r:225/226`, `r:1251/2215` widths | unclear without imagery; `r:1179`'s kerb wave is visible, the others look ordinary | no: no measure compares with the ground |
| Freiburg | Hbf box crossings | `n:211` and `n:1139` zebras are drawn now; their distance to the mapped ones was not checked, unclear | no |
| Freiburg | `n:473`, `n:651`, `n:1310` | minor; visible (worst of the city); visible at `n:1313` | `n:473` lane 0.38 m; `n:651` by two through-kerbs (125°, 102°), bulge 0; `n:1313` lane 1.72 m |
| Sindelfingen | `n:1028` J6 | yes | yes (212.79 m²) |
| Sindelfingen | `n:78` | minor: doubled dashes, no crossing carriageways (the old road ids have moved) | yes (19.69, 7.19 and 4.75 m² nearby) |
| Sindelfingen | `r:873/r:874` | minor, a doubled centre line | yes (0.37 m) |
| Sindelfingen | `r:1538#0` cusp | minor: centre-line bits at the bend | the cusp is now recorded at `r:1541#0`, where nothing shows; `r:1538` is seen only as nose `n:1535` (134°) |
| Sindelfingen | 25 sharp corners (and 9 noses) | all looked at: `n:87`, `n:741`, `n:554` and `n:910`'s stubs visible; `n:12`, `n:436`, `n:355`, `n:139` minor | yes |

## Audit misses

Seen in the close-ups, and no measure counts it (a number may point at the same spot):

1. Keep-clear boxes drawn as one straight quad on a bend, border and stripes off the lane: Munich `r:589`, Freiburg
   `r:2192`, `r:1014`, `n:607`. Marking measure 8 does not look at boxes.
2. Lot aisles ending on a street: their round ends erase keep-clear boxes. Munich `n:28`/`n:2070`, Freiburg `r:2910`,
   `r:2180/r:2847`, Sindelfingen `r:515` and `r:296`. The overlaps are 1 to 8 m² each and rank low; Sindelfingen has
   at least 20 such pairs.
3. Pavement strips left lying in the asphalt between two overlapping one-way ways, and torn pavement ends:
   Sindelfingen `n:10`, `n:433`, `n:1028`, `n:294`, `n:741`; Munich `n:168`.
4. Railing pieces on the carriageway or missing at a merge: Freiburg `n:289`, `n:18`, `n:1713`; Munich `n:305`, `n:734`.
5. Crossings in pieces at different angles: Freiburg `n:289`, `n:900`/`n:94`, `n:44`; Munich `n:635`, `n:647`.
6. Stop lines that are bent or float on an inner link: Munich `n:635`; Freiburg `n:1713`, `n:14`, `n:1132`, `n:1787`, `n:364`.
7. Lobed kerbs and swinging dividers inside a group surface: Freiburg `n:651`, `n:744`, `n:1172`, `n:413`, `n:799`.
   Bulge reads 0 there (it compares with the hull of the road ends) and the lane measure reads little.
8. Arrows on top of each other or fanned: Sindelfingen `n:910`, `n:967`.
9. Caps with a spike at dead ends and the extract edge: Sindelfingen `n:926`, `n:915`, `r:412`.

## False alarms

1. Width (1): in all three cities most of the five largest are tight hairpins whose ray hits the other side of the loop
   (Munich `r:600`, `r:2104`, `r:2114`, `r:553`; Freiburg `r:1463`, `r:1942`; Sindelfingen `r:1695`, `r:1576`, `r:1521`,
   `r:1133`). Freiburg `r:1175` and Sindelfingen `r:435` mark a real
   place; Munich `r:589` and Freiburg `r:2192` and `r:2910` are visible for another reason (boxes).
2. Gap (2) and marking (8): nothing seen except Sindelfingen `r:873/r:874` (0.37 m), Freiburg `r:1563` (0.224 m) and `r:838`
   (0.08 m). The other top entries are 6 cm or less.
3. Bulge: the largest of Sindelfingen (`n:1157`, 69 m²; `n:8`; `n:1162`; `n:902`) are smooth acute merges. Munich `n:635` is right.
4. Voids: Munich and Freiburg are tram tracks, stops or islands; Sindelfingen real verges and the A 81 medians (closed).
5. Through far/lane at parking loops and stub inner roads: Munich `n:2083`, `n:2086`; Sindelfingen `n:198`, `n:241`.
6. Corners and noses: noses where no median is (Freiburg `n:214` 165°, `n:255` 135°, `n:1303` 134°), acute mouths
   (Freiburg `n:66`, `n:909`), Munich's 30 to 36° turns, and Munich `n:573` inside buildings.
7. Overlaps (5, 9) that are one asphalt: Munich `n:27`, Freiburg `r:405/r:460`, Sindelfingen `n:1157`, `n:7`, `n:1162`.
   Degree-two nodes: none of Munich's or Sindelfingen's looks wrong.
8. Joins (7): Munich `n:19`, `n:624`, `n:1051`, `n:740`, and Sindelfingen `n:918` (3 m) are not seen.

Known, parked (TASK-368/371): the audit leaves out stubs under group surfaces; readings whose pair includes a stub inner
road are marked in the tables (Freiburg `n:1784`, `n:828`; Sindelfingen `n:198`, `n:241`). Places with a stub where
something else is visible (`n:168`, `n:776`, `n:717`, `n:651`) are judged by what is drawn.
