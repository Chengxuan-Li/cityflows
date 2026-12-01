import { distance, pointAtDistance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import { busStopPoint } from '../../render/bus-stops';
import type { Scene } from '../../render/types';
import type { Command, LineId, PatternId, TransitStopId } from '../../schema';
import { stopHeading, unusedReasons } from '../inspector/transit-words';
import { useAppStore, type Session } from '../store';
import type { MapTool, ToolPointer } from './pointer-tool';
import {
  assumedBus,
  busType,
  changedStops,
  drawnLine,
  legLine,
  legsOf,
  linePaths,
  lineProblem,
  placedDepot,
  snapToRoad,
  usableStop,
  usableStops,
  withStop,
  type Refusal,
  type RoadSnap,
} from './transit-plan';

// TASK-456: the Transit tool draws bus lines by clicking stops, adds and moves stops and places
// depots. The draft is in the store: the sidebar draws with it too, for the keyboard.

export interface TransitOptions {
  mode: 'line' | 'stop' | 'depot';
  thereAndBack: boolean;
  /** The direction of a line whose stops are changed; null while a new line is drawn. */
  change: { lineId: LineId; patternId: PatternId } | null;
  /** The line a placed depot is for. */
  depotFor: LineId | null;
}

const { getState, setState } = useAppStore;
const options = () => getState().transitOptions;
function say(transitHint: string) {
  if (getState().transitHint !== transitHint) setState({ transitHint });
}

async function commit(command: Command): Promise<boolean> {
  const before = getState().session?.project.city;
  try {
    await getState().commit(command);
  } catch (error) {
    getState().reportError(error);
  }
  return getState().session?.project.city !== before;
}

export function cancelTransit() {
  setState({
    transitOptions: { ...options(), change: null, depotFor: null },
    transitDraft: [],
    transitHint: '',
  });
}

/** The top speed of the buses of the line that is drawn or changed. */
export function draftSpeed({ project: { city } }: Session): number {
  const { change } = options();
  const line = change && city.transit?.lines[change.lineId];
  const type = line ? city.transit!.vehicleTypes[line.vehicleType] : busType(city);
  return (type ?? assumedBus).maxSpeedMps;
}

/** A stop clicked, or chosen in the sidebar. */
export function clickStop(id: TransitStopId) {
  const { session, transitDraft, select } = getState();
  if (!session) return;
  if (getState().selection) select(null);
  setState({ transitDraft: withStop(session.compiled, transitDraft, id, !options().change) });
}

export function selectLine(id: LineId) {
  const line = getState().session?.compiled.transit?.index.line.get(id);
  if (line !== undefined) getState().select({ kind: 'busLine', line });
}

/** Opens the tool on the stops of a line's direction. */
export function changeLine(lineId: LineId, patternId: PatternId) {
  const line = getState().session?.project.city.transit?.lines[lineId];
  const pattern = line?.patterns.find(({ id }) => id === patternId);
  if (!pattern) return;
  getState().setTool('transit');
  setState({
    transitOptions: { ...options(), mode: 'line', change: { lineId, patternId } },
    transitDraft: pattern.stops.map(({ stop }) => stop),
    transitHint: '',
  });
}

/** Adds the drawn line, or gives the changed one its stops. */
export async function finishLine() {
  const { session, busy, transitDraft } = getState();
  if (!session || busy) return;
  const { city } = session.project;
  const { change, thereAndBack } = options();
  if (change) {
    const command = changedStops(
      city,
      session.compiled,
      change.lineId,
      change.patternId,
      transitDraft,
    );
    if (typeof command === 'string') return say(command);
    if (!(await commit(command))) return;
    cancelTransit();
    selectLine(change.lineId);
    return;
  }
  const drawn = drawnLine(city, session.compiled, transitDraft, thereAndBack);
  if (typeof drawn === 'string') return say(drawn);
  if (!(await commit(drawn.command))) return;
  cancelTransit();
  selectLine(drawn.lineId);
  const ring = transitDraft[0] === transitDraft.at(-1);
  if (thereAndBack && !ring && drawn.patterns === 1)
    say('No way back over the stops across the street: drawn one way.');
}

const refusals: Record<Refusal, string> = {
  no_road: '',
  no_bus_access: 'Buses may not stop on this road.',
  no_room: 'The road leaves a bus no room to stand clear of its ends and crossings.',
  junction_group: unusedReasons.junction_group,
  rail_crossing: 'A standing bus would block a rail crossing.',
};

type Hover =
  | { kind: 'stop'; id: TransitStopId; pos: Vec2 }
  | { kind: 'road'; snap: RoadSnap; pos: Vec2 }
  | { kind: 'place'; id: string; pos: Vec2 };

export function createTransitTool(scene: Scene): MapTool {
  let hover: Hover | null = null;
  let down: Vec2 | null = null;
  let drag: TransitStopId | null = null;

  const stopPoint = ({ compiled, project }: Session, idx: number) =>
    busStopPoint(compiled, project.city, idx);

  /** The stop within 12 px; in the stop mode an unused one too. */
  function stopAt(session: Session, pos: Vec2): Hover | null {
    let best: Hover | null = null;
    let nearest = 12 / scene.camera.zoom;
    const { compiled } = session;
    const all = options().mode === 'stop' ? (compiled.transit?.stops ?? []) : usableStops(compiled);
    for (const { idx, id } of all) {
      const point = stopPoint(session, idx);
      if (!point) continue;
      const away = distance(point, pos);
      if (away < nearest) [nearest, best] = [away, { kind: 'stop', id, pos: point }];
    }
    return best;
  }

  function depotPoints({ compiled, project: { city } }: Session): Vec2[] {
    return Object.values(city.transit?.depots ?? {}).flatMap(({ at }) => {
      if ('placeId' in at) {
        const place = compiled.places[compiled.index.place.get(at.placeId) ?? -1];
        return place ? [place.centroid] : [];
      }
      const lane = compiled.lanes[compiled.index.lane.get(`${at.roadId}#${at.lane}`) ?? -1];
      return lane ? [pointAtDistance(lane.polyline, lane.cumulative, at.positionM)] : [];
    });
  }

  function drawDraft(session: Session) {
    const { compiled, project } = session;
    const { transitDraft: draft, selection } = getState();
    const { change } = options();
    const points = (ids: TransitStopId[]) =>
      ids.flatMap((id) => {
        const stop = usableStop(compiled, id);
        return stop ? [stopPoint(session, stop.idx)!] : [];
      });
    const next =
      hover?.kind === 'stop' && (draft.length || change)
        ? withStop(compiled, draft, hover.id, !change)
        : draft;
    const legs = legsOf(compiled, next, draftSpeed(session), change?.patternId);
    const lines: Vec2[][] = [];
    const alerts: Vec2[][] = [];
    legs.forEach((leg, i) => {
      const from = usableStop(compiled, next[i]!);
      const to = usableStop(compiled, next[i + 1]!);
      if (!from || !to) return;
      if (leg) lines.push(legLine(compiled, leg, from, to));
      else alerts.push(points([next[i]!, next[i + 1]!]));
    });
    if (!draft.length && selection?.kind === 'busLine')
      lines.push(...linePaths(compiled, selection.line));
    scene.setEditOverlay({
      lines,
      alerts,
      vertices: usableStops(compiled).map(({ idx }) => stopPoint(session, idx)!),
      handles: points(draft),
      ...(hover ? { snap: { pos: hover.pos, kind: 'node' as const } } : {}),
    });
    const problem = next.length > 1 ? lineProblem(project.city, next, legs) : null;
    const lengthM = legs.reduce((sum, leg) => sum + (leg?.lengthM ?? 0), 0);
    const km = lengthM > 0 ? `${(lengthM / 1000).toFixed(2)} km` : '';
    const name = hover?.kind === 'stop' ? stopLabel(session, hover.id) : '';
    if (next.length || hover) say(problem ?? [name, km].filter(Boolean).join(' · '));
  }

  function drawStops(session: Session) {
    const { compiled, project } = session;
    const arm = 5 / scene.camera.zoom;
    const crosses = (compiled.transit?.stops ?? []).flatMap(({ idx, kind }) => {
      const p = kind === 'unused' && stopPoint(session, idx);
      return p
        ? [-1, 1].map((side) => [
            { x: p.x - arm, y: p.y - side * arm },
            { x: p.x + arm, y: p.y + side * arm },
          ])
        : [];
    });
    scene.setEditOverlay({
      alerts: crosses,
      vertices: usableStops(compiled).map(({ idx }) => stopPoint(session, idx)!),
      ...(hover?.kind === 'road' ? { handles: [hover.pos] } : {}),
      ...(hover?.kind === 'stop' ? { snap: { pos: hover.pos, kind: 'node' as const } } : {}),
    });
    if (hover?.kind === 'stop') {
      const at = project.city.transit!.stops[hover.id]!.at;
      const name = stopLabel(session, hover.id);
      say(at.kind === 'unused' ? `${name} · ${unusedReasons[at.reason]}` : name);
    } else if (hover) say('');
  }

  function paint() {
    const { session } = getState();
    if (!session) return;
    const { mode } = options();
    if (mode === 'line') drawDraft(session);
    else if (mode === 'stop') drawStops(session);
    else
      scene.setEditOverlay({
        vertices: depotPoints(session),
        ...(hover
          ? { snap: { pos: hover.pos, kind: hover.kind === 'place' ? 'node' : 'road' } }
          : {}),
      });
  }

  function move({ world, screen }: ToolPointer) {
    const { session } = getState();
    if (!session) return;
    const { compiled, project } = session;
    const { mode } = options();
    const before = hover;
    hover = null;
    if (mode !== 'depot' && !drag) hover = stopAt(session, world);
    if (mode === 'depot') {
      const pick = scene.pick(screen.x, screen.y);
      const place = pick?.kind === 'place' ? compiled.places[pick.place] : undefined;
      if (place) {
        hover = { kind: 'place', id: place.id, pos: place.centroid };
        say(project.city.places[place.id]!.name);
      }
    }
    if (!hover && mode !== 'line') {
      const snap = snapToRoad(
        project.city,
        compiled,
        world,
        8 / scene.camera.zoom,
        mode === 'stop',
      );
      if (typeof snap === 'string') say(refusals[snap]);
      else {
        hover = { kind: 'road', snap, pos: snap.pos };
        say(project.city.roads[snap.at.roadId]!.name ?? '');
      }
    }
    if (mode === 'line' && !hover && before) say('');
    paint();
  }

  async function click(session: Session) {
    const { mode, depotFor } = options();
    const { city } = session.project;
    if (!hover) return;
    if (mode === 'line') {
      if (hover.kind === 'stop') clickStop(hover.id);
      return;
    }
    if (hover.kind === 'stop') {
      const stop = session.compiled.transit!.index.stop.get(hover.id)!;
      getState().select({ kind: 'busStop', stop });
      return;
    }
    if (mode === 'depot') {
      const at = hover.kind === 'place' ? { placeId: hover.id } : hover.snap.at;
      if (!(await commit(placedDepot(city, at, depotFor)))) return;
      if (depotFor === null) say('Depot placed. Choose it in the inspector of a line.');
      else {
        getState().setTool('select');
        selectLine(depotFor);
      }
      return;
    }
    if (hover.kind !== 'road') return;
    const { at } = hover.snap;
    const name = city.roads[at.roadId]!.name || 'New stop';
    if (!(await commit({ kind: 'addStop', stop: { name, at, bay: { kind: 'lane' } } }))) return;
    const stop = getState().session!.compiled.transit?.index.stop.get(`sp:${city.nextId}`);
    if (stop !== undefined) getState().select({ kind: 'busStop', stop });
  }

  function cancel() {
    hover = null;
    down = null;
    drag = null;
    cancelTransit();
    scene.setEditOverlay(null);
  }

  return {
    pointerDown(pointer) {
      move(pointer);
      down = pointer.screen;
      drag = options().mode === 'stop' && hover?.kind === 'stop' ? hover.id : null;
      return true;
    },
    pointerMove(pointer) {
      // A press on a stop is a click until the pointer has moved.
      if (drag && down && distance(pointer.screen, down) <= 4) return;
      move(pointer);
    },
    pointerUp(pointer) {
      const { session } = getState();
      const moved = !down || distance(pointer.screen, down) > 4;
      const stopId = drag;
      down = null;
      drag = null;
      if (!session) return;
      if (!moved) void click(session);
      else if (stopId && hover?.kind === 'road')
        void commit({ kind: 'moveStop', stopId, at: hover.snap.at });
    },
    doubleClick() {
      if (options().mode === 'line' && !options().change) void finishLine();
    },
    keyDown(event) {
      const { transitDraft, selection } = getState();
      if (event.key === 'Escape') cancel();
      if (options().mode !== 'line') return;
      if (event.key === 'Enter' && transitDraft.length) {
        event.preventDefault();
        void finishLine();
      }
      // With a selection the key deletes it.
      if (event.key === 'Backspace' && !selection && !options().change)
        setState({ transitDraft: transitDraft.slice(0, -1) });
    },
    refresh() {
      const { session, transitDraft } = getState();
      const { change, depotFor } = options();
      const plan = session?.project.city.transit;
      // An edit, an undo or another city may have taken them away; the stop under a pointer that
      // has not moved since too (clicked, then deleted by key).
      if (hover?.kind === 'stop' && !plan?.stops[hover.id]) hover = null;
      if (
        transitDraft.some((id) => !plan?.stops[id]) ||
        (change && !plan?.lines[change.lineId]) ||
        (depotFor && !plan?.lines[depotFor])
      )
        cancel();
      else paint();
    },
    cancel,
  };
}

function stopLabel({ compiled, project }: Session, id: TransitStopId) {
  const stop = compiled.transit!.stops[compiled.transit!.index.stop.get(id)!]!;
  const direction = stopHeading(stop)?.toLowerCase();
  const name = project.city.transit!.stops[id]!.name || 'Unnamed stop';
  return [name, direction].filter(Boolean).join(', ');
}
