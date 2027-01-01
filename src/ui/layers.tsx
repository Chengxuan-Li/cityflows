import { useMemo } from 'react';
import { placeTrees } from '../render/vegetation';
import { treeContext } from '../render/street';
import { useAppStore } from './store';
import { useVisual } from './lighting-store';
import { LayerBox, LayerGroups } from './layer-groups';
import type { Layer } from './show-layers';
import { featureEnabled } from './features';

/** Which layers this city and view offer. */
function useAvailable(): (layer: Layer) => boolean {
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const session = useAppStore((state) => state.session);
  const showBuildingDetails = useAppStore(
    (state) =>
      state.viewMode === '3d' &&
      state.buildings &&
      state.layers.context &&
      state.session?.project.city.context?.features.some((f) => f.class === 'building'),
  );
  const treeCounts = useMemo(
    () =>
      session ? placeTrees(session.compiled, treeContext(session.project.city)).counts : undefined,
    [session],
  );
  const city = session?.project.city;
  const hasTrees =
    treeCounts &&
    treeCounts.osm + treeCounts.row + treeCounts.wood + treeCounts.scrub + treeCounts.park > 0;
  const hasWalkers = Boolean(
    session?.project.population.length ||
    session?.project.scenarios[0]!.walkers?.length ||
    Object.values(city?.places ?? {}).some(({ events }) =>
      events.some(({ arrivals, departures }) => arrivals > 0 || departures > 0),
    ),
  );
  const hasBusLines = session?.compiled.transit?.lines.some(({ mode }) => mode === 'bus');
  return (key) =>
    (key !== 'basemap' || Boolean(city?.geo)) &&
    (key !== 'context' || Boolean(city?.context)) &&
    (key !== 'rail' || Boolean(city?.rail)) &&
    // In 3D a bus stop has an icon too.
    (key !== 'stopNames' ||
      Object.keys(city?.rail?.tramStops ?? {}).length > 0 ||
      (view3d && Boolean(session?.compiled.transit?.stops.length))) &&
    (key !== 'callouts' || Boolean(view3d)) &&
    (key !== 'lineOverlay' || Boolean(view3d && hasBusLines)) &&
    (key !== 'speedOverlay' || Boolean(view3d)) &&
    (key !== 'parkingOverlay' || Boolean(view3d && session?.compiled.parking.length)) &&
    (key !== 'useOverlay' ||
      Boolean(view3d && city?.context?.features.some((f) => f.class === 'building'))) &&
    (key !== 'airportOverlay' || Boolean(view3d && city?.airport)) &&
    (key !== 'boundary' || Boolean(view3d && city?.geo?.boundary?.length)) &&
    (key !== 'stationNames' ||
      Object.values(city?.places ?? {}).some(({ kind }) => kind === 'station')) &&
    (key !== 'busStops' || Boolean(session?.compiled.transit)) &&
    // TASK-534: the bus lines belong to the Bus lines feature, which the public site hides.
    (key !== 'busLines' || (featureEnabled('busLines') && !view3d && Boolean(hasBusLines))) &&
    (key !== 'overheadLines' || Boolean(city?.rail)) &&
    (key !== 'buildingDetails' || Boolean(showBuildingDetails)) &&
    (key !== 'trees' || Boolean(hasTrees)) &&
    (key !== 'streetTrees' || Boolean(treeCounts?.street)) &&
    (key !== 'terrain' || Boolean(city?.terrain)) &&
    (key !== 'pedestrians' || hasWalkers) &&
    (key !== 'curbs' || view3d) &&
    // TASK-341: 3D sun shadows are a rendering setting (Advanced); this is the 2D grade shading.
    (key !== 'shadows' || !view3d);
}

/** A layer's checkbox. */
export function LayerCheck({ layer, label }: { layer: Layer; label?: string }) {
  const layers = useAppStore((state) => state.layers);
  const { toggleLayer } = useAppStore.getState();
  return <LayerBox {...{ layer, layers }} {...(label && { label })} onToggle={toggleLayer} />;
}

/** The Show page: what the map draws, in groups, each with a switch for all of its layers. */
export function ShowPage() {
  const layers = useAppStore((state) => state.layers);
  const expanded = useAppStore((state) => state.expanded);
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const belowGround = useAppStore((state) => state.belowGround);
  const buildings = useAppStore((state) => state.buildings);
  const hasBuildings = useAppStore((state) =>
    state.session?.project.city.context?.features.some((f) => f.class === 'building'),
  );
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const { visual, setVisual } = useVisual();
  const available = useAvailable();
  const { setLayers, toggleBelowGround, toggleBuildings, toggleExpanded } = useAppStore.getState();
  return (
    <section id="layers" className="show-page" aria-label="Map layers">
      <LayerGroups
        layers={layers}
        available={available}
        expanded={(key) => Boolean(expanded[`show.${key}`])}
        onExpand={(key) => toggleExpanded(`show.${key}`)}
        onChange={setLayers}
        extra={(key) => ({
          // See below ground stays reachable in 3D when a city has no transit layer.
          alone: view3d && (key === 'transit' || (key === 'nature' && !!hasBuildings)),
          content: (
            <>
              {key === 'traffic' && view3d && hasAirside && (
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={visual.dropLines}
                    onChange={(event) => setVisual({ dropLines: event.currentTarget.checked })}
                  />
                  Aircraft drop lines
                </label>
              )}
              {key === 'transit' && view3d && (
                <label className="check-row">
                  <input
                    type="checkbox"
                    aria-label="See below ground"
                    checked={belowGround}
                    onChange={toggleBelowGround}
                  />
                  See below ground
                  <small>Tunnels, stations</small>
                </label>
              )}
              {key === 'nature' && view3d && hasBuildings && (
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={buildings}
                    disabled={!layers.context}
                    onChange={toggleBuildings}
                  />
                  Buildings
                </label>
              )}
            </>
          ),
        })}
      />
      <p className="panel-hint">Road speeds, queues and parking occupancy are in Data.</p>
    </section>
  );
}

/** Data › On the map: the data views, each with its key under it while it is on. */
export function DataLayers() {
  const layers = useAppStore((state) => state.layers);
  const { toggleLayer } = useAppStore.getState();
  const views: [Layer, string, string][] = [
    ['heat', 'Road speeds', 'Darker roads are slower'],
    ['queues', 'Queues', 'Larger dots mean more stopped cars near a lane end'],
    ['parkingOccupancy', 'Parking occupancy', 'Green has room · amber is busy · red is full'],
  ];
  return (
    <section className="data-layers" aria-label="On the map">
      <div className="section-label">
        <span>On the map</span>
      </div>
      {views.map(([layer, label, key]) => (
        <div key={layer}>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={layers[layer]}
              onChange={() => toggleLayer(layer)}
            />
            {label}
          </label>
          {layers[layer] && (
            <p className={layer === 'heat' ? 'heat-key' : 'panel-hint'}>
              {layer === 'heat' && <span />}
              {key}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}
