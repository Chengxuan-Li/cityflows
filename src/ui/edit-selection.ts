import type { CompiledCity } from '../network';
import type { Pick } from '../render/types';

export function selectionAfterEdit(
  selection: Pick | null,
  before: CompiledCity,
  after: CompiledCity,
): Pick | null {
  switch (selection?.kind) {
    case 'parked': {
      const old = before.parkingSpaces?.[selection.space];
      if (!old) return null;
      const facility = before.parking[old.parking]!;
      const ordinal = facility.spaces!.indexOf(old.idx);
      const mapped = after.index.parking.get(facility.id);
      const space = mapped === undefined ? undefined : after.parking[mapped]!.spaces?.[ordinal];
      return space === undefined ? null : { kind: 'parked', space };
    }
    case 'parking': {
      const parking = after.index.parking.get(before.parking[selection.parking]!.id);
      return parking === undefined ? null : { kind: 'parking', parking };
    }
    case 'lane': {
      const previous = before.roads[selection.road]!;
      const laneNumber = before.lanes[selection.lane]!.lane;
      const index = after.index.road.get(previous.id);
      const road =
        index !== undefined
          ? after.roads[index]
          : after.roads.find(
              (road) =>
                previous.streetGroupId !== null && road.streetGroupId === previous.streetGroupId,
            );
      if (!road) return null;
      return {
        kind: 'lane',
        road: road.idx,
        lane: road.lanes[Math.min(laneNumber, road.lanes.length - 1)]!,
      };
    }
    case 'node': {
      const node = after.index.node.get(before.nodes[selection.node]!.id);
      return node === undefined ? null : { kind: 'node', node };
    }
    case 'place': {
      const place = after.index.place.get(before.places[selection.place]!.id);
      return place === undefined ? null : { kind: 'place', place };
    }
    case 'connector': {
      const previous = before.connectors[selection.connector]!;
      const connector = after.index.connector.get(previous.id);
      if (connector !== undefined) return { kind: 'connector', connector };
      if (previous.parking !== undefined)
        return selectionAfterEdit({ kind: 'parking', parking: previous.parking }, before, after);
      return selectionAfterEdit({ kind: 'place', place: previous.place }, before, after);
    }
    // TASK-305: airside items by id; a split taxiway keeps its id on its first piece.
    case 'stand': {
      const id = before.airside?.stands[selection.stand]?.id;
      const stand = id === undefined ? undefined : after.airside?.index.stand.get(id);
      return stand === undefined ? null : { kind: 'stand', stand };
    }
    case 'taxiway': {
      const id = before.airside?.edges[selection.edge]?.id;
      const edge = id === undefined ? undefined : after.airside?.index.edge.get(id);
      return edge === undefined ? null : { kind: 'taxiway', edge };
    }
    case 'hold': {
      const id = before.airside?.holds[selection.hold]?.id;
      const hold = after.airside?.holds.findIndex((h) => h.id === id) ?? -1;
      return hold < 0 ? null : { kind: 'hold', hold };
    }
    case 'busStop': {
      const id = before.transit?.stops[selection.stop]?.id;
      const stop = id === undefined ? undefined : after.transit?.index.stop.get(id);
      return stop === undefined ? null : { kind: 'busStop', stop };
    }
    case 'busLine': {
      const id = before.transit?.lines[selection.line]?.id;
      const line = id === undefined ? undefined : after.transit?.index.line.get(id);
      return line === undefined ? null : { kind: 'busLine', line };
    }
    default:
      return selection;
  }
}
