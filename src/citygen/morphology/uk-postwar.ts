import type { Morphology } from './types';

/** TASK-556: UK post-war housing, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const ukPostwar: Morphology = {
  id: 'uk-postwar',
  name: 'UK post-war housing',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM: 'Estates of 5-20 ha; Radburn superblocks with cul-de-sacs',
    streetsM: 'Cul-de-sac service roads 5-6; separate footpaths',
    plotM: 'Houses 5-7 frontage; slabs and towers on open ground',
    setbackM: 'Houses 3-6 front gardens; slabs and towers 15-30 apart',
    coverage: '15-25 %; 50-100 homes a hectare',
    storeys: 'Houses 2; deck-access maisonettes 4-6; slabs and towers 8-25',
    roofs: 'Towers flat; houses shallow-pitch concrete tile; precast panels, buff or red brick',
    parking: 'About 1 a home: garage courts, undercrofts',
    greenery: 'Amenity grass 30-50 %; Radburn parks about 15 % of the area',
  },
  params: [],
  defaults: {},
  styles: {},
};
