import { describe, expect, it, vi } from 'vitest';
import { placesOf, type Found } from '../../src/earth/page/place-service';
import { bindSearch, remembering } from '../../src/earth/page/search';

const row = (name: string, feature_code: string, population?: number, more = {}) => ({
  name,
  latitude: 48,
  longitude: 8,
  country_code: 'de',
  admin1: 'A',
  feature_code,
  population,
  ...more,
});
const names = (query: string, ...results: unknown[]) =>
  placesOf({ results }, query).map(({ name }) => name);
const rust: Found = { name: 'Rust', admin: [], lat: 48, lon: 8 };

describe('the places of an answer', () => {
  it('puts towns before other kinds and the larger first', () => {
    expect(
      names(
        'freiburg',
        row('Freiburg Airport', 'AIRF', 9e6),
        row('Freiberg', 'PPLA3', 43670),
        row('Freiburg (Elbe)', 'PPLA4', 1890),
        row('Freiburg im Breisgau', 'PPLA2', 237460),
      ),
    ).toEqual(['Freiburg im Breisgau', 'Freiburg (Elbe)', 'Freiberg', 'Freiburg Airport']);
  });

  it('puts a village of the very name before a larger town of a longer one', () => {
    expect(names('Rust', row('Rustenburg', 'PPL', 373695), row('Rust', 'PPL', 3577))[0]).toBe(
      'Rust',
    );
    expect(names('Rom', row('Rom', 'PPL'), row('Rome', 'PPLC', 2318895))[0]).toBe('Rome');
    expect(
      names('San Jose, CR', row('San José', 'PPLC', 335007), row('San Joseph', 'PPL', 4e5))[0],
    ).toBe('San José');
  });

  it('puts a seat of government before a somewhat larger town', () => {
    const spain = row('Cadiz', 'PPLA2', 116979, { admin1: 'Andalusia' });
    const philippines = row('Cadiz', 'PPL', 129053, { admin1: 'Western Visayas' });
    expect(placesOf({ results: [philippines, spain] }, 'Cádiz')[0]!.region).toBe('Andalusia');
  });

  it('keeps the codes and the names of the areas', () => {
    expect(placesOf({ results: [row('X', 'PPL', 1, { admin2: 'B' })] }, 'X')).toEqual([
      { name: 'X', admin: ['A', 'B'], region: 'A', country: 'DE', lat: 48, lon: 8 },
    ]);
  });

  it('takes nothing it cannot use', () => {
    for (const answer of [null, {}, { results: 'no' }, { results: [null, {}, { name: 'X' }] }])
      expect(placesOf(answer, 'X')).toEqual([]);
    expect(names('X', row('X', 'PPL', 1, { latitude: 400 }))).toEqual([]);
  });
});

describe('the search', () => {
  it('asks once for the same words', async () => {
    const ask = vi.fn(() => Promise.resolve([rust]));
    const search = remembering(ask);
    expect(await search(' Rust ')).toEqual([rust]);
    expect(await search('rust')).toEqual([rust]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(await search(' r ')).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failure', async () => {
    const ask = vi.fn(() => Promise.resolve([rust])).mockRejectedValueOnce(new Error('down'));
    const search = remembering(ask);
    await expect(search('Rust')).rejects.toThrow('down');
    expect(await search('Rust')).toEqual([rust]);
  });

  it('answers a second press of Go, which gives up the first', async () => {
    for (const apart of [0, 20]) {
      const form = new EventTarget();
      /** As the browser's fetch: given up, it rejects. */
      const ask = vi.fn(
        (_: string, signal?: AbortSignal) =>
          new Promise<Found[]>((resolve, reject) => {
            const answers = setTimeout(() => resolve([rust]), 50);
            signal?.addEventListener('abort', () => {
              clearTimeout(answers);
              reject(signal.reason as Error);
            });
          }),
      );
      const on = { asking: vi.fn(), found: vi.fn(), failed: vi.fn() };
      const search = remembering(ask);
      bindSearch(form as HTMLFormElement, () => 'Rust', search, on);
      const go = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
      go();
      if (apart) await new Promise((done) => setTimeout(done, apart));
      go();
      await vi.waitFor(() => expect(on.found.mock.calls).toEqual([[[rust]]]));
      expect(on.failed).not.toHaveBeenCalled();
      expect(ask).toHaveBeenCalledTimes(2);
      // What was answered stays known, whatever is given up later.
      go();
      go();
      await vi.waitFor(() => expect(on.found).toHaveBeenCalledTimes(2));
      expect(ask).toHaveBeenCalledTimes(2);
    }
  });

  it('asks on submit only, and uses the last answer only', async () => {
    const form = new EventTarget();
    let words = '';
    const answers: ((found: Found[]) => void)[] = [];
    const ask = vi.fn(() => new Promise<Found[]>((resolve) => answers.push(resolve)));
    const on = { asking: vi.fn(), found: vi.fn(), failed: vi.fn() };
    bindSearch(form as HTMLFormElement, () => words, ask, on);
    for (const letter of 'Rust') {
      words += letter;
      for (const type of ['keydown', 'input', 'keyup', 'change'])
        form.dispatchEvent(new Event(type));
    }
    expect(ask).not.toHaveBeenCalled();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(ask).toHaveBeenCalledTimes(2);
    answers[1]!([rust]);
    answers[0]!([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(on.found.mock.calls).toEqual([[[rust]]]);
    expect(on.failed).not.toHaveBeenCalled();
  });
});
