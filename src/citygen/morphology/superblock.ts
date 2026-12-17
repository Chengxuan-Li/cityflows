import type { Morphology } from './types';

/** TASK-556: Superblocks, built in phase 2 (docs/tasks/TASK-556.md): its reference only. */
export const superblock: Morphology = {
  id: 'superblock',
  name: 'Superblocks',
  country: 'de',
  sizeM: 600,
  reference: {
    blockM:
      'Barcelona superilla about 400 × 400 (3 × 3 Eixample blocks); Soviet mikrorayon 10-60 ha; Chinese superblock 300-500 a side',
    streetsM: 'Perimeter arterials 20-50; interior streets shared, 10 km/h',
    plotM: 'One plot a block or a group of slabs; Eixample plots inside a superilla',
    setbackM: 'Slabs and towers free-standing, 10-30 apart',
    coverage: '15-30 %; FAR 1.5-3',
    storeys: '5, 9, 12-16 (microdistrict); 6-8 (superilla)',
    roofs: 'Flat; concrete panels grey or white; tile or paint in beige',
    parking:
      'Surface lots in courtyards; underground about 1 a home (China); on the perimeter (Barcelona)',
    greenery: 'Green ratio 30 % or more (China); a school and park in the middle',
  },
  params: [],
  defaults: {},
  styles: {},
};
