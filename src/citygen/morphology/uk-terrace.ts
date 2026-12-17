import type { Morphology } from './types';

/** TASK-556: UK row houses, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const ukTerrace: Morphology = {
  id: 'uk-terrace',
  name: 'UK row houses',
  country: 'gb',
  sizeM: 600,
  reference: {
    blockM: '100-150 long × 35-45 deep: two rows back to back with an alley between',
    streetsM: '36 ft (11 m) by-law streets; back alleys 3-4.5; ginnels every 4 houses',
    plotM: 'Frontage 4.5-5.5, depth 15-25',
    setbackM:
      '0 or a 1.8 m (6 ft) front garden; rear yard at least 150 sq ft and 10 ft deep (Manchester 1890)',
    coverage: '50-70 %; 40-60 homes a hectare',
    storeys: '2, with a rear outrigger',
    roofs: 'Dual pitch about 35° in grey Welsh slate; red or buff brick',
    parking: 'On-street only',
    greenery: 'No street trees; yards',
  },
  params: [],
  defaults: {},
  styles: {},
};
