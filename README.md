# CityFlows

## Use it

CityFlows is a traffic sandbox that runs in your browser. Cars, walkers, trams, trains and, at
airports, aircraft travel between homes and workplaces on lane-level streets you draw, generate or
import from OpenStreetMap. You can change streets and signals and see how the same commute plays
out on the edited network. The site calls itself Citywright; the repository, the package and the
address (`/cityflows/`) keep the name CityFlows.

GitHub Pages serves two builds of the same app:

- [The public site](https://chengxuan-li.github.io/cityflows/) is built from the newest
  `release-*` tag. Its front page lists the bundled places. It shows the finished features only.
- [The preview](https://chengxuan-li.github.io/cityflows/preview/) is built from the head of
  `main` and adds the unfinished ones, marked **Preview**: the OpenStreetMap import wizard, open
  and save, the editing tools with undo and redo, generated cities and test layouts, and the
  **Develop** panel (Demand, Bus lines, Compare, Validation, marking style, debug tools). The
  steps below that need one of these say "(preview)".

![Freiburg im Breisgau in 3D at 07:00, Model city style, with the top bar: run controls, the 2D and 3D switch, and the Look, Show and Data panels](docs/assets/window-3d.webp)

- Freiburg im Breisgau opens by default: the Altstadt and the Hauptbahnhof inside the rail line,
  the rings and the Dreisam, built from OpenStreetMap and paused at 07:00. The other bundled
  places are on the front page and under **New** (preview): Lübeck Altstadt, York city centre,
  Munich Donnersbergerbrücke, Philadelphia Center City, Sindelfingen A81, and the airports of
  London City, Heathrow, Zurich and Boston Logan. Press **Play**, pick a speed, and click a moving
  car to inspect its route. A short tour points at the first steps on a first visit; **Help** →
  **Show the tour** brings it back.
- While the simulation runs, select a street to edit its lanes or a junction to edit its signal
  phases (preview).
- To try another real place, choose **Import** → **Choose map area**, then Shift-drag to select an
  area up to 50 km². You can also upload an `.osm` file (preview).
- For a before-and-after comparison, open **Develop** → **Compare** and select **Save as
  baseline**. Make an edit, then return to **Compare** and select **Run comparison** to see how
  travel times and trip counts changed (preview).
- **Export data** (Ctrl+Shift+S, or in the **Traffic data** panel) downloads the street network
  as GeoJSON and trips, road metrics and trajectories as CSV. **Save** downloads a project you can
  reopen later (preview).

**Synthetic traffic, not observed traffic.** Imported map data is credited to
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

### The window

The top bar holds the city's name, a link back to the front page, the file actions, undo and redo
and the tools (Select, Road, Place, Ramp, Roundabout, and Airside and Transit where the city has
them; all preview), the run controls, the 2D and 3D switch, the panel buttons, the interface's
light or dark switch and **Help**. The panel buttons open one floating panel over the map, one
page each: **Look**, **Show**, **Traffic data**, **Develop** (preview) and **More**. The
inspector at the right shows the selected car, walker, street, junction, place, person, train,
stop or, at an airport, aircraft and flight board. In a narrow window the top bar moves what does
not fit into a menu, and on a phone the panel is a sheet with its buttons at the foot of the
screen.

### Look of the map

- **Map.** A plain canvas with white roads; vehicles take a colour by destination, or by class
  with **Colour vehicles by class** (**Show** → Traffic). In an imported city, **Basemap**
  (**Show** → Buildings and nature) adds OpenStreetMap tiles.
- **Labels.** Street names follow the road and show where the street is wide enough on screen;
  stations, stops and places carry names too. **Show** → Labels switches each kind off. They are
  drawn in 2D.

![Street names along Freiburg's roads in 2D, with queued cars and the tram line](docs/assets/map-labels.webp)

- **Show.** The layers in groups: traffic, people, transit, buildings and nature (surroundings,
  terrain, trees), labels, road details, and, in 3D, data overlays (bus lines, road speeds,
  parking, building use, airport references) drawn on the white model.
- **Time of day.** In **Look**, **Day**, **Evening** and **Night** change the light in 2D and 3D:
  street lamps, lit windows, head- and tail-lamps and signal heads switch on after dark.
  **Clock** follows the simulation clock, so a run reaches the evening; the season, the date and
  a fixed time are under **Look** → More. **Exposure** brightens or darkens the scene. The
  setting belongs to your browser, not to the project, and does not change the simulation.

![Evening in 2D: lit street lamps and street names](docs/assets/lighting-evening.webp)

- **3D.** The **2D**/**3D** switch (V) draws the city in 3D: terrain, buildings, vegetation, land
  cover, water, rail, power lines and, at airports, aircraft. In 3D, **Look** has a **Style**
  (Standard, Diorama, Linework, Low poly, Cartoon, and **All white** over any of them), a
  **Quality** preset, the weather and the foliage season. **More** has the rendering settings
  that the quality preset sets. None of this reaches the simulation.
- **Appearance.** The moon and sun button in the top bar switches the bars and panels between
  light and dark. The map keeps the city's own light; **More** → **Follow the city's light
  instead** makes the interface follow it.
![The dark interface over Freiburg in 3D](docs/assets/window-dark.webp)

- **Marking style.** Germany, United States or United Kingdom markings (**Develop**, preview).
  Crosswalks and the mouths of car parks and garages carry a keep-clear marking (a hatched box,
  or a KEEP CLEAR stencil), and queued cars stop short of it.

### Keys and the command menu

Press **Ctrl+K** (**⌘K** on a Mac) to open the command menu: type to find any action, press
Enter to run it, and its key is listed beside it. **Ctrl+/** or **?** lists every shortcut.

![The command menu](docs/assets/command-menu.webp)

| Key                  | Action                                                  |
| -------------------- | ------------------------------------------------------- |
| Space                | Play or pause (hold Space and drag to pan)              |
| `.`                  | Step                                                    |
| Ctrl+R               | Restart                                                 |
| `[` and `]`          | Slower and faster                                       |
| 1 to 7               | Select, Road, Place, Ramp, Roundabout, Airside, Transit |
| V                    | Switch between 2D and 3D                                |
| F                    | Fit the city in view                                    |
| L, S, D              | Open or close the Look, Show and Traffic data panels    |
| Esc                  | Clear the selection                                     |
| Delete               | Delete the selected street or place                     |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo                                              |
| N                    | New city                                                |
| Ctrl+O, Ctrl+S       | Open a project, save                                    |
| Ctrl+Shift+S         | Export data                                             |

On a Mac, read Ctrl as ⌘. Keys do nothing while you type in a field or while a sheet is open.
Browsers keep Ctrl+N and Ctrl+1 to 9 for themselves, so New city and the panels are plain letters.
The tool, edit, open and save keys work on the preview only; Airside is offered in a city with an
airport.

### Signals

Select a junction with signals to edit its phases, amber, all-red and offset (preview).
**Actuated** ends a green early when no one is waiting; generated signals start actuated.
**Split green by demand** shares the cycle between phases by the demand the run expects, and is
off until you switch it on. **Right turn on red** (left in left-hand traffic) is a switch too.

### People and how they travel

- **Households.** Each household owns cars that its members share. A person leaves in a car only
  if the household has one free that day; click a car and its **Household** lists the members,
  and a person's inspector shows **Car today**.
- **Mode choice.** In **Develop** → **Demand** (preview), the **Choose walk, car or transit**
  switch lets each person choose, at each departure, between walking, driving and, where the city
  has a tram or S-Bahn, riding it. **Walk preference**, **Value of time**, **Car cost** and
  **Cost sensitivity** tune the choice. Changes apply at the next **Restart**. **Traffic data**
  shows the mode shares.
- **Transit.** A rider walks to the stop, waits, boards the first tram or S-Bahn with room, rides
  and walks on, giving up after 30 minutes. Click a train to see **Riders** against its places
  and to select a rider. **Traffic data** lists the riders per line and trips left behind by a
  full vehicle.
- **Station riders.** In a city with S-Bahn stations, such as Munich's Donnersbergerbrücke (also
  bundled, or upload
  [`fixtures/osm/munich-donnersberger.osm`](fixtures/osm/munich-donnersberger.osm) under
  **Import**), people ride in with the trains, walk out of the station to work or a visit nearby,
  and walk back to board.
- **Airports.** The four bundled airports run a day of scheduled flights; aircraft taxi, take off
  and land, and the inspector lists a flight board.

## Run it

```
npm ci
npm run dev
```

Node 22 or newer. Open the printed URL. Freiburg loads with a morning commute scheduled
(`?city=<id>` opens another bundled place by its id: `luebeck`, `york`, `munich`, `philadelphia`,
`sindelfingen`, `london-city-airport`, `heathrow`, `zurich-airport` or `boston-logan`); press
Play, pick a speed, click a car, a street or a junction, change a lane count, a one-way, a turn or
a signal phase, then Restart to replay the same demand on the edited network. `npm run dev`
serves the preview channel, which shows every feature; a build for the public site sets
`VITE_CITYFLOWS_CHANNEL=public`.

```
npm run check               # typecheck, lint, format check, unit tests, build
npm test                    # the unit tier alone
npm run test:city           # Munich's import and geometry tests
npm run test:traffic:light  # the 10:00 traffic gate and the pedestrian test
npm run test:e2e:light      # Playwright scenarios (first: npx playwright install chromium)
```

`npm run test:traffic` and `npm run test:e2e` run the whole tiers and are for checkpoints.
`AGENTS.md` lists the tiers and the other scripts, among them `npm run bench` and the audits under
`bench/`.

## Where things are

`docs/architecture.md` holds the contracts (data model, compile, routing, simulation,
project format); `docs/plan.md` the delivery gates and task graph; `docs/decisions/` the owner's
decisions; `AGENTS.md` the rules, the layout and the delivery protocol for working on the code.
The source is under `src/` by layer (`geo`, `schema`, `network`, `editor`, `routing`, `demand`,
`sim`, `citygen`, `importers`, `project`, `host`, `render`, `render3d`, `ui`); the bundled places
are in `fixtures/projects`, and their OpenStreetMap extracts in `fixtures/osm`.

## License and data

GPL-2.0-or-later; see `LICENSE` and `NOTICE`. Imported map data is from OpenStreetMap
contributors under the ODbL (https://www.openstreetmap.org/copyright); every imported project
carries that attribution, and `fixtures/osm/ATTRIBUTION.txt` covers the bundled extracts. The
**Basemap** layer loads OpenStreetMap's map tiles.
