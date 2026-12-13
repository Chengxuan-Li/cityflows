import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { channelOf, featureEnabled, featureIds } from '../../src/ui/features';

// TASK-527: the owner's list of what the public site hides (2026-12-13).
const hiddenOnPublic = [
  'generate',
  'testLayouts',
  'import',
  'openSave',
  'undo',
  'editing',
  'busLines',
  'demand',
  'compare',
  'validation',
  'debug',
  'markingStyle',
];

describe('T527 build channels', () => {
  it('reads the channel: public only when asked, preview otherwise', () => {
    expect(channelOf('public')).toBe('public');
    expect(channelOf('preview')).toBe('preview');
    for (const other of [undefined, '', 'PUBLIC', 'production', 'nightly', true])
      expect(channelOf(other)).toBe('preview');
  });

  it('enables every feature on preview', () => {
    expect(featureIds.filter((id) => !featureEnabled(id, 'preview'))).toEqual([]);
  });

  it('hides exactly the owner list on public', () => {
    expect([...featureIds].sort()).toEqual([...hiddenOnPublic].sort());
    expect(featureIds.filter((id) => featureEnabled(id, 'public'))).toEqual([]);
  });
});

describe('T527 top bar and commands per build', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** The top bar's markup and the command ids of a build with the variable set to `value`. */
  async function build(value?: string) {
    vi.resetModules();
    // The store reads the window width once, on creation.
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    if (value !== undefined) vi.stubEnv('VITE_CITYFLOWS_CHANNEL', value);
    const [{ TopBar }, { commands }] = await Promise.all([
      import('../../src/ui/top-bar'),
      import('../../src/ui/commands'),
    ]);
    return {
      html: renderToStaticMarkup(createElement(TopBar)),
      ids: commands.map(({ id }) => id),
    };
  }

  const gated = [
    'generate',
    'import',
    'open',
    'save',
    'undo',
    'redo',
    'deleteSelection',
    'select',
    'road',
    'place',
    'ramp',
    'roundabout',
    'airside',
    'transit',
    'demand',
    'busLines',
    'compare',
    'validation',
    // TASK-531: the preview build's page for the unfinished features.
    'develop',
  ];

  it('shows everything and the Preview badge when the variable is unset or unknown', async () => {
    for (const value of [undefined, 'staging']) {
      const { html, ids } = await build(value);
      expect(ids).toEqual(expect.arrayContaining(gated));
      for (const label of ['New', 'Import', 'Open', 'Save', 'Undo', 'Redo', 'Toolbox', 'Develop'])
        expect(html).toContain(`aria-label="${label}"`);
      expect(html).toContain('class="preview-badge"');
    }
  });

  it('hides the toolbox, Import, Open, Save, Undo and their commands on public', async () => {
    const { html, ids } = await build('public');
    expect(ids.filter((id) => gated.includes(id))).toEqual([]);
    for (const kept of [
      'new',
      'export',
      'playPause',
      'step',
      'restart',
      'look',
      'show',
      'data',
      'advanced',
    ])
      expect(ids).toContain(kept);
    // TASK-531: the public site's way to another city is the Cities link (New stays a command);
    // the export opens from Data.
    for (const label of [
      'New',
      'Import',
      'Open',
      'Save',
      'Undo',
      'Redo',
      'Toolbox',
      'Open project',
      'Develop',
    ])
      expect(html).not.toContain(`aria-label="${label}"`);
    for (const label of ['Look', 'Show', 'Data', 'Advanced', 'Speed', 'Help'])
      expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('>Cities</span>');
    expect(html).not.toContain('preview-badge');
  });
});
