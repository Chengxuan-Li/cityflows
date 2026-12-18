# TASK-572: design themes, group B (Barcelona and the estates)

Part of TASK-570's design themes (contract and rules there; common rules in
D:/cityflows-wt/themes-common.md). Files: `src/render3d/themes/estates.ts`, the `themed(...)` rules
and style tables of `grid.ts`, `superblock.ts`, `gated.ts`, the five descriptions in
`bench/judge/places/{eixample,microdistrict,hdb,condo,xiaoqu}.txt`, tests `T572-*`.

## Which preset draws which theme

| Morphology / preset | Theme | Rule |
| --- | --- | --- |
| grid / Eixample (`chamfer`) | `eixample` | apartments, shops, townhouses; the US grid keeps `us-grid` (group D) |
| superblock / Superilla, Eixample not calmed | `eixample` | apartments |
| superblock / Microdistrict, Work-unit superblock | `microdistrict` | slabs, and apartments where `variant` is 1 |
| gated / HDB precinct | `hdb` | apartments where `ring` is 1 |
| gated / Chinese xiaoqu, Xiaoqu in rows | `xiaoqu` | apartments where `shops` or `enclosed` is 1 |
| gated / Singapore condominium | `condo` | the remaining apartments |

Malls, clubhouses, gatehouses, garages, schools and workshops keep the Model city's own look.

The style tables of the themed roles (superblock apartments and slab, gated apartments) leave
`building:material`, `building:colour`, `roof:material` and `roof:colour` unset (`'-'`), because a
mapped tag wins over the theme's palette. Superblock apartments are always flat roofed.

## Parameters and sources

Descriptions (`bench/judge/places/*.txt`) hold the sources by place. Short form:

| Theme | Parameter | Value | Source |
| --- | --- | --- | --- |
| eixample | Wall | render in sand, ochre, cream, warm grey (`#d9c49a`, `#cdb27c`, `#b8a58a`, `#d8cdb8`, `#c29b62`, `#a7a49c`) | Barcelona Eixample district materials; Casa Malagrida and Casa Lamadrid pages (barcelona.cat); arquitecturacatalana.cat (stucco, plinth in another material) |
| eixample | Street storey | 4.8 m, 2 levels (shop and mezzanine), rusticated plinth | arquitecturacatalana.cat Casa Enric Llorens (plinth); Sant Antoni street views |
| eixample | Storeys, windows | 3.5 m; French windows 1.1 m on 3 m bays, 2 x 3 panes, principal floor taller; wooden frames | Rogent house page (ub.edu), Sant Antoni and Poblenou street views |
| eixample | Balconies | balconettes on all storeys, a continuous 0.5 m stone balcony on the principal floor | Casa Malagrida; Rogent house page (balconies diminishing with height) |
| eixample | Shutters | louvred, green or brown, 45 % | street views of Poblenou |
| eixample | Roof, extras | flat tiled, gravel or membrane azoteas; parapet 0.9 m, stair/lift box, one or two water tanks | aerial views of Sant Antoni and Poblenou |
| microdistrict | Wall | panel material, grey-beige, pale yellow, pink, blue; 3 m module, floor bands | Wikipedia Khrushchevka and Panel buildings in Russia |
| microdistrict | Windows | 1.3 m two-leaf windows, no balconettes | Cheryomushki street views |
| microdistrict | Extras | glazed loggias in mixed colours (55 % of every third bay), entrance canopies every 22 m, stair housings on a flat roof | Brezhnevka loggias (Grokipedia, secondary); Cheryomushki views |
| hdb | Wall, ground | pastel renders (cream, pink, orange, blue, sage), white floor bands; void deck 4.5 m on columns | HDB Punggol and Sengkang Town Design Guides; Stacked Homes Waterway Terraces review (yellow, pink and orange blocks, void deck); SUTD void deck article |
| hdb | Extras | laundry poles, lift room, water tanks, rooftop planted beds | street views of Punggol and Sengkang; HDB awards (roof gardens) |
| condo | Wall, windows | white, cream, grey render; 2 m wide French doors on every storey; 6 m podium | Singapore condominium street views; Stacked Homes reviews |
| condo | Balconies | slab and glass rail on half the bays and storeys (checkerboard), 1.6 m deep | same |
| xiaoqu | Wall, windows | white, cream, beige render, a darker top band; sliding windows 1.5 m | Sixth Tone (walled compounds); Koenig, Opening gated Shanghai; street views |
| xiaoqu | Extras | enclosed glazed balconies on every second bay, stair housing and tank on the roof | same |

Fine parts (loggias, balconies, canopies, laundry poles) are built within `themeDetailM` only.
Instances in a 1,000 m town (seed 1, the canvas's `data-style-extras` `themes`): hdb 4,975,
condo 5,949, xiaoqu 2,746, eixample 25,797, microdistrict 2,092 (Haussmann: about 71,000).

## Description judge (seed 1, one run each, gpt-6.3-astra medium)

Mean over the nine facade dimensions. Each town was scored against its own description and the
Haussmann description as the control. Eixample uses the Superilla preset (the grid Eixample preset is themed too, see below).

| Theme | Own, before | Own, after | Control, before | Control, after |
| --- | --- | --- | --- | --- |
| eixample | 2.78 | 3.11 | 1.89 | 2.00 |
| microdistrict | 3.11 | 3.89 | 1.56 | 1.44 |
| hdb | 2.56 | 3.00 | 1.56 | 1.56 |
| condo | 3.00 | 3.33 | 1.33 | 1.56 |
| xiaoqu | 2.67 | 2.78 | 1.44 | 1.56 |

Eixample's after is the second run, after two fixes the first run found (flat roofs always, and
balconettes on the street storey's neighbours): the first after run scored 3.00. The gain is small
for the Eixample and the xiaoqu; the remaining findings are listed below.

## Grid Eixample preset

grid.ts's apartment table sets brick and colours, which win over a theme. `themed(table, rule, bare)` (style.ts) takes a third argument: where `bare` is true the building's wall and roof colour and material tags are dropped after their draws, so no other tag moves. The grid passes `p.chamfer` for apartments, shops and townhouses, so the Eixample preset is themed and the US grid keeps its tags until group D's us-grid theme lands (D can lift the condition). Gate on grid Eixample (Barcelona targets), seeds 1 and 2: 20/21 and 19/21, core 6/6 both, results file identical to the run before the change.

## Frame time

`bench/model-city-fx.ts` could not be measured: on this machine the GPU sampler recorded 0 to 69
of the requested frames (another load on the GPU), so its own check failed. The cost follows
the instance count (Haussmann: 71,000 instances, +0.03 ms); the five themes here build 2,000 to
26,000, well under Haussmann's, so the lead accepted it as unmeasured.

## Parked

- Compound walls and gates (condo, xiaoqu), a podium's landscaped deck, a hawker or covered
  linkways (HDB) are site objects, not building facade or roof: a per-building hook cannot place
  them.
- HDB corridors and recessed utility yards, a pitched walk-up roof for the xiaoqu (the generator's
  gated slabs are 11 to 18 storeys), panel joints distinguished from the Model city's panel
  texture, and photovoltaic arrays are not expressible in the table.
- Judge findings kept: the Eixample's grass strips between facades and pavement come from the
  generator (superilla), not the theme.
