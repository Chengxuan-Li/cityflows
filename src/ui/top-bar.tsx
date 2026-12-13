import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { scenarios } from '../fixtures/scenarios';
import { MenuItem, PopoverButton, Sheet, ToolbarButton, type ToolbarAction } from './controls';
import { realPlaces } from './bundled-projects';
import { byId, closeSheet, useEnabled } from './commands';
import { ExportMenu } from './export-menu';
import { featureEnabled, isPreview } from './features';
import { GenerateCity } from './new-city/form';
import { RunControls } from './run-bar';
import type { CommandId } from './shortcuts';
import { useAppStore } from './store';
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

/** The unified toolbar: file actions, history, tools, run controls and the sidebar toggles. */
export function TopBar() {
  const sheet = useAppStore((state) => state.sheet);
  const session = useAppStore((state) => state.session);
  const can = useEnabled();
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const inspectorOpen = useAppStore((state) => state.inspectorOpen);
  // A selection made while the inspector is hidden marks its toggle instead of reopening it.
  const waiting = useAppStore((state) => !state.inspectorOpen && state.selection !== null);
  const { open, confirmReplace, showSheet, toggleSidebar, toggleInspector } =
    useAppStore.getState();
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
    {
      icon: 'export',
      label: 'Export',
      tooltip: 'Export data files',
      command: 'export',
      'aria-haspopup': 'dialog',
      disabled: !can.export,
      onClick: run('export'),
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
  // TASK-527: a command this build hides has no button.
  const shownFileActions = fileActions.filter(({ command }) => !command || command in byId);

  return (
    <header className="toolbar">
      <ToolbarButton
        icon="sidebarLeft"
        className="sidebar-toggle"
        label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        command="sidebar"
        aria-expanded={sidebarOpen}
        aria-controls="sidebar"
        onClick={toggleSidebar}
      />
      <div className="toolbar-title">
        <h1>{city?.name ?? 'CityFlows'}</h1>
        {city && <small>CityFlows</small>}
      </div>
      {isPreview && (
        <span className="preview-badge" title="Latest main: unfinished features shown">
          Preview
        </span>
      )}
      <div className="toolbar-group ov-file" role="group" aria-label="Project">
        {shownFileActions.map((action) => (
          <ToolbarButton key={action.label} {...action} />
        ))}
      </div>
      {featureEnabled('undo') && (
        <div className="toolbar-group ov-history" role="group" aria-label="Edit history">
          {historyActions.map((action) => (
            <ToolbarButton key={action.label} {...action} />
          ))}
        </div>
      )}
      {featureEnabled('editing') && <Toolbox />}
      <RunControls />
      <ToolbarButton
        icon="sidebarRight"
        className={`sidebar-toggle${waiting ? ' waiting' : ''}`}
        label={
          inspectorOpen ? 'Hide inspector' : `Show inspector${waiting ? ', item selected' : ''}`
        }
        tooltip={waiting ? 'An item is selected' : undefined}
        command="inspector"
        aria-expanded={inspectorOpen}
        aria-controls="inspector-column"
        onClick={toggleInspector}
      />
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
          {featureEnabled('undo') && (
            <div className="menu-group ov-history">
              {historyActions.map((action) => (
                <MenuItem key={action.label} {...action} />
              ))}
            </div>
          )}
          <RunControls inMenu />
        </div>
      </PopoverButton>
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
          { key: 'real', title: 'Real places', entries: realPlaces },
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
