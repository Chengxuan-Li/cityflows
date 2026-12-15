/** TASK-258: the real places of the New city panel, each a bundled archive built by
 * `bench/bundled-cities.ts` from its committed extract; `?city=<id>` opens one, as it opens the
 * archives the builder holds out of the panel (TASK-284: York). TASK-530: a module of its own, with
 * no imports, so the front page lists the places without pulling in the app. `opensS` is the
 * measured time to open on a desktop (TASK-526: 25 Mbit/s, rounded); over 10 s counts as large. */
export const realPlaces: {
  id: string;
  name: string;
  note: string;
  kind: 'city' | 'airport';
  opensS: number;
}[] = [
  {
    id: 'freiburg',
    name: 'Freiburg im Breisgau',
    note: 'Altstadt and Hauptbahnhof: trams, S-Bahn, Dreisam bridges',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'munich',
    name: 'Munich Donnersbergerbrücke',
    note: 'Mittlerer Ring over the main line, S-Bahn and trams',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'sindelfingen',
    name: 'Sindelfingen A81',
    note: 'A81 junction with roundabouts by the Mercedes-Benz plant',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'philadelphia',
    name: 'Philadelphia Center City',
    note: 'One-way grid around City Hall: right on red, trains below',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'luebeck',
    name: 'Lübeck Altstadt',
    note: 'Altstadt island and Hauptbahnhof: Holstentor, Trave bridges',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'york',
    name: 'York city centre',
    note: 'City walls and station: left-hand traffic, mini-roundabouts',
    kind: 'city',
    opensS: 5,
  },
  {
    id: 'london-city-airport',
    name: 'London City Airport',
    note: 'One runway between the docks: taxiways, stands, the DLR',
    kind: 'airport',
    opensS: 5,
  },
  {
    id: 'heathrow',
    name: 'London Heathrow Airport',
    note: 'Two runways, five terminals, the Piccadilly line: about 1,300 movements a day',
    kind: 'airport',
    opensS: 45,
  },
  {
    id: 'zurich-airport',
    name: 'Zurich Airport',
    note: 'Three runways, Dock E, the rail station under the terminal, Kloten',
    kind: 'airport',
    opensS: 40,
  },
  {
    id: 'boston-logan',
    name: 'Boston Logan Airport',
    note: 'Six runways, four terminals and the Ted Williams Tunnel',
    kind: 'airport',
    opensS: 20,
  },
];
