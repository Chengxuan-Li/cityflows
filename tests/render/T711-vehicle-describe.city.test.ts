import { expect, test } from 'vitest';
import { openBundled } from '../../bench/bundled-cities';
import { compile } from '../../src/network';
import { routeWords } from '../../src/render/vehicle-describe';
import { limit } from '../timeouts';

// TASK-711: the words of the bundled cities' trains: the kind by route and track, the plan's line
// name, and the last stop in the map as the destination.

const words = async (id: string) => {
  const result = compile((await openBundled(id)).city);
  if (!result.ok) throw new Error(`${id} does not compile`);
  const { rail, transit } = result.compiled;
  return routeWords(rail!, transit);
};

test(
  'T711 bundled trains: S-Bahn and trams in Freiburg, metros on subway and light rail tracks',
  async () => {
    const freiburg = await words('freiburg');
    expect(freiburg.filter((w) => w.kind === 'sbahn')).toHaveLength(5);
    expect(freiburg.filter((w) => w.kind === 'tram')).toHaveLength(8);
    expect(freiburg[0]).toEqual({
      kind: 'sbahn',
      line: 'Train 1',
      colour: '#bc4647',
      // The plan's colour is its default for the S-Bahn, so the badge is the S-Bahn's green.
      badge: { text: 'S1', background: '#358f3e', color: '#ffffff', border: '#358f3e' },
      out: 'Freiburg (Breisgau) Hauptbahnhof',
      back: null,
    });
    expect(freiburg[5]).toMatchObject({
      kind: 'tram',
      line: 'Tram 1',
      out: 'Schwabentorbrücke',
      badge: { text: 'T1' },
    });
    // Philadelphia's subway lines and London City's DLR run as metros; the main line passes
    // through London City without a stop.
    const philadelphia = await words('philadelphia');
    expect(philadelphia.map((w) => w.kind)).toEqual([
      'metro',
      'metro',
      'sbahn',
      'sbahn',
      'sbahn',
      'metro',
      'metro',
      'tram',
    ]);
    const london = await words('london-city-airport');
    expect(london.map((w) => w.kind)).toEqual([
      'metro',
      'metro',
      'metro',
      'metro',
      'train',
      'train',
    ]);
    expect(london[4]!.out).toBeNull();
  },
  limit(120_000),
);
