import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { uiThemeKey } from '../site/theme';
import { BusStopInspector } from './inspector/bus-stop';
import { LineInspector } from './inspector/line';
import { NodeInspector } from './inspector/node';
import { RoundaboutInspector } from './inspector/roundabout';
import { importedRings } from '../editor/commands/roundabout';
import { PlaceInspector } from './inspector/place';
import { RailInspector, TrainInspector } from './inspector/rail';
import { AircraftInspector } from './inspector/aircraft';
import { FlightBoardInspector, FlightBoardProvider } from './inspector/flight-board';
import { HoldInspector, StandInspector, TaxiwayInspector } from './inspector/airside';
import { ParkingInspector, ParkedSpaceInspector } from './inspector/parking';
import { StreetInspector } from './inspector/street';
import { BatchInspector } from './inspector/batch';
import { VehicleInspector } from './inspector/vehicle';
import { WalkerInspector } from './inspector/walker';
import { PersonInspector } from './inspector/person';
import { resolveAppearance, useAppearance } from './appearance-store';
import { CommandMenu, ShortcutSheet } from './command-menu';
import { installShortcuts } from './commands';
import { CloseButton, ResizeHandle } from './controls';
import { featureEnabled } from './features';
import { InspectorSheet } from './inspector-sheet';
import { LoadingScreen } from './loading-screen';
import { MapView } from './map-view';
import { Onboarding } from './onboarding';
import { MapCorners } from './run-bar';
import { SidePanel } from './side-panel';
import { ToolOptions } from './tool-options';
import { useAppStore } from './store';
import { TopBar } from './top-bar';
import { useVisual } from './lighting-store';
import { NodeTopologyActions } from './tools/topology-actions';

function Inspector() {
  const selectedRoads = useAppStore((state) => state.selectedRoads);
  const session = useAppStore((state) => state.session);
  const selection = useAppStore((state) => state.selection);
  const vehicle = useAppStore((state) => state.vehicle);
  const walker = useAppStore((state) => state.walker);
  const personId = useAppStore((state) => state.personId);
  const person = useAppStore((state) => state.person);

  if (!session) return null;
  const {
    project: { city },
    compiled,
  } = session;
  if (selectedRoads.length >= 2 && featureEnabled('editing'))
    return (
      <BatchInspector
        key={`${city.version}:${selectedRoads.join(',')}`}
        city={city}
        roads={selectedRoads.map((id) => city.roads[id]!)}
      />
    );
  if (!selection) return compiled.airside ? <FlightBoardInspector /> : null;
  if (personId)
    return <PersonInspector id={personId} detail={person} city={city} compiled={compiled} />;
  switch (selection.kind) {
    case 'train':
      return <TrainInspector id={selection.id} route={selection.route} />;
    case 'aircraft':
      return <AircraftInspector id={selection.id} />;
    case 'stand':
      return <StandInspector index={selection.stand} />;
    case 'taxiway':
      return <TaxiwayInspector index={selection.edge} />;
    case 'hold':
      return <HoldInspector index={selection.hold} />;
    case 'flight-board':
      return <FlightBoardInspector />;
    case 'track':
      return <RailInspector kind="track" index={selection.track} />;
    case 'platform':
      return <RailInspector kind="platform" index={selection.platform} />;
    case 'busStop':
      return <BusStopInspector index={selection.stop} />;
    case 'busLine':
      return (
        <LineInspector key={compiled.transit?.lines[selection.line]?.id} index={selection.line} />
      );
    case 'parked':
      return <ParkedSpaceInspector space={selection.space} />;
    case 'parking':
      return <ParkingInspector facility={compiled.parking[selection.parking]!} />;
    case 'vehicle':
      return <VehicleInspector id={selection.id} detail={vehicle} city={city} />;
    case 'walker':
      return <WalkerInspector id={selection.id} detail={walker} city={city} />;
    case 'lane': {
      const road = city.roads[compiled.roads[selection.road]!.id]!;
      // TASK-389: a ring road also shows its roundabout, recorded or imported.
      const ring =
        Object.values(city.nodes).some((node) => node.roundabout?.ringRoads.includes(road.id)) ||
        importedRings(city).some((r) => r.includes(road));
      return (
        <>
          {ring && (
            <RoundaboutInspector target={{ ringRoadId: road.id }} city={city} compiled={compiled} />
          )}
          <StreetInspector
            key={road.id}
            road={road}
            city={city}
            lane={compiled.lanes[selection.lane]!.lane}
          />
        </>
      );
    }
    case 'node': {
      const node = compiled.nodes[selection.node]!;
      return (
        <NodeInspector
          key={node.id}
          node={node}
          source={city.nodes[node.id]!}
          compiled={compiled}
        />
      );
    }
    case 'place':
      return (
        <PlaceInspector
          key={compiled.places[selection.place]!.id}
          place={city.places[compiled.places[selection.place]!.id]!}
        />
      );
    case 'connector': {
      const connector = compiled.connectors[selection.connector]!;
      if (
        connector.parking !== undefined &&
        !compiled.parking[connector.parking]!.source.provenance.inferred?.includes('implicitGarage')
      )
        return <ParkingInspector facility={compiled.parking[connector.parking]!} />;
      return (
        <PlaceInspector
          key={compiled.places[connector.place]!.id}
          place={city.places[compiled.places[connector.place]!.id]!}
          connectorId={connector.id}
        />
      );
    }
  }
}

/** TASK-531: the details panel's width range (it floats at the map's left). */
const widths = { min: 280, max: 480 };

/** A panel's width, remembered per viewer; storage can be blocked (private windows), and the
 *  width then lasts for the visit. */
function useStoredWidth(key: string, initial: number) {
  const [width, setWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(key));
      return stored >= widths.min && stored <= widths.max ? stored : initial;
    } catch {
      return initial;
    }
  });
  function change(next: number | null) {
    setWidth(next ?? initial);
    try {
      if (next === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(next));
    } catch {
      return;
    }
  }
  return [width, change] as const;
}

/** The phone layout of app.css (its `@media (max-width: 600px)` rules). */
const phoneQuery = '(max-width: 600px)';

function usePhone() {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(phoneQuery);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => matchMedia(phoneQuery).matches,
  );
}

/** TASK-166, TASK-531: puts the interface's appearance on the root element, where app.css swaps the
 *  tokens: the light/dark switch, the system before any choice, or (opt-in) the city's light. The
 *  selector re-renders only when the answer changes, not on every clock tick. */
function useDocumentAppearance() {
  const { settings, theme, systemDark } = useAppearance();
  const lighting = useVisual((state) => state.visual);
  const dark = useAppStore((state) =>
    resolveAppearance(
      settings,
      theme,
      systemDark,
      lighting,
      state.run?.timeS,
      state.session?.project.city.geo?.origin,
    ),
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  }, [dark]);
  // Another tab's switch.
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === uiThemeKey)
        useAppearance.setState({
          theme: event.newValue === 'dark' || event.newValue === 'light' ? event.newValue : null,
        });
    };
    addEventListener('storage', changed);
    return () => removeEventListener('storage', changed);
  }, []);
}

/** The map's labels draw in Arimo (src/render); the interface no longer uses it, so the page
 *  loads it itself before the first labels. */
function useMapFonts() {
  useEffect(() => {
    void Promise.all([document.fonts.load('13px Arimo'), document.fonts.load('bold 13px Arimo')]);
  }, []);
}

export function App() {
  return (
    <FlightBoardProvider>
      <AppContent />
    </FlightBoardProvider>
  );
}

function AppContent() {
  useDocumentAppearance();
  useMapFonts();
  useEffect(() => {
    if (window.cityflows) {
      window.cityflows.city = () => useAppStore.getState().session!.project.city;
      window.cityflows.commit = (command) => useAppStore.getState().commit(command);
      window.cityflows.snapshot = () => useAppStore.getState().session!.engine.snapshot();
      window.cityflows.inspectWalker = (id) =>
        useAppStore.getState().session!.engine.inspectWalker(id);
      window.cityflows.inspectPerson = (id) =>
        useAppStore.getState().session!.engine.inspectPerson(id);
      window.cityflows.setVisual = (next) => useVisual.getState().setVisual(next);
      window.cityflows.setWalkers = async (walkers) => {
        const { setTestWalkers, control } = useAppStore.getState();
        await setTestWalkers(walkers);
        await control('restart');
      };
    }
  }, []);
  const error = useAppStore((state) => state.error);
  const rejectedEdit = useAppStore((state) => state.rejectedEdit);
  const selection = useAppStore((state) => state.selection);
  const tool = useAppStore((state) => state.tool);
  const airport = useAppStore((state) => state.session?.compiled.airside !== undefined);
  const phone = usePhone();
  const [inspectorWidth, setInspectorWidth] = useStoredWidth('cityflows.inspectorWidth', 340);

  useEffect(installShortcuts, []);

  const rejected = featureEnabled('editing') && rejectedEdit.length > 0;
  // TASK-531: the details panel floats at the map's left while something is selected (or a
  // drawing tool is active, with its options); at an airport it shows the flight board, as the
  // inspector did, and Data › Flights opens it on a phone.
  const inspector = (selection || rejected || tool !== 'select' || (airport && !phone)) && (
    <aside className="inspector" id="inspector" aria-label="Inspector">
      {!phone && (
        <div className="panel-head">
          <span className="ui-label">{selection || tool === 'select' ? 'Details' : 'Tool'}</span>
          {selection && (
            <CloseButton
              label="Close inspector"
              onClick={() => useAppStore.getState().select(null)}
            />
          )}
        </div>
      )}
      {selection || tool === 'select' ? (
        <Inspector />
      ) : (
        featureEnabled('editing') && <ToolOptions />
      )}
      {featureEnabled('editing') && <NodeTopologyActions />}
      {rejected && (
        <div className="edit-diagnostics" role="alert">
          <strong>Edit rejected</strong>
          <ul>
            {rejectedEdit
              .filter(({ severity }) => severity === 'error')
              .map(({ message }, index) => (
                <li key={index}>{message}</li>
              ))}
          </ul>
        </div>
      )}
    </aside>
  );

  return (
    <div className="app" style={{ '--inspector-width': `${inspectorWidth}px` } as CSSProperties}>
      <TopBar />
      <main className="map-view" aria-label="Map">
        <MapView />
        <MapCorners />
        <LoadingScreen />
        {error && (
          <div className="map-error" role="alert">
            {error}
          </div>
        )}
        {inspector &&
          (phone && selection ? (
            <InspectorSheet>{inspector}</InspectorSheet>
          ) : (
            <div id="inspector-column" className="inspector-column">
              {inspector}
              <ResizeHandle
                label="Inspector width"
                edge="end"
                className="inspector-edge"
                value={inspectorWidth}
                {...widths}
                onChange={setInspectorWidth}
                onReset={() => setInspectorWidth(null)}
              />
            </div>
          ))}
        <SidePanel />
      </main>
      <Onboarding />
      <CommandMenu />
      <ShortcutSheet />
    </div>
  );
}
