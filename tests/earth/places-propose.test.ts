import { describe, expect, it } from 'vitest';
import { rulesIssue } from '../../src/earth/invite/issue';
import { decidedByPerson, fieldOf, proposalOf, spotOf } from '../../src/earth/places/propose';
import type { Issue } from '../../src/earth/places/propose';
import { applyEdit } from '../../src/earth/rules';
import { rulesFor } from '../../src/earth/rules/regional';
import { box, one, place } from './places-made-up';

const region = rulesFor('DE', 'DE-BW');
const where = box(-20, -20, 200, 120);
const issue = (body: string): Issue => ({
  ...{ number: 7, login: 'zoe', body, date: '2027-01-02' },
  url: 'https://github.com/Chengxuan-Li/cityflows/issues/7',
});
const fenced = (json: unknown) => `Hello\n\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\`\n`;
const read = (body: string, more: Parameters<typeof proposalOf>[2] = { area: where }) =>
  proposalOf(issue(body), region, more);
const made = (body: string, more?: Parameters<typeof proposalOf>[2]) => {
  const proposal = read(body, more);
  if (!proposal.ok) throw new Error(proposal.errors.join(' '));
  return proposal;
};

describe('an issue as the page writes it', () => {
  const walls = [{ colour: '#224466', share: 1 }];
  const rules = { ...applyEdit(region, { set: { roofPitchDeg: 50, wallColours: walls } }) };
  const { url, paste } = rulesIssue({
    place: { name: 'Freiburg im Breisgau', country: 'DE', subdivision: 'DE-BW' },
    at: { lat: 47.99591, lon: 7.85222 },
    rules: { ...rules, author: 'Zoë' },
    link: 'https://x.test/earth.html#at=47.99591,7.85222,15.60,0,60',
  });
  const body = paste ?? new URL(url).searchParams.get('body')!;

  it('tells where it is and who made it', () => {
    expect(spotOf(body)).toEqual({ at: [7.852, 47.996], country: 'DE', subdivision: 'DE-BW' });
    expect(fieldOf(body, 'Your name (as it should be credited)')).toBe('Zoë');
  });
  it('becomes one proposed entry, of what it changes alone', () => {
    const { entries } = made(body);
    expect(entries.map(({ edit, history }) => [history.id, edit])).toEqual([
      ['issue-7', { set: { roofPitchDeg: 50, wallColours: walls } }],
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        author: 'Zoë (GitHub: zoe)',
        licence: 'CC BY 4.0',
      });
      expect(entry.history.log).toEqual([
        { state: 'proposed', by: entry.author, date: '2027-01-02' },
      ]);
    }
  });
  it('needs the blocks it is for, and a change', () => {
    expect(read(body, {})).toMatchObject({ ok: false, errors: [expect.stringMatching(/area/)] });
    const nothing = read(fenced(region));
    expect(nothing).toMatchObject({ ok: false });
  });
});

it('reads the form’s headings too', () => {
  const body = '### Latitude, longitude\n\n47.996, 7.852\n\n### Your name\n\n_No response_\n';
  expect(spotOf(body).at).toEqual([7.852, 47.996]);
  expect(fieldOf(body, 'Your name')).toBeUndefined();
});

it('takes an edit with its reason and evidence', () => {
  const edit = { set: { roofPitchDeg: 48 }, why: 'Steep', evidence: 'Photo https://x.test/a.jpg' };
  const [entry] = made(fenced(edit)).entries;
  expect(entry).toMatchObject({
    ...{ why: 'Steep', author: 'zoe (GitHub)' },
    evidence: edit.evidence,
  });
});

describe('an entry in an issue', () => {
  const roof = one('roof', 'a', { set: { roof: { shape: 'gabled' } } });
  it('begins as proposed by the one who opened it, whatever it says of itself', () => {
    const { entries, notes } = made(fenced(roof), { place: place() });
    expect(entries[0]!.history).toMatchObject({
      ...{ id: 'roof', state: 'proposed' },
      log: [{ state: 'proposed', by: 'Agent One (GitHub: zoe)', date: '2027-01-02' }],
    });
    expect(notes.join(' ')).toMatch(/called itself.*wins over the map/);
    // The name and the source it gives for itself do not hide where it came from.
    expect(entries[0]!.author).toBe('Agent One (GitHub: zoe)');
    expect(entries[0]!.source).toBe(
      'Proposal https://github.com/Chengxuan-Li/cityflows/issues/7. A photo',
    );
  });
  it('may come with others, as a place file', () => {
    const walls = one('walls', 'b', { set: { colour: '#aabbcc' } });
    const { entries } = made(fenced(place(roof, walls)), { place: place() });
    expect(entries.map(({ history }) => [history.id, history.state])).toEqual([
      ['roof', 'proposed'],
      ['walls', 'proposed'],
    ]);
    expect(read(fenced(place()))).toMatchObject({ ok: false });
  });
  it('is refused as a place file would be: a script, an id that is taken, another town', () => {
    const errors = (json: object, more = {}) => {
      const proposal = read(fenced(json), { place: place(), ...more });
      return proposal.ok ? '' : proposal.errors.join(' ');
    };
    expect(errors({ ...roof, script: 'x' })).toMatch(/script/);
    expect(errors(roof, { place: place(roof) })).toMatch(/twice/);
    const far = { ...place(), area: box(5000, 5000, 6000, 6000) };
    expect(errors(roof, { place: far })).toMatch(/outside/);
    expect(read('no object here')).toMatchObject({ ok: false });
  });
  it('is accepted by a person with a name alone', () => {
    const start = place(...made(fenced(roof), { place: place() }).entries);
    const date = '2027-01-03';
    expect(decidedByPerson(start, 'roof', 'accepted', { person: ' ', date })).toMatchObject({
      ok: false,
    });
    const moved = decidedByPerson(start, 'roof', 'accepted', { person: 'Cheng', date });
    expect(moved).toMatchObject({ ok: true });
    expect(moved.ok && moved.place.entries[0]!.history.log.at(-1)).toMatchObject({
      ...{ state: 'accepted', by: 'Cheng', reviewer: 'person' },
    });
  });
});
