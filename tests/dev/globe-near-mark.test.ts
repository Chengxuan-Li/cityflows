// Prototype (not for main): what the next load knows of a visit that ended while a near detail was being
// built (dev/globe/near-mark.ts).
import { describe, expect, it } from 'vitest';
import { NearMark, endedLine, keepMark } from '../../dev/globe/near-mark';
import { detailSection, type PanelApp } from '../../dev/globe/panel';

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
    expect(new NearMark(() => store).left).toBeUndefined();
    const mark = new NearMark(() => store);
    mark.set('14/14549/6451');
    expect(new NearMark(() => store).left).toBe('14/14549/6451');
    expect(new NearMark(() => store).left).toBeUndefined();
  });

  it('is gone once the near detail ended, or the page was left in order', () => {
    const store = tab();
    const mark = new NearMark(() => store);
    mark.set('14/14549/6451');
    mark.set(undefined);
    expect(store.map.size).toBe(0);
    expect(new NearMark(() => store).left).toBeUndefined();
  });

  it('is written when it changes, not in every frame', () => {
    const store = tab();
    let writes = 0;
    const mark = new NearMark(() => ({
      ...store,
      setItem: (key, value) => void (writes++, store.setItem(key, value)),
    }));
    for (let i = 0; i < 100; i++) mark.set('14/14549/6451');
    expect(writes).toBe(1);
  });

  it('does without a storage that refuses', () => {
    const refuse = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    // Its methods refuse, or, where the browser blocks site data, the reading of `sessionStorage` itself.
    for (const store of [
      () => ({ getItem: refuse, setItem: refuse, removeItem: refuse }),
      refuse as () => never,
    ]) {
      const mark = new NearMark(store);
      expect(() => mark.set('14/14549/6451')).not.toThrow();
      expect(mark.left).toBeUndefined();
    }
  });

  it('is there only while the page is seen: a browser may discard a hidden one', () => {
    const store = tab();
    const page = Object.assign(new EventTarget(), { hidden: false });
    const frames = new EventTarget();
    let building: string | undefined = '14/14549/6451';
    const each = keepMark(new NearMark(() => store), () => building, page, frames);
    const turn = (hidden: boolean) => {
      page.hidden = hidden;
      page.dispatchEvent(new Event('visibilitychange'));
    };
    each();
    expect(store.map.size).toBe(1);
    turn(true);
    expect(store.map.size).toBe(0);
    // A frame that is still to come does not bring it back.
    each();
    expect(store.map.size).toBe(0);
    turn(false);
    expect([...store.map.values()]).toEqual(['14/14549/6451']);
    turn(true);
    building = undefined;
    turn(false);
    expect(store.map.size).toBe(0);
    building = '14/14549/6451';
    each();
    frames.dispatchEvent(new Event('pagehide'));
    expect(store.map.size).toBe(0);
  });

  it('is a line in the panel', () => {
    expect(endedLine(undefined)).toBe('');
    expect(endedLine('14/14549/6451')).toBe(
      'The last visit ended while the near detail of 14/14549/6451 was being built. If the page went away by itself, it had probably run out of memory.',
    );
  });

  it('stands at the head of its section, also when near detail is off', () => {
    const near = [{ tile: '14/14549/6451', state: 'failed', reason: 'no answer' }];
    const report = { near, tiles: [], detailWanted: 1 } as unknown as Parameters<
      ReturnType<typeof detailSection>['html']
    >[0];
    const section = (detail: number) =>
      detailSection({
        state: { mode: 'view', endedAt: '14/14549/6451' },
        settings: { detail, layers: [] },
      } as unknown as PanelApp).html(report);
    for (const line of [endedLine('14/14549/6451'), 'No near detail on 14/14549/6451: no answer.'])
      expect(section(1).indexOf(line)).toBeGreaterThan(0);
    expect(section(1).indexOf('The last visit')).toBeLessThan(section(1).indexOf('<select'));
    expect(section(0)).toContain('The last visit');
  });
});
