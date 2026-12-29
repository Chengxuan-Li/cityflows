// Prototype (not for main): on which side of the road a place drives. Overture's tiles do not say it, and
// the app's importer guesses it from boxes made for the countries the app has; the globe goes everywhere.
//
// The countries and territories that drive on the left, as outlines drawn by hand, longitude and
// latitude: on land they follow the borders roughly, at sea they go anywhere between the coasts. They are
// not boundaries. A place in none of them drives on the right. Where the side changes on land they are
// drawn closer at the towns on both sides of the border (tests/dev/globe-driving-side.test.ts names
// them); between those, in mountains and forests above all, they can be off by tens of kilometres.
import type { DrivingSide } from '../../src/schema/city';

/** Its corners, the longitude and the latitude of each in turn. */
type Outline = readonly number[];

const box = (west: number, south: number, east: number, north: number): Outline => [
  ...[west, south, east, south],
  ...[east, north, west, north],
];

const outlines: readonly (readonly [name: string, Outline])[] = [
  // --- Europe ---
  [
    'Great Britain, Ireland, Man',
    [
      -11.5, 51, -6.7, 49.6, -4, 49.7, 0, 50.35, 1.2, 50.7,
      // The Strait of Dover.
      1.47, 50.96, 1.75, 51.2, 2.5, 51.7, 2.5, 53, 0.5, 55, 0, 61.2, -9, 61, -14, 57.5, -11.5, 54,
    ],
  ],
  ['Guernsey, Jersey', box(-2.8, 49.1, -2, 49.77)],
  ['Malta', box(14.1, 35.75, 14.65, 36.12)],
  ['Cyprus', box(32.2, 34.5, 34.7, 35.75)],

  // --- Asia ---
  [
    'Pakistan, India, Nepal, Bhutan, Bangladesh, Sri Lanka, Maldives',
    [
      // With Iran, from the sea.
      61.6, 24.8, 61.6, 25.2, 61.9, 26.2, 63.2, 26.6, 63.3, 27.2, 62.8, 27.3, 62.8, 28.2, 61.5,
      29.05, 60.87, 29.86,
      // With Afghanistan.
      62.5, 29.4, 64.1, 29.4, 66.3, 29.9, 66.4, 30.9, 67.6, 31.4, 69.3, 31.95, 69.4, 32.8, 70,
      33.15, 70.3, 33.4, 69.9, 33.95, 70.9, 34, 71.1, 34.13, 71.3, 34.6, 71.6, 35.2, 71.6, 35.6,
      71.2, 36.05, 71.7, 36.5, 73, 36.9, 74.6, 37.05,
      // With China.
      75.4, 36.85, 76, 35.9, 77.8, 35.5, 78.3, 34.6, 78.7, 33.5, 79.4, 32.6, 78.8, 31.5, 79.9, 30.9,
      81, 30.2, 82, 30.3, 84, 29.2, 85.3, 28.3, 86, 27.95, 88.1, 27.9, 88.75, 28.1, 88.85, 27.4, 89,
      27.3, 89.3, 27.85, 89.7, 28.2, 90.5, 28.1, 91.7, 27.8, 92.3, 27.85, 93.5, 28.7, 94.7, 29.3,
      96.1, 29.4,
      // With Myanmar.
      97.35, 28.2, 97.1, 27.15, 96.2, 27.2, 95.2, 26.65, 95.1, 26.1, 94.6, 25.2, 94.6, 24.7, 94.305,
      24.235, 94.1, 23.85, 93.4, 24, 93.3, 23, 93.1, 22.2, 92.65, 21.9, 92.6, 21.35, 92.33, 20.9,
      92.3, 20.65, 91.5, 19.5, 88, 10, 83, 5, 74.5, -1.5, 72, -1.5, 71, 8, 66, 20,
    ],
  ],
  ['Andaman and Nicobar', box(92, 6.5, 94.4, 13.85)],
  [
    'Thailand, Malaysia, Singapore, Brunei, Indonesia, Timor-Leste, Australia, New Guinea, Solomons',
    [
      // With Myanmar, from the Andaman Sea.
      97.3, 9.4, 98.4, 9.75, 98.58, 9.96, 98.75, 10.35, 99.05, 11, 99.6, 11.8, 99.2, 12.7, 99.15,
      13.6, 98.2, 15, 98.55, 16, 98.53, 16.7, 97.85, 17.6, 97.4, 18.5, 97.75, 19, 97.85, 19.65,
      98.3, 19.7, 98.95, 19.8, 99.1, 20.1, 99.5, 20.35, 99.88, 20.442,
      // With Laos, along the Mekong but for the hills in the north.
      100.1, 20.35, 100.41, 20.275, 100.58, 20.15, 100.45, 19.6, 101.2, 19.55, 101.2, 19.1, 100.95,
      18.45, 101.1, 17.6, 101.7, 17.9, 102.1, 18.2, 102.45, 17.965, 102.65, 17.95, 102.7, 17.88,
      102.85, 17.95, 103.05, 18.15, 103.2, 18.34, 103.65, 18.37, 104, 18.3, 104.35, 17.85, 104.8,
      17.4, 104.735, 16.55, 105.05, 16.1, 105.6, 15.6, 105.48, 15.13,
      // With Cambodia.
      105.5, 14.5, 105.1, 14.25, 103.9, 14.35, 102.95, 14.15, 102.55, 13.66, 102.35, 13.55, 102.45,
      13, 102.75, 12.4, 102.91, 11.65,
      // The Gulf of Thailand and the South China Sea; south of the Philippines and Micronesia.
      102.4, 11, 103.5, 7.5, 109.5, 6, 115, 8, 117.1, 7.7, 118.4, 6.3, 119.25, 5.2, 119.25, 4.4,
      122, 4.6, 125, 5.1, 126.5, 5.9, 128, 5, 130, 2, 135, 1.5, 142, -0.3, 152, -0.9, 155.5, -2.5,
      // Past the Solomons, north and west of Vanuatu and New Caledonia, round Tasmania.
      160, -3.8, 168, -8, 170.3, -11, 170.3, -12.6, 166, -12.6, 163, -14, 157, -17, 156.5, -26, 160,
      -30, 160, -33, 155, -45, 140, -46, 112, -38, 110, -25, 95, -14, 94, 3, 94.5, 6.3,
    ],
  ],
  [
    'Hong Kong',
    [
      // Deep Bay and the Shenzhen River, to Mirs Bay.
      113.82, 22.4, 113.93, 22.45, 113.985, 22.49, 114.03, 22.506, 114.07, 22.517, 114.11, 22.53,
      114.145, 22.545, 114.165, 22.56, 114.225, 22.552, 114.35, 22.55, 114.45, 22.555, 114.47, 22.4,
      114.51, 22.15, 113.82, 22.14,
    ],
  ],
  // The islands, and the peninsula to its gate.
  ['Macau', box(113.53, 22.105, 113.61, 22.215)],
  [
    'Japan',
    [
      122.6, 23.8, 131.8, 23.8, 140, 23.8, 143.5, 23.8, 143, 35,
      // Between Hokkaido and the Kurils, then south of Sakhalin.
      147, 42.5, 145.9, 43.4, 145.37, 43.6, 145.45, 44.1, 145.6, 44.5, 143, 45.2, 142.2, 45.7,
      140.8, 45.7, 138.8, 42, 138, 39,
      // Between Tsushima and Korea.
      135, 38, 132.5, 36.8, 130.5, 35, 129.6, 34.85, 129, 34.6, 128.2, 33.2, 127.8, 31, 124, 26.6,
      122.6, 25,
    ],
  ],

  // --- Africa ---
  [
    'Kenya, Uganda, Tanzania, Zambia, Malawi, Mozambique, Zimbabwe, Botswana, Namibia, South Africa',
    [
      // With Somalia, Ethiopia and South Sudan.
      41.6, -1.7, 41, -0.85, 41, 2.8, 41.87, 3.93, 41.2, 3.95, 40.8, 4.25, 39.5, 3.42, 39.05, 3.52,
      38.1, 3.6, 36.9, 4.45, 35.9, 4.6, 34.4, 4.6, 34, 4.22, 33.5, 3.75, 32.2, 3.55, 31.2, 3.79,
      30.87, 3.5,
      // With Congo, through Lake Albert and Lake Edward, and with Rwanda and Burundi.
      30.87, 2.85, 30.73, 2.45, 31.25, 2.2, 30.9, 1.7, 30.45, 1.2, 29.95, 0.8, 29.72, 0.1, 29.6,
      -0.5, 29.6, -1.38, 29.83, -1.33, 30, -1.43, 30.35, -1.07, 30.47, -1.06, 30.83, -1.7, 30.8,
      -2.4, 30.5, -2.45, 30.5, -2.9, 30.8, -3.1, 30.4, -3.8, 30, -4.4,
      // Through Lake Tanganyika to Lake Mweru.
      29.42, -4.45, 29.35, -5.2, 29.5, -6.2, 30.2, -7.1, 30.75, -8.2,
      // Zambia round the Congo Pedicle, and with Angola.
      28.95, -8.47, 28.5, -9.2, 28.7, -9.8, 28.65, -10.5, 28.35, -11.5, 29, -12.4, 29.8, -12.16,
      29.8, -13.45, 29, -13.4, 28.62, -12.87, 28.42, -12.6, 28.1, -12.4, 27.8, -12.27, 27.5, -12.2,
      27.2, -11.8, 26.7, -12, 26, -11.9, 25.3, -11.65, 24.35, -11.35, 23.95, -10.9, 24, -13, 22,
      -13, 22, -16.2, 23.4, -17.6, 21.4, -17.95, 19.8, -17.9, 18.4, -17.39, 14, -17.42, 12.2, -17.2,
      11.5, -17.25,
      // Round the Cape, and between Mozambique and Madagascar.
      10, -30, 17, -37, 30, -36, 38, -27, 41.5, -16, 41.5, -10, 41, -5, 42, -2.5,
    ],
  ],
  ['Seychelles', box(46, -10.4, 56.5, -3.6)],
  ['Mauritius, Agalega', box(56.4, -20.7, 58, -10.2)],
  ['Rodrigues', box(63.2, -19.9, 63.6, -19.6)],
  ['Saint Helena', box(-5.9, -16.1, -5.5, -15.8)],
  ['Ascension', box(-14.5, -8.1, -14.2, -7.8)],
  ['Tristan da Cunha', box(-13, -40.5, -9.7, -36.9)],

  // --- America ---
  [
    'Guyana, Suriname',
    [
      // With Venezuela and Brazil.
      -59.4, 9.2, -60, 8.55, -59.85, 8.2, -60.6, 7.6, -60.3, 7.1, -61.1, 6.7, -61.3, 5.95, -60.75,
      5.2, -60, 5.05, -60.1, 4.5, -59.6, 4.1, -59.8, 3.37, -59.95, 2.7, -59.75, 1.85, -58.8, 1.2,
      -57.4, 1.75, -56.5, 1.9, -55.9, 1.85, -55.9, 2.4, -54.6, 2.32,
      // With French Guiana, down the Maroni.
      -54.2, 3.2, -54.4, 4, -54.45, 4.8, -54.2, 5.3, -54.042, 5.5, -54, 5.8, -54, 6.3, -57, 7.5,
    ],
  ],
  [
    'Bahamas',
    [
      -79.5, 27.5, -76.5, 27.5, -72.5, 23, -72.7, 20.8, -74, 20.8, -75.9, 21.9, -78, 22.9, -79.5,
      23.6,
    ],
  ],
  ['Turks and Caicos', box(-72.6, 21, -71, 22.1)],
  ['Cayman Islands', box(-81.5, 19.2, -79.6, 19.8)],
  ['Jamaica', box(-78.5, 17.6, -76.1, 18.6)],
  ['Virgin Islands', box(-65.12, 17.6, -64.2, 18.8)],
  ['Anguilla', box(-63.5, 18.14, -62.9, 18.65)],
  ['Saint Kitts and Nevis', box(-62.9, 17.05, -62.5, 17.45)],
  ['Antigua and Barbuda', box(-62, 16.9, -61.6, 17.8)],
  ['Montserrat', box(-62.3, 16.65, -62.1, 16.85)],
  ['Dominica', box(-61.55, 15.15, -61.2, 15.7)],
  ['Saint Lucia, Saint Vincent, Grenada', box(-61.9, 11.9, -60.8, 14.15)],
  ['Barbados', box(-59.7, 13, -59.4, 13.4)],
  ['Trinidad and Tobago', [-61.97, 9.95, -60.4, 9.95, -60.4, 11.4, -61.8, 11, -61.8, 10.3]],
  ['Bermuda', box(-65, 32.2, -64.6, 32.5)],
  ['Falkland Islands', box(-61.6, -52.7, -57.6, -50.9)],
  ['South Georgia', box(-38.5, -55.1, -35.6, -53.8)],

  // --- The Pacific ---
  ['New Zealand', box(165.8, -53, 179.2, -33.9)],
  ['Chatham Islands', box(-177.1, -44.6, -175.7, -43.5)],
  ['Norfolk Island', box(167.7, -29.3, 168.2, -28.8)],
  ['Fiji', box(176.7, -21.2, 180, -12.3)],
  ['Fiji, past the date line', box(-180, -21.2, -178.2, -15.5)],
  ['Tuvalu', box(175.9, -11, 180, -5.4)],
  ['Kiribati, Gilbert Islands', box(172.6, -2.9, 177.1, 3.6)],
  ['Kiribati, Banaba', box(169.4, -1, 169.7, -0.7)],
  ['Kiribati, Phoenix Islands', box(-174.7, -4.9, -170.5, -2.6)],
  ['Kiribati, Line Islands', box(-160.6, 1.5, -157, 4.9)],
  ['Kiribati, southern Line Islands', box(-155.2, -11.6, -150, -3.8)],
  ['Nauru', box(166.8, -0.7, 167.1, -0.4)],
  ['Samoa', box(-172.9, -14.15, -171.3, -13.3)],
  ['Tokelau', box(-172.7, -9.6, -171, -8.4)],
  ['Tonga', box(-176.4, -22.6, -173.5, -15.3)],
  ['Niue', box(-170.1, -19.3, -169.6, -18.9)],
  ['Cook Islands', box(-166.1, -22.2, -157, -8.7)],
  ['Pitcairn', box(-131, -25.3, -124.5, -23.7)],
];

/** Whether an outline has a place in it: the edges are counted that a line from it to the east crosses. */
function isIn(outline: Outline, lon: number, lat: number) {
  let inside = false;
  for (let i = 0, j = outline.length - 2; i < outline.length; j = i, i += 2) {
    const ax = outline[i]!,
      ay = outline[i + 1]!,
      bx = outline[j]!,
      by = outline[j + 1]!;
    if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** On which side of the road the streets at a place are driven. */
export const drivingSideAt = (lon: number, lat: number): DrivingSide =>
  outlines.some(([, outline]) => isIn(outline, lon, lat)) ? 'left' : 'right';
