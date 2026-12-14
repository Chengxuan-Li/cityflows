# TASK-541 — Roof shape, colour, texture and accessory variety

Status: built 2026-12-14 on `task/541-roofs` from main `e44943f1` (Claude subagent for the lead); owner request of
2026-12-14 ("can we also add some roof shape / texture / color / accessory geometry variations (and more types?)").

**Goal.** Believable variety in roof shape, colour, surface and roof accessories, and more roof types, the Model city
first. Display only and deterministic; geometry cleanness first; mapped roof tags win; the mix by app rules, never by
per-id lists; the diorama and Standard keep their look; the light/dark UI switch never changes the city.

## Root cause of the uniform look

Mapped roofs carried window seed 0, so the Model city's shader gave every mapped pitched roof the same terracotta and
every flat roof the same grey; the guessed roofs (TASK-5xx, `guessed-roofs.ts`) knew gabled and hipped only.

## Built

- **Region rule** (`roof-finish.ts` `roofRegion`): the city's `country` if the data carries it (gb, ie → slate;
  us, ca → asphalt shingle; central, western and northern Europe → clay tile; others neutral), else boxes round
  `geo.origin` (British Isles, North America, Europe), else neutral.
- **Finish and colour** (`roofFinish`): pitched roofs take tile, slate, concrete tile, standing-seam metal, shingle
  or copper; flat roofs gravel, bitumen, membrane or green; each from a restrained palette, picked by the outline's
  seed and weighted by region (tile region: 73% tile; slate region: 60% slate; shingle region: 72% shingle). Mansards
  lean to slate and metal, skillions to metal. Mapped `roof:material` and `roof:colour` win (the colour kept in hue,
  its saturation and lightness held within the palette's range). The finish reaches the shader in the `facade`
  attribute of window-less surfaces (finish code, packed sRGB, tone); Standard and the diorama do not read it.
- **Texture** (`style-looks.ts` `modelRoofFinish`): courses aligned to the slope for tile, slate, concrete tile and
  shingle, standing seams for metal and copper, grain for gravel, laps for membranes, patches for green roofs, a
  weathering noise; the detail fades with distance into the mean shade. Glass and solar finishes for the
  accessories. No image assets.
- **Shapes** (`guessed-roofs.ts` `guessRoof`): beside gabled and hipped, half-hipped, pyramidal (small, near-square
  footprints), mansard (tall and deep blocks), skillion (narrow low annexes) and gambrel, by footprint, height and the
  region's mix; pitch follows the footprint depth and the region. Halls, civic buildings, tall blocks and tagged flat
  roofs stay flat as before.
- **Accessories** (`roof-accessories.ts`, the Model city's extras, within 800 m of their centre): the roof's planar
  faces are found from its triangles; on them chimneys (upper third, brick or render, a cap; more in Britain), dormers
  (on mansards and gambrels, and some large slopes; window rows like the walls'), roof windows, solar panels on the
  sun-facing slope (south, or north south of the equator) and vents, each fitted wholly within its face and lifted a
  few centimetres along the plane's normal. Guessed and mapped pitched roofs; not churches, canopies or fallbacks.
  Flat roofs (`rooftops.ts`, Model city only) add skylights and now and then a solar rack; water tanks stay in North
  America. The diorama's roof props are unchanged.
- **Snow** (`roof-snow.ts`): lies on the guessed roofs as before and on the accessories' tops.
- Gable infill takes its building's seed, so it matches its walls in the diorama too. Guessed roofs stand on the
  building's base from the context (`RoofSource.base`) instead of the lowest corner's ground.

## Results

Frame time, Model city at Balanced (`bench/model-city-fx.ts`, 4 rounds, medians; RTX 4070 SUPER, ANGLE D3D11):

| View | Frame before | Frame after | GPU before | GPU after |
| --- | --- | --- | --- | --- |
| Freiburg old town (250, 150, zoom 4, pitch 35, bearing 30) | 1.95 ms | 2.01 ms | 1.93 ms | 2.00 ms |
| Munich (100, 300, zoom 5, pitch 45, bearing 20) | 1.63 ms | 1.69 ms | 1.63 ms | 1.67 ms |
| Freiburg, the default view | 1.76 ms | 1.73 ms | 1.75 ms | 1.73 ms |

Up to 0.07 ms a frame; not tied to the quality preset. The extras' one-off build (`data-style-extras-ms`) grows from
about 100 to 190–200 ms in Freiburg (46,000 accessory triangles on 788 guessed and 998 mapped pitched roofs) and from
67 to about 105 ms in Munich; the radius keeps it bounded.

Gates on the branch merged with main `6fa92559`: `npm run check` passes (unit 3,112 passed, 5 skipped; build done);
`test:city` 500 passed, 8 skipped, no hash re-pinned (display only); `test:traffic:light` 5 passed, 1 expected fail;
`test:e2e:light` 86 passed, 1 skipped; V109, V115, V510, V511, V513, V524 and V525 9 passed.

Screenshots (same camera before and after: 3D, Model city, daylight) in `D:/cityflows-wt/541-shots/`.

## Open questions

- Standard is unchanged (optional in the brief): its roofs keep their own colours.
- The region rule's country list and the shares are a first reading; a city whose data carries no country and lies
  outside the three boxes reads neutral.
