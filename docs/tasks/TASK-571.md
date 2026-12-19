# TASK-571: design themes, group A (continental)

Group A of TASK-570's themes: the `medieval` theme (new) and a refinement of `haussmann`. Files:
`src/render3d/themes/continental.ts`, the `themed(...)` line and style table of
`src/citygen/morphology/medieval.ts`, `bench/judge/places/medieval.txt`, tests
`tests/render/T571-continental-themes.test.ts` and `tests/citygen/T571-medieval-theme.test.ts`.
`haussmann.ts`, the shader and the shared theme files are untouched. One edit outside the list:
`tests/render/T570-themes.test.ts` asserted that medieval's row is an empty stub; it now asserts it
is filled.

## Medieval

References only (no image stored); sources are also at the end of `places/medieval.txt`.

| Parameter | Value | Source |
| --- | --- | --- |
| Wall | lime render, 12 colours (weights by repeats): cream `#eadfc4`, pale yellow `#e4d29f`, ochre `#d8b67f`, pale pink `#e5c3b4` (each twice), salmon `#dba990`, terracotta `#c98a63`, `#c47f5c`, pale green `#c9cfb8`. The Regensburg tones outweigh Siena's terracotta two to one | Regensburg Altstadtschutzsatzung (4 Dec 2007): fronts in lime plaster, no glaring or glossy colours; Gestaltungshandbuch Altstadt (lime render); Denkmalliste Arnulfsplatz (yellow render); Siena: brick and terracotta fronts (Wikipedia "Palazzo Pubblico", visitsiena.it "Historic palaces", The American Conservative "Siena's Medieval Cityscape") |
| Style table | the townhouses write no `building:material` or `building:colour`, so the theme's palette applies (mapped tags would win). Joined-plot halls (`shop`) keep their own colours and flat roofs; church and tower are not themed | contract (TASK-570: mapped first) |
| Street storey | 3.5 m, one level; shops 4.4 m units, glazing 2.5 m, brown or green fascias, dark oak frames, round arches; elsewhere a stone-coloured base with a dark oak door | Arched, timber- or stone-framed shop openings on Regensburg and Siena streets (street views of Haidplatz, Keplerstrasse, Via di Città) |
| Storeys, windows | 3.0 m pitch; windows 0.9 m wide on 3.3 m bays (much solid wall), sill 0.9 m, head drop 0.75 m, 2 x 2 panes, dark timber frames, no French windows; plaster surround 0.12 m in a lighter tone with a flat cap | Fasche (plaster or stone window surround): Gestaltungshandbuch; small windows in wide piers: street views |
| Ornament | trim `#f2ecdb`, eaves cornice 0.3 m, no string courses, no quoins, no balconies | Palazzo and Altstadt photographs: little ornament on the street fronts |
| Shutters | louvred leaves on 45 % of windows, green `#5b6e4c` or brown `#6d4a33` | Regensburg and Siena street views |
| Roof | clay tile 94 % (slate 6 %), mansards all tile; flat 30 % tile, rest gravel and bitumen. Colours `#a85a3c`, `#9c4f35`, `#b4673f`, `#8f4631`, `#a65f40` | Altstadtschutzsatzung: roofs in natural-red fired beaver-tail clay tiles; Denkmalliste Alter Kornmarkt 5 (beaver-tail double lap); Siena's curved tiles |
| Roof objects | chimneys 1.4 x the region's, dormers 1.1 x, roof windows 0.1 x | aerial views of both old towns |
| Extras | none | |

Not drawn: half-timbering. `facade.wall.halfTimber` is a flag for the whole theme, so it would
timber every house; Regensburg's fronts are render and Siena's brick. A share per building needs a
contract change (see below).

## Haussmann refinement

The facade judge's list for group A, and what was done in `continental.ts`:

| Finding | Change |
| --- | --- |
| entresol not its own row | shopfront glazing 3.5 to 2.8 m: the shader draws the entresol's windows over the fascia only when 1 m is left under the storey's top (it was 0.4 m); the 5.4 m street storey is unchanged (T570 pins it) |
| noble floor too little distinguished | window height scale `[1, 0.97, 0.95, 0.9]` to `[1, 0.92, 0.88, 0.84]`; surround 0.16 to 0.18 m, cap 0.32 to 0.4 m; string courses 0.2 to 0.26 m; cornice 0.7 to 0.8 m |
| no distinct carriage door | the stone base already draws a 2.6 m arched door on the first run of a wall; its stone and door colours are a little lighter and darker so that it reads. Its size, a surround and a double leaf are not in the table |
| plain balcony supports | not in the table: the consoles are drawn by the shared balcony lines (`themes/extras.ts`) |
| flat roofs where mansards are expected | generator: the apartment roles wrote `roof:shape` `mansard: 3, flat: 2`, and a mapped shape wins over the theme. Lead's review: changed to `mansard: 9, flat: 1` in both roles (haussmann.ts, roof weights only). The Haussmann fingerprint gate at seeds 1 and 2 is byte-identical before and after |
| green strip between shops and pavement | generator (unchanged) |

## Validation

Seed 1, 600 m, oblique and street views, one run each (gpt-6.3-astra, medium), own description then
control (tokyo.txt). Captures and verdicts in `D:/cityflows-wt/571-themes-continental-shots`.

| Town | Own, before | Own, after | Control Tokyo, before | Control Tokyo, after |
| --- | --- | --- | --- | --- |
| medieval | 3.00 | **3.89** | 1.89 | 1.44 |
| haussmann | 3.33 | **3.89** | not run (1.33 in TASK-570) | 1.56 |

Medieval after: balconies 5, relatedObjects 5, wallFinish 4, ornament 4, roofObjects 4, character 4,
windows 3, groundStorey 3, roofs 3. The remaining findings: roofs read broader and shallower than
45 to 60 degrees with hips (generator), windows too tall (the table's head drop is already 0.75 m),
regular window spacing and no reveals (the table cannot vary a bay or recess a window), too few
tall chimneys, arched shop glazing too open, stepped gables absent.

Frame time (Model city, Balanced, 1920 x 1080, 1,000 m town, `bench/model-city-fx.ts`, 3 rounds):

| Town | Frame, themes | Frame, plain | GPU, themes | GPU, plain |
| --- | --- | --- | --- | --- |
| medieval | 1.72 ms | 1.85 ms | 1.68 ms | 1.62 ms |
| haussmann | 2.08 ms | 2.08 ms | 2.06 ms | 2.09 ms |

Medieval adds no extras. Haussmann's extras are unchanged (about 71,000 parts).

## Findings for the lead (contract or generator)

1. Half-timbering per building (a share), or a second wall palette by building, would let the
   medieval theme show a few timbered gables and Siena's brick. Default: leave out.
2. Window reveals (a recessed frame) and per-bay irregularity are not in the table.
3. Haussmann's base (non-shop) street storey has no entresol row, a carriage-door surround or a
   second leaf; per-storey surrounds (pediments on the noble floor only) are not expressible.
4. Done: Haussmann roofs are mostly mansards (see above).
