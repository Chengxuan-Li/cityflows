// Prototype (not for main): what the next load knows of a visit that ended while a near detail was being
// built (dev/globe/near-mark.ts).
import { describe, expect, it } from 'vitest';
import { NearMark, endedLine } from '../../dev/globe/near-mark';

/** The storage of a tab, which outlives the page's process. */
function tab() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe('the mark of a near detail that is being built', () => {
  it('is there on the next load if the page never took it away, and on that load only', () => {
    const store = tab();
    expect(new NearMark(store).left).toBeUndefined();
    const mark = new NearMark(store);
    mark.set('14/14549/6451');
    expect(new NearMark(store).left).toBe('14/14549/6451');
    expect(new NearMark(store).left).toBeUndefined();
  });

  it('is gone once the near detail ended, or the page was left in order', () => {
    const store = tab();
    const mark = new NearMark(store);
    mark.set('14/14549/6451');
    mark.set(undefined);
    expect(store.map.size).toBe(0);
    expect(new NearMark(store).left).toBeUndefined();
  });

  it('is written when it changes, not in every frame', () => {
    const store = tab();
    let writes = 0;
    const mark = new NearMark({
      ...store,
      setItem: (key, value) => void (writes++, store.setItem(key, value)),
    });
    for (let i = 0; i < 100; i++) mark.set('14/14549/6451');
    expect(writes).toBe(1);
  });

  it('does without a storage that refuses', () => {
    const refuse = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    const mark = new NearMark({ getItem: refuse, setItem: refuse, removeItem: refuse });
    expect(() => mark.set('14/14549/6451')).not.toThrow();
    expect(mark.left).toBeUndefined();
  });

  it('is a line in the panel', () => {
    expect(endedLine(undefined)).toBe('');
    expect(endedLine('14/14549/6451')).toBe(
      'The last visit ended while the near detail of 14/14549/6451 was being built. If the page went away by itself, it had probably run out of memory.',
    );
  });
});
