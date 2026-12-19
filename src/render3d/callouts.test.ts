import { describe, expect, it } from 'vitest';
import type { CompiledCity } from '../network';
import type { CityGeometry } from '../render/types';
import { calloutSubjects } from './callouts';

const square = (side: number) => [
  { x: 0, y: 0 },
  { x: side, y: 0 },
  { x: side, y: side },
  { x: 0, y: side },
];

describe('callout subjects', () => {
  it('are the stations, schools and larger named shopping places, stations first', () => {
    const places = [
      ['p1', 'retail', 'Haerder Center', square(60)],
      ['p2', 'retail', 'Kiosk', square(10)],
      ['p3', 'station', 'Lübeck Hauptbahnhof', square(100)],
      ['p4', 'school', 'Marien-Schule', square(40)],
      ['p5', 'work', 'Rathaus', square(80)],
      ['p6', 'retail', 'retail', square(90)],
      ['p7', 'retail', 'LindenArcaden', square(80)],
    ] as const;
    const city = {
      places: places.map(([id, kind]) => ({ id, kind, centroid: { x: 0, y: 0 } })),
    } as unknown as CompiledCity;
    const source = {
      places: Object.fromEntries(
        places.map(([id, kind, name, ring]) => [
          id,
          { id, kind, name, shape: { kind: 'polygon', ring }, provenance: {} },
        ]),
      ),
    } as unknown as CityGeometry;
    expect(calloutSubjects(city, source).map((s) => s.text)).toEqual([
      'Lübeck Hauptbahnhof',
      'Marien-Schule',
      'LindenArcaden',
      'Haerder Center',
    ]);
  });
});
