import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { scenarios } from '../fixtures/scenarios';
import {
  MenuButton,
  MenuItem,
  PopoverButton,
  Sheet,
  ToolbarButton,
  type ToolbarAction,
} from './controls';
import { themeLabel } from '../site/theme';
import { siteName } from '../site/pages';
import { useAppearance } from './appearance-store';
import { Icon, type IconName } from './icons';
import { ShowTourItem } from './onboarding';
import { usePhone } from './phone';
import { withShortcut } from './shortcuts';
import { previewPlaces, realPlaces } from './bundled-projects';
import { byId, closeSheet, pageTitles, useEnabled } from './commands';
import { ExportMenu } from './export-menu';
import { featureEnabled, hasDevelop, isPreview, tiledRegion } from './features';
import { GenerateCity } from './new-city/form';
import { RunControls, ViewSwitch } from './run-bar';
import type { CommandId } from './shortcuts';
import { useAppStore, type PanelPage } from './store';
import { Toolbox } from './toolbox';

const ImportWizard = lazy(() => import('./import/wizard'));

/** TASK-464 (decision 5): the one question before a path replaces an edited city. */
function ReplaceQuestion() {
  const answer = useAppStore((state) => state.replaceQuestion);
  const name = useAppStore((state) => state.session?.project.city.name);
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (answer && !dialog.open) dialog.showModal();
    if (!answer && dialog.open) dialog.close();
  }, [answer]);
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      className="sheet replace-question"
      aria-labelledby="replace-title"
      aria-describedby="replace-text"
      onCancel={(event) => {
        event.preventDefault();
        answer?.(false);
      }}
    >
      <h2 id="replace-title">Replace {name ?? 'the city'}?</h2>
      <p id="replace-text">Its edits are lost unless you save the project first.</p>
      <div className="sheet-actions">
        <button autoFocus onClick={() => answer?.(false)}>
          Cancel
        </button>
        <button className="primary" onClick={() => answer?.(true)}>
          Replace
        </button>
      </div>
    </dialog>
  );
}

/** The road-curve mark beside the city's name (TASK-526; the front page draws the same). */
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 18 18" aria-hidden="true">
      <rect className="block" width="18" height="18" />
      <path className="road" d="M3 13.5C7 13.5 8.5 4.5 15 4.5" fill="none" strokeWidth="2.2" />
      <rect className="car" x="9.6" y="4.6" width="3.2" height="3.2" />
    </svg>
  );
}

const pageIcons: Record<PanelPage, IconName> = {
  look: 'look',
  show: 'show',
  data: 'data',
  develop: 'develop',
  advanced: 'dots',
};

/** TASK-531: Look, Show, Data (Develop on a preview build) and Advanced open the one floating
 *  panel; the open page's button is pressed, and pressed again closes it. On a phone they are the
 *  tab bar at the foot of the screen. */
function PanelTabs() {
  const panel = useAppStore((state) => state.panel);
  // A tiled region (features.ts) has Look, and Show for its vehicle labels (TASK-711): the other
  // pages' layers and data are a project's.
  const pages: PanelPage[] = tiledRegion
    ? ['look', 'show']
    : ['look', 'show', 'data', ...(hasDevelop() ? (['develop'] as const) : []), 'advanced'];
  return (
    <nav className="panel-tabs" aria-label="Panels">
      {pages.map((page) => (
        <button
          key={page}
          className={`tab tab-${page}`}
          aria-pressed={panel === page}
          aria-controls={panel === page ? 'side-panel' : undefined}
          aria-label={pageTitles[page]}
          title={withShortcut(pageTitles[page], page)}
          onClick={() => useAppStore.getState().togglePanel(page)}
        >
          <Icon name={pageIcons[page]} />
          <span>{page === 'advanced' ? 'More' : pageTitles[page]}</span>
        </button>
      ))}
    </nav>
  );
}

/** The interface's light/dark switch (never the city's): the moon in light, the sun in dark. */
export function ThemeButton() {
  const { theme, systemDark, setTheme } = useAppearance();
  const current = theme ?? (systemDark ? 'dark' : 'light');
  const label = themeLabel(current);
  return (
    <button
      className="toolbar-button ui-theme"
      aria-label={label}
      title={label}
      onClick={() => setTheme(current === 'dark' ? 'light' : 'dark')}
    >
      <Icon name={current === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}

/** Help: the tour, the keyboard shortcuts, the command menu and the docs page. */
function HelpMenu() {
  const run = (id: CommandId) => () => void byId[id]!.run();
  // TASK-534/535: a phone has no keyboard to take shortcuts or type into the command menu.
  const phone = usePhone();
  return (
    <MenuButton label="Help" icon="help" tooltip="Help" className="help-button" align="end">
      {/* The tour shows a city's tools and panels, which a tiled region does not have. */}
      {!tiledRegion && <ShowTourItem />}
      {!phone && (
        <MenuItem
          icon="more"
          label="Keyboard shortcuts"
          command="shortcuts"
          onClick={run('shortcuts')}
        />
      )}
      {/* The command menu is a typed search; on a phone the sheet's pages hold every command. */}
      {!phone && (
        <MenuItem
          icon="more"
          label="Command menu"
          command="commandMenu"
          onClick={run('commandMenu')}
        />
      )}
      <a className="menu-item" href={`${import.meta.env.BASE_URL}docs.html`}>
        <Icon name="data" />
        How it works
      </a>
    </MenuButton>
  );
}

/** The top bar: back to the cities, the city and the product, the run controls, 2D or 3D, the
 *  panel's pages, the interface switch and Help. A preview build adds the project, history and
 *  tools (TASK-527); where they do not fit, the file actions and history move into » . A tiled
 *  region (features.ts) names itself by `title` and has no project, history or tools. */
export function TopBar({ title }: { title?: string } = {}) {
  const sheet = useAppStore((state) => state.sheet);
  const session = useAppStore((state) => state.session);
  const can = useEnabled();
  const { open, confirmReplace, showSheet } = useAppStore.getState();
  const city = session?.project.city;
  // The actions are plain objects shared by the toolbar and its overflow menu.
  const run = (id: CommandId) => () => void byId[id]!.run();
  const fileActions: ToolbarAction[] = [
    {
      icon: 'new',
      label: 'New',
      tooltip: 'Start from a bundled city',
      command: 'new',
      'aria-haspopup': 'dialog',
      disabled: !can.new,
      onClick: run('new'),
    },
    {
      icon: 'import',
      label: 'Import',
      tooltip: 'Import a city from OpenStreetMap',
      command: 'import',
      'aria-haspopup': 'dialog',
      disabled: !can.import,
      onClick: run('import'),
    },
    {
      icon: 'open',
      label: 'Open',
      tooltip: 'Open a saved project',
      command: 'open',
      disabled: !can.open,
      onClick: run('open'),
    },
    {
      icon: 'save',
      label: 'Save',
      tooltip: 'Save the project file',
      command: 'save',
      disabled: !can.save,
      onClick: run('save'),
    },
  ];
  const historyActions: ToolbarAction[] = [
    {
      icon: 'undo',
      label: 'Undo',
      tooltip: 'Undo the last edit',
      command: 'undo',
      disabled: !can.undo,
      onClick: run('undo'),
    },
    {
      icon: 'redo',
      label: 'Redo',
      tooltip: 'Redo the edit',
      command: 'redo',
      disabled: !can.redo,
      onClick: run('redo'),
    },
  ];
  // TASK-527: a command this build hides has no button. TASK-531: the public site's way to another
  // city is the Cities link; New stays a preview button (and the N key everywhere).
  const shownFileActions =
    isPreview && !tiledRegion
      ? fileActions.filter(({ command }) => !command || command in byId)
      : [];
  const history = featureEnabled('undo') && !tiledRegion;
  const overflow = shownFileActions.length > 0 || history;
  const name = city?.name ?? title;

  return (
    <header className="toolbar">
      <a className="back-link" href={import.meta.env.BASE_URL} title="All cities">
        <Icon name="back" />
        <span className={isPreview ? 'visually-hidden' : undefined}>Cities</span>
      </a>
      <div className="brand">
        <BrandMark />
        <div className="toolbar-title">
          <h1>{name ?? siteName}</h1>
          {name && <small>{siteName}</small>}
        </div>
      </div>
      {isPreview && (
        <span className="preview-badge" title="Latest main: unfinished features shown">
          Preview
        </span>
      )}
      {shownFileActions.length > 0 && (
        <div className="toolbar-group ov-file" role="group" aria-label="Project">
          {shownFileActions.map((action) => (
            <ToolbarButton key={action.label} {...action} className="boxed" />
          ))}
        </div>
      )}
      {history && (
        <div className="toolbar-group ov-history" role="group" aria-label="Edit history">
          {historyActions.map((action) => (
            <ToolbarButton key={action.label} {...action} className="boxed" />
          ))}
        </div>
      )}
      {featureEnabled('editing') && !tiledRegion && <Toolbox />}
      <div className="toolbar-spacer" />
      <div className="runbar">
        <RunControls />
        <div className="toolbar-spacer" />
        <ViewSwitch />
      </div>
      <span className="toolbar-divider" />
      <PanelTabs />
      <ThemeButton />
      <HelpMenu />
      {overflow && (
        <PopoverButton
          label="More toolbar items"
          icon="more"
          className="more-button"
          title="More toolbar items"
        >
          <div className="overflow-menu">
            <div className="menu-group ov-file">
              {shownFileActions.map((action) => (
                <MenuItem key={action.label} {...action} />
              ))}
            </div>
            {history && (
              <div className="menu-group ov-history">
                {historyActions.map((action) => (
                  <MenuItem key={action.label} {...action} />
                ))}
              </div>
            )}
          </div>
        </PopoverButton>
      )}
      {featureEnabled('openSave') && (
        <input
          id="open-project"
          type="file"
          accept=".cityflows,.zip,.json,application/zip,application/json"
          aria-label="Open project"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file)
              void confirmReplace().then((replace) => {
                if (replace) void open(file);
              });
          }}
        />
      )}
      {sheet === 'import' && (
        <Suspense fallback={<p role="status">Loading import…</p>}>
          <ImportWizard onClose={() => closeSheet('import')} />
        </Suspense>
      )}
      <Sheet title="Export" open={sheet === 'export'} onClose={() => closeSheet('export')}>
        {sheet === 'export' && <ExportMenu />}
      </Sheet>
      <Sheet
        title="New city"
        open={sheet === 'new'}
        onClose={() => closeSheet('new')}
        className="new-picker"
      >
        {featureEnabled('generate') && (
          <section aria-labelledby="new-generate">
            <h3 id="new-generate">Generated</h3>
            <ul className="scenario-list">
              <li>
                <button
                  aria-labelledby="new-generate-city"
                  aria-describedby="new-generate-note"
                  onClick={() => showSheet('generate')}
                >
                  <span id="new-generate-city">Generate a city…</span>
                  <small id="new-generate-note">
                    Streets of an invented city from a size and a seed
                  </small>
                </button>
              </li>
            </ul>
          </section>
        )}
        {[
          {
            key: 'real',
            title: 'Real places',
            entries: isPreview ? [...realPlaces, ...previewPlaces] : realPlaces,
          },
          ...(featureEnabled('testLayouts')
            ? [{ key: 'test', title: 'Test layouts', entries: scenarios }]
            : []),
        ].map(({ key, title, entries }) => (
          <section key={key} aria-labelledby={`new-${key}`}>
            <h3 id={`new-${key}`}>{title}</h3>
            <ul className="scenario-list">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <button
                    aria-labelledby={`new-${entry.id}`}
                    aria-describedby={'note' in entry ? `new-${entry.id}-note` : undefined}
                    onClick={async () => {
                      if (!(await confirmReplace())) return;
                      closeSheet('new');
                      void open(entry.id);
                    }}
                  >
                    <span id={`new-${entry.id}`}>{entry.name}</span>
                    {'note' in entry && <small id={`new-${entry.id}-note`}>{entry.note}</small>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Sheet>
      <Sheet
        title="Generate a city"
        open={sheet === 'generate'}
        onClose={() => closeSheet('generate')}
        className="new-picker"
      >
        {sheet === 'generate' && (
          <GenerateCity onBack={() => showSheet('new')} onClose={() => closeSheet('generate')} />
        )}
      </Sheet>
      {featureEnabled('editing') && <ReplaceQuestion />}
    </header>
  );
}
