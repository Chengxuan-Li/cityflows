import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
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
import { InspectorSheet } from './inspector-sheet';
import { MapView } from './map-view';
import { GeneratedCityOptions } from './new-city/form';
import { Onboarding, ShowHints } from './onboarding';
import { StatusBar } from './run-bar';
import { Sidebar } from './sidebar';
import { focusTrace, useAppStore } from './store';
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
  if (selectedRoads.length >= 2)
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

const widths = { min: 220, max: 440 };

/** A sidebar's width, remembered per viewer; storage can be blocked (private windows), and the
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

/** TASK-166: puts the resolved appearance on the root element, where app.css swaps the tokens. The
 *  selector re-renders only when the answer changes, not on every clock tick. */
function useDocumentAppearance() {
  const { settings, systemDark } = useAppearance();
  const lighting = useVisual((state) => state.visual);
  const dark = useAppStore(
    (state) =>
      resolveAppearance(
        settings,
        systemDark,
        lighting,
        state.run?.timeS,
        state.session?.project.city.geo?.origin,
      ).dark,
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
  }, [dark]);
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
      window.cityflows.focusTrace = () => focusTrace.slice();
      window.cityflows.setWalkers = async (walkers) => {
        const { setTestWalkers, control } = useAppStore.getState();
        await setTestWalkers(walkers);
        await control('restart');
      };
      window.cityflows.setSimParams = async (change) => {
        // A store that is busy drops the change (`perform`): wait till it is free, each time.
        const free = async () => {
          while (useAppStore.getState().busy) await new Promise((done) => setTimeout(done, 50));
        };
        const busyAtCall = useAppStore.getState().busy;
        await free();
        await useAppStore.getState().setSimParams(change);
        await free();
        await useAppStore.getState().control('restart');
        const { session, run } = useAppStore.getState();
        const simParams = session!.project.scenarios[0]!.simParams;
        const missed = Object.entries(change).filter(
          ([key, value]) => simParams[key as keyof typeof simParams] !== value,
        );
        if (missed.length || run!.stale)
          throw new Error(`Simulation parameters not applied: ${JSON.stringify(missed)}`);
        return { busyAtCall, simParams, stale: run!.stale };
      };
    }
  }, []);
  const error = useAppStore((state) => state.error);
  const rejectedEdit = useAppStore((state) => state.rejectedEdit);
  const selection = useAppStore((state) => state.selection);
  const airport = useAppStore((state) => state.session?.compiled.airside !== undefined);
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const inspectorOpen = useAppStore((state) => state.inspectorOpen);
  const phone = usePhone();
  const [sidebarWidth, setSidebarWidth] = useStoredWidth('cityflows.sidebarWidth', 272);
  const [inspectorWidth, setInspectorWidth] = useStoredWidth('cityflows.inspectorWidth', 280);

  useEffect(installShortcuts, []);

  const inspector =
    selection || (airport && !phone) ? (
      <aside className="inspector" id="inspector" aria-label="Inspector">
        {!phone && selection && (
          <CloseButton
            label="Close inspector"
            className="close-sheet"
            onClick={() => useAppStore.getState().select(null)}
          />
        )}
        <Inspector />
        <NodeTopologyActions />
        {rejectedEdit.length > 0 && (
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
    ) : (
      <div className="no-selection">
        <p>No selection</p>
        <GeneratedCityOptions />
        <ShowHints />
      </div>
    );

  return (
    <div
      className="app"
      style={
        {
          '--sidebar-width': `${sidebarWidth}px`,
          '--inspector-width': `${inspectorWidth}px`,
        } as CSSProperties
      }
    >
      <TopBar />
      {sidebarOpen && <Sidebar />}
      {sidebarOpen && (
        <ResizeHandle
          label="Sidebar width"
          edge="end"
          className="sidebar-edge"
          value={sidebarWidth}
          {...widths}
          onChange={setSidebarWidth}
          onReset={() => setSidebarWidth(null)}
        />
      )}
      <main className="map-view" aria-label="Map">
        <MapView />
        {error && (
          <div className="map-error" role="alert">
            {error}
          </div>
        )}
      </main>
      {inspectorOpen && (
        <ResizeHandle
          label="Inspector width"
          edge="start"
          className="inspector-edge"
          value={inspectorWidth}
          {...widths}
          onChange={setInspectorWidth}
          onReset={() => setInspectorWidth(null)}
        />
      )}
      {inspectorOpen &&
        (phone && selection ? (
          <InspectorSheet>{inspector}</InspectorSheet>
        ) : (
          <div id="inspector-column" className="inspector-column">
            {inspector}
          </div>
        ))}
      <StatusBar />
      <Onboarding />
      <CommandMenu />
      <ShortcutSheet />
    </div>
  );
}
