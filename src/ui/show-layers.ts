import type { LayerVisibility } from '../render/types';

// The layers of the Show page by name and in their groups.

export type Layer = keyof LayerVisibility;

export const lower = (text: string) => text[0]!.toLowerCase() + text.slice(1);

export const labels: Partial<Record<Layer, string>> = {
  basemap: 'Basemap',
  terrain: 'Terrain',
  context: 'Surroundings',
  roadNames: 'Road names',
  placeNames: 'Place names',
  stopNames: 'Stops',
  stationNames: 'Stations',
  callouts: 'Callouts',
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
export const groups: { key: string; title: string; layers: Layer[] }[] = [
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
