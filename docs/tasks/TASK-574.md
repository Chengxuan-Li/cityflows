# TASK-574: Design themes, group D (Americas and Japan)

Four themes for the framework of TASK-570 (`docs/tasks/TASK-570.md`): `us-grid`, `sprawl`,
`tokyo`, `machiya`. Theme data and extras in `src/render3d/themes/americas-japan.ts`; the
morphologies' `themed(...)` lines in `sprawl.ts` and `japanese.ts`; the written descriptions the
judge scores against are `bench/judge/places/{us-grid,sprawl,tokyo,machiya}.txt` (each with its
sources, committed before the theme code). Image references: street views only, none stored.

## Who draws which theme

- `sprawl`: role `house`. Garages and retail boxes keep the Model city look.
- `japanese` (both presets): `tokyo` for `house`, `apartments`, `slab`, `shop`; `machiya` for
  `townhouse` always, and for `house` and `shop` when `params.kyoto === 1` (the Kyoto preset).
  Shrines, temples and schools stay themeless. Both presets' house and townhouse tables leave
  `building:material` and `building:colour` out, so the theme's wall applies (siding in Tokyo,
  plaster in Kyoto); Tokyo's roof colours lose their green and drop to six greys and a dark red.
- `us-grid`: the theme data is here, but `grid.ts` is group B's: it adds
  `themed(grid.styles, (_r, p) => (p.chamfer ? 'eixample' : 'us-grid'))`. Until that lands the
  US grid is not themed in this branch (the captures below used that line locally, not committed).
  The grid table's `building:material: brick` on apartments and shops is mapped, so those keep
  the Model city's brick colours over the theme's palette; dropping material and colour from
  those two roles (B's file) lets the palette apply.

## Parameters and sources

| Theme | Parameter | Value | Source |
| --- | --- | --- | --- |
| us-grid | Wall | brick; reds and brown-reds, some painted brick (cream, grey) | Street views of Portland Pearl, Manhattan UWS, Point Breeze; SAH Archipedia, "Commercial Blocks" (sah-archipedia.org/buildings/IA-01-CE413) |
| us-grid | Street storey | 4.2 m, shops 7 m units, 3.1 m glazing, green and navy fascias; stone base with a door elsewhere | Wisconsin Historical Society (two-part commercial block, wisconsinhistory.org/Records/Article/CS4133); St. Louis Cultural Resources, "The Walking City: Commercial Structures" |
| us-grid | Storeys, windows | 3.4 m pitch; 1.05 m double-hung (1 across, 2 up) on 3.1 m bays; white frames, lintel surrounds | Same street views; SAH Archipedia |
| us-grid | Ornament | 0.6 m projecting cornice, stone trim | History Colorado, "Nineteenth-Century Commercial" (bracketed cornices, parapets, historycolorado.org/node/3860) |
| us-grid | Roof | flat bitumen, membrane, gravel; houses grey shingle; chimneys 50 % | Street views (flat roofs behind parapets) |
| us-grid | Extras | porch (raised slab, two posts, flat roof) on 80 % of houses; fire escape (platforms, rails, ladders) on 75 % of apartments and shops within 225 m | Street views (stoops and porches on Point Breeze, fire escapes on the UWS) |
| sprawl | Wall | siding (cream, tan, grey-blue, sage, white) over a brick base on the street storey; the table now mixes brick 3, wood 4, plaster 2 | Coventry Homes, Elite series, Plano (two-storey brick homes); Plano listings (brick and stone veneer, stucco) |
| sprawl | Windows | 0.95 m, 2 x 3 panes, white frames, no surround; 20 % louvred shutters | Plano listings and the plano-subdivision and plano-west fixtures |
| sprawl | Roof | asphalt shingle 90 %, greys and browns; dormers 3 %, chimneys 35 % | Plano builder spec sheets (CertainTeed dimensional shingles), Plano listings (composition roofs) |
| sprawl | Extras | attached garage door (4.8 m or 2.5 m by wall length, 2.15 m high, battens within 150 m) on 90 % of houses; covered porch at the door on 60 % | Plano listings ("garage faces front") |
| tokyo | Wall | siding; white, beige, greys, brown, dark grey | athome, "siding design" (siding on over 80 % of new detached houses); Wikipedia, "Housing in Japan"; JEEPE exterior guide |
| tokyo | Street storey | 2.7 m, neutral base with a door | Suginami street views |
| tokyo | Windows | 1.6 m sliding aluminium, silver frames; first upper floor to the floor behind a rail (a veranda door) | Suginami street views; De Gruyter, "Harumi Apartments" (a balcony to each flat) |
| tokyo | Roof | thin slate-like sheet 45 %, metal 30 %, grey kawara 25 %; flat roofs membrane | MLIT housing in Japan (sloped roofs against heavy rain); JEEPE |
| tokyo | Extras | block wall with a gate gap on 60 % of houses; AC units; laundry on the rail within 150 m; on small apartment blocks an open corridor and rail per floor, a steel stair, a water tank; a utility pole before one house in four | Tokyo residential street studies (NAJUA-Arch 48650); Harumi Apartments (gallery access); Suginami street views |
| machiya | Wall | plaster over the upper storey, cream and earth (`#e9e2d0`, `#d8c9ab`, `#c8b694`, `#dcd8cc`, `#b9a583`) | nippon.com, "Recognizing Design Features in Kyoto's Machiya Townhouses" (plastered upper facade); Wikipedia, "Machiya" |
| machiya | Street storey | 3.0 m, all dark timber lattice (koshi), 3 m units | nippon.com (koshi lattices); JAANUS, "machiya" |
| machiya | Upper storey | 2.8 m (the lowest the shader allows; tsushi nikai); mushiko-mado 1.1 m wide, 0.4 m high, 7 bars, dark frames | nippon.com (mushiko-mado, low upper floor against fire); JAANUS |
| machiya | Roof | grey kawara (`#5b5e63`, `#4e5157`, `#62656a`, `#55585d`); no chimneys, dormers or roof windows | nippon.com (kawara, ichimonji eaves) |
| machiya | Extras | hisashi: a 0.9 m tiled eave and a plaster fascia along every street front; planters at some doors within 150 m | nippon.com, Wikipedia (hisashi) |

## Validation

Description judge, seed 1, one run per pair (gpt-6.3-astra, medium); control `haussmann.txt`.
Scores are the match from 1 to 5, own description then control.

| Theme | Town | Before own / control | After own / control |
| --- | --- | --- | --- |
| us-grid | grid, US grid, 600 m | 2.78 / 1.67 | **3.22** / 1.67 |
| sprawl | sprawl, 1,000 m | 2.67 / 1.44 | **3.56** / 1.33 |
| tokyo | japanese, Tokyo residential, 500 m | 2.44 / 1.78 | **3.22** / 1.44 |
| machiya | japanese, Kyoto machiya, 500 m | 1.67 / 2.00 | **2.44** / 1.56 |

Machiya's before series is the Kyoto preset on main; an earlier default-preset run (Tokyo
generator, machiya description) scored 1.56 against haussmann 1.78.

Frame time and instances, 1,000 m towns, Model city, Balanced, 1920 x 1080, themed against plain
(median-free single run, after a warm-up page; `bench/model-city-fx.ts` itself could not run on
this machine: it stopped on "one render submission per captured continuous frame" even for
Luebeck, so the numbers come from the same measurement in a scratch script):

| Town | Frame ms themed / plain | GPU ms themed / plain | Theme instances |
| --- | --- | --- | --- |
| grid (US grid) | 1.2 / 1.2 to 2.4 | 1.8 / 1.9 | 2,007 |
| sprawl | 1.3 / 1.6 | 1.9 / 1.5 | 902 |
| japanese (Tokyo) | 1.6 / 1.5 | 1.8 / 2.0 | 13,124 |

The Kyoto preset is not selectable in the bench; its extras are two boxes per street wall and
an occasional planter.

Remaining mismatches, from the after verdicts (judge findings, not gates):

- machiya: the generator lays ridges at right angles to the lane and leaves gaps between houses
  (the Kyoto preset is TASK-569's), the shader draws lattice bays between light posts and flat
  panels (no slats at 40 to 80 mm, no sliding entrance: a contract change), solar panels and
  tanks remain on some roofs, the shared house table gives Kyoto houses Tokyo's flat, skillion and
  hipped roofs.
- us-grid: fire escapes are platforms and ladders, not diagonal stairs; no front fences or
  steps; the grid generator leaves grass between corner blocks and the pavement.
- sprawl, tokyo: not parked in the verdicts beyond the above; no back-yard fence (the first
  attempt put 1.8 m boards where no lot line is known and read as stray lines).

Parked: back-yard fences and overhead wires (they need lot lines and street polylines in the
extras API), per-role wall materials within one theme (the shader has one wall material per
theme).

## Follow-up after TASK-569 (lead review of PR 186)

- Machiya ridges: the `townhouse` role (the Kyoto machiya) carries `roof:orientation=across`
  (`fixed` in its style row), so the ridge runs along the street (hirairi) on a plot deeper than
  wide; the importer and `roofs.ts` already read the tag. Kyoto's generated geometry is
  unchanged: `dev/reference/gate.ts --only "japanese:Kyoto machiya,japanese" --seeds 1,2` gives
  an identical comparison JSON before and after, and Kyoto passes (18/20, core 6/6) at both seeds.
- Judge, machiya, seed 1, after the orientation: own 3.00, control haussmann 1.67 (was 2.44 and
  1.56).
- Parked: a Kyoto-only house roof table. The style tables are per role, not per preset, so
  Kyoto's ordinary `house` role still draws Tokyo's gabled, hipped, skillion and flat mix; a
  preset-keyed table needs a change in `style.ts` (the framework). The lattice's light posts and
  the missing sliding entrance stay contract follow-ups.
