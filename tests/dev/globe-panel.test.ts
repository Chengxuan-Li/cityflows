// Prototype (not for main): the panel beside the view (dev/globe/panel.ts): what it says when a release
// is gone.
import { describe, expect, it } from 'vitest';
import {
  goneSection,
  levelsSection,
  type PanelApp,
  type PanelState,
  type Report,
} from '../../dev/globe/panel';

const app = (state: Partial<PanelState> = {}) =>
  ({ state: { mode: 'view', ...state }, settings: { release: '2026-12-16.0' } }) as PanelApp;
const said = 'the archive "base" of the release is gone (404)';

describe('a release that is gone', () => {
  it('is said with its name, on either side of the page, and only then', () => {
    const html = (state: Partial<PanelState>, gone?: string) =>
      goneSection(app(state)).html({ gone } as Report);
    expect(html({})).toBe('');
    for (const text of [html({}, said), html({ mode: 'globe', goneOnMap: said })]) {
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
