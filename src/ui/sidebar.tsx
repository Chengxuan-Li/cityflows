import { DisclosureGroup } from './controls';
import { groupDiagnostics } from './diagnostics';
import { Diagnostics } from './inspector/diagnostics';
import { Layers } from './layers';
import { VisualQuality } from './visual-quality';
import { DebugSection } from './debug-section';
import { featureEnabled } from './features';
import { useDebug, useVisual } from './lighting-store';
import { ComparePanel } from './panels/compare';
import { DemandPanel } from './panels/demand';
import { MetricsPanel } from './panels/metrics';
import { TransitPanel } from './panels/transit';
import { useAppStore } from './store';
import { PlaceOptions } from './tools/place-options';
import { RoadOptions } from './tools/road-options';
import { AirsideToolOptions } from './tools/airside-options';
import { TransitToolOptions } from './tools/transit-options';

const toolTitles = {
  road: 'Road',
  place: 'Place',
  ramp: 'Ramp',
  roundabout: 'Roundabout',
  airside: 'Airside',
  transit: 'Transit',
};

function ToolOptions() {
  const tool = useAppStore((state) => state.tool);
  const roadOptions = useAppStore((state) => state.roadOptions);
  const placeKind = useAppStore((state) => state.placeKind);
  const placeHint = useAppStore((state) => state.placeHint);
  const roundaboutHint = useAppStore((state) => state.roundaboutHint);
  const roundaboutOffer = useAppStore((state) => state.roundaboutOffer);
  const busy = useAppStore((state) => state.busy);
  const airsideOptions = useAppStore((state) => state.airsideOptions);
  if (tool === 'select') return null;
  return (
    <DisclosureGroup title={`${toolTitles[tool]} tool`}>
      {tool === 'road' && (
        <RoadOptions
          value={roadOptions}
          onChange={(roadOptions) => useAppStore.setState({ roadOptions })}
        />
      )}
      {tool === 'place' && (
        <PlaceOptions
          value={placeKind}
          onChange={(placeKind) => useAppStore.setState({ placeKind })}
          hint={placeHint}
        />
      )}
      {tool === 'airside' && (
        <AirsideToolOptions
          value={airsideOptions}
          onChange={(airsideOptions) => useAppStore.setState({ airsideOptions })}
        />
      )}
      {tool === 'transit' && <TransitToolOptions />}
      {tool === 'ramp' && (
        <p className="muted tool-help">
          Pick a start road, then an end road · Enter or click to build · Esc cancels
        </p>
      )}
      {tool === 'roundabout' && (
        <>
          <p className="muted tool-help">
            Drag from a junction to size a roundabout · Drag its handles to move or resize it ·
            Click its center to remove, a mini-roundabout's too · Esc cancels
          </p>
          {roundaboutHint && (
            <p className="tool-help" role="status" aria-label="Roundabout size">
              {roundaboutHint}
            </p>
          )}
          {roundaboutOffer && (
            <div className="tool-help" role="status" aria-label="Roundabout refused">
              <p>{roundaboutOffer.reason}</p>
              {roundaboutOffer.mini === null ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const { commit } = useAppStore.getState();
                    useAppStore.setState({ roundaboutOffer: null });
                    void commit({ kind: 'addMiniRoundabout', nodeId: roundaboutOffer.nodeId });
                  }}
                >
                  Mini-roundabout instead
                </button>
              ) : (
                <p className="muted">No mini-roundabout either: {roundaboutOffer.mini}</p>
              )}
            </div>
          )}
        </>
      )}
    </DisclosureGroup>
  );
}

function Validation() {
  const session = useAppStore((state) => state.session);
  const timeS = useAppStore((state) => state.run?.timeS);
  if (!session || timeS === undefined) return null;
  return <Diagnostics diagnostics={session.diagnostics} engine={session.engine} timeS={timeS} />;
}

/** The left sidebar: tool options and the map and analysis panels, each a collapsible section. */
export function Sidebar() {
  const mode = useAppStore((state) => state.viewMode);
  const belowGround = useAppStore((state) => state.belowGround);
  const buildings = useAppStore((state) => state.buildings);
  const surroundings = useAppStore((state) => state.layers.context);
  const hasBuildings = useAppStore((state) =>
    state.session?.project.city.context?.features.some((f) => f.class === 'building'),
  );
  const run = useAppStore((state) => state.run);
  const busy = useAppStore((state) => state.busy);
  const diagnostics = useAppStore((state) =>
    state.session ? groupDiagnostics(state.session.diagnostics).issues.length : undefined,
  );
  const diagnosticsOpen = useAppStore((state) => state.diagnosticsOpen);
  const layersOpen = useAppStore((state) => state.layersOpen);
  const metricsOpen = useAppStore((state) => state.metricsOpen);
  const demandOpen = useAppStore((state) => state.demandOpen);
  const transitOpen = useAppStore((state) => state.transitOpen);
  const compareOpen = useAppStore((state) => state.compareOpen);
  const developerSwitch = useVisual((state) => state.visual.developerTools);
  const developerUrl = useDebug((state) => state.fromUrl);
  const developer = featureEnabled('debug') && (developerSwitch || developerUrl);
  const {
    toggleCompare,
    toggleLayers,
    toggleMetrics,
    toggleDemand,
    toggleTransit,
    toggleDiagnostics,
  } = useAppStore.getState();
  const disabled = !run || busy;

  return (
    <nav id="sidebar" className="sidebar" aria-label="Sidebar">
      {featureEnabled('editing') && <ToolOptions />}
      {mode === '3d' && (
        <DisclosureGroup title="3D view">
          <label className="check-row">
            <input
              type="checkbox"
              checked={belowGround}
              onChange={() => useAppStore.getState().toggleBelowGround()}
            />
            See below ground
          </label>
          {hasBuildings && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={buildings}
                disabled={!surroundings}
                onChange={() => useAppStore.getState().toggleBuildings()}
              />
              Buildings
            </label>
          )}
        </DisclosureGroup>
      )}
      <DisclosureGroup
        title="Layers"
        open={layersOpen}
        onToggle={toggleLayers}
        controls="layers"
        disabled={!run}
      >
        <Layers />
      </DisclosureGroup>
      <DisclosureGroup title="Visual quality" defaultOpen={false}>
        <VisualQuality />
      </DisclosureGroup>
      <DisclosureGroup
        title="Chart"
        open={metricsOpen}
        onToggle={toggleMetrics}
        controls="metrics-chart"
        disabled={disabled}
      >
        <MetricsPanel />
      </DisclosureGroup>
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
          <Validation />
        </DisclosureGroup>
      )}
      {developer && (
        <DisclosureGroup title="Debug">
          <DebugSection />
        </DisclosureGroup>
      )}
    </nav>
  );
}
