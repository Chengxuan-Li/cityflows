import { expect, it } from 'vitest';
import { linesOf } from '../../src/earth/page/building-card';
import { decidedFor, noteOf, placeLines } from '../../src/earth/places/card';
import { Models } from '../../src/earth/places/models';
import { PlacesOnPage } from '../../src/earth/places/on-page';
import type { Entry } from '../../src/earth/places/types';
import { explainBuilding } from '../../src/earth/rules/explain';
import { rulesFor } from '../../src/earth/rules/regional';
import { pack } from '../../src/earth/tiles/packed';
import { street } from './made-up';
import { area, made, one, place } from './places-made-up';

const rules = rulesFor('DE', 'DE-BW');
const tile = { ...made, features: street.map((f) => ({ ...f, ref: `made:${f.ref}` })) };
const { z, x, y } = tile.tile;

/** The card of a building as the page makes it, from a tile as the page's worker sends it. */
async function card(ref: string, ...entries: Entry[]) {
  const whole = place(...entries);
  const files = [{ area: whole.area, load: () => Promise.resolve(whole) }];
  const places = new PlacesOnPage(files, new Models(() => undefined));
  await places.on(() => Promise.resolve(pack(tile).value))(z, x, y);
  const placed = places.of(tile.tile, `made:${ref}`);
  if (!placed) return undefined;
  const { building, standing } = placed;
  const by = decidedFor(standing, building);
  const said = explainBuilding(building, placed.rules(rules), placed.tile, by);
  const made = placeLines(linesOf(said, building, 'Baden'), said, standing, building);
  const line = (name: string) => made.lines.find((l) => l.name === name)!;
  return { ...made, line, said };
}

it('says of each value whether it is the map’s, a rule’s, an area’s or the building’s own', async () => {
  const walls = area('walls', { set: { wallColours: [{ colour: '#224466', share: 1 }] } });
  const roof = one('roof', 'b', { set: { roof: { shape: 'hipped' } } }, { author: 'Agent Three' });
  const { line, entries, said } = (await card('b', walls, roof))!;
  expect(said.roofShape.by).toMatchObject({ layer: 'building', author: 'Agent Three' });
  expect(said.heightM.by).toEqual({ layer: 'mapped' });
  expect(line('Height')).toMatchObject({ value: '14 m', from: 'mapped' });
  expect(line('Roof shape')).toMatchObject({
    ...{ value: 'Hipped', from: 'this building alone: Agent Three' },
  });
  expect(line('Wall colour')).toMatchObject({ value: '#224466', from: 'area rule: Agent One' });
  expect(line('Roof colour').from).toBe('rule: Baden');
  expect(entries.map(({ history }) => history.id).sort()).toEqual(['roof', 'walls']);
});

it('shows a conflict, a measured height that was overruled, and who reviewed an entry', async () => {
  const shape = (id: string, shape: 'gabled' | 'mansard', accepted: string) =>
    one(id, 'a', { set: { roof: { shape } } }, { accepted, author: `Agent of ${id}` });
  const both = await card(
    'a',
    shape('r1', 'gabled', '2027-01-02'),
    shape('r2', 'mansard', '2027-01-03'),
  );
  const line = both!.line('Roof shape');
  expect(line).toMatchObject({ value: 'Gabled', conflict: true });
  expect(line.from).toMatch(/mansard \(Agent of r2\)\. A person has to decide/);
  expect(both!.entries).toHaveLength(2);

  const words = { confidence: 'A guess', source: 'A photo.' };
  const guess = one('g', 'b', { set: { levels: 9 } }, words);
  expect((await card('b', guess))!.line('Height').from).toBe(
    'this building alone: Agent One\nThe map has 14 m, measured.',
  );
  expect(noteOf(guess)).toMatchObject({
    review: 'Reviewed by an AI alone (Agent Two).',
    said: [
      ['', 'Because of g'],
      ['Evidence', expect.stringMatching(/photo/) as string],
      ['How sure', 'A guess'],
    ],
    terms: 'From A photo. CC BY 4.0. Its outline: OpenStreetMap contributors, ODbL 1.0. Entry g.',
  });
  expect(noteOf(area('w', { set: { roofPitchDeg: 30 } })).terms).toBe(
    'From A photo. CC BY 4.0. Entry w.',
  );
});

it('leaves a building without an entry, and a tile without a place, as they are', async () => {
  expect(await card('a', one('b', 'b', { set: { heightM: 3 } }))).toBeUndefined();
  const sent = pack(tile).value;
  const none = new PlacesOnPage([], new Models(() => undefined));
  expect(await none.on(() => Promise.resolve(sent))(z, x, y)).toBe(sent);
});

it('says how high the walls are and who gave the pitch, where a given roof stands on them', async () => {
  const gable = one('r', 'b', { set: { levels: 2, roof: { shape: 'gabled' } } });
  const pitch = area('p', { set: { roofPitchDeg: 45 } });
  const { line } = (await card('b', gable, pitch))!;
  expect(line('Height').value).toBe('6 m');
  expect(line('Roof pitch')).toMatchObject({ value: '45°', from: 'area rule: Agent One' });
  expect((await card('b', gable))!.line('Roof pitch')).toMatchObject({
    ...{ value: '35°', from: 'generated' },
  });
});
