import { useRef } from 'react';
import { cityMarkingTheme } from '../schema/marking-theme';
import type { MarkingThemeId } from '../schema/city';
import { CloseButton, DisclosureGroup, Switch } from './controls';
import { DebugSection } from './debug-section';
import { groupDiagnostics } from './diagnostics';
import { featureEnabled } from './features';
import { Diagnostics } from './inspector/diagnostics';
import { usePhone, useSheetReport } from './phone';
import { LayerCheck, ShowPage } from './layers';
import { useDebug, useVisual } from './lighting-store';
import { GeneratedCityOptions } from './new-city/form';
import { ComparePanel } from './panels/compare';
import { DemandPanel } from './panels/demand';
import { DataPage } from './panels/metrics';
import { TransitPanel } from './panels/transit';
import { useAppStore, type PanelPage } from './store';
import { AdvancedPage, LookPage } from './visual-quality';

const titles: Record<PanelPage, string> = {
  look: 'Look',
  show: 'Show',
  data: 'Traffic data',
  advanced: 'Advanced',
  develop: 'Develop',
};

function Validation() {
  const session = useAppStore((state) => state.session);
  const timeS = useAppStore((state) => state.run?.timeS);
  if (!session || timeS === undefined) return null;
  return <Diagnostics diagnostics={session.diagnostics} engine={session.engine} timeS={timeS} />;
}

/** The Develop page of a preview build: the unfinished features (TASK-527's list), each a section
 *  as the sidebar had them. The public site has no such page. */
function DevelopPage() {
  const session = useAppStore((state) => state.session);
  const run = useAppStore((state) => state.run);
  const busy = useAppStore((state) => state.busy);
  const diagnostics = useAppStore((state) =>
    state.session ? groupDiagnostics(state.session.diagnostics).issues.length : undefined,
  );
  const demandOpen = useAppStore((state) => state.demandOpen);
  const transitOpen = useAppStore((state) => state.transitOpen);
  const compareOpen = useAppStore((state) => state.compareOpen);
  const diagnosticsOpen = useAppStore((state) => state.diagnosticsOpen);
  const difference = useAppStore((state) => state.layers.difference);
  const developerSwitch = useVisual((state) => state.visual.developerTools);
  const developerUrl = useDebug((state) => state.fromUrl);
  const { toggleCompare, toggleDemand, toggleTransit, toggleDiagnostics, showSheet } =
    useAppStore.getState();
  const disabled = !run || busy;
  return (
    <section className="develop-page">
      <p className="panel-hint">
        Unfinished features. The public site hides this page; its features ship when they are
        released.
      </p>
      {session && featureEnabled('markingStyle') && (
        <label className="edit-field">
          Marking style
          <select
            aria-label="Marking style"
            value={cityMarkingTheme(session.project.city)}
            onChange={(event) =>
              void useAppStore
                .getState()
                .commit({ kind: 'setMarkingTheme', theme: event.target.value as MarkingThemeId })
            }
          >
            <option value="de">Germany</option>
            <option value="us">United States</option>
            <option value="uk">United Kingdom</option>
          </select>
        </label>
      )}
      {featureEnabled('demand') && (
        <DisclosureGroup
          title="Demand"
          open={demandOpen}
          onToggle={toggleDemand}
          controls="demand"
          disabled={disabled}
        >
          <DemandPanel />
        </DisclosureGroup>
      )}
      {featureEnabled('busLines') && (
        <DisclosureGroup
          title="Bus lines"
          open={transitOpen}
          onToggle={toggleTransit}
          controls="bus-lines"
          disabled={!run}
        >
          <TransitPanel />
        </DisclosureGroup>
      )}
      {featureEnabled('compare') && (
        <DisclosureGroup
          title="Compare"
          open={compareOpen}
          onToggle={toggleCompare}
          controls="compare"
          disabled={!run}
        >
          <ComparePanel />
          <LayerCheck layer="difference" label="Comparison road usage" />
          {difference && (
            <p className="difference-key">
              <span className="usage-up">More vehicles</span> ·{' '}
              <span className="usage-down">Fewer vehicles</span>
            </p>
          )}
        </DisclosureGroup>
      )}
      {featureEnabled('validation') && (
        <DisclosureGroup
          title="Validation"
          label={`Validation (${diagnostics ?? 0})`}
          count={diagnostics ?? 0}
          open={diagnosticsOpen}
          onToggle={toggleDiagnostics}
          controls="diagnostics"
          disabled={diagnostics === undefined}
        >
          <LayerCheck layer="disconnected" label="Show disconnected roads on the map" />
          <Validation />
        </DisclosureGroup>
      )}
      {featureEnabled('debug') && (
        <DisclosureGroup title="Debug" defaultOpen={developerUrl}>
          <Switch
            label="Developer tools"
            checked={developerSwitch}
            onChange={(event) =>
              useVisual.getState().setVisual({ developerTools: event.currentTarget.checked })
            }
          />
          {(developerSwitch || developerUrl) && <DebugSection />}
        </DisclosureGroup>
      )}
      {(featureEnabled('generate') || featureEnabled('testLayouts')) && (
        <DisclosureGroup title="Generated cities and test layouts" defaultOpen={false}>
          <GeneratedCityOptions />
          <button onClick={() => showSheet('new')}>New city…</button>
        </DisclosureGroup>
      )}
    </section>
  );
}

/** TASK-531: the one floating panel over the map (a bottom sheet on a phone), its page chosen in
 *  the top bar: Look, Show, Data, Advanced and, on a preview build, Develop. */
export function SidePanel() {
  const panel = useAppStore((state) => state.panel);
  if (!panel) return null;
  return <Panel page={panel} />;
}

function Panel({ page: panel }: { page: PanelPage }) {
  const phone = usePhone();
  const element = useRef<HTMLElement>(null);
  // TASK-534: on a phone the panel is a bottom sheet; the map keeps the city above it.
  useSheetReport(element, 'panel', phone);
  const title = titles[panel];
  return (
    <aside
      ref={element}
      id="side-panel"
      className="side-panel"
      aria-label={title}
      data-sheet={phone ? 'panel' : undefined}
    >
      <div className="sheet-grabber-bar" aria-hidden="true" />
      <div className="panel-head">
        <h2 className="ui-label">{title}</h2>
        <CloseButton
          label={`Close ${title}`}
          onClick={() => useAppStore.getState().togglePanel(panel)}
        />
      </div>
      <div className="panel-body">
        {panel === 'look' && <LookPage />}
        {panel === 'show' && <ShowPage />}
        {panel === 'data' && <DataPage />}
        {panel === 'advanced' && <AdvancedPage />}
        {panel === 'develop' && <DevelopPage />}
      </div>
    </aside>
  );
}
