/** What of the town is drawn: the layers of the app's Show page (src/ui/show-layers.ts) that this view has.
 * As in the app they are kept while the page is open. */
import { create } from 'zustand';
import { defaultLayers, type LayerVisibility } from '../../render/types';

export interface Shows {
  layers: LayerVisibility;
  buildings: boolean;
}

export const useLayers = create<Shows>(() => ({
  // The scene draws stops and stations as signs without a name, to be asked: nobody can ask here.
  layers: { ...defaultLayers, stopNames: false, stationNames: false },
  buildings: true,
}));

/** What the plain town has, and what only the full piece adds. */
const plain: readonly (keyof LayerVisibility)[] = ['buildingDetails', 'trees'];
const whole: readonly (keyof LayerVisibility)[] = [
  ...plain,
  ...(['sidewalks', 'footways', 'rail', 'overheadLines', 'streetTrees'] as const),
  ...(['roadNames', 'placeNames'] as const),
  ...(['markings', 'curbs', 'signs', 'streetLights', 'parkingStalls'] as const),
];

/** Whether a layer has anything to show, where a full piece comes (`pieces`) and where none does. */
export const offers = (pieces: boolean) => (layer: keyof LayerVisibility) =>
  (pieces ? whole : plain).includes(layer);
