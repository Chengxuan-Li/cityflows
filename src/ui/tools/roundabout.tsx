import { distance } from '../../geo/polyline';
import type { Vec2 } from '../../geo/vec2';
import type { Scene } from '../../render/types';
import type { City, Command, Node } from '../../schema';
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
 * between its ring nodes (between two arms), clear of the legs. */
export function roundaboutHandles(city: City, node: Node): { center: Vec2; ring: Vec2 } | null {
  if (!node.roundabout) return null;
  const { pos, roundabout } = node;
  const bearings = roundabout.ringRoads
    .flatMap((id) => {
      const from = city.roads[id] && city.nodes[city.roads[id].from];
      return from ? [Math.atan2(from.pos.y - pos.y, from.pos.x - pos.x)] : [];
    })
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
  const r = roundabout.radiusM;
  return {
    center: pos,
    ring: { x: pos.x + r * Math.cos(bearing), y: pos.y + r * Math.sin(bearing) },
  };
}

/** A press on a roundabout's handle: the center moves it, the ring point sizes it. */
export interface HandleDrag {
  node: Node;
  kind: 'center' | 'radius';
  start: Vec2;
  pos: Vec2;
}

export function pickHandle(city: City, node: Node, world: Vec2, zoom: number): HandleDrag | null {
  const handles = roundaboutHandles(city, node);
  if (!handles) return null;
  const near = (p: Vec2) => distance(p, world) * zoom <= HANDLE_PX;
  const kind = near(handles.ring) ? 'radius' : near(handles.center) ? 'center' : null;
  return kind && { node, kind, start: world, pos: world };
}

/** The ring a handle drag would build, as an overlay line. */
export function dragPreview(drag: HandleDrag): { center: Vec2; radius: number } {
  const { pos: center, roundabout } = drag.node;
  return drag.kind === 'center'
    ? { center: drag.pos, radius: roundabout!.radiusM }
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
    ? { kind: 'editRoundabout', nodeId: drag.node.id, pos: center }
    : { kind: 'editRoundabout', nodeId: drag.node.id, radiusM: radius };
}

export function createRoundaboutTool(scene: Scene): MapTool {
  const { getState } = useAppStore;
  let selected: Node | null = null;
  let handle: HandleDrag | null = null;
  let source: City | null = null;
  let radius = 20;
  function cancel() {
    selected = null;
    handle = null;
    source = null;
    paint();
  }
  /** Idle: every roundabout's handles. Adding: the ring being sized. Editing: the dragged ring. */
  function paint() {
    const city = getState().session?.project.city;
    if (handle) {
      const { center, radius } = dragPreview(handle);
      scene.setEditOverlay({ lines: [ringLine(center, radius)], handles: [handle.pos] });
    } else if (selected) {
      scene.setEditOverlay({ lines: [ringLine(selected.pos, radius)], vertices: [selected.pos] });
    } else if (city) {
      const handles = Object.values(city.nodes).flatMap((node) => {
        const h = roundaboutHandles(city, node);
        return h ? [h.center, h.ring] : [];
      });
      scene.setEditOverlay(handles.length ? { handles } : null);
    } else scene.setEditOverlay(null);
  }
  function move({ world }: ToolPointer) {
    if (handle) handle.pos = world;
    else if (selected) radius = Math.max(20, Math.round(distance(world, selected.pos)));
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
      source = session.project.city;
      const zoom = scene.camera.zoom;
      for (const node of Object.values(source.nodes)) {
        handle = pickHandle(source, node, world, zoom);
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
      radius = 20;
      paint();
      return true;
    },
    pointerMove: move,
    pointerUp(pointer) {
      move(pointer);
      const zoom = scene.camera.zoom;
      // A click on a roundabout's center removes it (TASK-049); a drag edits it (TASK-389).
      const command = handle
        ? (dragCommand(handle, zoom) ??
          (handle.kind === 'center'
            ? ({ kind: 'removeRoundabout', nodeId: handle.node.id } as const)
            : null))
        : selected && ({ kind: 'addRoundabout', nodeId: selected.id, radiusM: radius } as const);
      cancel();
      if (command) commit(command);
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
