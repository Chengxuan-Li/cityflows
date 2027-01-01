/** What of the town is drawn: the layers of the app's Show page (src/ui/show-layers.ts) that this view has.
 * They are kept while the tab is open: on the way to the editor and back the page opens anew. */
import { create } from 'zustand';
import { defaultLayers, type LayerVisibility } from '../../render/types';

export interface Shows {
  layers: LayerVisibility;
  buildings: boolean;
}

const KEY = 'earth-shows';
const all: Shows = {
  // The scene draws stops and stations as signs without a name, to be asked: nobody can ask here.
  layers: { ...defaultLayers, stopNames: false, stationNames: false },
  buildings: true,
};
function kept(): Shows {
  try {
    const { layers, buildings } = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Partial<Shows>;
    return { layers: { ...all.layers, ...layers }, buildings: buildings ?? true };
  } catch {
    return all;
  }
}

export const useLayers = create<Shows>(kept);
useLayers.subscribe((shows) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(shows));
  } catch {
    // Without a store they are kept while the page is open.
  }
});
/** Nothing is hidden that a new visitor sees. */
export const showsAll = ({ layers, buildings } = useLayers.getState()) =>
  buildings && whole.every((layer) => layers[layer] || !all.layers[layer]);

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
