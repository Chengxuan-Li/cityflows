import type { CTransitStop } from '../../network/types';
import type { TransitMode, UnusedStopReason } from '../../schema';

export const unusedReasons: Record<UnusedStopReason, string> = {
  unnamed: 'It has no name in the map data.',
  outside: 'It lies outside the city.',
  no_road: 'No road within reach.',
  no_bus_access: 'Buses may not use the roads within reach.',
  wrong_side: 'It stands on the wrong side of the roads within reach.',
  no_room: 'The road leaves a bus no room to stand.',
  cut_off: 'No bus can come from or go on to its road.',
  junction_group: 'A standing bus would block a junction.',
};

const compass = [
  'Eastbound',
  'Southeastbound',
  'Southbound',
  'Southwestbound',
  'Westbound',
  'Northwestbound',
  'Northbound',
  'Northeastbound',
];
export const stopHeading = ({ heading }: Pick<CTransitStop, 'heading'>) =>
  heading === undefined ? undefined : compass[(Math.round(heading / (Math.PI / 4)) + 8) % 8];

export const modeNames: Record<TransitMode, string> = {
  bus: 'Bus',
  tram: 'Tram',
  sbahn: 'S-Bahn',
  mainline: 'Main line',
};
