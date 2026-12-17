import type { Morphology } from './types';

/** TASK-556: Japanese neighbourhood, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const japanese: Morphology = {
  id: 'japanese',
  name: 'Japanese neighbourhood',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM:
      'Arterial superblocks 200-500 with a fine interior of 4-6 m lanes; historic Osaka 80 × 80',
    streetsM:
      '4 m minimum; a plot sets back 2 m from the centre of an older narrow road; 2 m of road frontage at least',
    plotM: '100-150 m2 (estimate), frontage 6-10, depth 12-18',
    setbackM: 'About 0.5 from the side line (Civil Code)',
    coverage: '30-60 %, FAR 50-200 % in low-rise residential zones; height cap 10 or 12 m',
    storeys: '2-3',
    roofs: 'Hip or gable in dark-grey kawara tile or metal; ceramic siding in white, beige, grey',
    parking: 'A one-car pad on the plot; coin lots; no overnight street parking',
    greenery: 'Few street trees; pot plants and small gardens',
  },
  params: [],
  defaults: {},
  styles: {},
};
