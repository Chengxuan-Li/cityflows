# TASK-573: design themes, group C (UK)

Brief: docs/tasks/TASK-570.md (contract, brief template). Themes in `src/render3d/themes/uk.ts`;
written places in `bench/judge/places/{uk-terrace,back-to-back,uk-postwar}.txt` (sources there).

## Which theme

`uk-terrace.ts` writes both presets. `themed(ukTerrace.styles, (role, p) => ...)`: townhouses and
shops are `back-to-back` where `p.backToBack === 1` (the Leeds preset) and `uk-terrace` otherwise;
sheds and works keep the Model city look. `uk-postwar.ts`: every role but `garage` and `workshop` is
`uk-postwar`. The tables' wall tags are dropped for the themed roles (terrace townhouse and shop,
postwar slab and tower), so the theme's palette applies; postwar apartments and low-rise
maisonettes keep their mapped brick. Roof tags stay (slate, concrete).

## Parameters and sources

| Parameter | Value | Source |
| --- | --- | --- |
| uk-terrace wall | brick; London yellow stock (`#c4ad78`, `#bba66f`, `#b9a074`) and red (`#a8503a`, `#9c4a37`, `#b25b40`) | Walthamstow listings: yellow brick with red detailing, red brick, "Warner houses" (onthemarket.com/details/17922514; vebra.com property 34503924) |
| uk-terrace street storey | 3.3 m, 1 level, render base, shops in parades and at corners | Walthamstow street views (Hoe Street, Wood Street); Historic England, "Terraced Housing" |
| uk-terrace windows | 1.0 m sashes on 2.5 m bays (two per 5 m house: bay and porch), 2 x 2 panes, white frames, stone lintel cap | Listings with sash windows and bays (vebra.com, rightmove E17 terraces) |
| uk-terrace extras | canted bay at each house's first bay (one storey, 40 % two), panel, glazing, slate lean-to roof; front door with surround, hood and step; party-wall chimney stacks with 2-4 pots | Listings: bay windows, recessed porches; Historic England; Walthamstow aerial and street views |
| uk-terrace roof | slate 90 %, tile 10 %; greys `#4e5257` to `#5a5f66`; dormers 15 %, roof windows 20 % of the region's | Welsh slate roofs, loft conversions (listings above) |
| back-to-back wall | brick, sooty reds (`#9a4a38`, `#8c4232`, `#a65a40`, `#7e3d30`, `#934836`) | Harrison (2019), Historic Area Assessment of Harehills (eprints.whiterose.ac.uk/139448); Geograph SE2734 (geograph.org.uk/photo/558571) |
| back-to-back windows | 0.95 m sashes on 2.4 m bays, gritstone-grey sill and lintel band (`#b3ad9f`), no bays | Harrison (2019, 2017); Geograph SE2734 |
| back-to-back extras | door with hood and step on the last bay, party-wall stacks | Harrison; Geograph SE2734 |
| back-to-back roof | slate 95 %, dormers 30 % | Harrison |
| uk-postwar wall | panel (precast concrete), greys and off-whites (`#b8b4aa`, `#cfc8b8`, `#9a958c`, `#aaa699`, `#d8d2c4`) | Municipal Dreams (Aylesbury); UCL Bartlett on Thamesmead; Icon Eye |
| uk-postwar storeys | 2.8 m pitch, 3 m street storey with garage doors; wide plain windows (1.7 m, no surround), deck edge courses every floor, parapet | Building.co.uk (Aylesbury); Architecture Today, deck access |
| uk-postwar balconies | access decks on storeys 1, 4 and 7 along street fronts, 1.4 m deep, concrete-grey rail | Building.co.uk (route decks at second-floor level); UCL Bartlett (Thamesmead walkways) |
| uk-postwar roof | flat: bitumen 60 %, gravel 30 %, membrane 10 %; pitched: concrete tile; no chimneys or dormers; extras: lift and stair housing (two on 8 storeys or more) and a water tank on half | Municipal Dreams; Aylesbury and Thamesmead descriptions above |

## Validation

Facade judge against the written places (gpt-6.3-astra, medium, seed 1, one run each; control
Haussmann). Before is main 4d720203.

| Town | Own, before | Own, after | Control, before | Control, after |
| --- | --- | --- | --- | --- |
| uk-terrace (500 m) | 2.56 | 3.22 | 1.67 | 1.67 |
| back-to-back (Leeds preset, 600 m) | 2.44 | 3.11 | 1.44 | 1.67 |
| uk-postwar (700 m) | 2.33 | 2.56 | 1.56 | 1.33 |

The terrace "after" is the second after-run: the first scored 3.00 (terrace) and 3.11 (back-to-back)
and showed the canted bays missing (a threshold put them out of reach), fixed before the second.

Remaining findings are generator geometry, parked:
- roofs are per-house transverse ridges and hips, not one street-parallel ridge per terrace;
- no front gardens with walls (the extras do not know the garden depth; a wall at a guessed depth
  would sit in the pavement where there is no garden): needs a footprint or plot hook;
- no rear yards, sheds or alley walls, no washing lines across the street;
- the estate at seed 1 has few slabs and no towers, no podium or elevated links, decks stop at each
  short building.

Extras in a 1,000 m town (`data-style-extras` `themes`): uk-terrace 27,618, uk-postwar 2,773
(Haussmann about 71,000), fine parts within 150 m. Roof parts fall (28,736 against 94,015 for the
terrace) because the theme sets the region's chimneys to 0. Extras build 634 ms against 766 ms
plain. Frame time with `bench/model-city-fx.ts` did not run: the machine was shared and the bench's
one-submission-per-frame check failed at 96 to 0 frames of 240; to rerun on an idle machine.
