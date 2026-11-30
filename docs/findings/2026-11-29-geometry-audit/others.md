# TASK-402c3: Philadelphia, Lübeck, Boston, Zurich by close-up

Audit numbers: 402a (`15ba24cc`, committed archives). Close-ups: `npm run geometry-shots -- --list` (402b), 230 images,
all looked at. Per city: the five largest entries of each measure (4 also by `laneM`; 9 also same-corridor and end
overlaps; degree-two nodes with fewest arms first) and the contract's known places. Measure 8 and the two `OutsideM`
totals are not used in Philadelphia and Boston. Roads and junctions only: airside entries were replaced by the next
landside ones. One row is one place; several close-ups or measures can share it. Rows run worst first by how they look.
Linked images are here; the others are named as in the group's shared notes (`402c3-shots/<city>-<id>.png`). Ids follow
the committed archives. Class guesses come from the images and a read of the source; nothing was changed or tested.
"Off the mapped line" and "outside its own block" were measured from the compiled lanes against the canonical
centreline; "block" adds half the road's width.

## What the four cities share

1. **Fork and merge arms leave the map (worst class; compiler).** Where one road splits into two, both arms are held on
   a straight ray from the node until their mapped lane blocks have parted (`holdM` and `reference: ray(...)`,
   `src/network/continuity.ts:430-480`), then eased back. On a curve, or where the mapped arms run side by side for
   long, the drawn road leaves the map: Boston `r:4212` 120 m and `r:4210` 30 m, Zurich `r:1064` 11 m, `r:3078` 10 m,
   `r:3343` 8 m, `r:4810` 8 m, `r:4402` 8 m outside their own block. Roads with a lane more than 2 m outside their
   block: Philadelphia 13, Lübeck 3, Boston 45, Zurich 28 (not all are this rule; some are lane gains).
2. **Edge lines of overlapping arms (renderer on the compiler's overlap).** Both arms of a fork are drawn at full width
   over each other, and each draws its edge lines, so they cross the other's lanes. It shows most in the US theme,
   which edges every road; the German theme hides the same overlap except on highways.
3. **Median bars, stop lines, arrows and crossing pieces left standing in the lanes** at forks and in short inner links
   (Philadelphia `n:1230`, `n:472`; Lübeck `n:1594`, `r:2417`; Zurich `n:1183`, `n:2591`).
4. **Two-way roads at a fork** are split into their two directions, with wedges of ground or slivers between (Boston
   `n:840`; Zurich `n:924`, `n:1098`).
5. **Width steps without a taper** where `width` is used on one way and not on the next (Lübeck, two places).
6. **Car-park aisles drawn over a street without a junction (importer).** OSM shares the node, the city does not: an
   aisle whose entry is not joined (`joinLotAisles` keeps some unreachable and says so in a diagnostic) is still drawn
   into the street, with its lines and KEEP CLEAR in the traffic lane. Lot-aisle nodes lying on a road they are not
   joined to: Philadelphia 18, Lübeck 16, Boston 34, Zurich 35 (15, 11, 20 and 15 of them on a street).

## Philadelphia

46 places from 53 close-ups: 11 visible, 12 minor, 1 mapped data, 0 unclear, 22 not visible.

| # | Place | Measure and value | Verdict | What looks wrong | Class guess | Image |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `n:10`, ramps `r:12`/`r:1304`, Vine Street | 9 lane overlap `r:12/r:1304` 108.7 m²; 9 end overlap `r:12/r:1304` 105.11 m² at n:10 | visible | The fork of a three-lane ramp into 2 + 2 lanes is drawn as two full roads on top of each other: the white and yellow edge lines of each cross the lanes of the other for 45 m, and both swing 5 m sideways where they part. | compiler (fork arms), renderer (edge lines) | [philadelphia-P34](philadelphia/philadelphia-P34.png) |
| 2 | `n:746`, South Penn Square / South Broad Street | 9 lane overlap `r:1630/r:748` 94.58 m²; 9 end overlap `r:1630/r:748` 71.85 m² at n:746 | visible | The same fork fault at City Hall: edge lines cross, a floating median bar lies in the lanes and KEEP CLEAR is painted inside the overlap. | compiler (fork arms), renderer (edge lines) | [philadelphia-P35](philadelphia/philadelphia-P35.png) |
| 3 | `r:784`/`r:1860`, Commerce Street | 9 lane overlap `r:1860/r:784` 163.06 m²; 5 overlap `r:1859/r:784` 11.44 m² | mapped data | Two two-way roads lie 3 m apart on one 6 m street for 70 m, with four yellow lines, a kerb strip between them and a crossing without a junction; OSM has both ways and no shared node. | mapped data (ways 62202858, 1534645665) | [philadelphia-P33](philadelphia/philadelphia-P33.png), philadelphia-P25 |
| 4 | `n:1166`, Logan Circle / Franklin Parkway | 9 lane overlap `r:1637/r:1665` 44.17 m²; 9 end overlap `r:1637/r:1665` 44.17 m² at n:1166 | visible | Merge of 2 + 4 lanes: edge lines cross inside the carriageway, and a median bar stands in the running lanes, through the node. | compiler (merge arms), renderer (edge lines) | [philadelphia-P36](philadelphia/philadelphia-P36.png), philadelphia-P53 |
| 5 | `n:814` to `n:829`, Vine Street leaving Logan Circle | 5 overlap `r:1697/r:1751` 16.19 m²; 9 lane overlap `r:1697/r:830` 17.6 m² | visible | Vine Street is drawn over the Circle: two edge lines run down the middle of the lanes, a median stub and half a crossing hang in them, and the kerb swells by 3 m. | compiler (fork arms), renderer (edge lines) | [philadelphia-P22](philadelphia/philadelphia-P22.png), philadelphia-P37 |
| 6 | `n:162`, `n:885`, North 15th Street | 3 folds `r:1685#0` back 0.638 m, cross 1, cusp 2.153 m; 7 joins `n:162` 3.606 m (r:1685#0>r:1686#0); 3 folds `r:163#2` back 1.844 m, cross 2, cusp 4.772 m; 3 folds `r:163#1` back 0.286 m, cross 2, cusp 3.017 m; 7 joins `n:885` 0.173 m (r:886#1>r:1685#1); lanes 3 m outside their own block | visible | Where 3 + 2 lanes become five, the 12 m link is bent into an S: the left edge line ends in a hook, the kerb has a notch, the lane lines jump and a doubled edge line runs between lanes. | compiler (short merge arms; lanes fold) | [philadelphia-P13](philadelphia/philadelphia-P13.png), philadelphia-P11, philadelphia-P31 |
| 7 | `n:696`, North 16th Street | 4 through `n:696` far 2.938 near 1.278 lane 2.855 m; 4 through-lane `n:696` lane 2.855 (far 2.938) m | visible | The ramp from Vine Street meets the street as a lobe: the kerb bulges 4 m, the side road with its railings ends at a point, and no mouth is drawn. | compiler (junction outline) | [philadelphia-P15](philadelphia/philadelphia-P15.png) |
| 8 | `r:1631`, East Penn Square | 1 width `r:1631` 5.064 m (left, 1 missing); lanes 2.7 m outside their own block | visible | The three lanes swing 5 m left and back within 40 m while the mapped line is straight; the crossing is split in two steps. | compiler (two transitions on one road) | [philadelphia-P01](philadelphia/philadelphia-P01.png) |
| 9 | `n:1230`, Franklin Parkway / Cherry Street | 4 through `n:1230` far 0 near 1.037 lane 0.005 m | visible | A stop line, a signal and short white arcs stand alone in the middle of the parkway, left over from an 18 m link inside the junction. | compiler, renderer (short link in a junction) | [philadelphia-P17](philadelphia/philadelphia-P17.png) |
| 10 | `n:1258`, North 15th Street | 7 joins `n:1258` 0.25 m (r:1491#0>r:1555#3) | visible | A private lane merges as a rounded knob: the kerb steps 1 m and two edge lines run on into the traffic lane. | compiler (merge of a narrow road) | philadelphia-P30 |
| 11 | `r:2893`, parking lane on North 16th Street | 5 overlap `r:1550/r:2893` 13.63 m² | visible | A parking lane is drawn 4 m into the street with its two edge lines across the traffic lane and no mouth; OSM shares the node with the street, the city does not. | importer (lot aisle not joined to the street) | [philadelphia-P23](philadelphia/philadelphia-P23.png) |
| 12 | `r:2939`/`r:2940`, parking lane on Vine Street | 5 overlap `r:1806/r:2939` 13.44 m²; 5 overlap `r:1806/r:2940` 13.44 m² | visible | The same: yellow centre lines and KEEP CLEAR painted in a traffic lane of Vine Street. | importer (lot aisle not joined to the street) | philadelphia-P24 |
| 13 | `n:1493`, North 16th / Spring Street | 4 through-lane `n:1493` lane 1.729 (far 0) m | minor | The kerb has a 1 m step with a small lobe and the dashes shift by half a lane across the junction. | compiler | philadelphia-P20 |
| 14 | `n:672`, Parkway / 18th / Race | 6 bulge `n:672` 17.31 m² | minor | Two stop lines of short inner links stand in the junction; the bulge itself is a smooth kerb. | compiler (inner links) | philadelphia-P26 |
| 15 | `n:472`, `n:744`, Juniper / South Penn Square | 6 bulge `n:472+n:744` 5.88 m²; 10 corner nose `n:472+n:744 r:743>r:474` 165.5°, r 0.04 m; 9 end overlap `r:474/r:743` 35.71 m² at n:472 | minor | A 4 m median bar floats in the lanes at the fork and one crossing ends on it; the kerbs are smooth. | renderer (median stub) | philadelphia-P28, philadelphia-P40 |
| 16 | `n:625`, John F. Kennedy Boulevard, east | 6 bulge `n:625` 3.38 m² | minor | The south kerb bellies out 8 m in 12 m where two lanes become five. | compiler (lane gain at a node) | philadelphia-P29 |
| 17 | `n:392`, North 15th Street | 4 through `n:392` far 0.954 near 0 lane 0 m | minor | One lane becomes four: the left kerb is a straight chamfer, the right one a curve. | compiler | philadelphia-P18 |
| 18 | `r:1072`/`r:757`, North Broad Street | 9 corridor overlap `r:1072/r:757` 4.94 m² | minor | The yellow and white centre lines of the two carriageways cross each other over 40 m; a private lane also ends in the street here. | compiler (pair closing), importer (lot aisle) | philadelphia-P38 |
| 19 | `n:530`, North Broad / Vine Street | 3 folds `r:532#0` back 3.889 m, cross 0, cusp 1.702 m; degree-two `n:530` 2 arms | minor | Small white nose boxes float in the junction; the folded 4 m lane itself lies inside the surface. | renderer (noses) | philadelphia-P12 |
| 20 | `r:2918`/`r:2919`, Ranstead Street | 2 gap `r:2918/r:2919` 0.062 m | minor | Pavement shows 1 m beyond the edge line along the whole aisle and the centre lines twist at the mouth; the 0.06 m gap is not visible. | compiler | philadelphia-P06 |
| 21 | `r:1227`/`r:517`, North Broad Street | 11 void `r:1227/r:517` 54.43 m², 2.12 m x 42.5 m | minor | The median opens and closes as two thin wedges. | compiler (pair closing) | philadelphia-P48 |
| 22 | `n:34`, Appletree Street | 10 corner nose `n:34 r:35>r:36` 149.5°, r 0.63 m | minor | At the right-angle bend the double centre line is broken and offset, and pavement shows inside the inner edge line. | renderer (bend at a two-arm node) | philadelphia-P41 |
| 23 | `n:152`, South Bouvier Street | 10 corner nose `n:152 r:153>r:154` 149.2°, r 0.63 m | minor | The same bend. | renderer (bend at a two-arm node) | philadelphia-P42 |
| 24 | `n:926`, South Broad Street / Bach Place | 10 corner nose `n:1520+n:1870+n:926 r:1892>r:1872` 133.3°, r 0.18 m | minor | A 12 m alley ends as a thick knob and three white ticks stand in the median opening; the sharp nose is not seen. | mapped data (short way), renderer | philadelphia-P43 |
| 25 | `r:2889`, car park | 1 width `r:2889` 4.948 m (right, 18 missing) | not visible | A square U of a parking aisle. | - | philadelphia-P02 |
| 26 | `r:2930`, car park | 1 width `r:2930` 4.91 m (right, 18 missing) | not visible | A bend of a parking aisle, well drawn. | - | philadelphia-P03 |
| 27 | `r:2927`, car park | 1 width `r:2927` 4.539 m (right, 9 missing) | not visible | A bend of a parking aisle. | - | philadelphia-P04 |
| 28 | `r:1357`, car park exit | 1 width `r:1357` 4.243 m (left, 2 missing) | not visible | A right-angle bend. | - | philadelphia-P05 |
| 29 | `n:55`, South Jessup / Moravian Street | 2 gap `r:56/r:57` 0.019 m; 7 joins `n:55` 0.744 m (r:56#0>r:247#0) | not visible | A bend; the join step is not seen. | - | philadelphia-P07 |
| 30 | `r:1515` | 2 gap `r:1515/r:1516` 0.016 m | not visible | A private loop; the centre lines end unevenly. | - | philadelphia-P08 |
| 31 | `r:1507` | 2 gap `r:1507/r:1508` 0.01 m | not visible | Nothing at the place. | - | philadelphia-P09 |
| 32 | `n:2887`, car park | 2 gap `r:2889/r:2890` 0.01 m; 6 bulge `n:2887` 5 m² | not visible | An S of a parking aisle. | - | philadelphia-P10 |
| 33 | `n:3023`, car park | 4 through `n:3023` far 4.792 near 0 lane 2.985 m; 4 through-lane `n:3023` lane 2.985 (far 4.792) m | not visible | A T of aisles with a straight outer edge; false alarm. | - | philadelphia-P14 |
| 34 | `n:2984`, car park | 4 through `n:2984` far 2.592 near 0 lane 0.01 m | not visible | An offset crossing of aisles. | - | philadelphia-P16 |
| 35 | `n:837`, 15th / John F. Kennedy Boulevard | 4 through-lane `n:837` lane 3.141 (far 0) m | not visible | A large signal junction; the outline is right. | - | philadelphia-P19 |
| 36 | `n:2894`, garage exit | 4 through-lane `n:2894` lane 1.689 (far 0.601) m | not visible | A small kink at a tunnel mouth. | - | philadelphia-P21 |
| 37 | `n:779`, Parkway / Logan Square fork | 6 bulge `n:779` 6.81 m²; 10 corner nose `n:779 r:1667>r:781` 175.6°, r 0.02 m; 9 end overlap `r:1667/r:781` 41.66 m² at n:779 | not visible | A fork of two lanes; the nose is an apex drawn as a gore. | - | philadelphia-P27, philadelphia-P39 |
| 38 | `n:1509`, Filbert Street | 7 joins `n:1509` 0.157 m (r:1512#0>r:1510#0) | not visible | A bend; nothing to see. | - | philadelphia-P32 |
| 39 | `r:1235`/`r:1689`, Franklin Parkway | 11 void `r:1235/r:1689` 255.33 m², 3.2 m x 109.5 m | not visible | A real median. | - | philadelphia-P44 |
| 40 | `r:1050`/`r:761`, South Broad Street | 11 void `r:1050/r:761` 208.95 m², 4.4 m x 58 m | not visible | A median strip (the subway mezzanine is drawn in it). | - | philadelphia-P45 |
| 41 | `r:1672`/`r:312`, Franklin Parkway | 11 void `r:1672/r:312` 77.49 m², 2.32 m x 53 m | not visible | A real median. | - | philadelphia-P46 |
| 42 | `r:734`/`r:880`, North Broad Street | 11 void `r:734/r:880` 74.9 m², 2.4 m x 64.5 m | not visible | A median wedge before the junction. | - | philadelphia-P47 |
| 43 | `n:1199`, Vine Street | degree-two `n:1199` 3 arms | not visible | A plain private mouth. | - | philadelphia-P49 |
| 44 | `n:1201`, Vine Street | degree-two `n:1201` 3 arms | not visible | A plain private mouth. | - | philadelphia-P50 |
| 45 | `n:1348`, car park exit | degree-two `n:1348` 3 arms | not visible | A plain aisle junction. | - | philadelphia-P51 |
| 46 | `n:1532`, car park | degree-two `n:1532` 3 arms | not visible | A plain aisle junction. | - | philadelphia-P52 |

## Lübeck

41 places from 53 close-ups: 5 visible, 14 minor, 0 mapped data, 0 unclear, 22 not visible.

| # | Place | Measure and value | Verdict | What looks wrong | Class guess | Image |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `n:2460`, `n:1638`, Fackenburger Allee / Konrad-Adenauer-Straße | 3 folds `r:2023#0` back 0.012 m, cross 0, cusp 1.653 m; 4 through `n:2460` far 1.861 near 0 lane 4.695 m; 4 through-lane `n:2460` lane 4.695 (far 1.861) m; 7 joins `n:1638` 0.719 m (r:1639#0>r:2023#0); 10 corner nose `n:1354+n:2468 r:2471>r:2463` 126.2°, r 0.17 m | visible | The group's west kerb is a ragged polygon with a notch and square lobes, the lane dashes jump over two links of 3 m and 6 m that go from two to four lanes, and turn arrows are squashed into a sliver. | compiler (group surface, lane gain on 3 m) | [luebeck-L13](luebeck/luebeck-L13.png) |
| 2 | `n:1105`, `n:1108`, Marienstraße / Willy-Brandt-Allee | 2 gap `r:1109/r:1110` 1.539 m; 6 bulge `n:1105` 1.63 m²; 9 lane overlap `r:1110/r:1521` 20.28 m²; 9 end overlap `r:1110/r:1521` 20.28 m² at n:1108 | visible | Willy-Brandt-Allee swings 5 m north and back to pass the fork, the dashes of Marienstraße are half a lane out, its centre line stops, and a median bar floats at the split. | compiler (fork arms, two-way road at a fork) | [luebeck-L05](luebeck/luebeck-L05.png), luebeck-L35 |
| 3 | `n:1382`, `n:1577`, Fackenburger Allee | 7 joins `n:1382` 0.503 m (r:2327#0>r:1383#0); 7 joins `n:1577` 0.5 m (r:1578#0>r:2327#0) | visible | A 9 m piece 4.5 m wide between 3.5 m lanes makes square shoulders on both kerbs, and two crossing bands lie on each other. | importer (`width` 4.5 used, 5 on the neighbour not), compiler (no taper) | [luebeck-L28](luebeck/luebeck-L28.png), luebeck-L29 |
| 4 | `n:2098`, `n:2100`, Nebenhofstraße | 7 joins `n:2098` 0.75 m (r:2101#0>r:2099#0); 7 joins `n:2100` 0.75 m (r:2453#0>r:2101#0) | visible | Both kerbs step 0.75 m square at either end of a 28 m piece. | importer (`width` 4.5 used, 6.5 on the neighbour not), compiler (no taper) | [luebeck-L26](luebeck/luebeck-L26.png), luebeck-L27 |
| 5 | `r:2417`, `n:543`, Fackenburger Allee bridge | found beside the void `r:545`/`r:548`; no measure sees it | visible | Two turn arrows are squashed on top of each other in the sliver of a lane that appears over 15 m. | renderer (arrows in a taper) | [luebeck-L53](luebeck/luebeck-L53.png) |
| 6 | `r:1066`/`r:1067`, car park P3 | 5 overlap `r:1067/r:3460` 9.06 m²; 5 overlap `r:1066/r:3456` 9 m²; 5 overlap `r:1066/r:3457` 9 m² | minor | Parking aisles cross the drive with no junction, so centre lines cross; OSM shares the nodes. At least 16 of the 48 overlap pairs are this car park. | importer (lot aisles not joined) | luebeck-L20, luebeck-L21 |
| 7 | `n:1594`, Lindenplatz | 4 through-lane `n:1594` lane 3.367 (far 0.447) m | minor | Loose crossing dashes and a stop line with signals stand on the circulating lanes, and the kerbs at the entry come to points. | compiler (signals on a circle), renderer | [luebeck-L17](luebeck/luebeck-L17.png) |
| 8 | `n:1390`, car park at Kleine Kiesau | 10 corner nose `n:1390 r:1395>r:1392` 169.6°, r 0.02 m | minor | An acute entry: hairline gaps, a spike on the left kerb and a sliver island. | compiler (acute aisles) | [luebeck-L39](luebeck/luebeck-L39.png) |
| 9 | `n:756`, garage entry off Kanalstraße | 4 through-lane `n:756` lane 2.707 (far 0.375) m; 9 lane overlap `r:2222/r:759` 10.94 m² | minor | Two narrow lanes part under a hatched box; one ends in a point at the garage. | compiler (fork arms) | luebeck-L18 |
| 10 | `r:1652`/`r:1841`, An der Untertrave | 5 overlap `r:1652/r:1841` 21.19 m²; 5 overlap `r:1652/r:2084` 14 m²; 9 lane overlap `r:1652/r:1841` 21.01 m²; 9 lane overlap `r:1626/r:1841` 10.83 m²; 9 lane overlap `r:1652/r:2084` 10.69 m² | minor | A service lane runs into the street with no mouth, leaving a lump on the kerb. | importer (a lane that joins side by side) | [luebeck-L19](luebeck/luebeck-L19.png) |
| 11 | `n:1268`, Fackenburger Allee (known: OSM 1475068583) | 9 end overlap `r:1383/r:1400` 9.97 m² at n:1268; 6 bulge `n:1268` 2.38 m²; known `n:1268` 10.2 m² junction overlap (OSM 1475068583) | minor | Merge of 1 + 1 lanes: two stop lines and half a crossing overlap at the merge, with no lane line; the 10 m² themselves do not show. | compiler (merge arms), renderer | [luebeck-L36](luebeck/luebeck-L36.png), luebeck-L24 |
| 12 | `n:572`, Puppenbrücke | 6 bulge `n:572` 6.5 m² | minor | The centre line is missing across the node, and the railings of the two decks end 7 m apart. | renderer | luebeck-L23 |
| 13 | `n:1603`, Lindenplatz | 10 corner nose `n:1603 r:1656>r:1813` 165.5°, r 0.02 m | minor | The road shifts 4 m sideways in 15 m; the nose is not seen. | compiler (lane gain) | luebeck-L40 |
| 14 | `n:1855`, Konrad-Adenauer-Straße | 2 gap `r:1207/r:1208` 0.014 m; 4 through `n:1855` far 1.585 near 0 lane 0.079 m | minor | A staggered mouth with a polygonal kerb. | compiler (3 m and 4 m links) | luebeck-L08 |
| 15 | `n:1865`, yard | 10 corner corner `n:1865 r:3650>r:3632` 137°, r 0.53 m | minor | The hatched keep-clear boxes run straight across a bend, over each other and off the pavement; the sharp corner is fine. | renderer (keep-clear box) | [luebeck-L42](luebeck/luebeck-L42.png) |
| 16 | `n:2050`, yard | 4 through `n:2050` far 1.859 near 0 lane 1.955 m | minor | The same boxes on a bend; the junction is fine. | renderer (keep-clear box) | luebeck-L16 |
| 17 | `r:1833`/`r:1834`, Hüxterdamm | 2 gap `r:1833/r:1834` 0.064 m; 9 corridor overlap `r:1833/r:1834` 1 m² | minor | The south kerb waves where a lane is added. | compiler (lane gain) | luebeck-L06 |
| 18 | `n:473`, Hartengrube | 4 through `n:473` far 1.936 near 0 lane 2.15 m; 4 through-lane `n:473` lane 2.15 (far 1.936) m | minor | A mapped 4 m jog with one pointed kerb. | mapped data, compiler | luebeck-L15 |
| 19 | `n:1048` | degree-two `n:1048` 2 arms | minor | Two roads meeting at an acute angle are drawn as a 9 m blob without a centre line. | compiler (two arms as a junction) | luebeck-L48 |
| 20 | `r:1080`/`r:1081`, `n:1078`, `n:1079` | 1 width `r:1080` 8.573 m (left, 92 missing); 1 width `r:1081` 8.573 m (left, 68 missing); degree-two `n:1078` 3 arms; degree-two `n:1079` 3 arms | not visible | A hairpin drive on the quay, drawn as mapped; the width ray fails at the bend. | - | luebeck-L01, luebeck-L49, luebeck-L50 |
| 21 | `r:1754` | 1 width `r:1754` 4.96 m (right, 9 missing) | not visible | A bend of a drive. | - | luebeck-L02 |
| 22 | `r:2341` | 1 width `r:2341` 4.915 m (right, 8 missing) | not visible | Two bends of a drive. | - | luebeck-L03 |
| 23 | `r:2057` | 1 width `r:2057` 4.905 m (right, 8 missing) | not visible | A bend of a drive. | - | luebeck-L04 |
| 24 | `r:1781`/`r:1782`, Wallstraße | 2 gap `r:1781/r:1782` 0.051 m; 9 corridor overlap `r:1781/r:1782` 0.07 m² | not visible | A turning circle; the gap is not seen. | - | luebeck-L07 |
| 25 | `r:151`/`r:152`, Koberg | 2 gap `r:151/r:152` 0.014 m; 8 markings `r:151` 0.005 m | not visible | A bend with a kink in the mapped line. | - | luebeck-L09, luebeck-L33 |
| 26 | `r:992#0`, Schmiedestraße | 3 folds `r:992#0` back 0 m, cross 1, cusp 2.988 m | not visible | The fold is not seen. | - | luebeck-L10 |
| 27 | `r:339#0`, Kreuzweg | 3 folds `r:339#0` back 0 m, cross 0, cusp 2.906 m | not visible | The same. | - | luebeck-L11 |
| 28 | `r:2271#0`, Kreuzweg | 3 folds `r:2271#0` back 0 m, cross 0, cusp 2.496 m | not visible | The same. | - | luebeck-L12 |
| 29 | `n:3815`, car park | 4 through `n:3815` far 5.93 near 1.288 lane 2.968 m; 4 through-lane `n:3815` lane 2.968 (far 5.93) m | not visible | A T of aisles with a straight outer edge; false alarm. | - | luebeck-L14 |
| 30 | `n:3612`, car park | 6 bulge `n:3612` 7.63 m² | not visible | An S of an aisle. | - | luebeck-L22 |
| 31 | `n:608`, Hansestraße bus entry | 6 bulge `n:608` 2.06 m²; 9 end overlap `r:609/r:611` 5.36 m² at n:608 | not visible | An ordinary signal junction. | - | luebeck-L25, luebeck-L38 |
| 32 | `n:1507`, Willy-Brandt-Allee bridge | 9 end overlap `r:1517/r:1519` 8.31 m² at n:1507 | not visible | A merge; nothing to see. | - | luebeck-L37 |
| 33 | `r:276`, Fischergrube | 8 markings `r:276` 0.01 m | not visible | 1 cm. | - | luebeck-L30 |
| 34 | `r:113`, Konrad-Adenauer-Straße | 8 markings `r:113` 0.005 m | not visible | 0.5 cm. | - | luebeck-L31 |
| 35 | `r:1207`, Konrad-Adenauer-Straße | 8 markings `r:1207` 0.005 m | not visible | 0.5 cm. | - | luebeck-L32 |
| 36 | `r:2108`, `n:1760`, `n:1762`, Schildstraße | 8 markings `r:2108` 0.005 m; degree-two `n:1760` 3 arms; degree-two `n:1762` 3 arms | not visible | A drop-off loop, well drawn. | - | luebeck-L34, luebeck-L51, luebeck-L52 |
| 37 | `n:1305`, Kanalstraße | 10 corner nose `n:1305 r:1310>r:1842` 156.4°, r 0.02 m | not visible | A slip road under the bridge; the nose is hidden. | - | luebeck-L41 |
| 38 | `r:545`/`r:548`, Fackenburger Allee bridge | 11 void `r:545/r:548` 443.52 m², 7.66 m x 70 m | not visible | Two bridges over the railway: the space between them is real. | - | luebeck-L43 |
| 39 | `r:1613`/`r:2115`, Moislinger Allee | 11 void `r:1613/r:2115` 117.43 m², 2.5 m x 63.5 m | not visible | A real median. | - | luebeck-L44 |
| 40 | `r:1611`/`r:2117`, `r:1609`/`r:2118`, Moislinger Allee | 11 void `r:1611/r:2117` 113.39 m², 2.56 m x 56.5 m; 11 void `r:1609/r:2118` 102.26 m², 2.73 m x 47 m | not visible | A real median; the ends at the city border are ragged tips. | - | luebeck-L45, luebeck-L47 |
| 41 | `r:1367`/`r:1370`, Fackenburger Allee | 11 void `r:1367/r:1370` 110.78 m², 4.15 m x 48 m | not visible | A real median. | - | luebeck-L46 |

## Boston

47 places from 58 close-ups: 15 visible, 10 minor, 0 mapped data, 2 unclear, 20 not visible; 1 airside close-ups left out.

| # | Place | Measure and value | Verdict | What looks wrong | Class guess | Image |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `n:4201`, ramps `r:4210`/`r:4212`, airport loop | 9 lane overlap `r:4210/r:4212` 718.09 m²; 9 end overlap `r:4210/r:4212` 103.62 m² at n:4201; 1 width `r:4210` 22.513 m (right, 204 missing); 3 folds `r:4212#1` back 0 m, cross 0, cusp 2.406 m; 3 folds `r:4212#0` back 0 m, cross 0, cusp 2.397 m; 5 overlap `r:4176/r:4212` 101.44 m²; and 6 more; `r:4212` 120 m and `r:4210` 30 m off the mapped line; eight of the ten largest overlaps are this | visible | The two ramps are mapped as a wide loop but drawn as a straight line from the fork: `r:4212` runs up to 120 m off the map across five other decks, turns a sharp corner and cuts back with crossed railings and edge lines. | compiler (arms held on a straight ray) | [boston-logan-B35](boston-logan/boston-logan-B35.png), [boston-logan-B59](boston-logan/boston-logan-B59.png), boston-logan-B01, boston-logan-B12, boston-logan-B21, boston-logan-B22, boston-logan-B23, boston-logan-B24, boston-logan-B25 |
| 2 | `n:3490`, Neptune Road | 4 through `n:3490` far 3.532 near 0 lane 3.537 m; 4 through-lane `n:3490` lane 3.537 (far 3.532) m; 7 joins `n:3490` 3.5 m (r:3491#1>r:4035#0) | visible | A 13 m ramp leaves a two-lane street: the gore hatch lies on a crossing, two arrows run off the lane, and edge lines curl into each other. | compiler (short fork arm), renderer | [boston-logan-B13](boston-logan/boston-logan-B13.png) |
| 3 | `n:758`, `r:2060`, terminal ramp | 1 width `r:2060` 5.829 m (right, 30 missing); 5 m off the mapped line | visible | The fork's edge lines and railings cross each other, the kerb has teeth, a median bar stands in the lane, and the branch is bent into a square corner. | compiler (arms held on a straight ray) | [boston-logan-B04](boston-logan/boston-logan-B04.png) |
| 4 | `n:4224`, `r:4226`/`r:4229`, Departures Level | 9 lane overlap `r:4226/r:4229` 125.28 m²; 9 end overlap `r:4226/r:4229` 91.57 m² at n:4224; 1 width `r:4226` 6.809 m (left, 0 missing) | visible | The deck swings 7 m out and back in an S, an edge line crosses both lanes and a hatched nose stands beside the deck. | compiler (fork arms), renderer (edge lines) | [boston-logan-B36](boston-logan/boston-logan-B36.png), boston-logan-B02 |
| 5 | `n:840`, `n:1957`, Frankfort Street | 2 gap `r:3887/r:3888` 2.617 m; 4 through `n:1957` far 2.194 near 0.34 lane 2.65 m; 4 through-lane `n:1957` lane 2.65 (far 2.194) m; 10 corner nose `n:1957 r:3887>r:3888` 141.9°, r 0.49 m | visible | Four edge lines and two yellow lines cross at the fork, and a thin wedge of ground opens between the two directions. | compiler (two-way road at a fork), renderer (edge lines) | [boston-logan-B06](boston-logan/boston-logan-B06.png), boston-logan-B15 |
| 6 | `n:4233`, Arrivals Level | 9 end overlap `r:4236/r:4238` 42.51 m² at n:4233 | visible | The new road crosses the through lanes with three white lines, and the kerb and railing wave 4 m. | compiler (fork arms), renderer (edge lines) | [boston-logan-B40](boston-logan/boston-logan-B40.png) |
| 7 | `n:493`, departures bridge | 7 joins `n:493` 7 m (r:494#2>r:4277#0) | visible | Three lanes become 1 + 1: the gore between them is broken into four overlapping hatched pieces. | compiler (lane drop at a fork), renderer (gore) | [boston-logan-B33](boston-logan/boston-logan-B33.png) |
| 8 | `n:1897`, Chelsea / Bennington Street | 2 gap `r:2821/r:2822` 0.199 m; 9 corridor overlap `r:2821/r:2822` 2.51 m² | visible | Edge lines of Bennington Street run through Chelsea Street, two median bars lie on crossings, and three crossings stack up. | compiler (fork arms), renderer (edge lines) | [boston-logan-B08](boston-logan/boston-logan-B08.png) |
| 9 | `n:4025`, Arrivals Level | 7 joins `n:4025` 7 m (r:4026#2>r:4250#0); 9 end overlap `r:4234/r:4250` 36.07 m² at n:4025 | visible | The ramp leaves across the other lanes: its edge line crosses two lanes over 25 m. | compiler (fork arms), renderer (edge lines) | [boston-logan-B32](boston-logan/boston-logan-B32.png) |
| 10 | `r:2825`/`r:2828`, Chelsea / Prescott Street | 2 gap `r:2825/r:2828` 0.118 m | visible | The yellow line of the joining street crosses both directions of Chelsea Street for 25 m. | compiler (merge arms), renderer (edge lines) | boston-logan-B09 |
| 11 | `n:1796`, `r:1798`/`r:4303` | 9 end overlap `r:1798/r:4303` 26.03 m² (12th); found beside `n:5465` | visible | Both arms of a one-lane fork swing 4 m and their edge lines cross twice. | compiler (fork arms), renderer (edge lines) | boston-logan-B57 |
| 12 | `n:541`, Bremen / Bennington Street | 6 bulge `n:541` 24.88 m²; 9 end overlap `r:1847/r:3479` 40.54 m² at n:541 | visible | The south kerb has a notch and a knob, and white and yellow edge lines cross inside the fork. | compiler (fork arms, junction outline) | boston-logan-B29, boston-logan-B41 |
| 13 | `n:1279`, Arrivals Level | 7 joins `n:1279` 3.5 m (r:4267#1>r:1281#0) | visible | An edge line sweeps across the left lane for 15 m to where the ramp parts. | compiler (fork arms), renderer (edge lines) | boston-logan-B34 |
| 14 | `n:2316`, Coughlin Bypass Road | degree-two `n:2316` 1 arms | visible | Two one-way arms meet in a spear of pavement. | compiler (two arms at an acute angle) | boston-logan-B51 |
| 15 | `n:5668`, `n:5671`, parking lane on Bremen Street | 4 through `n:5668` far 2.136 near 0 lane 1.923 m | visible | A parking lane's lines and a cut KEEP CLEAR lie in the street; OSM shares the node. The through deviation at `n:5668` is not seen. | importer (lot aisle not joined to the street) | boston-logan-B16 |
| 16 | `r:4298` | 1 width `r:4298` 6.346 m (right, 40 missing) | minor | A service road under the decks shows as slivers beside them. | compiler (fork arms), hidden by decks | boston-logan-B03 |
| 17 | `r:2398`, Departures Level | 1 width `r:2398` 5.252 m (left, 0 missing) | minor | The deck sways 4 m where the next road parts. | compiler (fork arms) | boston-logan-B05 |
| 18 | `n:2343`, Hotel Drive | 2 gap `r:2653/r:2654` 0.506 m | minor | A small sliver of ground at the mouth and a step in the edge line. | compiler | boston-logan-B07 |
| 19 | `n:4343` | 4 through `n:4343` far 1.939 near 0.871 lane 1.622 m | minor | Small knobs on the kerb at three of four arms. | compiler (junction outline) | boston-logan-B17 |
| 20 | `n:4264`, Departures Level | 6 bulge `n:4264` 59.88 m² | minor | The kerbs wave at the fork and a median bar floats; the tangle to its left is `r:4212`. | compiler (fork arms) | boston-logan-B27 |
| 21 | `r:586`/`r:691`, Massachusetts Turnpike tunnel | 9 lane overlap `r:586/r:691` 85.9 m² | minor | Edge lines of the merging ramp cross the lanes, faint because underground. | compiler (merge arms) | boston-logan-B37 |
| 22 | `r:2043`/`r:4197`, McClellan Highway | 9 corridor overlap `r:2043/r:4197` 8.02 m² | minor | The two centre lines cross each other at a slim angle. | compiler (pair closing) | boston-logan-B38 |
| 23 | `n:2096`, Harborside Drive | 10 corner nose `n:2096+n:2172 r:2174>r:2182` 170.4°, r 0.02 m | minor | The west kerb bellies out 4 m where a lane is added; the nose is not seen. | compiler (lane gain) | boston-logan-B43 |
| 24 | `n:2039`, Porter Street | 10 corner through `n:2039+n:2658 r:2040>r:2661` 175.5°, r 0.5 m | minor | The turn-back has a faceted kerb and cut KEEP CLEAR letters. | compiler (group surface) | boston-logan-B42 |
| 25 | `n:998`, Byron Street | 10 corner nose `n:998 r:999>r:1000` 149.4°, r 0.63 m | minor | Broken centre lines and pavement inside the inner edge line at a right-angle bend. | renderer (bend at a two-arm node) | boston-logan-B45 |
| 26 | `n:4231`, Arrivals Level | 7 joins `n:4231` 7.001 m (r:4232#2>r:4301#0) | unclear | The fork lies under the departures deck; what shows of it is a wedge of pavement. | compiler (fork arms)? | boston-logan-B31 |
| 27 | `r:2007#1`, Hotel Drive | 3 folds `r:2007#1` back 2.201 m, cross 1, cusp 3.32 m | unclear | The fold lies under `r:4212`'s misplaced deck. | - | boston-logan-B11 |
| 28 | `r:3525`/`r:3526` | 2 gap `r:3525/r:3526` 0.029 m | not visible | A private underpass; 3 cm. | - | boston-logan-B10 |
| 29 | `n:2388` | 4 through `n:2388` far 2.24 near 0 lane 1.91 m | not visible | A bent T, as mapped. | - | boston-logan-B14 |
| 30 | `n:5465`, car park | 4 through-lane `n:5465` lane 2.997 (far 1.198) m | not visible | A T of aisles. | - | boston-logan-B18 |
| 31 | `n:544`, Trenton / Glendon Street | 4 through-lane `n:544` lane 2.174 (far 0) m | not visible | A mapped offset crossing. | - | boston-logan-B19 |
| 32 | `n:2272` | 4 through-lane `n:2272` lane 2.052 (far 0.722) m | not visible | A T of drives. | - | boston-logan-B20 |
| 33 | `n:495` | 6 bulge `n:495` 65.56 m² | not visible | A smooth flare; false alarm. | - | boston-logan-B26 |
| 34 | `n:1187` | 6 bulge `n:1187` 19.56 m² | not visible | A fork of two private roads. | - | boston-logan-B30 |
| 35 | `n:1280` | 6 bulge `n:1280` 16.44 m² | not visible | A smooth junction (sixth, taken for `n:2448`). | - | boston-logan-B56 |
| 36 | `n:1903` | 6 bulge `n:1903` 14.88 m² | not visible | A smooth junction (eighth). | - | boston-logan-B58 |
| 37 | `r:2539`/`r:2540`, Transportation Way | 9 corridor overlap `r:2539/r:2540` 0.15 m² | not visible | A bend. | - | boston-logan-B39 |
| 38 | `n:2307`, Neptune Road | 10 corner nose `n:2307 r:3704>r:2308` 156.6°, r 0.02 m | not visible | A smooth fork; the nose is not seen. | - | boston-logan-B44 |
| 39 | `r:2147`/`r:2149`, Massachusetts Turnpike tunnel | 11 void `r:2147/r:2149` 15941.33 m², 11.44 m x 1521.5 m | not visible | Two tunnel tubes: 58 % of the city's void area is ground between them. | - | boston-logan-B46 |
| 40 | `r:4213`/`r:605` | 11 void `r:4213/r:605` 1718.39 m², 14.85 m x 156 m | not visible | Another highway lies between, one level down. | - | boston-logan-B47 |
| 41 | `r:2859`/`r:3604`, Harborside Drive | 11 void `r:2859/r:3604` 1584.98 m², 12.63 m x 132 m | not visible | A real median. | - | boston-logan-B48 |
| 42 | `r:1812`/`r:1817` | 11 void `r:1812/r:1817` 1160.41 m², 15 m x 151.5 m | not visible | Separate ramps. | - | boston-logan-B49 |
| 43 | `r:2150`/`r:2171`, Harborside Drive | 11 void `r:2150/r:2171` 1030.09 m², 12.36 m x 87.5 m | not visible | A real median. | - | boston-logan-B50 |
| 44 | `n:1177` | degree-two `n:1177` 3 arms | not visible | A plain mouth. | - | boston-logan-B52 |
| 45 | `n:1218`, Horace Street | degree-two `n:1218` 3 arms | not visible | A plain T. | - | boston-logan-B53 |
| 46 | `n:1219`, Horace Street | degree-two `n:1219` 3 arms | not visible | A plain T. | - | boston-logan-B54 |
| 47 | `n:2101` | degree-two `n:2101` 3 arms | not visible | A plain T. | - | boston-logan-B55 |

## Zurich

50 places from 58 close-ups: 13 visible, 10 minor, 2 mapped data, 1 unclear, 24 not visible; 7 airside close-ups left out.

| # | Place | Measure and value | Verdict | What looks wrong | Class guess | Image |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `n:1063`, motorway `r:1064`, ramp `r:4810` | 9 lane overlap `r:1064/r:4810` 121.68 m²; 9 corridor overlap `r:1064/r:5835` 69.28 m²; 5 overlap `r:4810/r:5835` 92.94 m²; 1 width `r:1064` 12.566 m (left, 121 missing); `r:1064` 11 m and `r:4810` 8 m outside their own block; mapped 14 m from `r:5835` | visible | The motorway and the ramp are pulled off their mapped lines onto the opposite carriageway: three roads overlap for 100 m, with lane dashes in an X and a hard corner in the kerb. | compiler (arms held on a straight ray) | [zurich-airport-Z34](zurich-airport/zurich-airport-Z34.png), zurich-airport-Z22, zurich-airport-Z01 |
| 2 | `n:1098`, `r:1102`/`r:4299`, service road | 9 end overlap `r:1102/r:4299` 32.9 m² at n:1098; 1 width `r:1102` 7.367 m (left, 69 missing); 2 gap `r:1102/r:1103` 7.9 m; 7 m outside its own block | visible | The two-way road is taken apart: one direction runs off the map over a stream, crossing the other in thin slivers. | compiler (two-way road as a fork arm) | [zurich-airport-Z42](zurich-airport/zurich-airport-Z42.png), zurich-airport-Z04 |
| 3 | `n:3404`, `r:4402`, Flughafenstrasse | 4 through `n:3404` far 12 near 12 lane 1.143 m; `r:4402` 8 m outside its own block | visible | The branch is drawn beyond its mapped bend and shrinks to a thread where it turns back; median bars float at the split. The 12 m cap is a real fault here. | compiler (arms held on a straight ray) | [zurich-airport-Z11](zurich-airport/zurich-airport-Z11.png) |
| 4 | `n:2979` to `n:2981`, Flughafenstrasse, bus road `r:3078` | 9 corridor overlap `r:2982/r:3044` 62.14 m²; 9 lane overlap `r:2982/r:3019` 68.53 m²; 1 width `r:3078` 10.552 m (left, 136 missing); 7 joins `n:2979` 0.285 m (r:2980#1>r:3077#0); `r:3078` 10 m outside its own block; the carriageways also touch (mapped 8 m apart, 8.75 m needed) | visible | The bus road is drawn on the main carriageway: dashes cross in an X, a chip of ground stands in the lanes, the kerb jumps 4 m, two median bars float and the mapped road is a narrow neck. | compiler (fork and merge arms) | [zurich-airport-Z35](zurich-airport/zurich-airport-Z35.png), [zurich-airport-Z58](zurich-airport/zurich-airport-Z58.png), zurich-airport-Z02, zurich-airport-Z26 |
| 5 | `n:2356`, motorway `r:5839`/`r:5934` | 5 overlap `r:5839/r:5934` 124 m²; 9 lane overlap `r:5839/r:5934` 121.35 m²; mapped 10.3 m apart, 8.75 m needed | visible | Five lanes of two carriageways lie on each other for 80 m, lane dashes in pairs under 2 m apart. | compiler (merge arms: `r:5839` is 5 m off its line) | [zurich-airport-Z19](zurich-airport/zurich-airport-Z19.png) |
| 6 | `n:924`, Flughofstrasse / Neue Rohrstrasse | 9 end overlap `r:2450/r:925` 46.81 m² at n:924; 2 gap `r:2450/r:2451` 2.603 m | visible | The two directions of Flughofstrasse part around the branch: wedges of grass and four edge lines open between them for 60 m. | compiler (two-way road at a fork) | [zurich-airport-Z40](zurich-airport/zurich-airport-Z40.png), zurich-airport-Z06 |
| 7 | `r:2093`, motorway | 1 width `r:2093` 6.796 m (left, 0 missing); 5 m outside its own block | visible | The carriageway jogs sideways within 40 m where the map has a smooth curve, and the gore hatch is twisted. | compiler (arms held on a straight ray) | [zurich-airport-Z05](zurich-airport/zurich-airport-Z05.png) |
| 8 | `n:976`, Schaffhauserstrasse | 6 bulge `n:976` 12.19 m² | visible | Both kerbs jump out 2 to 3 m in square lobes where the two carriageways become one road. | compiler (junction outline) | [zurich-airport-Z25](zurich-airport/zurich-airport-Z25.png) |
| 9 | `n:47`, `n:50`, Butzenbüelstrasse | 2 gap `r:51/r:52` 0.069 m; 6 bulge `n:50` 28.13 m²; 7 joins `n:47` 0.424 m (r:48#0>r:3341#0) | visible | The kerb has three lobes and a notch within 30 m and a median bar floats (`r:3341` leaves between two nodes 13 m apart). | compiler (nodes close together) | [zurich-airport-Z09](zurich-airport/zurich-airport-Z09.png) |
| 10 | `n:1183`, Butzenbüelring | 9 end overlap `r:1185/r:2976` 32.27 m² at n:1183 | visible | A turn arrow is painted on a floating median bar, and both kerbs wave 4 m. | compiler (fork arms), renderer | zurich-airport-Z43 |
| 11 | `n:1117`, motorway exit | 11 void `r:2594/r:5857` 1421.96 m², 4.92 m x 792 m | visible | The two lanes jog 4 m in 25 m at the exit; the void itself is the real median. | compiler (fork arms) | zurich-airport-Z50 |
| 12 | `n:5557`, service road | 2 gap `r:5560/r:5561` 0.11 m; 7 joins `n:5557` 1.558 m (r:5561#0>r:5559#0) | visible | The pavement has a corner, and the centre line stops and starts 2 m beside itself. | compiler (two-way roads side by side) | zurich-airport-Z07 |
| 13 | `r:2462`/`r:3509`, Birchstrasse | 9 corridor overlap `r:2462/r:3509` 6.87 m² | visible | The two edge lines cross twice where the median closes. | compiler (pair closing), renderer (edge lines) | zurich-airport-Z38 |
| 14 | `r:4075`/`r:4124`, Mettlenweg | 5 overlap `r:4075/r:4124` 117.19 m²; 9 lane overlap `r:4075/r:4124` 116.02 m² | mapped data | A private road and a lane lie 3 m apart for 40 m and look like one road. | mapped data (ways 662153734, 662153772) | zurich-airport-Z21 |
| 15 | `r:2597`/`r:5289` | 5 overlap `r:2597/r:5289` 29.94 m² | mapped data | Two service roads lie side by side and look like one wide one. | mapped data (ways 192619980, 1006278876) | zurich-airport-Z64 |
| 16 | `n:885`, Flughofstrasse / Neue Rohrstrasse | 9 end overlap `r:3391/r:887` 47 m² at n:885 | minor | A median bar stands in the lane at the fork; the edge lines are clean. | renderer (median stub) | zurich-airport-Z39 |
| 17 | `r:5846`/`r:5848`, motorway | 9 corridor overlap `r:5846/r:5848` 37.06 m² | minor | The carriageways touch, with no median: mapped 9 to 11 m apart, three 3.5 m lanes each. | importer (lane width), mapped data | zurich-airport-Z36 |
| 18 | `r:2962`/`r:5843`, motorway | 9 corridor overlap `r:2962/r:5843` 8.34 m² | minor | The two inner edge lines cross once. | compiler (pair closing) | zurich-airport-Z37 |
| 19 | `n:2591`, motorway / bus road | 7 joins `n:2591` 0.26 m (r:5849#1>r:3772#0) | minor | A 3 m median bar stands in the motorway lanes. | renderer (median stub) | zurich-airport-Z28 |
| 20 | `n:3408`, Flughafenstrasse | 10 corner nose `n:3408 r:3413>r:3407` 162.3°, r 0.02 m | minor | The single-lane road necks between two stop lines and a crossing is cut to four dashes. | compiler | zurich-airport-Z46 |
| 21 | `n:1643`, Hotelstrasse | 4 through-lane `n:1643` lane 2.916 (far 4.044) m | minor | A one-lane loop narrows to about 2 m at its neck. | compiler (fork arms) | zurich-airport-Z17 |
| 22 | `n:7756`, car park | degree-two `n:7756` 1 arms | minor | Two one-way aisles end in a tongue. | compiler (acute aisles) | zurich-airport-Z53 |
| 23 | `n:6017`, car park | 10 corner corner `n:6017 r:6018>r:7929` 150.3° | minor | The aisle's end pokes at the street as a point. | compiler (end cap) | zurich-airport-Z61 |
| 24 | `n:3041`, Flughafenstrasse (known: loopback movement) | known `n:3041` default loopback movement | minor | The loopback movement has no drawing of its own; small steps in the kerbs and a notch in the island show. | compiler (group surface) | zurich-airport-Z57 |
| 25 | `n:383`, city border | 9 end overlap `r:386/r:388` 40.82 m² at n:383 | minor | The road ends have ragged tips; the overlap does not show. | importer (cut at the border) | zurich-airport-Z41 |
| 26 | `r:3343`, under a roof | 1 width `r:3343` 9.677 m (right, 281 missing) | unclear | The road is drawn 8 m outside its own block, but under a translucent roof where nothing shows which is right. | compiler (fork arms)? | zurich-airport-Z03 |
| 27 | `n:1101`, `n:4304`, mini loop | 4 through `n:1101` far 12 near 12 lane 2.955 m; 4 through-lane `n:1101` lane 2.955 (far 12) m; 6 bulge `n:1101` 32.38 m²; degree-two `n:1101` 3 arms; 4 through `n:4304` far 12 near 12 lane 1.265 m | not visible | A round loop, well drawn: 12 m means no edge found. | - | zurich-airport-Z10, zurich-airport-Z12 |
| 28 | `r:2481`/`r:2482`, Flughafenstrasse | 2 gap `r:2481/r:2482` 0.087 m | not visible | A bend. | - | zurich-airport-Z08 |
| 29 | `n:7888`, car park | 4 through `n:7888` far 5.531 near 0 lane 2.91 m | not visible | A T of aisles; false alarm. | - | zurich-airport-Z13 |
| 30 | `n:7544`, car park | 4 through `n:7544` far 5.392 near 0 lane 2.944 m; 4 through-lane `n:7544` lane 2.944 (far 5.392) m | not visible | A T of aisles. | - | zurich-airport-Z14 |
| 31 | `n:2715`, car park | 4 through-lane `n:2715` lane 2.982 (far 2.545) m | not visible | An S of aisles. | - | zurich-airport-Z15 |
| 32 | `n:7372`, car park | 4 through-lane `n:7372` lane 2.96 (far 4.655) m | not visible | A T of aisles. | - | zurich-airport-Z16 |
| 33 | `n:1580`, motorway / service road | 7 joins `n:1580` 0.26 m (r:4802#1>r:1582#0) | not visible | A smooth exit. | - | zurich-airport-Z27 |
| 34 | `r:2717` | 8 markings `r:2717` 0.013 m | not visible | 1 cm. | - | zurich-airport-Z29 |
| 35 | `r:4093` | 8 markings `r:4093` 0.013 m | not visible | 1 cm. | - | zurich-airport-Z30 |
| 36 | `r:2401` | 8 markings `r:2401` 0.012 m | not visible | 1 cm (the keep-clear box on the bend is cut oddly). | - | zurich-airport-Z32 |
| 37 | `r:5067` | 8 markings `r:5067` 0.011 m | not visible | 1 cm. | - | zurich-airport-Z33 |
| 38 | `n:927`, Flughofstrasse | 10 corner nose `n:927 r:3053>r:3055` 163.8°, r 0.02 m | not visible | A smooth merge; the nose is not seen. | - | zurich-airport-Z44 |
| 39 | `n:3335`, Schaffhauserstrasse | 10 corner nose `n:3335 r:3337>r:5702` 162.9°, r 0.02 m | not visible | A smooth merge. | - | zurich-airport-Z45 |
| 40 | `n:3567` | 10 corner nose `n:3567 r:3568>r:3569` 156.6°, r 0.37 m | not visible | A bend. | - | zurich-airport-Z47 |
| 41 | `r:2036`/`r:2956`, motorway | 11 void `r:2036/r:2956` 1476.45 m², 6.16 m x 334.5 m | not visible | A real median. | - | zurich-airport-Z49 |
| 42 | `r:4802`/`r:5849`, motorway | 11 void `r:4802/r:5849` 1241.61 m², 2.47 m x 671 m | not visible | A real median. | - | zurich-airport-Z51 |
| 43 | `r:5724`/`r:5841`, motorway | 11 void `r:5724/r:5841` 991.36 m², 11.66 m x 122.5 m | not visible | A real green median. | - | zurich-airport-Z52 |
| 44 | `r:2996`/`r:2999`, Flughafenstrasse | 11 void `r:2996/r:2999` 702.38 m² | not visible | A real median (taken for the airside tunnel `r:1283`/`r:1286`). | - | zurich-airport-Z59 |
| 45 | `n:3818` | degree-two `n:3818` 2 arms | not visible | A loop of a service road. | - | zurich-airport-Z54 |
| 46 | `n:4020` | degree-two `n:4020` 2 arms | not visible | Two short stubs, as mapped. | - | zurich-airport-Z55 |
| 47 | `n:2432`, Butzenbüelring | 6 bulge `n:2432` 6.5 m² | not visible | A smooth flare (taken for `n:5251`). | - | zurich-airport-Z60 |
| 48 | `n:1617` | 6 bulge `n:1617` 5.06 m² | not visible | A smooth fork (taken for `n:4489`). | - | zurich-airport-Z62 |
| 49 | `n:4518` | degree-two `n:4518` 3 arms | not visible | A plain mouth (taken for `n:1305`). | - | zurich-airport-Z63 |
| 50 | `n:7525`, car park | 6 bulge `n:7525` 5.31 m² | not visible | A smooth junction. | - | zurich-airport-Z65 |
## What the audit misses

- **Measure 1 leaves out the transition zones**, which is where class 1 happens: Boston `r:4212`, 120 m off the map,
  reads 2.63 m (306 of 620 m excluded); `r:494` reads 0.04 m (111.6 m excluded); Zurich `r:5839` 0.03 m (78 m excluded)
  and `r:4810` 0.58 m (128.7 m excluded). Boston's `widthExcludedM` of 4,430 m and Zurich's 4,487 m are the sign of it.
- Overlap (5, 9) counts the result, not the cause: eight of Boston's ten largest overlaps are the one misplaced ramp.
  The crossing decks are all mapped `layer=1`, so the grade test cannot separate them. They are not bridges misread:
  the map does not put `r:4212` there.
- No measure sees edge and centre lines that cross another road's lanes (Philadelphia and Boston, most visible places).
- No measure sees loose median bars, stop lines, arrows or crossing pieces in the lanes, or keep-clear boxes cut straight
  across a bend (Lübeck `n:1865`, `n:2050`; Zurich `r:2401`).
- Joins (7) reads 7 m at Boston's `n:4231`, `n:4025`, `n:493`; the image shows the fork, not a step.
- Found beside listed places: Boston `n:1796`; Lübeck `r:2417`; Zurich `n:1117` (listed only as a void).

## False alarms

- **Voids**: none of the 20 looked at is a real defect (one minor wedge; the rest real medians, two tunnel tubes, separate ramps or bridges). Boston's
  one tunnel pair is 58 % of its void area; Zurich's largest is an airside tunnel.
- **Width and through on bends and Ts of parking aisles** (3 to 5 m, up to 8.6 m at Lübeck's hairpin): the ray or the
  through pair turns the corner. Philadelphia's width list is four such bends and one real fault (`r:1631`).
- **Noses** of 140° to 175°: the sharp apex is hidden under pavement or painted as a gore in almost every case; only
  Boston `n:1957` and the ones listed for another measure look wrong.
- **Gaps** under 0.2 m and all of measure 8 (Lübeck, Zurich: 1.3 cm at most): not visible.
- **The 12 m through values in Zurich**: no edge found at the loop `n:1101`/`n:4304`; real at `n:3404`.
- **Overlap between parallel ways mapped 3 to 4 m apart** (Philadelphia Commerce Street, Zurich Mettlenweg and one
  service pair): mapped data; Commerce Street still looks bad.
- **Degree-two nodes drawn as junctions**: plain mouths where two parallel edges meet one road; only acute ones look
  wrong (Boston `n:2316`; minor at Lübeck `n:1048`, Zurich `n:7756`).

Airside, left out: Boston `n:2448`; Zurich `r:1309`/`r:881`, `r:1306`/`r:5898`, `n:5251`, `n:4489`, `r:5926`,
`r:1283`/`r:1286`, `n:1305`.
