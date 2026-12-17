import type { Morphology } from './types';

/** TASK-556: Asian gated communities, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const gated: Morphology = {
  id: 'gated',
  name: 'Asian gated communities',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM:
      'HDB precinct 2.5-3.5 ha (400-1,000 homes); neighbourhood about 50 ha; Chinese xiaoqu 300-500 a side, walled',
    streetsM: 'Arterials 20-50 round the estate; estate roads 6-7 inside the gate',
    plotM: 'One estate plot, towers on it',
    setbackM: 'Road buffers 3-15 by road category (URA)',
    coverage: 'Plot ratio 2.8-4.2 (HDB)',
    storeys: '12-16 older HDB blocks; 25-40 or more new',
    roofs: 'Flat with pitched features; painted concrete, pastel or white',
    parking: 'A multi-storey car park each precinct (HDB); basements (condominiums)',
    greenery: 'Strong tree cover; void decks; green ratio 30 % or more (China)',
  },
  params: [],
  defaults: {},
  styles: {},
};
