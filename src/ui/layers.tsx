import { useMemo } from 'react';
import { placeTrees } from '../render/vegetation';
import { treeContext } from '../render/street';
import type { LayerVisibility } from '../render/types';
import { trainLabelKinds } from '../render/vehicle-describe';
import { vehicleLabelLayers } from '../render/vehicle-labels';
import { useAppStore } from './store';
import { useVisual } from './lighting-store';
import { PanelDisclosure } from './controls';
import { featureEnabled, tiledRegion } from './features';

type Layer = keyof LayerVisibility;

/** Sentence case within a list; a name such as "S-Bahn" keeps its capital. */
const lower = (text: string) =>
  /[a-z]/.test(text[1] ?? '') ? text[0]!.toLowerCase() + text.slice(1) : text;

const labels: Partial<Record<Layer, string>> = {
  basemap: 'Basemap',
  terrain: 'Terrain',
  context: 'Surroundings',
  roadNames: 'Road names',
  placeNames: 'Place names',
  stopNames: 'Stops',
  stationNames: 'Stations',
  callouts: 'Callouts',
  trainLabels: 'Trains',
  sbahnLabels: 'S-Bahn',
  metroLabels: 'Metro',
  tramLabels: 'Trams',
  aircraftLabels: 'Aircraft',
  boundary: 'Boundary',
  lineOverlay: 'Bus lines',
  speedOverlay: 'Road speeds',
  parkingOverlay: 'Parking',
  useOverlay: 'Building use',
  airportOverlay: 'Airport refs',
  rail: 'Rail',
  busStops: 'Bus stops',
  busLines: 'Bus lines',
  overheadLines: 'Overhead lines',
  buildingDetails: 'Building details',
  parkingStalls: 'Parking stalls',
  parkedCars: 'Parked cars',
  sidewalks: 'Sidewalks',
  footways: 'Footways',
  pedestrians: 'Pedestrians',
  trees: 'Trees',
  streetTrees: 'Street trees',
  streetLights: 'Street lights',
  signs: 'Signs',
  curbs: 'Curbs',
  markings: 'Lane markings',
  roadClasses: 'Road classes',
  vehicleClasses: 'Colour vehicles by class',
  shadows: 'Grade shading',
  places: 'Places',
  connectors: 'Entrances and exits',
  signals: 'Signals',
  routes: 'Selected vehicle route',
};

/** TASK-531 (TASK-526 inventory): the Show page's groups, most used first; the label layers have their own. Road speeds, queues
 *  and parking occupancy are data views (Data); comparison road usage and disconnected roads sit
 *  with Compare and Validation (Develop). */
const groups: { key: string; title: string; layers: Layer[] }[] = [
  {
    key: 'traffic',
    title: 'Traffic',
    layers: ['signals', 'parkedCars', 'vehicleClasses', 'routes'],
  },
  { key: 'people', title: 'People', layers: ['pedestrians', 'sidewalks', 'footways'] },
  { key: 'transit', title: 'Transit', layers: ['rail', 'overheadLines', 'busStops', 'busLines'] },
  {
    key: 'nature',
    title: 'Buildings and nature',
    layers: ['context', 'buildingDetails', 'terrain', 'trees', 'streetTrees', 'basemap'],
  },
  {
    key: 'labels',
    title: 'Labels',
    layers: ['roadNames', 'placeNames', 'stopNames', 'stationNames', 'callouts', 'boundary'],
  },
  // TASK-711: labels on the moving trains and aircraft, a switch a kind, off by default.
  {
    key: 'vehicleLabels',
    title: 'Vehicle labels',
    layers: ['trainLabels', 'sbahnLabels', 'metroLabels', 'tramLabels', 'aircraftLabels'],
  },
  // Plan v2 step 7: the 3D view's overlays, off by default; road speeds, parking and building use
  // draw on the white model.
  {
    key: 'overlays',
    title: 'Overlays',
    layers: ['lineOverlay', 'speedOverlay', 'parkingOverlay', 'useOverlay', 'airportOverlay'],
  },
  { key: 'places', title: 'Places and entrances', layers: ['places', 'connectors'] },
  {
    key: 'roads',
    title: 'Road details',
    layers: [
      'markings',
      'curbs',
      'signs',
      'streetLights',
      'parkingStalls',
      'roadClasses',
      'shadows',
    ],
  },
];

const vehicleLabelLayerKeys = new Set<Layer>(Object.values(vehicleLabelLayers));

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
  const trainKinds = useMemo(
    () => trainLabelKinds(session?.compiled.rail, session?.compiled.transit),
    [session],
  );
  // TASK-711: a tiled region (no project) shows its trains' and aircraft's labels alone.
  if (tiledRegion) return (key) => vehicleLabelLayerKeys.has(key);
  return (key) =>
    (key !== 'basemap' || Boolean(city?.geo)) &&
    (key !== 'context' || Boolean(city?.context)) &&
    (key !== 'rail' || Boolean(city?.rail)) &&
    // In 3D a bus stop has an icon too.
    (key !== 'stopNames' ||
      Object.keys(city?.rail?.tramStops ?? {}).length > 0 ||
      (view3d && Boolean(session?.compiled.transit?.stops.length))) &&
    (key !== 'callouts' || Boolean(view3d)) &&
    (key !== 'trainLabels' || trainKinds.has('train')) &&
    (key !== 'sbahnLabels' || trainKinds.has('sbahn')) &&
    (key !== 'metroLabels' || trainKinds.has('metro')) &&
    (key !== 'tramLabels' || trainKinds.has('tram')) &&
    (key !== 'aircraftLabels' || Boolean(session?.compiled.airside)) &&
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
  const on = useAppStore((state) => state.layers[layer]);
  const disabled = useAppStore((state) => layer === 'overheadLines' && !state.layers.rail);
  return (
    <label className="check-row">
      <input
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={() => useAppStore.getState().toggleLayer(layer)}
      />
      {label ?? labels[layer]}
    </label>
  );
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
      {groups.map(({ key, title, layers: all }) => {
        const shown = all.filter(available);
        // See below ground stays reachable in 3D when a city has no transit layer.
        const extra =
          !tiledRegion && view3d && (key === 'transit' || (key === 'nature' && hasBuildings));
        if (!shown.length && !extra) return null;
        const on = shown.filter((layer) => layers[layer]).length;
        return (
          <PanelDisclosure
            key={key}
            open={Boolean(expanded[`show.${key}`])}
            onToggle={() => toggleExpanded(`show.${key}`)}
            title={title}
            note={shown.length ? `${on} of ${shown.length}` : undefined}
            sub={
              shown.length
                ? shown
                    .map((layer, index) => (index ? lower(labels[layer]!) : labels[layer]))
                    .join(', ')
                : '3D view'
            }
            trailing={
              shown.length > 0 && (
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`All ${title.toLowerCase()} layers`}
                  checked={on > 0}
                  onChange={() =>
                    setLayers(Object.fromEntries(shown.map((layer) => [layer, on === 0])))
                  }
                />
              )
            }
          >
            {shown.map((layer) => (
              <LayerCheck key={layer} layer={layer} />
            ))}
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
          </PanelDisclosure>
        );
      })}
      {!tiledRegion && (
        <p className="panel-hint">Road speeds, queues and parking occupancy are in Data.</p>
      )}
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
