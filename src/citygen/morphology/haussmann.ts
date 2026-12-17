import type { Morphology } from './types';

/** TASK-556: Paris Haussmann, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const haussmann: Morphology = {
  id: 'haussmann',
  name: 'Paris Haussmann',
  country: 'de',
  sizeM: 600,
  reference: {
    blockM: 'Irregular, often triangular ilots 50-150',
    streetsM: 'Boulevards 30-40; ordinary streets 12-20',
    plotM: 'Frontage 15-20, depth 20-40 round a courtyard',
    setbackM: '0, cornices aligned',
    coverage: '70-85 %; FAR 3-5',
    storeys:
      'Ground, entresol and 4-5, plus 1-2 mansard levels; 20 m cornice on streets over 20 m (1859, 1884)',
    roofs: 'Mansard in grey zinc or slate; cream limestone ashlar',
    parking: 'On-street; later underground public car parks',
    greenery: 'Boulevard tree rows; squares; few courtyards planted',
  },
  params: [],
  defaults: {},
  styles: {},
};
