import type { GtfsTrip } from '../../src/importers/gtfs/gtfs';
import type { UnitPiece, UnitRail } from '../../src/tiled/layers/trains/network';

/**
 * TASK-578's test line: a double track 3 km long from Westend to Ostend across two units' squares
 * (the seam at x = 0), eastbound on y = 0 and westbound on y = 4, buffers at both ends, a tunnel
 * from the seam to x = 800 (the rail top 7 m down) and a platform with a board at each end.
 */

const line = (x0: number, x1: number, y: number, z: (x: number) => number) => {
  const xs: number[] = [],
    ys: number[] = [],
    zs: number[] = [];
  const n = Math.round(Math.abs(x1 - x0) / 100);
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    xs.push(x);
    ys.push(y);
    zs.push(z(x));
  }
  return { xs, ys, zs };
};
const ground = () => 100;
const tunnel = () => 93;

const piece = (
  track: string,
  x0: number,
  x1: number,
  y: number,
  from: string | null,
  to: string | null,
  dir: UnitPiece['dir'],
  grade: UnitPiece['grade'] = 'ground',
): UnitPiece => ({
  track,
  kind: 'rail',
  layer: 0,
  grade,
  dir,
  from,
  to,
  fromM: 0,
  toM: Math.abs(x1 - x0),
  lengthM: Math.abs(x1 - x0),
  ...line(x0, x1, y, grade === 'tunnel' ? tunnel : ground),
});

export const westUnit: UnitRail = {
  unit: 'west',
  square: { minX: -2000, minY: -500, maxX: 0, maxY: 500 },
  pieces: [
    piece('a1', -1500, 0, 0, 'o1', null, 'forward'),
    piece('a2', -1500, 0, 4, 'o2', null, 'backward'),
  ],
  moves: [],
  platforms: [
    {
      id: 'pw',
      name: 'Westend',
      ref: '1;2',
      mode: 'rail',
      tracks: ['a1', 'a2'],
      x: -1300,
      y: 2,
      points: [
        [-1370, 1],
        [-1230, 1],
        [-1230, 3],
        [-1370, 3],
      ],
    },
  ],
  tramStops: [],
  boards: [{ platform: 'pw', name: 'Westend', ref: '1;2', x: -1290, y: 2 }],
};

export const eastUnit: UnitRail = {
  unit: 'east',
  square: { minX: 0, minY: -500, maxX: 2000, maxY: 500 },
  pieces: [
    piece('b1', 0, 800, 0, null, 'o5', 'forward', 'tunnel'),
    piece('b1x', 800, 1500, 0, 'o5', 'o3', 'forward'),
    piece('b2', 0, 800, 4, null, 'o6', 'backward', 'tunnel'),
    piece('b2x', 800, 1500, 4, 'o6', 'o4', 'backward'),
  ],
  moves: [
    ['o5', 'b1', 'b1x'],
    ['o6', 'b2', 'b2x'],
  ],
  platforms: [
    {
      id: 'pe',
      name: 'Ostend',
      mode: 'rail',
      tracks: ['b1x', 'b2x'],
      x: 1300,
      y: 2,
      points: [
        [1230, 1],
        [1370, 1],
        [1370, 3],
        [1230, 3],
      ],
    },
  ],
  tramStops: [],
  boards: [{ platform: 'pe', name: 'Ostend', x: 1310, y: 2 }],
};

export const units = [westUnit, eastUnit];
export const stops = {
  w: { id: 'w', name: 'Westend', x: -1300, y: 2 },
  e: { id: 'e', name: 'Ostend', x: 1300, y: 2 },
};
export const origin = { x: -5000, y: -5000 };
export const TILE = 1000;

/** An S-Bahn trip at `startS`: Westend to Ostend in 4 minutes, or back. */
export const trip = (id: string, startS: number, east = true): GtfsTrip => ({
  id,
  category: 'S',
  line: 'S8',
  mode: 'rail',
  calls: [
    { stop: east ? 'w' : 'e', arrivalS: startS, departureS: startS },
    { stop: east ? 'e' : 'w', arrivalS: startS + 240, departureS: startS + 240 },
  ],
});
