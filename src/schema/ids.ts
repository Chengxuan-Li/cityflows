import type { City, LaneId, MovementId, RoadId } from './city';

export function allocateId(
  city: Pick<City, 'nextId'>,
  prefix:
    | 'n'
    | 'r'
    | 'p'
    | 'c'
    | 'pk'
    | 'wn'
    | 'wl'
    | 'rn'
    | 'rt'
    | 'rp'
    | 'ts'
    | 'jg'
    // TASK-295: the airside
    | 'an'
    | 'ae'
    | 'rw'
    | 'hp'
    | 'st'
    | 'gt'
    | 'tm'
    | 'hl'
    // TASK-450: the operations plan (`ts` is a tram stop)
    | 'sp'
    | 'ln'
    | 'pt'
    | 'vt'
    | 'dp',
): string {
  return `${prefix}:${city.nextId++}`;
}

export function laneId(road: RoadId, lane: number): LaneId {
  return `${road}#${lane}`;
}

export function movementId(from: LaneId, to: LaneId): MovementId {
  return `${from}>${to}`;
}
