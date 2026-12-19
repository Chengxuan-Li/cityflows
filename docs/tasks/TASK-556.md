# TASK-556 — Generation lab: streets, plots, buildings, parking and greenery by urban morphology

Status: phase 1 built 2026-12-17 on `task/556-genlab` from `main` at `72b21ad2` (Claude subagent for the lead);
its rules are drafts until TASK-562's references and TASK-563's judge recalibrate them (below).

**Goal.** Owner request 2026-12-17: "we need another lab for generation. continuing previous city generation
(mainly streets), we need building footprint generation (which may need the parcel / plot area division/
generation). generated buildings will be auto styled randomly. make it interactive like the building lab. try
learning from different urban morphologies, e.g. medieval city; grid; superblocks; paris haussmann; uk row houses;
uk postwar public housing; usa sprawl; singapore/asian gated communities; japanese neighborhoods. should contain
street generation logic, building generation logic and style mapping setting, parking lots generation logic, and
greenery generation logic". Geometry cleanness and reasons over throughput; the lab looks like the Building lab.

## Design

One pipeline for every morphology (`src/citygen/morphology/generate.ts`), each stage a pure function of the
options and a random stream of its own (`createRandom(seed).derive(stage)`), so the same options give the same
plan and XML on every engine (the citygen lint rules apply: no trigonometry, logs or powers, no locale or clock).

1. **Streets** (`MorphologyBuild.streets`): a `Network` of points and streets, each street with a role
   (`arterial`, `collector`, `local`, `street`, `lane`, `alley`, `cul-de-sac`); roles map to OSM tags and a
   clearance, the distance from the centreline that buildings keep (`network.ts` `ROLES`: arterial 12 m,
   collector 10.5, local and cul-de-sac 8, street 6.5, lane 4, alley 3.5; the first three as `buildings.ts`'s
   `CLEARANCE_M`).
2. **Blocks** (`network.ts`): the bounded faces of the street graph (half-edge tracing; a dead end runs in and out
   of its face) and each face's lot line, the face offset inward by each edge's clearance: mitred at gentle
   corners, rounded at sharp outward bends and round the cap of a dead end, chamfered at convex corners when asked
   (Barcelona), a short offset edge that turns over dropped. A lot line must keep every street's clearance, not only
   its face's: a wider street leaving a junction of the face at a narrow angle raises the two face edges' clearance
   there (`clearLot`). Faces under 400 m² or with no clean lot line get none.
3. **Zoning** (`MorphologyBuild.zone`): each block's use (`perimeter`, `square`, `park`, `church`, `commercial`,
   `open`, `none`) and subdivision: `perimeter` strips of a depth and frontage range along the fronting roles,
   `split` (recursive oriented-box halving to a target area), `whole` or `none`.
4. **Plots** (`parcels.ts`): perimeter strips; corner plots at sharp convex corners and chamfers; runs joined at
   gentle bends and cut by arc length into plots of drawn frontage, each cut square to the front; a back line that
   folds (inside a tight curve) is folded to a point, and a run that would fan many plots into a point tries
   shallower depths first; the block tries its depth at 100 % down to 50 % until no plot is dropped. Every plot is
   kept only if simple, at least 3.5 m wide, inside the lot and apart from the plots kept before it.
5. **Footprints** (`footprints.ts`, `MorphologyBuild.footprints`): attached rows along the front (party walls,
   corner L-shapes), detached houses (front, side and rear setbacks, coverage, a garage beside), buildings along
   the back or centred; every footprint is kept only if simple, at least 3.5 m wide, inside its plot and apart
   from the others. Each carries the rules that made it, for the lab's facts.
6. **Parking** (`parking.ts`): forms `surface-lot` (built: a strip mall's lot between its building and the
   arterial, a service drive from the side street, `amenity=parking` with a `parking_aisle`), `on-street`,
   `driveway`, `garage`, `underground` (phase 2).
7. **Greenery** (`greenery.ts`): `park`, `garden` and `courtyard` (a block's yard), `street-trees` (both sides of
   the lined roles at a spacing, clear of junctions and lots), `yard-trees`, `square`.
8. **Style mapping** (`style.ts`): each building's tags drawn from its morphology's table for its role, one
   weighted value a tag (`building`, `roof:shape`, `roof:material`, `roof:colour`, `building:material`,
   `building:colour`; `-` leaves the tag to the Model city's rules), storeys and `start_date`, from a stream seeded
   by the style seed and the building's id: a new style seed rerolls the tags of the same outlines, and the lab's
   weights replace the table's value by value.
9. **Output** (`generatedXml`): OSM XML through `xml.ts`'s `writeOsm` at the country's origin at sea (de, gb
   left-hand, us), read by the app's own importer (context on, no terrain) and drawn in the Model city style.

The lab (`src/ui/genlab`, `?lab=generation`, a lazy chunk, linked from the Building lab's top bar and back):
morphology, preset, seed and area; the morphology's parameters; plan layers (streets, block lot lines, plots,
footprints, parking, greenery) drawn on a canvas over the 3D view and re-projected when the view moves; style
weights by role with Reroll styles; a summary and the morphology's reference row on the right, or the rules, tags,
plot and block of a clicked building or plot. Every change is generated, imported in the importer's worker and
opened in place (`replaceProject`); settings live in the address (`s`, base64url JSON of what differs).

## Morphology parameters

Typical real dimensions in metres, the same rows as each morphology's `reference` (shown in the lab).

| Morphology | Blocks | Streets | Plots | Setbacks | Coverage, FAR | Storeys | Roofs, walls | Parking | Greenery |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Medieval town [1-3] | Irregular, 50-150 | Market street 15-30 between fronts; lanes 3-8 | Burgage 7.5-15 wide, about 60 deep; Freiburg about 16 × 32; later split to 4-8 | 0, party walls; rear yards, back houses | 60-80 %; 1.5-3 | 3-5 | Steep 45-60° gables, red-brown clay tile; render over timber frame, brick, stone | None historically | Few street trees; rear gardens; 5-15 % open |
| Grid [4-10] | Manhattan 80 × 274; Chicago 100 × 200 with alleys; Portland 61 × 61; Eixample 113 × 113, 45° chamfers | Streets 18-20, avenues 30 (Manhattan), 30-50 (Barcelona); alleys about 5 | US 7.6 × 30.5 (25 × 100 ft) or 7.6 × 38; Eixample 15-20 frontage, 25-28 built depth | 0 for rows and shops; 3-6 for houses | 60-100 %; 2-6 (US), 4-5 (Eixample) | 2-6 (US), 6-8 (Eixample) | Flat; brick, brownstone; stone and render | On-street; rear garages on alleys; underground (Eixample) | Street trees 8-10 apart; rear yards; inner courtyards |
| Superblocks [11-14] | Superilla about 400 × 400 (3 × 3 Eixample blocks); mikrorayon 10-60 ha; Chinese superblock 300-500 a side | Perimeter 20-50; interior shared at 10 km/h | One plot a block or a group of slabs | Slabs and towers 10-30 apart | 15-30 %; 1.5-3 | 5, 9, 12-16 (mikrorayon); 6-8 (superilla) | Flat; grey or white concrete panels | Courtyard lots; underground about 1 a home (China); perimeter (Barcelona) | 30 % or more (China); a school and park in the middle |
| Paris Haussmann [15-16] | Irregular, often triangular îlots 50-150 | Boulevards 30-40; streets 12-20 | Frontage 15-20, depth 20-40 round a courtyard | 0, cornices aligned | 70-85 %; 3-5 | Ground, entresol, 4-5 and 1-2 mansard levels; 20 m cornice on streets over 20 m (1859, 1884) | Grey zinc or slate mansards; cream limestone ashlar | On-street; later underground public car parks | Boulevard tree rows; squares |
| UK row houses [17] | 100-150 long × 35-45 deep, two rows back to back | 36 ft (11 m) by-law streets; back alleys 3-4.5; ginnels every 4 houses | Frontage 4.5-5.5, depth 15-25 | 0 or a 1.8 m front garden; rear yard 150 sq ft and 10 ft deep (Manchester 1890) | 50-70 %; 40-60 homes a hectare | 2, rear outrigger | 35° dual pitch, Welsh slate; red or buff brick | On-street | No street trees; yards |
| UK post-war housing [18-19, 26] | Estates of 5-20 ha; Radburn superblocks with cul-de-sacs | Service roads 5-6; separate footpaths | Houses 5-7 frontage; slabs and towers on open ground | Houses 3-6 gardens; slabs 15-30 apart | 15-25 %; 50-100 homes a hectare | Houses 2; maisonettes 4-6; slabs and towers 8-25 | Towers flat; houses shallow concrete tile; precast panels, buff or red brick | About 1 a home: garage courts, undercrofts | Amenity grass 30-50 %; Radburn parks about 15 % |
| US sprawl [20-21] | Curvilinear loops and cul-de-sacs; 150-400 | Local 15 (50 ft) right of way, 8-11 paved; collectors 18-24; arterials 30-37 | Median new lot 780 m² (8,400 sq ft, 2023); R-1 560 m², 18 wide | Front 6-7.5, side 1.5-2, rear 6-7.5 | 20-35 %; 0.2-0.5 | 1-2 | Gable or hip, asphalt shingle; vinyl siding, brick veneer | Driveway, two-car garage; strip malls 4-5 spaces per 1,000 sq ft | Lawns; 60-75 % pervious |
| Asian gated communities [14, 22-24] | HDB precinct 2.5-3.5 ha (400-1,000 homes); neighbourhood about 50 ha; xiaoqu 300-500 a side, walled | Arterials 20-50 round; estate roads 6-7 inside the gate | One estate plot, towers on it | Road buffers 3-15 by road category | Plot ratio 2.8-4.2 (HDB) | 12-16 older HDB; 25-40 or more new | Flat with pitched features; painted concrete | A multi-storey car park a precinct; basements | Strong tree cover; 30 % or more (China) |
| Japanese neighbourhood [25, 27-29] | Arterial superblocks 200-500 with 4-6 m lanes inside; historic Osaka 80 × 80 | 4 m least; 2 m setback from the centre of an older narrow road; 2 m of frontage | 100-150 m² (estimate), frontage 6-10, depth 12-18 | About 0.5 from the side line (Civil Code) | 30-60 %; 50-200 % in low-rise zones; height cap 10 or 12 m | 2-3 | Hip or gable, dark-grey kawara tile or metal; ceramic siding | A one-car pad; coin lots; no overnight street parking | Few street trees; pot plants, small gardens |

Sources (read 2026-12-17): [1] Wikipedia, Burgage; [2] Victoria County History, Reconstructing medieval towns
(ihr-archive.github.io/vch-explore); [3] Löbbecke, Parzellenstruktur Freiburg (regionalia.blb-karlsruhe.de);
[4] Wikipedia, The Cerdà Plan; [5] Museum of the City of New York, The Greatest Grid, Selling lots
(thegreatestgrid.mcny.org); [6] Gotham Center, Grid plan (gothamcenter.org/blog/gridplan04); [7] Wikipedia,
City block; [8] Chicago Public Library, Technology that changed Chicago: subdivisions (chipublib.org); [9] ULI,
Northwestern small blocks (urbanland.uli.org); [10] Journal of Urban Morphology (journal.urbanform.org, article
4048); [11] Ajuntament de Barcelona, Superilles questions and answers; [12] ADFC, Superblocks
(landau.adfc.de); [13] Wikipedia, Mikrorayon; [14] Harvard DASH, Chinese superblocks (Journal of Urban Design
2017); [15] Wikipedia, Haussmann's renovation of Paris; [16] techno-science.net, Règlements d'urbanisme de Paris;
[17] Wikipedia, Byelaw terraced house; [18] Wikipedia, Parker Morris Committee; [19] Wikipedia, Radburn, New
Jersey; [20] NAHB, Share of smaller lots reaches new high (2024); [21] City of Bentonville, R-1 district;
[22] Wikipedia, New towns of Singapore; [23] HDB, Tengah Town Design Guide; [24] Singapore MND, written answer on
HDB car parks; [25] Osaka City University, Early modern history lecture 3; [26] CMHC, UK international housing
bulletin; [27] Edogawa City, setback rules; [28] Yokohama City, road rules for building;
[29] realestate-tokyo.com, Floor area ratio and building coverage ratio.

Gaps: Japanese lot areas (100-150 m²) are an estimate, unsourced; Chinese xiaoqu dimensions come from one paper
[14], no code; the Eixample chamfer is about 15 m along each side (20 m across) in one source and a 20 m face in
another: the lab's preset cuts 15 m along each side.

## Phase 1 (this branch)

- Library: `src/citygen/morphology/` — `types.ts` (the interfaces below), `geometry.ts`, `network.ts`, `parcels.ts`,
  `footprints.ts`, `style.ts`, `parking.ts`, `greenery.ts`, `generate.ts`, `voronoi.ts`, `registry.ts`; morphologies
  `grid.ts` (US grid with alleys and avenues; Eixample preset with chamfers, 6-8 storeys), `medieval.ts` (relaxed
  Voronoi cells in an oval, gates, main streets from the gates to the market square, a church in the square,
  burgage-like narrow deep plots, rows of townhouses with back houses, a wall with gate gaps), `sprawl.ts` (arterial
  and collector frame, a curving collector, cul-de-sacs off the collectors joined into loops at a share, detached
  houses with garages, a strip mall with its surface lot); the six others carry their reference rows and no
  `build` (the lab lists them as phase 2).
- `src/citygen/xml.ts`: `planLonLat`, where a plan point lies in degrees (no change to the XML).
- Lab: `src/ui/genlab/` (`genlab.tsx`, `overlay.tsx`, `plan.ts`, `settings.ts`, `route.ts`, `genlab.css`);
  `src/main.tsx` routes `?lab=generation`; `src/ui/lab/lab.tsx` exports its small controls (`Group`, `Range`,
  `Choice`, `Weights`, `Row`, `ThemeButton`) and links to the Generation lab; `lab.css` styles the link.
- `eslint.config.js`: the citygen import rule for the `morphology` folder one level down (same rule).
- Tests: `tests/citygen/T556-morphology.test.ts` (unit: every built morphology over seeds 1-8 at 400 m and one
  full-size seed: plots simple, in their lot, apart and at least 3.5 m wide; footprints simple, in their plot, apart,
  at least 3.5 m wide and clear of every street by its role's clearance less 0.5 m; the same plan twice; a style
  reroll keeps every ring; weights steer tags; parameters clamped), `tests/citygen/T556-import.city.test.ts` (each
  built morphology imports with every footprint as a building), `tests/e2e/T556-genlab.spec.ts` (light set).

## Interfaces for phase 2

- A morphology is a `Morphology` (`types.ts`) with `reference`, `params` (`ParamSpec[]`, shown as sliders, `toggle`
  as switches), `defaults`, `presets`, `sizeM`, `styles` (`StyleTable` by `BuildingRole`) and `build`:
  `streets(ctx): Network`, `zone(ctx, blocks, network): Zoning[]`, `footprints(ctx, plot, block)` (drafts without
  id and tags), `parking: ParkingForm[]`, `greenery: GreeneryForm[]`. Registering it in `registry.ts` with a
  `build` puts it in the lab and the tests.
- Parking: `PARKING[form](ctx, layout, network) => ParkingArea[]` (`parking.ts`); the network may gain points
  (`insertPoint`) for an access road. Greenery: `GREENERY[form](ctx, layout, network) => Green[]` (`greenery.ts`).
  `Layout` carries the network, blocks, plots, footprints and yards.
- Helpers: `blocksOf`, `lotLine`, `insertPoint`, `streetTags`, `namer`, `ROLES`; `subdivide`; `attached`,
  `detached`, `alongBack`, `centred`, `longestEdge`; `geometry.ts` (`clipConvex`, `overlapArea`, `contains`,
  `orientedBox`, `minWidth`, `splitRing`, `triangulate`); `voronoiCells`, `relax`. Signatures stay; phase 2 adds.

Next (lead, 2026-12-17, owner-approved reference-first method): the phase-2 morphology packages (557-561) are
stopped. TASK-562 builds a library of real OSM reference areas per morphology with measured fingerprints and a
matched screenshot capture; TASK-563 a blind judge comparing reference and generated towns. The grid, medieval and
sprawl rules here are drafts to be recalibrated against them; `generate(options)` and `generatedXml(generated)`
keep their signatures for those tasks.

## Parked

1. **Driveways as parking areas.** The importer turns a surface lot within 30 m of a road into a facility with
   inferred driveway connectors; a driveway drawn as `amenity=parking` on every house plot would make hundreds of
   tiny facilities. Phase 2 (package D) decides between `highway=service` + `service=driveway` stubs and lots.
2. **Other countries' origins.** Paris maps to the German origin, Singapore and Japan to the UK one (left-hand
   traffic); jp, fr, sg origins need the importer's country boxes and marking themes (`importers/country.ts`).
3. **`start_date`.** Written on every building; the Model city does not read it yet, so the lab has no weights for
   it.
4. **Fans at tight corners.** In small medieval blocks, plots at acute corners still narrow to a point at their
   back (valid and clean, but spiky); an inner corner rule (a shared back courtyard) would read better.
5. **Sprawl interiors.** Block interiors beyond the lot depth stay open (as in many subdivisions, but large here);
   second-level branches off cul-de-sacs or rear lots would fill them.
6. **Overlay depth.** The plan overlay draws on top of the 3D buildings (no depth test); a draped 3D layer would hide
   what is behind roofs.

## Acceptance

1. Grid, medieval and sprawl generate end to end, seeded and deterministic, with the invariants above over many
   seeds (unit tests).
2. The lab at `?lab=generation` switches morphology, parameters, seed and area in place, draws the plan layers,
   rerolls styles keeping the geometry, and shows a clicked building's or plot's rules and tags; settings in the
   address; e2e `T556-genlab` in the light set.
3. Existing generated cities unchanged (`test:city` pins); `npm run check`; light tiers.
