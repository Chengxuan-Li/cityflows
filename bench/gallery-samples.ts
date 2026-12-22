// The condition gallery (docs/decisions/2026-12-20-large-regions-plan.md, Stage 2): small sample
// areas around Frankfurt that test the tile builders on conditions the Lübeck region never had.
// Each box was resolved from OSM by name at the pinned date (`OSM_DATE`); the anchors are the
// named OSM objects it was laid round, [longitude, latitude]. Boxes are west, south, east, north.

/** Every gallery request reads OSM as it was at this instant (Overpass `[date:...]`). */
export const OSM_DATE = '2026-12-15T00:00:00Z';

export type Box = [west: number, south: number, east: number, north: number];

export interface GallerySample {
  id: string;
  name: string;
  box: Box;
  /** What the box was laid round: the named OSM objects, by type/id, at their centres. */
  anchors: { osm: string; name: string; at: [number, number] }[];
  /** What the sample tests. */
  tests: string;
}

/** The pilot area A2's bounding box (14 counties and cities and 17 Main-Kinzig municipalities). */
export const PILOT_BOX: Box = [7.75, 49.7, 9.3, 50.52];
/** The Wetteraukreis (admin level 6), in which the Wetterau sample is picked. */
export const WETTERAUKREIS = 62519;

export const gallerySamples: GallerySample[] = [
  {
    id: 'frankfurt-centre',
    name: 'Frankfurt Hauptbahnhof and banking district',
    box: [8.6555, 50.0985, 8.6863, 50.1165],
    anchors: [
      { osm: 'node/205364328', name: 'Frankfurt (Main) Hauptbahnhof', at: [8.66258, 50.10665] },
      { osm: 'node/677374148', name: 'Hauptbahnhof (tief), S-Bahn', at: [8.66233, 50.10717] },
      { osm: 'way/183060777', name: 'Commerzbank Tower, 259 m', at: [8.67436, 50.11123] },
      { osm: 'way/11526963', name: 'Main Tower, 170 m', at: [8.67216, 50.11254] },
    ],
    tests: 'high-rises over 250 m, a big station, trams, S-Bahn underground, Main bridges',
  },
  {
    id: 'fra-kreuz',
    name: 'Frankfurt Airport terminals and Frankfurter Kreuz',
    box: [8.562, 50.038, 8.622, 50.065],
    anchors: [
      { osm: 'node/6193468508', name: 'Terminal 1', at: [8.57334, 50.05061] },
      { osm: 'node/14427972106', name: 'Terminal 2', at: [8.58578, 50.05187] },
      { osm: 'relation/69086', name: 'Terminal 1 Flugsteig B', at: [8.5735, 50.0487] },
      { osm: 'node/480638', name: 'Frankfurter Kreuz (junction 22)', at: [8.60152, 50.0474] },
      { osm: 'node/508109', name: 'Frankfurter Kreuz (junction 50)', at: [8.62122, 50.05229] },
    ],
    tests: 'a hub airport, a multi-level motorway interchange',
  },
  {
    // A 4 km box holds only the eastern edge of the Industriepark (8.514 to 8.553 E), so the box
    // is 5.3 km wide: half the park, its power station's edge and the barrage.
    id: 'hoechst-griesheim',
    name: 'Industriepark Höchst and the Griesheim barrage',
    box: [8.53, 50.08, 8.6045, 50.1],
    anchors: [
      { osm: 'relation/2928860', name: 'Industriepark Höchst', at: [8.5335, 50.0891] },
      { osm: 'way/905469637', name: 'Heizkraftwerk Industriepark Höchst', at: [8.5317, 50.0913] },
      { osm: 'way/380898638', name: 'Staustufe Griesheim (weir)', at: [8.59943, 50.09009] },
      { osm: 'way/166918351', name: 'Griesheim lock (lock=yes)', at: [8.5989, 50.0884] },
    ],
    tests: 'large industry, a weir and a lock, two water levels',
  },
  {
    // Round 2 (2026-12-21): the round-1 box [8.105, 50.02, 8.133, 50.038] ended at the Rhine's
    // north bank; it now reaches south over the river to the Rhineland-Palatinate bank and west
    // to take in the Königsklinger Aue (8.107 to 8.146 E) and the Mariannenaue's east end (to
    // 8.111 E), both mapped as islands in the river's area.
    id: 'eltville',
    name: 'Eltville am Rhein and the Rhine islands',
    box: [8.085, 50.006, 8.135, 50.038],
    anchors: [
      { osm: 'node/240048021', name: 'Eltville (town)', at: [8.11896, 50.02747] },
      { osm: 'way/31016327', name: 'Königsklinger Aue (island)', at: [8.1262, 50.0195] },
      {
        osm: 'way/31016326',
        name: 'Mariannenaue (islet), at its centre; its east end is in the box',
        at: [8.0753, 50.0119],
      },
    ],
    tests:
      'vineyards on a slope, a wide river, islands, the Hesse and Rhineland-Palatinate terrain',
  },
  {
    id: 'niedernhausen',
    name: 'Niedernhausen and the Theißtalbrücke',
    box: [8.29, 50.145, 8.325, 50.167],
    anchors: [
      { osm: 'way/783106984', name: 'Theißtalbrücke (man_made=bridge)', at: [8.30493, 50.15673] },
      { osm: 'way/5201140', name: 'Hellenbergtunnel', at: [8.31584, 50.14768] },
      {
        osm: 'way/4475960',
        name: 'Niedernhausener Tunnel, its south portal',
        at: [8.2951, 50.1641],
      },
      { osm: 'node/240055595', name: 'Niedernhausen (town)', at: [8.31752, 50.16151] },
      { osm: 'way/29111935', name: 'A 3', at: [8.30618, 50.15658] },
    ],
    tests: 'a town on a slope, forest slopes, a rail viaduct and tunnels, a motorway',
  },
  {
    id: 'feldberg',
    name: 'Großer Feldberg',
    box: [8.4428, 50.2228, 8.4708, 50.2408],
    anchors: [
      { osm: 'node/26863034', name: 'Großer Feldberg (peak)', at: [8.45683, 50.23182] },
      {
        osm: 'way/265328077',
        name: 'Fernmeldeturm Großer Feldberg, 83 m',
        at: [8.45732, 50.23214],
      },
      { osm: 'node/2186740645', name: 'hr-Rohrmast, 116 m', at: [8.45898, 50.23249] },
      { osm: 'way/419881664', name: 'Brunhildisfelsen (bare_rock)', at: [8.45787, 50.23416] },
    ],
    tests: 'a ridge, a summit rock, steep forest, towers',
  },
  {
    // `bench/gallery.ts wetterau` ranked it second; the first (8.91564, 50.30834, Florstadt) owes
    // its "solar parks" to two arrays on a warehouse roof that OSM does not mark as on a roof.
    id: 'wetterau',
    name: 'Nidda east (Wetterau)',
    box: [9.02483, 50.39377, 9.053, 50.41176],
    anchors: [
      { osm: 'node/1768143481', name: 'wind turbine, 0.6 MW (one of four)', at: [9.0488, 50.4075] },
      { osm: 'way/1431612982', name: 'solar array on the ground, 70 x 52 m', at: [9.0286, 50.411] },
      {
        osm: 'way/1431612983',
        name: 'solar array on the ground, 69 x 64 m',
        at: [9.0275, 50.4112],
      },
    ],
    tests: 'open farmland: wind turbines, a small solar park, fields, orchard meadows',
  },
];

/** A box's ring for a polygon import, [longitude, latitude], open. */
export const boxRing = ([w, s, e, n]: Box): [number, number][] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];

/** A box's area, km² (on the sphere, as the Overpass importer's cap measures it). */
export function boxAreaKm2([w, s, e, n]: Box): number {
  const rad = Math.PI / 180;
  return 6371 ** 2 * (e - w) * rad * (Math.sin(n * rad) - Math.sin(s * rad));
}

/** A box's width and height, km. */
export function boxSizeKm([w, s, e, n]: Box): [number, number] {
  const rad = Math.PI / 180;
  const ky = 6371 * rad;
  return [(e - w) * ky * Math.cos(((s + n) / 2) * rad), (n - s) * ky];
}
