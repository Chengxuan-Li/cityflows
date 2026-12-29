// Prototype (not for main): the panel beside the view (dev/globe/panel.ts): what it says when a release
// is gone, what it leaves alone as it is written anew, and what its rules send.
import { describe, expect, it, vi } from 'vitest';
import { worldSheet } from '../../dev/globe/sheets';
import {
  Panel,
  awaySection,
  changeSection,
  detailSection,
  regionSection,
  rulesSection,
  tilesSection,
  goneSection,
  levelsSection,
  nearLine,
  type PanelApp,
  type PanelState,
  type Report,
} from '../../dev/globe/panel';
import mainText from '../../dev/globe/main.ts?raw';
import * as sections from '../../dev/globe/panel';
import { FakeElement, parseHtml } from './globe-dom';

const app = (state: Partial<PanelState> = {}) =>
  ({ state: { mode: 'view', ...state }, settings: { release: '2026-12-16.0' } }) as PanelApp;
const said = 'the archive "base" of the release is gone (404)';

describe('a release that is gone', () => {
  it('is said with its name, on either side of the page, and only then', () => {
    const html = (state: Partial<PanelState>, gone?: string) =>
      goneSection(app(state)).html({ gone } as Report);
    expect(html({})).toBe('');
    for (const text of [html({}, said), html({ mode: 'globe' }, said)]) {
      expect(text).toContain('2026-12-16.0');
      expect(text).toContain('archive &quot;base&quot; of the release is gone (404)');
    }
  });

  it('is one line for all the tiles that it fails', () => {
    const tiles = Array.from({ length: 40 }, (_, i) => ({
      ...{ level: 'L1', tile: `14/${i}/7`, error: i === 5 ? 'no such ring' : said },
    }));
    const html = levelsSection(app()).html({ levels: [], factor: 1, tiles } as unknown as Report);
    expect(html).toContain('L1 14/0/7, L1 14/1/7, L1 14/2/7 and 36 more: the archive');
    expect(html).toContain('L1 14/5/7: no such ring');
  });
});

describe('an error', () => {
  const stack = (message: string) =>
    `Error: ${message}\n    at build (http://127.0.0.1:5173/dev/globe/job-build.ts:9:1)\n    at async http://127.0.0.1:5173/dev/globe/worker.ts:35:7`;
  const plain = (html: string) => {
    expect(html).not.toContain('127.0.0.1');
    expect(html).not.toContain('.ts');
    return html;
  };

  it('of tiles is said without its stack, and once where only that differs', () => {
    const tiles = ['14/1/1', '14/1/2'].map((tile, i) => ({
      ...{ level: 'L1', tile },
      error: `${stack('no heights')}:${i}`,
    }));
    const html = levelsSection(app()).html({ levels: [], factor: 1, tiles } as unknown as Report);
    expect(plain(html)).toContain('L1 14/1/1, L1 14/1/2: Error: no heights</p>');
    // The report keeps it.
    expect(tiles[0]!.error).toContain('127.0.0.1');
  });

  it('of the near detail is said without its stack, and none of several is lost', () => {
    const near = [
      { tile: '14/1/1', state: 'failed', reason: stack('no worker') },
      {
        tile: '14/1/2',
        state: 'done',
        reason: `trees: ${stack('no crowns')}; rail: ${stack('no track')}`,
      },
    ];
    const line = plain(nearLine({ near } as unknown as Report));
    expect(line).toContain('No near detail on 14/1/1: Error: no worker.');
    expect(line).toContain('of 14/1/2 lacks trees: Error: no crowns; rail: Error: no track.');
  });
});

describe('tiles that are drawn without what did not come', () => {
  it('are counted, but for those whose near detail hides it', () => {
    const html = (tiles: object[]) =>
      levelsSection(app()).html({ levels: [], factor: 1, tiles } as unknown as Report);
    const whole = { level: 'L1', tile: '14/1/1' };
    expect(html([whole])).not.toContain('without');
    expect(html([whole, { ...whole, short: 2 }, { ...whole, short: 1, level: 'N' }])).toContain(
      '1 tile is drawn without something that did not come',
    );
    expect(html([1, 6].map((short) => ({ ...whole, short })))).toContain(
      '2 tiles are drawn without',
    );
    // Nothing is promised of those that had their tries.
    const both = html([1, 4, 4].map((short) => ({ ...whole, short, stays: short === 4 })));
    expect(both).toContain('1 tile is drawn without something that did not come over the network');
    expect(both).toContain('2 tiles stay without something that could not be had');
    expect(html([{ ...whole, short: 4, stays: true }])).not.toContain('made again');
  });
});

describe('a source that does not answer', () => {
  const since = new Date(2026, 11, 29, 14, 3, 5).getTime();
  const silent = (...themes: string[]) =>
    themes.map((theme) => ({
      theme,
      since,
      reason: 'Failed to fetch\n  at http://127.0.0.1/a.ts',
    }));
  const html = (away: Report['away'], mode: 'view' | 'globe' = 'view') =>
    awaySection(app({ mode })).html({ away } as Report);

  it('is named with the time since when, and only then', () => {
    expect(html([])).toBe('');
    const one = html(silent('buildings'));
    expect(one).toContain('The archive &quot;buildings&quot; on Overture’s server');
    expect(one).toContain('14:03:05');
    expect(one).toContain('Failed to fetch');
    expect(one).not.toContain('127.0.0.1');
    expect(html(silent('buildings', 'base'))).toContain(
      'The archives &quot;buildings&quot; and &quot;base&quot; on Overture’s server',
    );
    // What the globe shows does not wait for the tiles of the 3D view.
    expect(html(silent('buildings'), 'globe')).toBe('');
  });

  it('is the server where none of its archives does', () => {
    const [one, ...others] = silent('base', 'buildings', 'transportation');
    const said = html([{ ...one!, since: since - 5000 }, ...others]);
    expect(said).not.toContain('archive');
    expect(said).toContain('tiles.overturemaps.org');
    expect(said).toContain('14:03:00');
  });
});

describe('the panel of the page', () => {
  it('has every section there is, and what does not come before what is drawn', () => {
    const list = /new Panel\([^[]*\[([\s\S]*?)\n\]/.exec(mainText)![1]!;
    const shown = [...list.matchAll(/(\w+Section)\(/g)].map(([, name]) => name!);
    const all = Object.keys(sections).filter((name) => name.endsWith('Section'));
    expect(shown).toEqual(expect.arrayContaining(all));
    expect(shown.indexOf('goneSection')).toBeLessThan(shown.indexOf('awaySection'));
    expect(shown.indexOf('awaySection')).toBeLessThan(shown.indexOf('tilesSection'));
  });
});

/** The panel on a page, with a report that grows as tiles come. */
function page(state: Partial<PanelState> = {}) {
  const lent = {
    state: {
      ...{ mode: 'view', editing: 'world', cacheText: '', patchFiles: [], refusedPatches: [] },
      ...{ sheets: { world: structuredClone(worldSheet) }, ...state },
    } as PanelState,
    settings: { release: 'r', detail: 1, layers: ['ground', 'trees'] },
    tiles: { shown: new Set(['ground', 'trees']) },
    view: { split: 0.5 },
    globe: { drawing: false },
    ...{ apply: vi.fn(), setRegion: vi.fn(), setSplit: vi.fn() },
    render: () => render(),
  };
  const app = lent as unknown as PanelApp;
  const listeners: ((event: Event) => void)[] = [];
  const root = Object.assign(new FakeElement('ASIDE'), {
    addEventListener: (_: string, on: (event: Event) => void) => listeners.push(on),
  });
  let report = {
    ...{ tiles: [], near: [], levels: [], factor: 1, detailWanted: 1 },
    store: Object.fromEntries(
      ['tiles', 'facts'].map((of) => [
        of,
        { read: 0, stored: 0, missed: 0, refused: 0, skipped: 0, causes: [] },
      ]),
    ),
  } as unknown as Report;
  const panel = new Panel(
    root as unknown as HTMLElement,
    [
      goneSection(app),
      tilesSection(app),
      levelsSection(app),
      detailSection(app),
      rulesSection(app),
      changeSection(app),
      regionSection(app),
    ],
    (html) => parseHtml(html) as unknown as Node,
  );
  const render = () => panel.render(report);
  render();
  return {
    ...{ app, lent, root, render },
    come(more: object) {
      report = { ...report, ...more };
      render();
    },
    find: (key: string, value: string) => {
      const [found] = root.all((element) => element.dataset[key] === value);
      if (!found) throw new Error(`no ${key} ${value}`);
      return found;
    },
    /** A person's event at a control: each comes to every section once. */
    fire(type: string, target: FakeElement) {
      listeners[0]!({ type, target } as unknown as Event);
    },
  };
}
const change = {
  ...{ buildings: 3, tiles: 2, kept: 1, inPlace: 0, layers: 0, ms: 900 },
  nearWhole: {},
};

describe('the panel while tiles arrive', () => {
  it('changes the lines that say something new, and no control', () => {
    const { root, find, come } = page();
    come({ lastChange: change });
    const isControl = ({ nodeName }: FakeElement) => /INPUT|SELECT|BUTTON|OPTION/.test(nodeName);
    const before = root.all(isControl);
    expect(before.length).toBeGreaterThan(20);
    // A half-typed number, a slider that is dragged.
    const typed = find('rule', 'height.default');
    typed.value = '1';
    const split = find('do', 'split');
    split.value = '0.8';
    come({
      gone: said,
      firstViewCentreMs: 1500,
      tiles: [
        { level: 'L1', tile: '14/1/2', error: 'no such ring', stats: { buildings: 70 } },
        {
          level: 'L1',
          tile: '14/1/3',
          detailTrees: { 'model-crown': 5, 'low-crown': 0, clump: 0, gathered: 0 },
        },
      ],
      near: [{ tile: '14/1/2', state: 'failed', reason: 'cut off' }],
      factor: 2,
    });
    for (const line of [
      '1.50 s',
      '14/1/2: no such ring',
      'No near detail on',
      '5 model crowns',
      said.slice(0, 11),
    ])
      expect(root.text).toContain(line);
    const after = root.all(isControl);
    expect(after).toHaveLength(before.length);
    after.forEach((control, i) => expect(control).toBe(before[i]));
    expect([typed.value, split.value]).toEqual(['1', '0.8']);
    // And back.
    come({ gone: undefined, near: [], tiles: [] });
    root.all(isControl).forEach((control, i) => expect(control).toBe(before[i]));
    expect(root.text).not.toContain('14/1/2');
    expect(root.text).not.toContain('No near detail on');
  });

  it('is written as it would be anew', () => {
    const shown = page();
    for (const more of [
      { lastChange: change, factor: 3 },
      { near: [{ tile: '14/1/2', state: 'no room' }] },
      { gone: said, lastChange: undefined },
    ])
      shown.come(more);
    const anew = page();
    anew.come({ factor: 3, near: [{ tile: '14/1/2', state: 'no room' }], gone: said });
    const tree = (element: FakeElement): unknown => [
      element.nodeName,
      element.attributes,
      element.childNodes.map((node) => (node instanceof FakeElement ? tree(node) : node.nodeValue)),
    ];
    expect(tree(shown.root)).toEqual(tree(anew.root));
  });

  it('puts the slider back to where the picture is cut', () => {
    const { app, lent, find, fire, come } = page();
    lent.setSplit.mockImplementation((share: number) => (app.view.split = share));
    come({ lastChange: change });
    const split = find('do', 'split');
    // After each drag the picture is cut in the middle again; the second time the panel says all else as before.
    for (const next of [
      { ...change, buildings: 4 },
      { ...change, buildings: 4 },
    ]) {
      split.value = '0.8';
      fire('input', split);
      expect(app.view.split).toBe(0.8);
      app.view.split = 0.5;
      come({ lastChange: next });
      expect(split.value).toBe('0.5');
    }
  });

  it('shows what a control was set to by something else', () => {
    const { app, find, render, root } = page();
    const box = find('rule', 'height.default');
    box.value = '7';
    app.state.sheets = { world: { ...worldSheet, 'height.default': 12 } };
    app.state.editing = 'region';
    app.tiles.shown.delete('trees');
    render();
    expect(box.value).toBe('12');
    expect(find('layer', 'trees').checked).toBe(false);
    const radios = root.all(
      ({ nodeName, attributes }) =>
        nodeName === 'INPUT' && attributes.some(({ value }) => value === 'scope'),
    );
    expect(radios.map(({ checked }) => checked)).toEqual([false, true]);
  });
});

describe('the rules in the panel', () => {
  it('take a typed number between its least and its most, and none from an empty box', () => {
    const { app, find, fire } = page();
    const box = Object.assign(find('rule', 'height.default'), { min: '3', max: '60' });
    const typed = (value: string) => {
      box.value = value;
      fire('change', box);
      return [app.state.sheets.world['height.default'], box.value];
    };
    const usual = worldSheet['height.default'];
    expect(typed('')).toEqual([usual, String(usual)]);
    expect(typed('12.5')).toEqual([12.5, '12.5']);
    expect(typed('')).toEqual([12.5, '12.5']);
    expect(typed('900')).toEqual([60, '60']);
    expect(typed('900')).toEqual([60, '60']);
    expect(typed('0')).toEqual([3, '3']);
  });

  it('reach the tiles from the globe too', () => {
    const { find, fire, lent } = page({ mode: 'globe' });
    expect(find('do', 'apply').getAttribute('disabled')).toBeNull();
    fire('click', find('do', 'apply'));
    fire('click', find('do', 'reset'));
    expect(lent.apply).toHaveBeenCalledTimes(2);
  });

  it('take the same region of the list twice', () => {
    const { find, fire, lent } = page();
    const list = find('do', 'region');
    for (let i = 0; i < 2; i++) {
      list.value = '0';
      fire('change', list);
      expect(list.value).toBe('');
    }
    expect(lent.setRegion).toHaveBeenCalledTimes(2);
  });
});
