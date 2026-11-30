# Left-hand cities: York, London City, Heathrow (TASK-402, package 402c2)

2026-11-29, audit numbers of 402a at `15ba24cc`, pictures at `b63111d0`. Report only. Heathrow: roads and junctions only;
"airside road" marks private roads on the airfield, kept in the list because the audit counts them. Linked images are in
this folder; the others are in the shared notes folder (`402c2-shots`) under the same name.

For each city: the five largest entries of every measure (4 as far, near and lane; 9 as lanes, corridor lanes and road
ends; 12, two-arm nodes drawn as junctions, has no size, so its first five), every place under "Known problems", and the check
below: 223 close-ups, all looked at. At Heathrow, where an entry is an airside road or a 12 m cap of measure 4, some of
the next ones were added ("next landside", "below the cap"). Thirty wider pictures, and the mapped centrelines laid over the
drawn lanes, settled the large ones. A row naming several places counts each. Within a verdict, worst first. Measure 8 and the two
`OutsideM` totals were not used. Classes are guesses; none was traced in the code, except that shared OSM nodes were looked up
in the extracts and `r:1968`, `r:1973` were triangulated.

## Left-hand check (contract step 2)

Flagged: the largest entry of five different measures. Unflagged: of the nodes with an outline and at least four road
ends other than service, with through deviation (far, near, lane) at most 5 cm, join at most 2 cm, bulge 0, corners
neither sharp nor under 2 m radius, and roads in no overlap, void or fold and under 0.1 m in measure 1, five at even spacing
in node order (44 to choose from in York, 47 in London City, 61 at Heathrow).

| City | Flagged | Unflagged |
| --- | --- | --- |
| York | `r:1437` (1) visible; `n:4535` (4) not visible; `r:1955`/`r:4559` (5) visible; `n:2946`+… (6) not visible; `r:1600`/`r:940` (9) visible | `n:1112`, `n:255`, `n:342`, `n:526`, `n:822`: right |
| London City | `r:840` (1) visible; `n:2558` (4) not visible; `r:2219`/`r:3255` (5) visible; `n:94` (9 ends, 10) minor; `r:1131`/`r:2527` (9) visible | `n:152`, `n:186`, `n:392`, `n:75`: right; `n:532`: a stray tick (below) |
| Heathrow | `r:9294` (1) visible; `n:1198` (4) not visible, a cap; `r:3916`/`r:3917` (2) visible; `n:4087` (6, the largest landside) visible; `r:4242`/`r:5145` (9) visible | `n:1517`, `n:502`, `n:761`: right; `n:2853`: island footway in pieces, minor; `n:6442`: a nib on a dead end (below) |

Ten of the fifteen flagged places are visibly wrong and one is minor; no unflagged place is wrong at map scale, three
have a speck. Nothing seen is mirrored: medians, kerb returns, give-way lines (on the half of the arm that drives in) and
mini-roundabout arrows (clockwise) are on the British side, and the negative gaps of measure 2 are drawn overlaps.
**The measures can be trusted in the three cities as pointers to places, not as sizes.** Nothing that failed to show
failed because of the driving side. 2 (above 2 m), 5 and 9 nearly always point at something; 1 does above 5.2 m, with one
exception; 6 above 20 m² with one exception; 7 above 3 m, though its number is seldom what shows; 3 at Heathrow and in London City. 4, 10, 11 and 12 mostly
point at nothing.

Entries by measure over the three cities (a place counts under each measure that lists it):

| Measure | visible | minor | not visible | mapped data |
| --- | --- | --- | --- | --- |
| 1 width | 9 | 0 | 8 | 0 |
| 2 gap | 5 | 0 | 10 | 0 |
| 3 fold | 4 | 1 | 3 | 0 |
| 4 far | 3 | 3 | 15 | 0 |
| 4 lane | 4 | 4 | 7 | 0 |
| 4 near | 1 | 4 | 14 | 0 |
| 5 overlap | 10 | 1 | 1 | 0 |
| 6 bulge | 4 | 5 | 8 | 0 |
| 7 join | 5 | 4 | 6 | 0 |
| 9 corridor | 5 | 0 | 0 | 0 |
| 9 ends | 4 | 3 | 2 | 0 |
| 9 lanes | 15 | 3 | 0 | 0 |
| 10 corner | 1 | 4 | 10 | 0 |
| 11 void | 0 | 0 | 0 | 13 |
| 12 two-arm | 1 | 3 | 11 | 0 |

## York

visible 8, minor 8, not visible 31, mapped data 3, unclear 1; 51 places.

| Verdict | Place | Measure: value | What is seen | Class guess | Image |
| --- | --- | --- | --- | --- | --- |
| visible | `r:1437`/`r:1731` at `n:61` (tunnel ramps, Station Road) | 1 width: 5.304 (`r:1437`); 9 lanes: 19.68; 9 ends: 19.68 | The two one-lane ramps, mapped 5.3 m apart, are drawn swinging together 25 m before they meet, one over the other with rails and edge lines crossing; the drawn lane lies 5 m off its mapped line. | compiler | [york-w01](york/york-w01.png) |
| visible | `r:1955`, `r:13747` / `r:4559`, `r:4560` (St George's Field car park) | 5 overlap: 11.69, 10.56, 9.31; 9 lanes: 11.6 | Two service roads cross at grade with no junction: edge and centre lines of both run through the crossing. Both OSM ways list node 736342077; the city has no node there. | importer (shared node lost; one road is `lotAccess`) | [york-30](york/york-30.png) |
| visible | `r:1765`/`r:4568` (Leeman Road) | 5 overlap: 4.56 | A private access is drawn onto the main carriageway: its edge lines, a cut marking and a stop line stand in the lane. Its end `n:4567` is OSM node 760466116 of Leeman Road's own way, but Leeman Road is not split there. | importer (`lotAccess`) | [york-34](york/york-34.png) |
| visible | `r:1187`/`r:221` at `n:219` | 9 lanes: 17.58 | Two one-lane service roads merge at a flat angle; the edge lines of each run on across the other for 15 m. | compiler or renderer | [york-47](york/york-47.png) |
| visible | `n:1436` (north end of the same ramps) | 12 two-arm: 3 arms | The surface road is drawn over the tunnel ramps as an opaque wedge; the ramp kinks, its rails stop and a grey sliver lies beside it. | renderer (levels), compiler (kink) | [york-63](york/york-63.png) |
| visible | `r:1716`/`r:3536` (Fewster Way into Fishergate) | 5 overlap: 9.06 | Fewster Way runs on over the main carriageway: its give-way line and sign stand in Fishergate's lane, with a knife-sharp nose behind. | compiler (acute approach) | [york-33](york/york-33.png) |
| visible | `r:1600`/`r:940` at `n:938` (Station Road, Station Rise) | 9 lanes: 20.35 | The stop line is drawn skew through a line of the signal crossing; the overlap itself does not show. | compiler | [york-45](york/york-45.png) |
| visible | `n:270` (St Saviourgate, `r:2301` layer 1) | 10 corner: 145.5 | The parapets of a service road one layer up run on into the junction mouth; one ends in the carriageway. | renderer, perhaps mapped data (layer=1) | [york-59](york/york-59.png) |
| minor | `n:1500`, `n:3659` (Fishergate, Piccadilly) | 4 far: 5.351; 4 lane: 2.515, 2.52; 7 join: 0.909; 3 fold: cusp 1.777 m (`r:3346#1`) | Blunt median nose, wavy kerb and a needle of pavement at Piccadilly; the through lane looks smooth, so the large number is not what shows. | compiler | [york-17](york/york-17.png) |
| minor | `r:1200`, `r:2645` / `r:2012` at `n:1198`, `n:2011` (Station Road bus lane) | 9 lanes: 13.1; 9 ends: 13.1, 10.79 | Two slivers of island stand in the merged carriageway, a lane line runs into one, and the kerb has a bite. | compiler; mapped 4 m apart | [york-51](york/york-51.png) |
| minor | `n:1202`+`n:1203` (Museum Street) | 6 bulge: 18.88 | A round lobe at the end of the side street pushes past the kerb, with a broken edge line and a stray mark. | compiler | york-36 |
| minor | `n:391` (King's Staith) | 4 near: 0.974; 4 lane: 2.522 | The kerb waves out opposite the side road. | compiler | york-22 |
| minor | `r:214`/`r:221` at `n:213` | 9 ends: 2.98; 6 bulge: 1.94 | Edge lines end in short stubs and step where the two ramps meet. | renderer | york-54 |
| minor | `n:86` (Foss Bank) | 10 corner: 145.6 | The footway ends in a square block inside the nose. | renderer | york-58 |
| minor | `n:2143` | 12 two-arm: 3 arms | A stray hook of edge line inside the bend; the junction itself is right. | renderer | york-67 |
| minor | `n:209` (mini-roundabout, known) | known | The edge lines of a private road run into the circulating area. Bodies crossing the island cannot be judged on a still. | renderer | york-73 |
| unclear | `n:319` (mini-roundabout, known) | known | Drawn well. On the north side the kerb is about 2.6 m clear of the dot, so a bus has no room to spare; whether it crosses needs a run. | vehicle paths, not the drawing | york-74 |
| not visible | `r:3134`, `r:2390`, `r:2188`, `r:2276` | 1 width: 4.993, 4.8, 4.791, 4.75 | Sharp bends of service roads with a round outer kerb; the ray at the corner meets nothing (`missing` > 0). | false alarm | york-02 to -05 |
| not visible | `r:3285`/`r:3286` | 2 gap: 0.552 | Nothing to see. | - | york-06 |
| not visible | the pairs `r:846`, `r:2906`, `r:3470`, `r:2741` | 2 gap: 0.03 to 0.017 | Below a pixel. | - | york-07 to -10 |
| not visible | `r:577#0`, `r:1279#0`, `r:2368#0` | 3 fold: cusps 2.9, 2.6, 2.3 m | The folds lie under a junction surface or on a plain street; no mark shows them. | compiler, hidden | york-11 to -13 |
| not visible | `n:4535` | 4 far: 6.211; 4 near: 2.218; 4 lane: 2.954 | A car park loop: the through pair turns the corner of the block. | false alarm | york-15 |
| not visible | `n:4541` | 4 far: 5.709; 4 lane: 2.966 | A car park T junction with round kerbs. | false alarm | york-16 |
| not visible | `n:1940` | 4 far: 2.758; 4 lane: 2.731; 12 two-arm: 3 arms | The same. | false alarm | york-19 |
| not visible | `n:1309` | 4 far: 3.872 | Station Road gyratory; the far side is another carriageway. | false alarm | york-18 |
| not visible | `n:46`, `n:4544`, `n:4774` | 4 near: 1.399, 0.908, 0.837 | Ordinary kerb returns. | - | york-21, -23, -24 |
| not visible | `n:2946`+…, `n:2539`+…, `n:322` | 6 bulge: 56.88, 7.19, 3.75 | Mapped dead-end stubs inside a junction group; `n:322` a bend. | false alarm | york-35, -37, -38 |
| not visible | `n:2858` (and its group) | 7 join: 0.481; 10 corner: 151 | Corner of a narrow lane; no step shows. | - | york-41, -57 |
| not visible | `n:238`, `n:2925`, `n:1905` | 7 join: 0.375, 0.362, 0.267 | The same. | - | york-42 to -44 |
| not visible | `r:121`/`r:1613` | 9 ends: 3.28 | A slip road leaving at a flat angle; right. | - | york-53 |
| not visible | `n:1263`+`n:465`, `n:441` | 10 corner: 154.2, 151.7 | The end of a centre line and the tip of an island: both look right. | false alarm | york-55, -56 |
| not visible | `n:1943`, `n:1999` | 12 two-arm: 3 arms | Real three-arm junctions. | false alarm | york-65, -66 |
| mapped data | Tower Street: `r:2131`/`r:228`, `r:1547`/`r:2128`, `r:1507`/`r:3652` | 11 void: 123.56, 39.45, 9.98 | The mapped gap between the carriageways. | mapped | york-60 to -62 |

## London City

visible 8, minor 6, not visible 28, mapped data 5, unclear 0; 47 places.

| Verdict | Place | Measure: value | What is seen | Class guess | Image |
| --- | --- | --- | --- | --- | --- |
| visible | `r:1186`/`r:2235` at `n:1185` (Royal Docks Road into Gallions Roundabout) | 9 lanes: 19.91; 3 fold: back 0.08 (`r:2235#0`) | The arm is bent 8 m sideways before the ring: the kerb bulges into a lobe beside it, the edge line hooks back, lane lines break and the far double yellow turns a corner. | compiler | [london-city-airport-44](london-city-airport/london-city-airport-44.png) |
| visible | `r:1156`/`r:840` at `n:838` (Atlantis Avenue leaving Gallions Roundabout) | 1 width: 5.491 (`r:840`); 9 lanes: 22.3; 7 join: 0.089 | The exit has no mouth: the ring's double yellow runs across it, a marking sits on the line, and the avenue snakes 5 m off its mapped line. | compiler | [london-city-airport-43](london-city-airport/london-city-airport-43.png) |
| visible | `r:1016` at `n:1015` (Royal Albert Way over Beckton Park station) | 1 width: 5.338; 4 lane: 5.109 | A link of a round gyratory is drawn as an S, 5 m off the mapped line, with a kerb notch and bridge rails that stop short. | compiler | [london-city-airport-w04](london-city-airport/london-city-airport-w04.png) |
| visible | `r:2219`, `r:2220` / `r:3255`, `r:3256` (car park) | 5 overlap: 9, 9, 9, 9 | Two two-way service roads cross at right angles with no junction; edge and centre lines form a cross. Both OSM ways list node 1431099502; the city has no node there. | importer (shared node lost; one road is `lotAccess`) | [london-city-airport-27](london-city-airport/london-city-airport-27.png) |
| visible | `r:3430`/`r:10091` | 5 overlap: 5.5 | A side aisle ends at `n:3427` (OSM 6520756502) on the main service road, which is not split there: the main road's edge line closes the mouth and its marking is cut by a disc. | importer (`lotAccess`, `lotJunction`) | [london-city-airport-31](london-city-airport/london-city-airport-31.png) |
| visible | `n:512`, `n:1030` (Royal Albert Way / Dockside Road) | 4 far: 4.087; 4 lane: 3.897 | The split is drawn with a pinched waist: steps in both kerbs, a ragged nose, a lane line that shifts half a lane. | compiler | [london-city-airport-13](london-city-airport/london-city-airport-13.png) |
| visible | `r:1220`/`r:509` at `n:507` (Connaught Roundabout) | 9 lanes: 12.29 | A round cap of about 4 m radius beside the junction, where a one-way road ends. Measure 6 gives `n:507` 0. | compiler (dead-end cap) | [london-city-airport-w02](london-city-airport/london-city-airport-w02.png) |
| visible | `r:1131`/`r:2527` (Barge House Road) | 9 lanes: 48.06 | Two two-way streets mapped 3.6 to 4.1 m apart overlap by a lane for 30 m: a strip of footway, an edge line and parked cars lie in the carriageway. | importer (width of close parallel ways) | [london-city-airport-42](london-city-airport/london-city-airport-42.png) |
| minor | `n:1272`, `n:1274` | 12 two-arm: 3 arms | Covered loop under a ramp: see-through patches and a dark wedge where the levels meet. | renderer | [london-city-airport-60](london-city-airport/london-city-airport-60.png) |
| minor | `n:94` (Woolwich Manor Way) | 9 ends: 28.4; 10 corner: 164.5; 6 bulge: 2.31 | The slip lane is laid under the main road 20 m before the join; edge lines meet in a point and the gore is not marked. | compiler | [london-city-airport-53](london-city-airport/london-city-airport-53.png) |
| minor | `n:142` (bridge end of the Beckton Park gyratory) | 7 join: 0.221 | The carriageway kinks and a rail hooks at the bridge end; the 0.22 m step itself does not show. | compiler | london-city-airport-38 |
| minor | `n:1145` | 7 join: 0.232 | The kerb bulges at the shoulder of the Y; no step. | compiler | london-city-airport-37 |
| minor | `r:2210`/`r:2213` (Cyprus Roundabout) | 9 lanes: 12.99 | Bridge rails end at the junction; the overlap is not seen. | renderer | london-city-airport-45 |
| not visible | `r:1993`, `r:2063` | 1 width: 4.972, 4.908 | Sharp service-road bends (corner rays). | false alarm | london-city-airport-03, -05 |
| not visible | `r:3447`, `n:3442` | 1 width: 4.91; 4 near: 0.708 | The same. | false alarm | london-city-airport-04, -19 |
| not visible | the pairs `r:2041`, `r:1847`, `r:1924`, `r:1967`, `r:1954` | 2 gap: 0.043 to 0.017 | Below a pixel. | - | london-city-airport-06 to -10 |
| not visible | `n:2558` with `n:25` | 4 far: 9.799; 6 bulge: 6.19 | Gallions Roundabout: the far side is the ring itself. Wide unmarked surface, shape right. | false alarm | london-city-airport-12, -32 |
| not visible | `n:835`, `n:1051` | 4 far: 3.803, 3.005; 4 lane: 2.93, 2.6 | Ordinary service T junctions. | false alarm | london-city-airport-14, -15 |
| not visible | `n:1197` | 4 far: 2.87 | The same. | false alarm | london-city-airport-16 |
| not visible | `n:1855` | 4 near: 0.783; 4 lane: 2.328 | Ordinary kerb return. | - | london-city-airport-17 |
| not visible | `n:3289`, `n:1159`, `n:1621` | 4 near: 0.711, 0.443, 0.431 | The same. | - | london-city-airport-18, -20, -21 |
| not visible | `n:1204`, `n:2046`+…, `n:1845`+`n:2061` | 6 bulge: 0.69, 0.38, 0.06 | Nothing to see. | - | london-city-airport-34 to -36 |
| not visible | `n:214`, `n:904` | 7 join: 0.16, 0.083 | Nothing to see (`n:214` is half under a viaduct). | - | london-city-airport-39, -41 |
| not visible | `n:1899` (`r:1900`/`r:2211`) | 9 ends: 2.23; 10 corner: 168.5 | A clean fork with a pointed nose, as painted. | false alarm | london-city-airport-48, -51 |
| not visible | `n:592`, `n:1873`, `n:589` | 10 corner: 169.4, 169, 166.8 | Square-cornered closes; the kerbs are right at map scale. | false alarm | london-city-airport-49, -50, -52 |
| not visible | `n:1423`, `n:1430`, `n:1450` | 12 two-arm: 3 arms | Real junctions. | false alarm | london-city-airport-61 to -63 |
| mapped data | Royal Albert Way `r:1029`/`r:24`, `r:1178`/`r:27`, `r:1166`/`r:144`; Connaught Bridge `r:1445`/`r:339`, `r:1446`/`r:343` | 11 void: 3521, 2401, 1028, 580, 313 | The DLR, a tree strip and two separate bridges. | mapped | london-city-airport-54 to -58 |

## Heathrow

visible 34, minor 13, not visible 23, mapped data 5, unclear 1; 76 places.

| Verdict | Place | Measure: value | What is seen | Class guess | Image |
| --- | --- | --- | --- | --- | --- |
| visible | `r:1968`/`r:1973` at `n:1966` (Terminal 4 car park) | 9 lanes: 143.36 | A grey triangle about 100 m long covers the car park. Both ramps overshoot their first bend and come back (lanes 80.7 and 66.6 m longer than their centrelines); the self-crossing surfaces then fill solid (+3,700 and +4,500 m² when triangulated). Measure 1 gives 0.03 and 0.757: the overshoot lies in its excluded transition. | compiler (overshoot), renderer (fill) | [heathrow-w12](heathrow/heathrow-w12.png) |
| visible | `r:4700`/`r:6189`, `r:6180` at `n:4697`, `n:4701` | 5 overlap: 36.25 (next landside); 9 ends: 47.73, 47.73 | Three one-lane roads, two of them mapped across the corner, are all pulled into it and drawn on top of each other: edge lines zigzag in steps and the kerb is ragged. | compiler | [heathrow-w23](heathrow/heathrow-w23.png) |
| visible | `r:8577`, with `n:1710`/`r:7607` | 3 fold: back 0.548, 2 crossings; 4 far: 12 (cap) | Edge lines turn back on themselves as a hairpin; the surface has torn corners and needles at the joins. The cap is no measurement. | compiler | [heathrow-w22](heathrow/heathrow-w22.png) |
| visible | `r:10050` lanes 0 to 2 at `n:4874` (Stanwell Moor Road gyratory) | 3 fold: back 3.298, 1.903, 0.687 | The link is bent about 10 m outward within 26 m: kerb lobes and a notched footway outside, lane lines broken into scattered dashes. | compiler | [heathrow-w20](heathrow/heathrow-w20.png) |
| visible | `r:10048#0` (Stanwell Moor Road) | 3 fold: back 1.257 | The same defect on another link: kerb lobe, scattered stubs of lane line. | compiler | heathrow-13 |
| visible | `n:2272` (Dick Turpin Way / Great South West Road) | 4 lane: 4.196 | A signal junction drawn from pieces: stop lines in the middle, torn median noses, a gore triangle on a stop line, a ragged kerb with signal dots on it. | compiler | [heathrow-w21](heathrow/heathrow-w21.png) |
| visible | `r:6420`, with `r:4983`, `r:9448` (bus roads north of Consort Road) | 1 width: 13.165; 10.661, 8.748 (next landside) | Two bus roads mapped some 20 m apart are drawn as one double road, up to 13 m off, with a blunt broken end. | compiler | [heathrow-w05](heathrow/heathrow-w05.png) |
| visible | `r:8421`/`r:8423` (off Fourth Avenue) | 5 overlap: 44.06 | Three private lanes braid over each other; edge lines cross several times and the surface breaks at the crest. | compiler | [heathrow-35](heathrow/heathrow-35.png) |
| visible | `r:3015`, `r:9294`, `n:3025`+`n:9293` (airside road) | 1 width: 47.83, 34.04; 6 bulge: 99.5 | Roads are drawn up to 48 m off their mapped lines; the junction surface swells into two bulbs some 10 m wide. | compiler | [heathrow-w01](heathrow/heathrow-w01.png) |
| visible | `r:8095`/`r:8096` (private road, cargo area) | 1 width: 28.535, 28.507 | Drawn past its bend and back in a V, 28 m off the mapped line, straight across another street with no junction. | compiler | [heathrow-w03](heathrow/heathrow-w03.png) |
| visible | `r:3621`/`r:4894` at `n:3619` (Stanwell Moor Road) | 9 corridor: 109.06; 9 ends: 99.35 | The two carriageways overlap where the dual carriageway ends: solid lines cross, dashes of both sides interleave, the kerb jumps. | compiler | [heathrow-51](heathrow/heathrow-51.png) |
| visible | `r:7930`, `r:7931`, `r:7932` (Wagtail Road) | 5 overlap: 65.31, 44.81 | Three three-lane passages mapped 5 m apart, each 9 m wide, lie on each other in see-through layers; arrows and hatching overlap. | importer (widths), renderer (levels) | heathrow-32 |
| visible | `r:10134`/`r:10135` (Western Perimeter Road) | 2 gap: -3.5; 9 corridor: 77.19 | The two directions of one street, mapped on one line, overlap by a lane; parked cars and a footway strip stand in the carriageway. | compiler | heathrow-53 |
| visible | `r:3916`/`r:3917` (Western Perimeter Road) | 2 gap: -4.72; 9 corridor: 84.8 | The same: doubled dividers and a dog-eared kerb on the outside. | compiler | heathrow-52 |
| visible | `r:4896`/`r:4899` (Western Perimeter Road) | 2 gap: -3.029; 9 corridor: 51.15 | The same: a strip of footway lies across the carriageway and edge lines cross. | compiler | heathrow-54 |
| visible | `r:5502`/`r:5503` (Southampton Road West) | 2 gap: -2.996 | The same: the street ends as a Y with crossing edge lines and a torn dead end. | compiler | heathrow-09 |
| visible | `r:4769`/`r:4772` (Causeway) | 2 gap: -2.389 | The same: lane lines cross and run into each other where the slip leaves. | compiler | heathrow-10 |
| visible | `r:3961`/`r:3963` at `n:3947` (Western Perimeter Road) | 9 corridor: 44.25 | Solid lines of both carriageways cross as an X; the kerb has a notch. | compiler | heathrow-55 |
| visible | `r:10563`/`r:3636` (Stanwell Moor Road) | 5 overlap: 46.06 | A joining road is drawn into the near lane; dashes double and a strip of footway floats in the carriageway. | compiler | heathrow-33 |
| visible | `n:602` (Cromer Road West) | 4 near: 12 (cap) | Two service roads are pinched into an S and overlap with crossing edge lines for 15 m. The cap is no measurement. | compiler | heathrow-24 |
| visible | `r:4242`/`r:5145`, `r:5145`/`r:8996` (Wayfarer Road, upper level) | 9 lanes: 624.46, 220.54 | A one-lane way mapped 1 m from the road's own line is drawn on it for about 250 m: its double yellow lines run down the carriageway. | mapped data (two ways 1 m apart), importer | heathrow-w10 |
| visible | `n:4087` (Envoy Avenue) | 6 bulge: 29.44 | A change of width drawn in one step: kerb shoulders of about 3 m and a broken footway. | compiler | heathrow-38 |
| visible | `n:4096` (Eastern Perimeter Road) | 6 bulge: 26.19 | The same. | compiler | heathrow-39 |
| visible | `n:1951` (Cosmopolitan Way) | 7 join: 6 | A three-lane road ends square against two one-lane roads with a hatched box to the cut; a third road overlaps its side. The 6 m is lane against lane, not a step. | compiler | heathrow-41 |
| visible | `n:2729` (Chester Road) | 7 join: 6; 9 lanes: 49.49 (next landside) | Edge lines of a service road curve across the main lanes; the 6 m itself does not show. | renderer | heathrow-42 |
| visible | `n:116` (Northern Perimeter Road) | 7 join: 3.752 | The edge lines of a bus road and a sliver of footway lie in the carriageway. | renderer | heathrow-43 |
| visible | `n:5143` (`r:10040`/`r:5144`, Terminal 5 car park ramp) | 7 join: 3.002; 9 lanes: 50.94 (next landside) | An edge line enters the lane, arrows and hatching overlap, the deck bulges. | compiler | heathrow-45 |
| visible | `n:3615` (Stanwell Moor Road gyratory) | 4 lane: 5.156 | Lane lines of the four-lane link stop and start again half a lane over; edge lines of two roads double. | compiler | heathrow-26 |
| visible | `r:3836` (Terminal Four Roundabout) | 1 width: 8.887 (next landside) | A right-angled elbow in a roundabout arm, with a scrap of gore. | compiler | heathrow-w07 |
| visible | `n:5525` (under Contrail Way) | 6 bulge: 26.19; 9 ends: 68.43, 53.57 | Covered ramps leaving 3 degrees apart overlap in layers below the deck; the lines of all show through. | mapped data, renderer (levels) | heathrow-57 |
| visible | `r:2928`/`r:4379` (airside road) | 5 overlap: 86.81 | Three parallel roads overlap by half a lane for 40 m; lines of two cross. | importer (widths), compiler | heathrow-31 |
| visible | `r:10410`/`r:4375` (airside road) | 9 lanes: 132.89 | The same, for 50 m. | importer (widths) | heathrow-49 |
| visible | `r:10288`/`r:3043` (airside road) | 9 lanes: 113.88 | The same, with braided edge lines. | importer (widths), compiler | heathrow-50 |
| visible | `n:1846` (Stirling Road roundabout) | 4 far: 12 (cap) | The south arm's edge lines run on into the ring and the island kerb is kinked there. Not what the number says. | compiler | heathrow-19 |
| minor | `n:2708` (Camberley Road) | 4 lane: 3.827 | A joining road's edge line lies between lanes. | renderer | heathrow-28 |
| minor | `n:264` (roundabout) | 4 far: 12 (cap); 4 near: 12 (cap) | The island edge waves; the numbers are caps. | compiler | heathrow-20 |
| minor | `n:110` (Northern Perimeter Road) | 4 lane: 3.409 | Bus bays beside it: edge lines cross at the mouths. The through road is right. | renderer | heathrow-30 |
| minor | `n:2087` (airside road tunnel) | 6 bulge: 30.56 | The tunnel narrows in a step; patches of levels. | renderer | heathrow-37 |
| minor | `n:1495` (Wallis Road) | 7 join: 3.002 | A nick in the kerb of the mouth; the join does not show. | compiler | heathrow-44 |
| minor | `n:5485` (Constellation Way, Cirrus Road) | 10 corner: 179.8 | An edge line runs into the junction; the corner itself does not show. | renderer | heathrow-61 |
| minor | `n:2151`+`n:8610` | 10 corner: 173.6 | A small island with nibs at its corners, edge lines hooked. | compiler | heathrow-64 |
| minor | `r:4309`/`r:4313` (next landside) | 5 overlap: 23 | Two dead ends 3.5 m apart share a double round cap. | importer (widths) | heathrow-w16 |
| minor | `n:1651` (Southern Perimeter Road, next landside) | 6 bulge: 22.38 | A soft kink with a footway cut off. | compiler | heathrow-w18 |
| minor | `r:2262`/`r:3683` (next landside) | 9 lanes: 70.59 | A wedge of footway between two diverging roads; nothing else. | compiler | heathrow-w14 |
| minor | `n:2731` (Camberley Road, below the cap) | 4 far: 4.846 | A footway strip and edge lines reach into the junction; the far side is right. | renderer | heathrow-x04 |
| minor | `n:3385`; `n:3540` (airside) (below the cap) | 4 near: 2.311, 1.936 | A pinched mouth; see-through patches at a tunnel mouth. | compiler; renderer | heathrow-x08, -x10 |
| unclear | `n:4104` (Hatton Cross mini-roundabout, known) | known | A 3 m dot in a junction about 25 m wide: tight circling follows from that. Drawn right but for one give-way line in two offset pieces; the paths need a run. No measure sees it. | vehicle paths, not the drawing | heathrow-81 |
| not visible | `n:1198`, `n:1825` | 4 far: 12, 12 (cap) | A roundabout and car park aisles, drawn well. | false alarm | heathrow-16, -18 |
| not visible | `n:11591`; `n:3594` | 4 near: 12, 12 (cap); 4 far: 12 (cap, `n:3594`) | The same. | false alarm | heathrow-21, -23 |
| not visible | `n:8413` | 4 near: 3.567 | A rightly drawn fork. | false alarm | heathrow-25 |
| not visible | `n:1236` | 4 lane: 3.414 | Longford Roundabout; the lanes look right. | false alarm | heathrow-29 |
| not visible | `n:7424`, `n:3893`, `n:2949` (airside), `n:2807` (below the cap) | 4 far: 10.631, 7.134, 5.157, 4.389 | A small roundabout, a fork, two T junctions: right. | false alarm | heathrow-x01 to -x03, -x05 |
| not visible | `n:3534` (airside mini-roundabout), `n:7404` (below the cap) | 4 near: 2.509, 2.287 | Right. | false alarm | heathrow-x07, -x09 |
| not visible | `r:3681` (Inner Ring West, next landside) | 1 width: 7.665 | Looks right in the view taken; where the deviation is, is under the junction surface. | hidden | heathrow-w09 |
| not visible | `r:10591`/`r:3629`, `r:6240` (next landside) | 5 overlap: 26.5, 25.44 | A narrow median drawn as two lines; right. | false alarm | heathrow-w17 |
| not visible | `n:7124` (next landside) | 6 bulge: 8.44 | A wide kerb return. | false alarm | heathrow-w19 |
| not visible | `n:9128` (airside), `n:3790`+`n:4874`, `n:11727` | 10 corner: 177.2, 176.7, 172.8 | The kerbs look right; at the gyratory the curb the measure follows is 59 m long. | false alarm | heathrow-62, -63, -65 |
| not visible | `n:10041`, `n:1019`, `n:10458`, `n:10461`, `n:10471` | 12 two-arm: 3 arms | Real junctions or a ramp fork. | false alarm | heathrow-71 to -75 |
| mapped data | `r:2088`/`r:4064` (airside tunnel), `r:5619`/`r:5631`, `r:3811`/`r:3814`, `r:1646`/`r:6426`, `r:3807`/`r:5556` | 11 void: 3846, 1477, 1255, 1011, 1000 | Two tunnels and four mapped medians or verges. | mapped | heathrow-66 to -70 |

## Audit misses

- **Transition zones hide the worst place.** `r:1968` (Heathrow) is drawn 80.7 m longer than its centreline and reads
  0.03 m in measure 1: 100.6 m of it are excluded. `r:10050` and `r:8577` have no sample at all. Lane length minus centreline
  length finds the class: over 3 m on 21 Heathrow roads, one in London City, none in York.
- **Self-crossing road surfaces** are not measured (6 and 10 look at junctions): 75 at Heathrow, 25 in London City, 33 in
  York. Two fill solid (`r:1968`, `r:1973`); the others fill within 11 m² of their expected area.
- **A dead-end cap beside a junction** (`n:507`, London City) has bulge 0 by rule.
- **Nibs on dead-end caps**: a pointed sliver beyond the round end (`n:6442` and the stub south of `r:4700`, Heathrow; Royal Docks
  Road and Royal Albert Way where they leave the London City map).
- **Footway strips, islands and parked cars in the carriageway** where two roads overlap: seen only through 2, 5 or 9.
- **Edge lines that run on over a joining road** (York `n:219`; Heathrow `n:1846`, `n:2729`, `n:116`): no measure.
- **A white tick of about 0.5 m across the far kerb** of T junctions (London City `n:532`, `n:1159`, `n:507`, `n:94`; York `n:526`): seen
  only close up; cause not traced.
- **Hump and "KEEP CLEAR" markings torn on bends** (York `r:3470`, `r:2390`; London City `r:1924`, `n:589`) and a zebra on a
  bend in two offset halves (London City `r:1967`). No measure in use here looks at them.

## False alarms

- Measure 1 at sharp bends of service roads: four of York's five and three of London City's; all have `missing` samples.
- Measure 4: car park loops and roundabouts, where the through pair turns a corner. All ten caps at Heathrow (eight nodes)
  are "no edge found"; four of the eight nodes look right and the other four are wrong in another way.
- Measure 6: dead-end stubs inside a junction group (York, 56.88 m²).
- Measure 7: the two 6 m values compare a merging lane with another lane.
- Measure 10: of 15, one is visible and four minor; the rest are pointed noses, square closes or a curb followed for 59 m.
- Measure 11: all 13 are real verges, rail strips, tunnels or second bridges.
- Measure 12: 11 of 15 look right; none is a plain node drawn as a junction.

## Patterns (for 402d)

1. **A road end that runs on along its end direction and comes back**, so the first bends of the mapped line are replaced (compiler):
   `r:1968`, `r:1973`, `r:8095`, `r:8096`, `r:3015`, `r:9294`, `r:4700`, `r:6189`, `r:10050`, `r:8577` at Heathrow; `r:840`, `r:1016`, `r:2235` in London
   City; `r:1437` in York. Read off the overlay.
2. **The two directions of one street drawn over each other** though their centrelines coincide (compiler): the `r:3916`, `r:10134`, `r:4896`,
   `r:5502` and `r:4769` pairs, Heathrow.
3. **An OSM node shared with a `lotAccess` aisle that is no city node of the other road** (importer): York 736342077 and 760466116, London City
   1431099502 and 6520756502.
4. **Parallel ways mapped closer than their widths** (importer or mapped data): `r:7930`, `r:5145`, `r:2928`, `r:10410` at Heathrow, `r:1131` in London
   City. Footways, cars and lines land in the carriageway.
5. **A width change drawn in one step** (compiler): `n:4087`, `n:4096`, Heathrow.

Known problems: York's two mini-roundabouts and Heathrow `n:4104` are drawn acceptably; the log's complaint is about vehicle
paths, which a still cannot settle. No known parked place (368, 371) is in these cities.
