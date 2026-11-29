import { distance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { Scene } from '../../render/types';
import {
  importedRings,
  miniRoundaboutFit,
  ringCircle,
  roundaboutFit,
  type RoundaboutTarget,
} from '../../editor/commands/roundabout';
import { isMiniRoundabout } from '../../network/junctions';
import type { RoundaboutFit } from '../../editor/commands/roundabout-fit';
import type { City, Command, Node, Road } from '../../schema';
import { useAppStore } from '../store';
import type { MapTool, ToolPointer } from './pointer-tool';

/** Pointer travel, in screen pixels, below which a press on a handle is a click. */
const CLICK_PX = 4;
const HANDLE_PX = 12;

export function ringLine(center: Vec2, radius: number): Vec2[] {
  return Array.from({ length: 65 }, (_, i) => ({
    x: center.x + radius * Math.cos((i * Math.PI) / 32),
    y: center.y + radius * Math.sin((i * Math.PI) / 32),
  }));
}

/** TASK-389: a roundabout's handles: its center, and a point on the ring in the widest gap
 * between its ring nodes (between two arms), clear of the legs. An imported ring (phase 2) has
 * them at its centroid and mean radius, addressed by a ring road until an edit adopts it. */
export interface RingHandles {
  target: RoundaboutTarget;
  center: Vec2;
  radiusM: number;
  ring: Vec2;
}

function handlesOf(
  city: City,
  target: RoundaboutTarget,
  ring: Road[],
  center: Vec2,
  radiusM: number,
) {
  const bearings = ring
    .map(({ from }) => city.nodes[from]!.pos)
    .map((p) => Math.atan2(p.y - center.y, p.x - center.x))
    .sort((a, b) => a - b);
  let bearing = -Math.PI / 4;
  let widest = -1;
  for (const [i, b] of bearings.entries()) {
    const next = i + 1 < bearings.length ? bearings[i + 1]! : bearings[0]! + 2 * Math.PI;
    if (next - b > widest) {
      widest = next - b;
      bearing = b + widest / 2;
    }
  }
  const ringPoint = {
    x: center.x + radiusM * Math.cos(bearing),
    y: center.y + radiusM * Math.sin(bearing),
  };
  return { target, center, radiusM, ring: ringPoint };
}

/** The handles of a roundabout's center node, or of the ring a road belongs to. */
export function roundaboutHandles(city: City, item: Node | Road): RingHandles | null {
  const node =
    'pos' in item
      ? item
      : Object.values(city.nodes).find((n) => n.roundabout?.ringRoads.includes(item.id));
  if (node?.roundabout) {
    const ring = node.roundabout.ringRoads.flatMap((id) => city.roads[id] ?? []);
    return handlesOf(city, { nodeId: node.id }, ring, node.pos, node.roundabout.radiusM);
  }
  if ('pos' in item) return null;
  const ring = importedRings(city).find((r) => r.includes(item));
  if (!ring) return null;
  const { center, radiusM } = ringCircle(ring, city);
  return handlesOf(city, { ringRoadId: ring[0]!.id }, ring, center, radiusM);
}

/** Every roundabout's handles: recorded ones and imported rings. */
export function allRoundaboutHandles(city: City): RingHandles[] {
  return [
    ...Object.values(city.nodes).flatMap((node) => roundaboutHandles(city, node) ?? []),
    ...importedRings(city).map((ring) => roundaboutHandles(city, ring[0]!)!),
  ];
}

/** A press on a roundabout's handle: the center moves it, the ring point sizes it. */
export interface HandleDrag {
  handles: RingHandles;
  kind: 'center' | 'radius';
  start: Vec2;
  pos: Vec2;
}

export function pickHandle(
  handles: RingHandles | null,
  world: Vec2,
  zoom: number,
): HandleDrag | null {
  if (!handles) return null;
  const near = (p: Vec2) => distance(p, world) * zoom <= HANDLE_PX;
  const kind = near(handles.ring) ? 'radius' : near(handles.center) ? 'center' : null;
  return kind && { handles, kind, start: world, pos: world };
}

/** The ring a handle drag would build, as an overlay line. */
export function dragPreview(drag: HandleDrag): { center: Vec2; radius: number } {
  const { center, radiusM } = drag.handles;
  return drag.kind === 'center'
    ? { center: drag.pos, radius: radiusM }
    : { center, radius: Math.max(20, Math.round(distance(drag.pos, center))) };
}

export function dragged(drag: HandleDrag, zoom: number) {
  return distance(drag.start, drag.pos) * zoom > CLICK_PX;
}

/** The edit a released handle drag makes (null for a click). */
export function dragCommand(drag: HandleDrag, zoom: number): Command | null {
  if (!dragged(drag, zoom)) return null;
  const { center, radius } = dragPreview(drag);
  return drag.kind === 'center'
    ? { kind: 'editRoundabout', ...drag.handles.target, pos: center }
    : { kind: 'editRoundabout', ...drag.handles.target, radiusM: radius };
}

export function createRoundaboutTool(scene: Scene): MapTool {
  const { getState } = useAppStore;
  let selected: Node | null = null;
  // TASK-395: where the press on a junction started (a click on a mini-roundabout removes it).
  let pressed: Vec2 | null = null;
  let handle: HandleDrag | null = null;
  let source: City | null = null;
  let radius = 20;
  // TASK-389 (phase 3): the radii that fit at the selected junction, worked out on press.
  let fit: RoundaboutFit | null = null;
  function cancel() {
    selected = null;
    pressed = null;
    handle = null;
    source = null;
    fit = null;
    useAppStore.setState({ roundaboutHint: '', roundaboutOffer: null });
    paint();
  }
  /** The radius a release builds: the dragged one, or the largest that fits past it. */
  const fitted = () => (fit && fit.maxM !== null && radius > fit.maxM ? fit.maxM : radius);
  function hint() {
    if (!fit) return '';
    if (fit.maxM === null) return `No roundabout fits here: ${fit.limit}`;
    return radius > fit.maxM
      ? `${radius} m does not fit: max ${fit.maxM} m (${fit.limit}). Release builds ${fit.maxM} m`
      : `Radius ${radius} m · fits up to ${fit.maxM} m`;
  }
  /** Idle: every roundabout's handles. Adding: the ring being sized. Editing: the dragged ring. */
  function paint() {
    const city = getState().session?.project.city;
    if (handle) {
      const { center, radius } = dragPreview(handle);
      scene.setEditOverlay({ lines: [ringLine(center, radius)], handles: [handle.pos] });
    } else if (selected) {
      // Past the limit the dragged ring turns red over the largest ring that fits.
      const over = !fit || fit.maxM === null || radius > fit.maxM;
      scene.setEditOverlay({
        lines: fit && fit.maxM !== null ? [ringLine(selected.pos, fitted())] : [],
        ...(over && { alerts: [ringLine(selected.pos, radius)] }),
        vertices: [selected.pos],
      });
      useAppStore.setState({ roundaboutHint: hint() });
    } else if (city) {
      // Mini-roundabouts (TASK-395) show their centre: a click there removes one.
      const handles = [
        ...allRoundaboutHandles(city).flatMap((h) => [h.center, h.ring]),
        ...Object.values(city.nodes)
          .filter(isMiniRoundabout)
          .map((node) => node.pos),
      ];
      scene.setEditOverlay(handles.length ? { handles } : null);
    } else scene.setEditOverlay(null);
  }
  function move({ world }: ToolPointer) {
    if (handle) handle.pos = world;
    else if (selected)
      radius = Math.max(fit?.minM ?? 20, Math.round(distance(world, selected.pos) * 2) / 2);
    else return;
    paint();
  }
  function commit(command: Command) {
    void getState()
      .commit(command)
      .catch((error: unknown) => getState().reportError(error));
  }
  return {
    pointerDown({ world }) {
      const { session, busy } = getState();
      if (!session || busy) return false;
      useAppStore.setState({ roundaboutOffer: null });
      source = session.project.city;
      const zoom = scene.camera.zoom;
      for (const handles of allRoundaboutHandles(source)) {
        handle = pickHandle(handles, world, zoom);
        if (handle) {
          paint();
          return true;
        }
      }
      selected =
        Object.values(source.nodes)
          .filter((node) => !node.roundabout && distance(world, node.pos) <= HANDLE_PX / zoom)
          .sort((a, b) => distance(world, a.pos) - distance(world, b.pos))[0] ?? null;
      if (!selected) return false;
      pressed = world;
      fit = roundaboutFit(source, selected.id);
      radius = fit.minM;
      paint();
      return true;
    },
    pointerMove: move,
    pointerUp(pointer) {
      move(pointer);
      const zoom = scene.camera.zoom;
      // A click on a roundabout's center removes it (TASK-049), a mini-roundabout's too
      // (TASK-395); a drag edits it (TASK-389) or makes a mini-roundabout a ring.
      const clicked =
        !!selected && !!pressed && distance(pressed, pointer.world) * zoom <= CLICK_PX;
      const command = handle
        ? (dragCommand(handle, zoom) ??
          (handle.kind === 'center'
            ? ({ kind: 'removeRoundabout', ...handle.handles.target } as const)
            : null))
        : selected && clicked && isMiniRoundabout(selected)
          ? ({ kind: 'removeRoundabout', nodeId: selected.id } as const)
          : selected && fit && fit.maxM !== null
            ? ({ kind: 'addRoundabout', nodeId: selected.id, radiusM: fitted() } as const)
            : null;
      // TASK-395: where no ring fits, the refusal offers a mini-roundabout instead.
      const offer =
        !command && selected && source && fit?.maxM === null && !isMiniRoundabout(selected)
          ? (() => {
              const mini = miniRoundaboutFit(source, selected.id);
              return { nodeId: selected.id, reason: hint(), mini: mini.ok ? null : mini.reason };
            })()
          : null;
      const refused = !offer && selected && fit?.maxM === null ? hint() : null;
      cancel();
      if (command) commit(command);
      else if (offer) useAppStore.setState({ roundaboutOffer: offer });
      else if (refused) getState().reportError(refused);
    },
    keyDown(event) {
      if (event.key === 'Escape') cancel();
    },
    refresh() {
      if (source && getState().session?.project.city !== source) cancel();
      else paint();
    },
    cancel,
  };
}
