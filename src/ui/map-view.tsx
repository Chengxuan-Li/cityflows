import { useEffect, useRef } from 'react';
import type { Scene3D } from '../render3d/scene';
import { CalloutLayer } from './callouts';
import { VehicleLabelChips } from './vehicle-labels';
import { ParkingChips } from './parking-chips';
import { modelOverlays } from '../render/overlays';
import type { VisualSettings } from '../render/lighting';
import { lonLatToLocal } from '../geo/projection';
import { distance, nearestOnPolyline } from '../geo/polyline';
import type { Vec2 } from '../geo/vec2';
import { boundsOf, type Bounds } from '../render/camera';
import { MotionClock } from '../render/motion-clock';
import { labelLayersOf } from '../render/labels';
import { shownVehicleLabels, VehicleLabelLayout } from '../render/vehicle-labels';
import { createScene } from '../render/scene';
import { mapPalettes, style, placeHue } from '../render/style';
import type { ParkedCarsSnapshot, Pick, Scene, VehicleSnapshot } from '../render/types';
import type { Route } from '../routing';
import type { LaneId } from '../schema';
import { DEFAULT_SIM_PARAMS } from '../sim/params';
import { followedOf, useAppStore, type Session } from './store';
import {
  followSnapM,
  glideLeft,
  sameFollow,
  type FollowPose,
  type FollowTarget,
} from '../render/follow';
import { plannedTrains } from '../network/trams';
import { describeFollowed, followEndWords, plainLabel } from '../render/vehicle-describe';
import { view3D } from './view3d';
import { createDrawRoadTool } from './tools/draw-road';
import { createAirsideTool } from './tools/airside';
import { createTransitTool } from './tools/transit';
import { createRampTool } from './tools/ramp';
import { createRoundaboutTool } from './tools/roundabout';
import { createSelectTool } from './tools/select';
import type { MapTool } from './tools/pointer-tool';
import { createPlacePaintTool } from './tools/place-paint';
import { pausedSnapshot, remapParkedCars } from './drawn-snapshot';
import { useVisual } from './lighting-store';
import { selectionAnchor } from './selection-anchor';
import { createDebugFrame } from './debug-frame';
import { activeDebug } from '../render/debug-settings';
import { unusedBusStops } from '../render/bus-stops';
import { developerTools, useDebug } from './lighting-store';

function snapshotForMap(
  snapshot: VehicleSnapshot,
  { compiled, loadedCompiled, vehicleHues }: Session,
) {
  const presentation = { ...snapshot, vehicleHues, motionLane: snapshot.lane };
  if (compiled === loadedCompiled) return presentation;

  // TASK-170: signal states by node and walk link id.
  let signals = snapshot.signals;
  if (signals) {
    const { phase, state, next, walk } = signals;
    const links = new Map(loadedCompiled.walk.links.map((l) => [l.id, l.idx]));
    const node = (id: string) => loadedCompiled.index.node.get(id) ?? -1;
    signals = {
      phase: Int16Array.from(compiled.nodes, (n) => (node(n.id) < 0 ? -1 : phase[node(n.id)]!)),
      state: Uint8Array.from(compiled.nodes, (n) => (node(n.id) < 0 ? 0 : state[node(n.id)]!)),
      next: Int16Array.from(compiled.nodes, (n) => (node(n.id) < 0 ? -1 : next[node(n.id)]!)),
      walk: Uint8Array.from(compiled.walk.links, (l) => walk[links.get(l.id) ?? -1] ?? 0),
    };
  }

  // Positions stay in world coordinates. The renderer only needs the remapped index for layering.
  const poseLane = snapshot.poseLane?.map((index) =>
    index < 0 ? -1 : (compiled.index.lane.get(loadedCompiled.lanes[index]!.id) ?? 0),
  );
  const lane = snapshot.lane.map((index, i) => {
    if ((snapshot.poseLane?.[i] ?? -1) >= 0) return index;
    if (index >= 0) return compiled.index.lane.get(loadedCompiled.lanes[index]!.id) ?? 0;
    const movement = loadedCompiled.movements[-index - 1]!;
    const current = compiled.index.movement.get(movement.id);
    return current === undefined
      ? (compiled.index.lane.get(loadedCompiled.lanes[movement.toLane]!.id) ?? 0)
      : -current - 1;
  });
  // TASK-305: aircraft run on the loaded airside until a restart; their routes and the cleared
  // stop bars are drawn on the edited one by id (runways are not edited).
  const [before, after] = [loadedCompiled.airside, compiled.airside];
  let { aircraft, airfield } = snapshot;
  if (before && after && before !== after) {
    const ids =
      <T extends { id: string }>(items: T[], index: (id: string) => number | undefined) =>
      (list: readonly number[]) =>
        list.flatMap((i) => {
          const mapped = index(items[i]!.id);
          return mapped === undefined ? [] : [mapped];
        });
    const edges = ids(before.edges, (id) => after.index.edge.get(id));
    const holdIndex = new Map(after.holds.map((h) => [h.id, h.idx]));
    const holds = ids(before.holds, (id) => holdIndex.get(id));
    aircraft = aircraft?.map((pose) => ({ ...pose, route: edges(pose.route) }));
    if (airfield) airfield = { ...airfield, clearedHolds: holds(airfield.clearedHolds) };
  }
  return { ...presentation, lane, poseLane, signals, aircraft, airfield };
}

function routeForMap(route: Route, { compiled, loadedCompiled }: Session) {
  const lanes = route.targetLanes.flat();
  if (compiled === loadedCompiled) return { lanes, movements: route.movements };
  return {
    lanes: lanes
      .map((index) => compiled.index.lane.get(loadedCompiled.lanes[index]!.id))
      .filter((index) => index !== undefined),
    movements: route.movements
      .map((index) => compiled.index.movement.get(loadedCompiled.movements[index]!.id))
      .filter((index) => index !== undefined),
  };
}

/** A walker's route links, from the loaded run's walk graph to the displayed one. */
function walkLinksForMap(links: readonly number[], { compiled, loadedCompiled }: Session) {
  if (compiled === loadedCompiled) return links;
  const index = new Map(compiled.walk.links.map((link) => [link.id, link.idx]));
  return links
    .map((i) => index.get(loadedCompiled.walk.links[i]!.id))
    .filter((i) => i !== undefined);
}

/** TASK-198: what a city being opened draws with, before its session (store `preview`). */
type Preview = {
  project: Session['project'];
  compiled: Session['compiled'];
  editor: Session['editor'];
  complete?: boolean;
};

/** TASK-198: a bundled project's showcase 3D camera (view.json `camera['3d']`): centre in
 *  metres, zoom as a multiple of the fitted 2D zoom, pitch and bearing in degrees. */
function showcase3D(project: Session['project']) {
  const camera = project.view?.camera as Record<string, unknown> | null | undefined;
  const view = camera?.['3d'] as
    { centre?: Vec2; scale?: number; pitch?: number; bearing?: number } | undefined;
  return view &&
    Number.isFinite(view.centre?.x) &&
    Number.isFinite(view.centre?.y) &&
    Number.isFinite(view.scale) &&
    Number.isFinite(view.pitch) &&
    Number.isFinite(view.bearing)
    ? (view as Required<typeof view>)
    : undefined;
}

/** TASK-203: what framing fits, in metres: the city's boundary ring when it has one (TASK-198),
 *  else the corners of everything it draws. */
function cityOutline({ project, compiled }: Preview): Vec2[] {
  const { geo, airport } = project.city;
  if (geo?.boundary) return geo.boundary.map(([lon, lat]) => lonLatToLocal(geo, { lon, lat }));
  const points = [
    ...(!geo ? (airport?.boundary?.[0] ?? []) : []),
    ...compiled.roads.flatMap(({ surface }) => surface),
    ...compiled.nodes.map(({ pos }) => pos),
    ...Object.values(project.city.places).flatMap(({ shape }) =>
      shape.kind === 'polygon' ? shape.ring : [shape.pos],
    ),
  ];
  if (!points.length) return [];
  const { minX, minY, maxX, maxY } = boundsOf(points);
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

/** TASK-203: the room framing leaves between the city and the edges of the visible map, px. */
const margin = 24;

/** TASK-203: the part of the map the panels leave visible, in canvas pixels, less `inset` on each
 *  side. The floating panel and the details panel lie over the map's sides (TASK-531); under 600 px
 *  they are sheets over its lower part, whose settled height the sheets report (TASK-196,
 *  TASK-534). A framing (an inset) also keeps clear of a phone's top row of notices and Fit city.
 *  When panels leave almost nothing (a full-height sheet), it is the whole map. */
function visibleArea(canvas: HTMLCanvasElement, sheetHeight: number | null, inset = 0): Bounds {
  const map = canvas.getBoundingClientRect();
  const area = { minX: 0, minY: 0, maxX: map.width, maxY: map.height - (sheetHeight ?? 0) };
  const top = inset ? document.querySelector('.map-corner.fit-corner') : null;
  if (top) area.minY = top.getBoundingClientRect().bottom - map.top;
  const panels = '#side-panel:not([data-sheet]), #inspector-column:not([data-sheet])';
  for (const panel of document.querySelectorAll(panels)) {
    const box = panel.getBoundingClientRect();
    const width = Math.min(box.right, map.right) - Math.max(box.left, map.left);
    const height = Math.min(box.bottom, map.bottom) - Math.max(box.top, map.top);
    if (width < 1 || height < 1) continue;
    if (box.left + box.right < map.left + map.right)
      area.minX = Math.max(area.minX, box.right - map.left);
    else area.maxX = Math.min(area.maxX, box.left - map.left);
  }
  const room = Math.min(area.maxX - area.minX, area.maxY - area.minY);
  if (room < 4 * inset)
    Object.assign(area, { minX: 0, minY: 0, maxX: map.width, maxY: map.height });
  return {
    minX: area.minX + inset,
    minY: area.minY + inset,
    maxX: area.maxX - inset,
    maxY: area.maxY - inset,
  };
}

function fitCity(scene: Scene, area: Bounds, preview: Preview) {
  const outline = cityOutline(preview);
  if (outline.length) scene.camera.fitToBounds(boundsOf(outline), area);
}

/** TASK-451: a stop no bus can use, which only the "Places and access" debug view draws. */
function pickUnusedStop(screen: Vec2, project: (world: Vec2) => Vec2, view3D: boolean) {
  const { session } = useAppStore.getState();
  const debug = activeDebug(useDebug.getState().debug, developerTools(), view3D);
  if (!session || !debug?.overlays.places) return null;
  let best: Pick | null = null;
  let nearest = 8;
  for (const { stop, pos } of unusedBusStops(session.compiled, session.project.city)) {
    const point = project(pos);
    const away = Math.hypot(point.x - screen.x, point.y - screen.y);
    if (away < nearest) [nearest, best] = [away, { kind: 'busStop', stop }];
  }
  return best;
}

function pickStand(screen: Vec2, project: (world: Vec2) => Vec2): Pick | null {
  let best: Pick | null = null;
  let nearest = 8;
  for (const stand of useAppStore.getState().session?.compiled.airside?.stands ?? []) {
    const point = project(stand.pos);
    const distance = Math.hypot(point.x - screen.x, point.y - screen.y);
    if (distance >= nearest) continue;
    nearest = distance;
    best = { kind: 'stand', stand: stand.idx };
  }
  return best;
}

/** TASK-305: the holding position within 8 px, else the taxiway or taxilane under the pointer
 * (within its half width or 6 px). */
function pickAirside(world: Vec2, zoom: number): Pick | null {
  const graph = useAppStore.getState().session?.compiled.airside;
  if (!graph) return null;
  let nearest = 8 / zoom;
  let hold = -1;
  for (const h of graph.holds) {
    const away = distance(graph.nodes[h.node]!.pos, world);
    if (away < nearest) [nearest, hold] = [away, h.idx];
  }
  if (hold >= 0) return { kind: 'hold', hold };
  let edge = -1;
  nearest = Infinity;
  for (const e of graph.edges) {
    if (e.kind !== 'taxiway' && e.kind !== 'taxilane') continue;
    const away = nearestOnPolyline(e.line, world).away;
    if (away <= Math.max(e.widthM / 2, 6 / zoom) && away < nearest) [nearest, edge] = [away, e.idx];
  }
  return edge >= 0 ? { kind: 'taxiway', edge } : null;
}

function bindPointer(
  canvas: HTMLCanvasElement,
  scene: Scene,
  signal: AbortSignal,
  canPick: () => boolean,
  activeTool: () => MapTool,
  /** TASK-710: a drag began to pan the map. */
  onPan: () => void = () => {},
) {
  const { getState } = useAppStore;
  const { camera } = scene;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let drag: (Vec2 & { id: number; time: number; moved: boolean; pick: boolean }) | null = null;
  let gesture: { id: number; tool: MapTool } | null = null;
  let space = false;
  let vx = 0;
  let vy = 0;
  let zoom: { pointer: Vec2; target: number } | null = null;
  let lastFrame = performance.now();

  function reset() {
    vx = vy = 0;
    zoom = null;
    gesture?.tool.cancel();
    gesture = null;
    drag = null;
    canvas.classList.remove('panning');
  }

  function point(event: MouseEvent) {
    const rect = canvas.getBoundingClientRect();
    const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    return {
      screen,
      world: camera.screenToWorld(screen),
      pointerId: event instanceof PointerEvent ? event.pointerId : 0,
      shiftKey: event.shiftKey,
    };
  }

  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if ((event.button !== 0 && event.button !== 1) || drag || gesture) return;
      event.preventDefault();
      // Focused by the pointer, the map shows no focus ring; one reached by Tab does (app.css).
      canvas.dataset.pointerFocus = '';
      canvas.focus({ preventScroll: true });
      reset();
      const navigation = event.button === 1 || space;
      if (!navigation && canPick() && activeTool().pointerDown(point(event))) {
        gesture = { id: event.pointerId, tool: activeTool() };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        moved: false,
        pick: !navigation,
      };
      canvas.setPointerCapture(event.pointerId);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (event) => {
      if (gesture?.id === event.pointerId) {
        gesture.tool.pointerMove(point(event));
        return;
      }
      if (!drag && canPick() && !space) activeTool().pointerMove(point(event));
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      if (!drag.moved) onPan();
      camera.pan(dx, dy);
      const elapsed = Math.max(8, event.timeStamp - drag.time);
      vx = 0.4 * vx + (0.6 * dx) / elapsed;
      vy = 0.4 * vy + (0.6 * dy) / elapsed;
      drag = { ...drag, x: event.clientX, y: event.clientY, time: event.timeStamp, moved: true };
      canvas.classList.add('panning');
    },
    { signal },
  );
  canvas.addEventListener(
    'pointerup',
    (event) => {
      if (gesture?.id === event.pointerId) {
        const tool = gesture.tool;
        gesture = null;
        if (canPick()) tool.pointerUp(point(event));
        else tool.cancel();
        canvas.releasePointerCapture(event.pointerId);
        return;
      }
      if (drag?.id !== event.pointerId) return;
      if (reducedMotion.matches || event.timeStamp - drag.time > 80) vx = vy = 0;
      if (!drag.moved && drag.pick && canPick()) {
        const { world, screen } = point(event);
        useAppStore.setState({ selectionPoint: world });
        const hit = scene.pick(screen.x, screen.y);
        // An airside item under a place's tint or the bare map is picked before them.
        const airside = (pick: Pick | null) =>
          !pick || pick.kind === 'place' || pick.kind === 'flight-board'
            ? (pickAirside(world, camera.zoom) ?? pick)
            : pick;
        getState().select(
          hit?.kind === 'aircraft'
            ? hit
            : (pickUnusedStop(screen, (p) => camera.worldToScreen(p), false) ??
                pickStand(screen, (p) => camera.worldToScreen(p)) ??
                airside(hit)),
        );
      }
      drag = null;
      canvas.classList.remove('panning');
      canvas.releasePointerCapture(event.pointerId);
    },
    { signal },
  );
  canvas.addEventListener('pointercancel', reset, { signal });
  canvas.addEventListener(
    'lostpointercapture',
    () => {
      gesture?.tool.cancel();
      gesture = null;
      drag = null;
      canvas.classList.remove('panning');
    },
    { signal },
  );
  canvas.addEventListener(
    'dblclick',
    (event) => {
      if (event.button === 0 && !space && canPick()) activeTool().doubleClick?.(point(event));
    },
    { signal },
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('input, textarea, select, button, [contenteditable="true"], dialog')
      )
        return;
      if (event.code === 'Space') {
        event.preventDefault();
        space = true;
        vx = vy = 0;
        return;
      }
      if (event.key === 'Escape') reset();
      if (canPick()) activeTool().keyDown?.(event);
    },
    { signal },
  );
  window.addEventListener(
    'keyup',
    (event) => {
      if (event.code === 'Space') space = false;
    },
    { signal },
  );
  canvas.addEventListener('blur', () => delete canvas.dataset.pointerFocus, { signal });
  window.addEventListener(
    'blur',
    () => {
      space = false;
      reset();
      activeTool().cancel();
    },
    { signal },
  );
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = Math.exp(-event.deltaY * units * 0.0015);
      vx = vy = 0;
      if (reducedMotion.matches) {
        zoom = null;
        camera.zoomAt(pointer, factor);
      } else {
        const target = (zoom?.target ?? camera.zoom) * factor;
        zoom = { pointer, target: Math.min(style.maxZoom, Math.max(style.minZoom, target)) };
      }
    },
    { passive: false, signal },
  );

  return {
    reset,
    advance(now: number) {
      const elapsed = Math.max(0, Math.min(32, now - lastFrame));
      lastFrame = now;
      if (zoom) {
        const distance = Math.log(zoom.target / camera.zoom);
        const arrived = Math.abs(distance) < 0.001;
        const fraction = arrived ? 1 : 1 - Math.exp(-elapsed / 65);
        camera.zoomAt(zoom.pointer, Math.exp(distance * fraction));
        if (arrived) zoom = null;
      } else if (!drag && Math.hypot(vx, vy) > 0.015) {
        const decay = Math.exp(-elapsed / 105);
        camera.pan(vx * 105 * (1 - decay), vy * 105 * (1 - decay));
        vx *= decay;
        vy *= decay;
      }
    },
  };
}

export function MapView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvas3DRef = useRef<HTMLCanvasElement>(null);
  const calloutsRef = useRef<HTMLDivElement>(null);
  const vehicleLabelsRef = useRef<HTMLDivElement>(null);
  const parkingRef = useRef<HTMLDivElement>(null);
  // TASK-529: the 2D map shows while a city opens, also one opening in 3D (or its 3D view builds).
  const mode = useAppStore((state) => (state.opening ? '2d' : state.viewMode));
  const tool = useAppStore((state) => state.tool);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const { getState, setState } = useAppStore;
    const controller = new AbortController();
    const { signal } = controller;
    let scene: Scene | undefined;
    let three: Scene3D | undefined;
    let animation = 0;
    // The viewer's settings drawn all white, made once per settings object (setVisual compares
    // them by identity).
    let whiteFor: VisualSettings | null = null,
      white: VisualSettings | null = null;
    const whiteModel = (settings: VisualSettings) => {
      if (whiteFor !== settings) {
        whiteFor = settings;
        white = { ...settings, allWhite: true };
      }
      return white!;
    };
    // Plan v2 step 5: the 3D view's callouts; a click flies the camera to the place.
    const callouts = new CalloutLayer(calloutsRef.current!, (centre) => three?.flyTo(centre));
    const parkingChips = new ParkingChips(parkingRef.current!);
    // TASK-711: the moving vehicles' labels, laid out on each frame drawn, in 2D and 3D.
    const vehicleLabels = new VehicleLabelChips(vehicleLabelsRef.current!);
    const vehicleLayout = new VehicleLabelLayout();
    let vehicleLabelsIn: '2d' | '3d' | null = null;
    let vehicleLabelMs = 0;

    async function mount() {
      // Strict Mode can dispose the first effect before the renderer is initialized.
      await Promise.resolve();
      if (signal.aborted) return;
      const view = createScene(canvas);
      scene = view;
      await view.ready;
      if (signal.aborted) return;
      // TASK-203: a docked panel opening, closing or resizing changes the map's size, and the
      // city stays where it shows in the window; a window resize keeps what sat at the map's
      // centre there. The 3D view keeps its centre in the middle of the canvas by itself, so it
      // is moved by the difference, once its own size has caught up (the next frame).
      let box = canvas.getBoundingClientRect();
      let windowSize = { width: window.innerWidth, height: window.innerHeight };
      let shift3D = { x: 0, y: 0 };
      const recentre = new ResizeObserver(() => {
        const next = canvas.getBoundingClientRect();
        const resized =
          window.innerWidth !== windowSize.width || window.innerHeight !== windowSize.height;
        const centred = { x: (next.width - box.width) / 2, y: (next.height - box.height) / 2 };
        const pan = resized ? centred : { x: box.left - next.left, y: box.top - next.top };
        view.camera.pan(pan.x, pan.y);
        shift3D = { x: shift3D.x + pan.x - centred.x, y: shift3D.y + pan.y - centred.y };
        box = next;
        windowSize = { width: window.innerWidth, height: window.innerHeight };
      });
      recentre.observe(canvas);
      signal.addEventListener('abort', () => recentre.disconnect());

      let drawn: Session | null = null;
      let drawnPreview: Preview | null = null;
      /** TASK-529: the 2D drawing of a city being opened, part by part (`Scene.buildCity`). */
      let build2D: { compiled: Session['compiled']; parts: Generator; done: () => void } | null =
        null;
      let detailed: Session['compiled'] | null = null;
      let showcased: Session['editor'] | null = null;
      let fittedZoom = 1;
      let drawn3D: Session | null = null;
      let active3D = false;
      let loading3D = false;
      /** TASK-529: a session's first 3D view, built a few parts per frame (`Scene3D.buildCity`). */
      let building: {
        session: Session;
        parts: Generator<string | undefined>;
        part: string;
      } | null = null;
      let parts: readonly string[] = [];
      let failed3D: Session['editor'] | null = null;
      const canvas3D = canvas3DRef.current!;
      async function load3D() {
        loading3D = true;
        try {
          const scene3D = await import('../render3d/scene');
          parts = scene3D.cityParts;
          // The frame loop passes the terrain layer with the first setCity (TASK-115).
          if (!signal.aborted) {
            three = new scene3D.Scene3D(canvas3D);
            setState({ gpu: three.gpuName() });
            view3D.scene = three;
            view3D.area = area;
          }
        } catch (error) {
          if (!signal.aborted) {
            failed3D = getState().session?.editor ?? null;
            if (getState().opening) getState().failStage('view3d', error);
            else {
              setState({ viewMode: '2d' });
              getState().reportError(error);
            }
          }
        } finally {
          loading3D = false;
        }
      }
      // TASK-400: the developer debug views (nothing until developer tools are on).
      const debug = createDebugFrame(canvas, canvas3D);
      signal.addEventListener('abort', () => debug.destroy());
      let motionGeometry: Session['loadedCompiled'] | null = null;
      let drawnSelection: Pick | null = null;
      let drawnRoads: readonly string[] | null = null;
      let drawnRoute: Route | null = null;
      let drawnWalkerRoute: readonly number[] | null = null;
      let snapshotTime = NaN;
      let drawnSnapshot: VehicleSnapshot | null = null;
      let parkingCounts: number[] | null = null;
      /** The counts the store's occupancy was last built from (`pull`). */
      let drawnParkingCounts: number[] | null = null;
      if (window.cityflows) {
        window.cityflows.drawnSnapshot = () => drawnSnapshot;
        // The latest stock, even one waiting for the frame after it arrived (`showParked`).
        window.cityflows.parkedCars = () => {
          if (parkedPending) showParked(parkedPending);
          return getState().parkedCars;
        };
        window.cityflows.worldToScreen = (point) =>
          active3D ? three!.worldToScreen(point) : view.camera.worldToScreen(point);
        window.cityflows.vehicleToScreen = (id) => three?.vehicleToScreen(id) ?? null;
        window.cityflows.aircraftToScreen = (id) => three?.aircraftToScreen(id) ?? null;
        window.cityflows.followedToScreen = () =>
          !followDrawn
            ? null
            : active3D
              ? three!.spotToScreen({ x: followDrawn.x, y: followDrawn.y, h: followDrawn.heightM })
              : view.camera.worldToScreen(followDrawn);
        window.cityflows.capture3D = () => three!.captureFrames();
        window.cityflows.view3D = () => three?.getView() ?? null;
        window.cityflows.setView3D = (centre, zoom, pitch, bearing) =>
          three?.setView(centre, zoom, pitch, bearing);
        // TASK-562: the reference capture's fixed cameras: the 2D map at `zoom` pixels a metre
        // about `centre`, and the 3D view from an eye in the street.
        window.cityflows.setView2D = (centre, zoom) => {
          const w = canvas.clientWidth / 2 / zoom,
            h = canvas.clientHeight / 2 / zoom;
          view.camera.fitToBounds(
            { minX: centre.x - w, minY: centre.y - h, maxX: centre.x + w, maxY: centre.y + h },
            { minX: 0, minY: 0, maxX: canvas.clientWidth, maxY: canvas.clientHeight },
          );
        };
        window.cityflows.lookFrom3D = (eye, eyeHeightM, target, targetHeightM) =>
          three?.lookFrom(eye, eyeHeightM, target, targetHeightM);
      }
      let snapshotAgeS = 0;
      /** TASK-523: the simulated seconds a wall second brings, as the snapshots arrive: below
       * the chosen speed when the worker can't keep up. Moving vehicles on at the chosen speed
       * ran them ahead of the next snapshot, which then took them back: motion in jerks. */
      let snapshotRate = 0;
      const pullIntervalMs = 80;
      /** TASK-523: the moment road vehicles and trains are shown at, a little behind the newest
       * snapshot, so they move between two known places. */
      const motion = new MotionClock();
      let pullStarted = -Infinity;
      let snapshotArrival = NaN;
      let lastFrame = performance.now();
      /** The last frame's time: the shown moment moves on by whole frames (a snapshot's arrival
       * restarts `snapshotAgeS`, not the motion; restarting both stunted that frame's motion). */
      let lastMotionFrame = performance.now();
      // TASK-196: on a phone the inspector sheet covers the lower part of the map. When a selection
      // is made or the sheet settles at a new height with the selection's anchor under it, the
      // camera pans (in 2D and 3D, never zooms) to put the anchor in the middle of what is left.
      let latestSnapshot: VehicleSnapshot | null = null;
      let revealing: Vec2 | null = null;
      let revealCheck = false;
      let revealFrame = 0;
      let fitRequested = false;
      const area = () => visibleArea(canvas, getState().sheetHeight, margin);
      // TASK-534: on a phone a sheet that opens, settles at a new height or closes changes the
      // map's visible part. While the camera is where the last fit left it, or the whole city
      // shows and would not after the pan, the city is framed again in the new part; otherwise
      // the view's centre moves to the new part's middle (a pan, in 2D and 3D). A selection's own
      // rule (below) takes precedence.
      let coverCheck = false;
      let shownArea = visibleArea(canvas, getState().sheetHeight);
      const cameraKey = (): number[] => {
        if (active3D) {
          const { centre, zoom, pitch, bearing } = three!.getView();
          return [centre.x, centre.y, zoom, pitch, bearing];
        }
        const origin = view.camera.worldToScreen({ x: 0, y: 0 });
        return [origin.x, origin.y, view.camera.zoom];
      };
      const fitted: { '2d': number[] | null; '3d': number[] | null } = { '2d': null, '3d': null };
      const markFitted = () => (fitted[active3D ? '3d' : '2d'] = cameraKey());
      const isFitted = () => {
        const key = fitted[active3D ? '3d' : '2d'];
        return (
          key !== null &&
          cameraKey().every(
            (value, i) => Math.abs(value - key[i]!) <= 1e-6 * Math.max(1, Math.abs(value)),
          )
        );
      };
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const project = (point: Vec2) =>
        active3D ? three!.worldToScreen(point) : view.camera.worldToScreen(point);
      const anchorOf = (state: ReturnType<typeof getState>) =>
        state.selection && state.session
          ? selectionAnchor(state.selection, state.session.compiled, latestSnapshot)
          : null;
      for (const surface of [canvas, canvas3D]) {
        // Someone taking the map into their own hands ends the pan.
        surface.addEventListener('pointerdown', () => (revealing = null), { signal });
        surface.addEventListener('wheel', () => (revealing = null), { passive: true, signal });
      }
      if (window.cityflows) window.cityflows.selectionAnchor = () => anchorOf(getState());
      let inspected: Pick | null = null;
      let inspectedTime = NaN;
      let inspectedPersonId: string | null = null;
      let pulling = false;
      let failed: Session | null = null;
      let drawnLayers = getState().layers;
      let drawnComparison = getState().comparison;
      view.setLayerVisibility(drawnLayers);
      view.setTiles(drawnLayers.basemap);

      /** TASK-523: per compiled city, its parking spaces' indices and each one's hue when empty
       * (its owner place's, else the driving colour): every parked-car snapshot re-hues every
       * space, and on the region hashing each owner's id for it held the page. */
      const spaceHues = new WeakMap<
        Session['loadedCompiled'],
        { index: Uint32Array; empty: Uint32Array }
      >();
      const spaceHuesOf = (compiled: Session['loadedCompiled']) => {
        let hues = spaceHues.get(compiled);
        if (!hues) {
          const spaces = compiled.parkingSpaces ?? [];
          const index = new Uint32Array(spaces.length),
            empty = new Uint32Array(spaces.length);
          spaces.forEach((space, k) => {
            const owner = compiled.parking[space.parking]!.place;
            index[k] = space.idx;
            empty[k] = owner >= 0 ? placeHue(compiled.places[owner]!.id) : style.driving;
          });
          spaceHues.set(compiled, (hues = { index, empty }));
        }
        return hues;
      };

      /** TASK-523 (street): per compiled city, each facility's index in the loaded city's counts
       * (-1: none), and the store's occupancy last set from a snapshot: a snapshot whose counts
       * match the drawn ones leaves the views and the store as they are. */
      const parkingIndices = new WeakMap<Session['compiled'], Int32Array>();
      const parkingIndicesOf = (session: Session) => {
        let indices = parkingIndices.get(session.compiled);
        if (!indices) {
          indices = Int32Array.from(
            session.compiled.parking,
            ({ id }) => session.loadedCompiled.index.parking.get(id) ?? -1,
          );
          parkingIndices.set(session.compiled, indices);
        }
        return indices;
      };
      let occupancySet: Record<string, number> | null = null;
      /** The compiled city `occupancySet` names its facilities from. */
      let occupancyCompiled: Session['compiled'] | null = null;
      let occupancyPending: Session | null = null;
      /** The store's occupancy, by facility id, from the latest counts; when the store holds the
       * one last set here, for the same city, the counts changed since and so does the record
       * (no comparison). */
      function setOccupancy(session: Session | null) {
        occupancyPending = null;
        if (!session || signal.aborted || getState().session !== session || !parkingCounts) return;
        if (parkingCounts === drawnParkingCounts && getState().parkingOccupancy === occupancySet)
          return;
        const counts = parkingCounts;
        const ours =
          getState().parkingOccupancy === occupancySet &&
          occupancyCompiled === session.compiled &&
          drawnParkingCounts !== null;
        drawnParkingCounts = counts;
        const occupancy: Record<string, number> = {};
        for (const facility of session.compiled.parking)
          occupancy[facility.id] = counts[facility.idx]!;
        const previous = getState().parkingOccupancy;
        if (
          ours ||
          Object.keys(previous).length !== Object.keys(occupancy).length ||
          Object.entries(occupancy).some(([id, count]) => previous[id] !== count)
        )
          setState({ parkingOccupancy: occupancy });
        occupancySet = getState().parkingOccupancy;
        occupancyCompiled = session.compiled;
      }

      let parkedPending: { session: Session; stock: ParkedCarsSnapshot } | null = null;
      function showParked(pending: typeof parkedPending) {
        parkedPending = null;
        if (!pending || signal.aborted || getState().session !== pending.session) return;
        const { session, stock } = pending;
        const { index, empty } = spaceHuesOf(session.loadedCompiled);
        for (let k = 0; k < index.length; k++) {
          const space = index[k]!,
            id = stock.id[space]!;
          stock.hues[space] = id ? (session.vehicleHues[id - 1] ?? style.driving) : empty[k]!;
        }
        setState({ parkedCars: stock });
        const displayed = remapParkedCars(stock, session.loadedCompiled, session.compiled);
        // TASK-523: the 2D map's only while it shows; it takes the latest on the way back.
        if (!active3D) view.setParkedCars(displayed);
        three?.setParkedCars(displayed);
      }

      async function pull(session: Session) {
        const snapshot = await session.engine.snapshot(debug.request(active3D));
        const current = getState();
        if (signal.aborted || current.session !== session || current.busy) return;
        latestSnapshot = snapshot;
        if (snapshot.parkedCars) {
          // TASK-523 (street): the parked cars after the next frame (the latest stock, should
          // two come first), so that a snapshot's moving and parked cars are not handled
          // between the same two frames.
          if (!parkedPending)
            requestAnimationFrame(() => setTimeout(() => showParked(parkedPending)));
          parkedPending = { session, stock: snapshot.parkedCars };
        }
        if (snapshot.parkingOccupancy) {
          const counts = snapshot.parkingOccupancy;
          const indices = parkingIndicesOf(session);
          const drawnCounts = parkingCounts;
          let changed = drawnCounts?.length !== indices.length;
          for (let k = 0; k < indices.length && !changed; k++)
            changed = drawnCounts![k] !== (indices[k]! < 0 ? 0 : counts[indices[k]!]!);
          if (changed) {
            parkingCounts = Array.from(indices, (index) => (index < 0 ? 0 : counts[index]!));
            view.setParkingOccupancy(parkingCounts);
            three?.setParkingOccupancy(parkingCounts);
          }
        }
        // TASK-523 (street): the store's occupancy after the next frame, as the parked cars.
        if (
          snapshot.parkingOccupancy &&
          (parkingCounts !== drawnParkingCounts || getState().parkingOccupancy !== occupancySet)
        ) {
          if (!occupancyPending)
            requestAnimationFrame(() => setTimeout(() => setOccupancy(occupancyPending)));
          occupancyPending = session;
        }
        if (snapshot.timeS !== snapshotTime && snapshot.roadSpeedRatio) {
          const ratios = snapshot.roadSpeedRatio;
          const shownRatios =
            session.compiled === session.loadedCompiled
              ? ratios
              : session.compiled.roads.map(({ id }) => {
                  const index = session.loadedCompiled.index.road.get(id);
                  return index === undefined ? NaN : ratios[index]!;
                });
          view.setHeat(shownRatios);
          three?.setSpeeds(shownRatios);
          view.setQueues(snapshotForMap(snapshot, session));
        }
        view.setSignalPreview(
          current.run?.stale ? null : session.loadedCompiled,
          snapshot.timeS,
          snapshot.signals,
        );
        if (snapshot.timeS !== snapshotTime) {
          const presentation = snapshotForMap(snapshot, session);
          const playbackSpeed = current.run?.status === 'playing' ? current.run.speed : 0;
          if (active3D && !building) three!.setSnapshot(presentation, playbackSpeed);
          else view.setSnapshot(presentation, playbackSpeed);
          if (window.cityflows) {
            drawnSnapshot = pausedSnapshot(
              snapshot,
              session.loadedCompiled,
              session.project.scenarios[0]!.simParams.laneChangeDurationS ??
                DEFAULT_SIM_PARAMS.laneChangeDurationS,
            );
          }
          const arrival = performance.now();
          if (playbackSpeed > 0 && snapshot.timeS > snapshotTime && arrival > snapshotArrival) {
            const rate = Math.min(
              playbackSpeed,
              (snapshot.timeS - snapshotTime) / ((arrival - snapshotArrival) / 1000),
            );
            snapshotRate = snapshotRate > 0 ? snapshotRate + 0.3 * (rate - snapshotRate) : rate;
          } else if (playbackSpeed === 0) snapshotRate = 0;
          snapshotArrival = arrival;
          if (!Number.isFinite(snapshotTime)) motion.reset();
          motion.arrive(snapshot.timeS, playbackSpeed > 0);
          snapshotTime = snapshot.timeS;
          snapshotAgeS = 0;
          lastFrame = performance.now();
        }
        const { selection, run } = current;
        if ((selection?.kind !== 'vehicle' && selection?.kind !== 'walker') || !run) return;
        if (
          selection === inspected &&
          run.timeS === inspectedTime &&
          current.personId === inspectedPersonId
        )
          return;
        inspected = selection;
        inspectedTime = run.timeS;
        const detail =
          selection.kind === 'vehicle'
            ? { vehicle: await session.engine.inspect(selection.id) }
            : { walker: await session.engine.inspectWalker(selection.id) };
        const personId =
          current.personId ?? ('walker' in detail ? detail.walker?.personId : null) ?? null;
        const person = personId ? await session.engine.inspectPerson(personId) : null;
        inspectedPersonId = personId;
        if (
          !signal.aborted &&
          getState().session === session &&
          getState().selection === selection &&
          getState().personId === current.personId
        ) {
          setState({ ...detail, personId, person });
        }
      }

      /** The 3D camera on opening 3D: the first 3D view of a session with a showcase camera opens
       * on it, any other on the 2D view's middle. */
      let aimed: Session['editor'] | null = null;
      function aim3D(session: Session) {
        const showcase = showcased !== session.editor ? showcase3D(session.project) : undefined;
        showcased = session.editor;
        if (!showcase) {
          const middle = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
          three!.setView(view.camera.screenToWorld(middle), view.camera.zoom);
          return;
        }
        three!.setView(
          showcase.centre,
          fittedZoom * showcase.scale,
          showcase.pitch,
          showcase.bearing,
        );
        // TASK-203: the same view, centred in the part of the map the panels leave visible.
        const { minX, minY, maxX, maxY } = area();
        three!.panScreen(
          showcase.centre,
          (minX + maxX - canvas.clientWidth) / 2,
          (minY + maxY - canvas.clientHeight) / 2,
        );
      }

      /** TASK-710: the 2D map's follow: the glide's lag (null before its first frame). */
      let following2D: { target: FollowTarget; lag: Vec2 | null; lastMs: number } | null = null;
      /** The followed vehicle as the last frame drew it. */
      let followDrawn: FollowPose | null = null;
      /** Pans the 2D map to keep `target` in the middle of the part the panels leave visible, at
       * its place in this frame (after `animateVehicles`), gliding there first. */
      function follow2D(target: FollowTarget, now: number): FollowPose | null {
        if (!following2D || !sameFollow(following2D.target, target))
          following2D = { target, lag: null, lastMs: now };
        const pose = view.followPose(target);
        if (!pose) return null;
        const dtS = Math.min(0.1, (now - following2D.lastMs) / 1000);
        following2D.lastMs = now;
        const { minX, minY, maxX, maxY } = visibleArea(canvas, getState().sheetHeight);
        const middle = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
        const centre = view.camera.screenToWorld(middle);
        let lag = following2D.lag;
        if (!lag) lag = { x: centre.x - pose.x, y: centre.y - pose.y };
        else {
          const left = glideLeft(dtS);
          lag =
            Math.hypot(lag.x, lag.y) * left < followSnapM
              ? { x: 0, y: 0 }
              : {
                  x: lag.x * left,
                  y: lag.y * left,
                };
        }
        following2D.lag = lag;
        const zoom = view.camera.zoom;
        const dx = (centre.x - pose.x - lag.x) * zoom,
          dy = (centre.y - pose.y - lag.y) * zoom;
        if (Math.hypot(dx, dy) > 1e-3) view.camera.pan(dx, dy);
        return pose;
      }
      /** The followed vehicle's name and speed for the panel, a few times a second, and the end of
       * the follow once the run no longer has it (checked against each new snapshot while the view
       * does not draw it). */
      let followShown = { at: -Infinity, speedMps: NaN, name: '' };
      let followChecked: VehicleSnapshot | null = null;
      function followCheck(
        session: Session,
        target: FollowTarget,
        pose: FollowPose | null,
        now: number,
      ) {
        if (pose && now - followShown.at >= 250) {
          // TASK-711: in its label's words (render/vehicle-describe.ts).
          const words = describeFollowed(target, session.loadedCompiled, session.project.city, {
            detail: getState().vehicle,
            snapshot: latestSnapshot,
          });
          followShown = { at: now, speedMps: pose.speedMps, name: words.name };
          const was = getState().followWords;
          if (!was || plainLabel(was) !== plainLabel(words) || was.more !== words.more)
            setState({ followWords: words });
          if (
            Math.abs((getState().followSpeed ?? NaN) - pose.speedMps) > 0.05 ||
            getState().followSpeed === null
          )
            setState({ followSpeed: pose.speedMps });
        }
        const snapshot = latestSnapshot;
        if (pose || !snapshot || snapshot === followChecked) return;
        followChecked = snapshot;
        const rail = session.loadedCompiled.rail;
        const present =
          target.kind === 'vehicle'
            ? snapshot.id.subarray(0, snapshot.count).includes(target.id)
            : target.kind === 'aircraft'
              ? !!snapshot.aircraft?.some((a) => a.id === target.id)
              : !!(
                  snapshot.rail?.trains ?? (rail ? plannedTrains(rail, snapshot.timeS).poses() : [])
                ).some((t) => t.id === target.id);
        if (present) return;
        const name =
          followShown.name ||
          describeFollowed(target, session.loadedCompiled, session.project.city).name;
        const end = (state?: string | null) => {
          if (sameFollow(followedOf(getState()), target))
            getState().stopFollow(followEndWords(name, target, state));
        };
        if (target.kind === 'vehicle')
          void session.engine.inspect(target.id).then((detail) => end(detail?.state));
        else end();
      }

      function frame(now: number) {
        animation = requestAnimationFrame(frame);
        if (!active3D) pointer.advance(now);
        const { session, selection, vehicle, walker, busy, preview } = getState();
        const elapsedS = Math.max(0, now - lastFrame) / 1000;
        lastFrame = now;
        const frameS = Math.max(0, now - lastMotionFrame) / 1000;
        lastMotionFrame = now;
        // TASK-198: a city being opened is drawn while its trips and engine load; its session
        // then keeps this drawing (same compiled city) and fits it again to the settled map.
        // TASK-529: it is drawn a few parts per frame (up to the third frame), its details once its
        // walk graph is compiled, and the frame goes no further until both are drawn.
        if (
          preview &&
          preview.compiled !== drawnPreview?.compiled &&
          build2D?.compiled !== preview.compiled
        ) {
          if (active3D) {
            active3D = false;
            view.setActive(true);
          }
          if (getState().layers !== drawnLayers) {
            view.setLayerVisibility(getState().layers);
            view.setTiles(getState().layers.basemap);
            drawnLayers = getState().layers;
          }
          view.setMapPalette(mapPalettes.light);
          view.setStatefulTrains(preview.project.scenarios[0]!.simParams.trains === 'stateful');
          const drawing = preview;
          build2D = {
            compiled: drawing.compiled,
            parts: view.buildCity(drawing.compiled, drawing.project.city, true),
            done: () => {
              pointer.reset();
              fitCity(view, area(), drawing);
              fitted['2d'] = cameraKey();
              fittedZoom = view.camera.zoom;
              requestAnimationFrame(() => performance.mark('cityflows:first-frame'));
              drawnPreview = drawing;
              drawn = null;
            },
          };
        }
        const walked = preview
          ? preview.complete && drawnPreview?.compiled === preview.compiled
          : !busy && !!session && drawnPreview?.compiled === session.compiled;
        if (!build2D && walked && detailed !== drawnPreview!.compiled) {
          detailed = drawnPreview!.compiled;
          build2D = {
            compiled: detailed,
            parts: view.buildDetails(),
            done: () => getState().previewShown(),
          };
        }
        if (build2D) {
          // Ends just before the third frame from this one's start, so no frame waits idle for it,
          // and runs 30 ms at least when this frame started late.
          const deadline = Math.max(now + 46, performance.now() + 30);
          let done = false;
          while (!done && performance.now() < deadline) done = !!build2D.parts.next().done;
          if (!done) return;
          const finished = build2D;
          build2D = null;
          finished.done();
          // The next frame starts the details (or draws the session): none of them in this one.
          return;
        }
        if (!session || busy) return;
        if (active3D && (shift3D.x || shift3D.y))
          three!.panScreen(three!.getView().centre, shift3D.x, shift3D.y);
        shift3D = { x: 0, y: 0 };
        if (coverCheck) {
          coverCheck = false;
          const before = shownArea;
          shownArea = visibleArea(canvas, getState().sheetHeight);
          const dx = (shownArea.minX + shownArea.maxX - before.minX - before.maxX) / 2,
            dy = (shownArea.minY + shownArea.maxY - before.minY - before.maxY) / 2;
          if ((dx || dy) && !fitRequested && !anchorOf(getState())) {
            const city = boundsOf(cityOutline(session).map(project));
            const inside = (area: Bounds, x = 0, y = 0) =>
              city.minX + x >= area.minX &&
              city.maxX + x <= area.maxX &&
              city.minY + y >= area.minY &&
              city.maxY + y <= area.maxY;
            if (isFitted() || (inside(before) && !inside(shownArea, dx, dy))) fitRequested = true;
            else if (active3D) three!.panScreen(three!.getView().centre, dx, dy);
            else view.camera.pan(dx, dy);
          }
        }
        if (revealCheck) {
          revealCheck = false;
          const { sheetHeight } = getState();
          const anchor = sheetHeight === null ? null : anchorOf(getState());
          const hidden = anchor && project(anchor).y > visibleArea(canvas, sheetHeight).maxY;
          if (hidden && !revealing) revealFrame = now;
          revealing = hidden ? anchor : null;
        }
        if (revealing) {
          const { minX, minY, maxX, maxY } = visibleArea(canvas, getState().sheetHeight);
          const to = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
          const at = project(revealing);
          const fraction = reducedMotion.matches ? 1 : 1 - Math.exp(-(now - revealFrame) / 65);
          revealFrame = now;
          const dx = to.x - at.x,
            dy = to.y - at.y;
          const arrived = Math.hypot(dx, dy) < 0.5;
          const step = arrived ? 1 : fraction;
          if (active3D) three!.panScreen(revealing, dx * step, dy * step);
          else view.camera.pan(dx * step, dy * step);
          if (arrived) revealing = null;
        }
        const layers = getState().layers;
        if (layers !== drawnLayers) {
          view.setLayerVisibility(layers);
          view.setTiles(layers.basemap);
          drawnLayers = layers;
        }
        // TASK-531: the interface's light or dark never changes the city; the light does.
        const lighting = useVisual.getState().visual;
        const origin = session.project.city.geo?.origin;
        const palette = mapPalettes.light;
        view.setMapPalette(palette);
        if (
          drawn?.compiled !== session.compiled ||
          drawn?.project.city.markingTheme !== session.project.city.markingTheme
        ) {
          view.setStatefulTrains(session.project.scenarios[0]!.simParams.trains === 'stateful');
          view.setCity(session.compiled, session.project.city);
          // The preview's trees, furniture and walk network, now that its walk graph is compiled.
          view.drawDetails();
          view.setDisconnected(
            session.diagnostics
              .filter(({ code }) => code === 'disconnected_component')
              .flatMap(({ refs }) => refs)
              .map((id) => session.compiled.index.lane.get(id as LaneId))
              .filter((index) => index !== undefined),
          );
          if (drawn?.editor !== session.editor) {
            pointer.reset();
            fitCity(view, area(), session);
            fitted['2d'] = cameraKey();
            fittedZoom = view.camera.zoom;
            if (active3D && !session.keepView) {
              three!.frame(cityOutline(session), area(), 55, 0);
              markFitted();
            }
          }
          drawn = session;
          drawnSelection = drawnRoute = drawnWalkerRoute = null;
          drawnRoads = null;
          snapshotTime = NaN;
          drawnSnapshot = null;
          parkingCounts = session.compiled.parking.map(
            ({ id }) => getState().parkingOccupancy[id] ?? 0,
          );
          view.setParkingOccupancy(parkingCounts);
          snapshotAgeS = 0;
          view.setParkedCars(
            remapParkedCars(getState().parkedCars, session.loadedCompiled, session.compiled),
          );
          drawnComparison = null;
        }
        // A phone sheet reports its height once it has settled (TASK-196): in the frame it opens
        // in, or while it is dragged, the fit waits for it rather than framing under it.
        if (
          fitRequested &&
          document.querySelectorAll('[data-sheet]').length <= Object.keys(getState().sheets).length
        ) {
          fitRequested = false;
          revealing = null;
          pointer.reset();
          // In 3D the city is fitted at the pitch and bearing the view has now.
          if (active3D) {
            const { pitch, bearing } = three!.getView();
            three!.frame(cityOutline(session), area(), pitch, bearing);
          } else fitCity(view, area(), session);
          markFitted();
        }
        if (motionGeometry !== session.loadedCompiled) {
          motionGeometry = session.loadedCompiled;
          snapshotTime = NaN;
          drawnSnapshot = null;
          snapshotAgeS = 0;
        }
        const want3D = getState().viewMode === '3d';
        // A failed 3D view is tried again when 3D is asked for again.
        if (!want3D && !getState().background3D) failed3D = null;
        const build3D =
          (want3D || getState().background3D) &&
          failed3D !== session.editor &&
          drawn3D?.editor !== session.editor;
        if (build3D && !three && !loading3D) void load3D();
        // TASK-529: a session's first 3D view is built a part at a time, as many parts per frame as
        // fit before the third frame, and shown once it is complete; the stage reports its parts.
        if (build3D && three) {
          if (building?.session.compiled !== session.compiled) {
            three.setMapPalette(palette);
            // The style and the view first: the build ends by building the style's extras around
            // the view and compiling the style's programs.
            three.setVisual(lighting, getState().run?.timeS ?? 0, origin);
            // A city that replaces another in place (TASK-548) keeps the camera.
            if (want3D && !session.keepView) {
              aim3D(session);
              aimed = session.editor;
            }
            three.statefulTrains = session.project.scenarios[0]!.simParams.trains === 'stateful';
            building = {
              session,
              parts: three.buildCity(session.compiled, session.project.city, layers.terrain, true),
              part: parts[0]!,
            };
          }
          // Shown in 3D while it builds: its stage (on its own after an open in 2D). A city that
          // replaces another in the 3D view (TASK-548) builds behind the city before instead.
          if (want3D && !active3D) getState().beginView3D();
          // As the 2D build's, leaving the map's own frame its time.
          const deadline = Math.max(now + 40, performance.now() + 25);
          let next: IteratorResult<string | undefined> | undefined;
          try {
            for (;;) {
              next = building.parts.next();
              if (!next.done && next.value) building.part = next.value;
              if (next.done || performance.now() >= deadline) break;
            }
          } catch (error) {
            building = null;
            failed3D = session.editor;
            getState().failStage('view3d', error);
          }
          if (building && next?.done) {
            building = null;
            if (!drawn3D) requestAnimationFrame(() => performance.mark('cityflows:first-frame-3d'));
            three.setParkingOccupancy(parkingCounts);
            three.setParkedCars(
              remapParkedCars(getState().parkedCars, session.loadedCompiled, session.compiled),
            );
            drawn3D = session;
            view3D.drawn = session.editor;
            snapshotTime = NaN;
            getState().finishStage('view3d');
          } else if (building) {
            const done = parts.indexOf(building.part);
            getState().stageProgress('view3d', {
              done,
              total: parts.length,
              detail: `${done} of ${parts.length} parts built; now ${building.part}`,
            });
          }
        }
        if (want3D !== active3D && (!want3D || (three && drawn3D?.editor === session.editor))) {
          pointer.reset();
          const middle = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
          // Aimed already where its build began (as it is shown).
          if (want3D && aimed !== session.editor) aim3D(session);
          aimed = null;
          if (!want3D) {
            // The parked cars snapshots brought while 3D showed (`pull`).
            view.setParkedCars(
              remapParkedCars(getState().parkedCars, session.loadedCompiled, session.compiled),
            );
            const { centre, zoom } = three!.getView();
            view.camera.zoomAt(middle, zoom / view.camera.zoom);
            const current = view.camera.screenToWorld(middle);
            view.camera.pan(
              (current.x - centre.x) * view.camera.zoom,
              (current.y - centre.y) * view.camera.zoom,
            );
          }
          active3D = want3D;
          revealCheck = true;
          view.setActive(!active3D);
          snapshotTime = NaN;
        }
        // TASK-548: while a session's 3D view builds, nothing else is asked of it and it draws
        // nothing: the canvas keeps the last frame (the city before) until the build is done. A
        // session that came in while the 3D view was up (an open no frame saw the 2D preview of,
        // or `replaceProject`) is drawn by its build alone: drawing it at once as well left the
        // build, and the open waiting for it, unfinished.
        const shown3D = active3D && !building;
        if (shown3D) three!.setMapPalette(palette);
        if (
          shown3D &&
          (drawn3D?.compiled !== session.compiled ||
            drawn3D?.project.city.markingTheme !== session.project.city.markingTheme)
        ) {
          three!.statefulTrains = session.project.scenarios[0]!.simParams.trains === 'stateful';
          three!.setCity(session.compiled, session.project.city, layers.terrain);
          view3D.drawn = session.editor;
          if (!drawn3D) requestAnimationFrame(() => performance.mark('cityflows:first-frame-3d'));
          three!.setParkingOccupancy(parkingCounts);
          three!.setParkedCars(
            remapParkedCars(getState().parkedCars, session.loadedCompiled, session.compiled),
          );
          drawn3D = session;
          snapshotTime = NaN;
        }
        // Edits change the displayed city; paths stay with the loaded run until restart.
        view.setVehicleGeometry(
          session.loadedCompiled,
          session.project.scenarios[0]!.simParams.laneChangeDurationS ??
            DEFAULT_SIM_PARAMS.laneChangeDurationS,
        );
        if (shown3D) {
          three!.setTerrain(layers.terrain);
          three!.setParkingStalls(layers.parkingStalls);
          three!.setParkedCarsVisible(layers.parkedCars);
          three!.setVehicleGeometry(
            session.loadedCompiled,
            session.project.scenarios[0]!.simParams.laneChangeDurationS ??
              DEFAULT_SIM_PARAMS.laneChangeDurationS,
          );
          three!.setSelection(selection);
          three!.setBelowGround(getState().belowGround);
          three!.setPlaces(layers.places);
          three!.setLabels(labelLayersOf(layers));
          three!.setBoundary(layers.boundary);
          three!.setCallouts(layers.callouts);
          three!.setOverlays(layers);
          three!.setParkingVisible(layers.parkingOccupancy);
          three!.setColourVehiclesByClass(layers.vehicleClasses);
          three!.setSurroundings(layers.context, getState().buildings);
          three!.setRail(layers.rail);
          three!.setBusStops(layers.busStops);
          three!.setOverheadLines(layers.overheadLines);
          three!.setBuildingDetails(layers.buildingDetails);
          three!.setTrees(layers.trees, layers.streetTrees);
          three!.setWalkLayers(layers.sidewalks, layers.footways);
          three!.setStreet(layers.streetLights, layers.signs, layers.curbs, layers.markings);
          three!.setTiles(layers.basemap);
          three!.setPedestrians(layers.pedestrians);
          three!.setSignals(
            getState().run?.timeS ?? 0,
            getState().run?.stale ? null : session.loadedCompiled,
          );
        }
        // TASK-163, TASK-341: view-only lighting and quality, from their own per-viewer store.
        // Plan v2 step 7: the data overlays colour the white model.
        if (shown3D)
          three!.setVisual(
            modelOverlays.some((key) => layers[key]) ? whiteModel(lighting) : lighting,
            getState().run?.timeS ?? 0,
            origin,
          );
        else if (!active3D) view.setLighting(lighting, getState().run?.timeS ?? 0, origin);
        if (selection !== drawnSelection) {
          view.setSelection(selection);
          drawnSelection = selection;
        }
        const { selectedRoads } = getState();
        if (selectedRoads !== drawnRoads) {
          view.setMultiSelection(
            selectedRoads
              .map((id) => session.compiled.index.road.get(id)!)
              .filter((index) => index !== undefined),
          );
          drawnRoads = selectedRoads;
        }
        if (getState().comparison !== drawnComparison) {
          drawnComparison = getState().comparison;
          view.setDifference(drawnComparison?.roads ?? null);
        }
        const route = vehicle?.route ?? null;
        if (route !== drawnRoute) {
          view.setRouteOverlay(route && routeForMap(route, session));
          drawnRoute = route;
        }
        const walkerRoute = walker?.route?.links ?? null;
        if (walkerRoute !== drawnWalkerRoute) {
          view.setWalkerRoute(walkerRoute && walkLinksForMap(walkerRoute, session));
          drawnWalkerRoute = walkerRoute;
        }
        const run = getState().run;
        if (run?.status === 'playing') {
          // At the speed reached, not the one chosen, and no further than about a second of
          // the run past the last snapshot (a worker stalled for a moment holds them there).
          const rate = snapshotRate > 0 ? Math.min(snapshotRate, run.speed) : run.speed;
          snapshotAgeS = Math.min(snapshotAgeS + elapsedS * rate, Math.max(1, 1.5 * rate));
          motion.advance(frameS, rate);
        } else {
          // Measured afresh after a pause: its wall time brought no simulated time.
          snapshotAgeS = snapshotRate = 0;
          snapshotArrival = NaN;
          motion.stop();
        }
        // Road vehicles and trains (on the timetable) are drawn where they are at the shown
        // moment, each frame; aircraft and airside vehicles are carried on from the newest
        // snapshot (`snapshotAgeS`).
        const motionTimeS =
          Number.isFinite(snapshotTime) && Number.isFinite(motion.shownS)
            ? motion.shownS
            : Number.isFinite(snapshotTime)
              ? snapshotTime
              : (run?.timeS ?? 0);
        // TASK-710 (TASK-301): the camera follows the selected vehicle.
        const followed = followedOf(getState());
        if (shown3D) three!.follow(followed, getState().followChase);
        const playing = run?.status === 'playing';
        if (shown3D || !active3D) debug.prepare(view, three, active3D);
        if (shown3D) three!.render(snapshotAgeS, run?.timeS ?? 0, playing, motionTimeS);
        else if (!active3D) view.animateVehicles(snapshotAgeS, playing, motionTimeS);
        if (followed && (shown3D || !active3D)) {
          if (shown3D) following2D = null;
          const pose = shown3D ? three!.followPose : follow2D(followed, now);
          followDrawn = pose;
          if (shown3D && three!.takeFollowLeft()) getState().stopFollow();
          else followCheck(session, followed, pose, now);
        } else following2D = followDrawn = null;
        // Plan v2 step 5: the callouts follow their places with the camera just drawn.
        if (shown3D)
          callouts.update(three!.callouts, three!.calloutVersion, (spot) =>
            three!.spotToScreen(spot),
          );
        else callouts.clear();
        // Plan v2 step 7: the parking overlay's counts over their garages and lots.
        if (shown3D && getState().layers.parkingOverlay)
          parkingChips.update(three!.parkingSpots, parkingCounts, (spot) =>
            three!.spotToScreen(spot),
          );
        else parkingChips.clear();
        // TASK-711: the vehicle labels on the frame just drawn, clear of the names placed for it.
        const labelKinds = shownVehicleLabels(getState().layers);
        const labelView = shown3D ? '3d' : !active3D ? '2d' : null;
        if (labelView !== vehicleLabelsIn || !labelKinds.size) vehicleLayout.clear();
        vehicleLabelsIn = labelView;
        const labelsStart = performance.now();
        if (labelKinds.size && labelView)
          vehicleLabels.update(
            vehicleLayout.place(
              labelView === '3d'
                ? three!.vehicleLabelAnchors(labelKinds, now)
                : view.vehicleLabelAnchors(labelKinds),
              labelView === '3d' ? three!.vehicleLabelObstacles() : view.vehicleLabelObstacles(),
              { width: canvas.clientWidth, height: canvas.clientHeight },
              now,
              labelView === '3d' && three!.cameraHeld,
            ),
          );
        else vehicleLabels.clear();
        // Test builds: the labels' own work a frame, a moving mean in milliseconds.
        if (import.meta.env.MODE === 'test') {
          vehicleLabelMs += (performance.now() - labelsStart - vehicleLabelMs) * 0.05;
          vehicleLabelsRef.current!.dataset.ms = vehicleLabelMs.toFixed(3);
        }
        // TASK-523: about twelve snapshots a second at most. The worker answers between steps
        // now, and each answer takes its time from the stepping; the motion in between is
        // carried on at the speed the snapshots show.
        if (!pulling && failed !== session && now - pullStarted >= pullIntervalMs) {
          pulling = true;
          pullStarted = now;
          void pull(session)
            .catch((error: unknown) => {
              if (signal.aborted || getState().session !== session) return;
              failed = session;
              getState().reportError(error);
            })
            .finally(() => {
              pulling = false;
            });
        }
        if (shown3D || !active3D)
          debug.draw(view, three, active3D, session, latestSnapshot, selection, now);
      }

      const tools = {
        select: createSelectTool(view),
        road: createDrawRoadTool(view, () => getState().roadOptions),
        place: createPlacePaintTool(
          view,
          () => getState().placeKind,
          (placeHint) => setState({ placeHint }),
        ),
        ramp: createRampTool(view),
        roundabout: createRoundaboutTool(view),
        airside: createAirsideTool(view, () => getState().airsideOptions),
        transit: createTransitTool(view),
      };
      const pointer = bindPointer(
        canvas,
        view,
        signal,
        () => {
          const { session, busy } = getState();
          return (
            getState().viewMode === '2d' &&
            !busy &&
            session !== null &&
            session.compiled === drawn?.compiled &&
            !document.querySelector('dialog[open]')
          );
        },
        () => tools[getState().tool],
        // TASK-710: a pan takes the map from the followed vehicle.
        () => {
          if (followedOf(getState())) getState().stopFollow();
        },
      );
      const unsubscribe = useAppStore.subscribe((state, previous) => {
        if (
          state.sheetHeight !== previous.sheetHeight ||
          (state.selection !== previous.selection &&
            JSON.stringify(state.selection) !== JSON.stringify(previous.selection))
        )
          revealCheck = true;
        if (state.sheetHeight !== previous.sheetHeight) coverCheck = true;
        if (state.fitRequest !== previous.fitRequest) fitRequested = true;
        if (
          state.viewMode !== previous.viewMode ||
          state.tool !== previous.tool ||
          state.session?.editor !== previous.session?.editor
        ) {
          pointer.reset();
          tools[previous.tool].cancel();
          view.setEditOverlay(null);
        }
        if (
          state.tool !== previous.tool ||
          state.selection !== previous.selection ||
          state.transitDraft !== previous.transitDraft ||
          state.transitOptions !== previous.transitOptions ||
          state.session?.compiled !== previous.session?.compiled
        )
          tools[state.tool].refresh();
      });
      signal.addEventListener('abort', unsubscribe, { once: true });
      let down: Vec2 | null = null;
      canvas3D.addEventListener(
        'pointerdown',
        (event) => {
          if (event.button === 0) down = { x: event.clientX, y: event.clientY };
        },
        { signal },
      );
      canvas3D.addEventListener(
        'pointerup',
        (event) => {
          if (
            !down ||
            !active3D ||
            Math.hypot(event.clientX - down.x, event.clientY - down.y) > 3
          ) {
            down = null;
            return;
          }
          down = null;
          const rect = canvas3D.getBoundingClientRect();
          const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
          const hit = three!.pick(screen.x, screen.y);
          getState().select(
            hit?.kind === 'aircraft'
              ? hit
              : (pickUnusedStop(screen, (p) => three!.worldToScreen(p), true) ??
                  pickStand(screen, (p) => three!.worldToScreen(p)) ??
                  hit),
          );
        },
        { signal },
      );
      animation = requestAnimationFrame(frame);
    }

    void mount().catch((error: unknown) => {
      if (!signal.aborted) getState().reportError(error);
    });
    return () => {
      controller.abort();
      cancelAnimationFrame(animation);
      scene?.destroy();
      three?.destroy();
      if (view3D.scene === three) {
        view3D.scene = null;
        view3D.drawn = null;
      }
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{ visibility: mode === '3d' ? 'hidden' : 'visible' }}
        aria-hidden={mode === '3d'}
        data-view="2d"
        tabIndex={mode === '2d' ? 0 : -1}
        className={`map${tool !== 'select' ? ' drawing' : ''}`}
        aria-label="City map"
      />
      <canvas
        ref={canvas3DRef}
        className="map"
        aria-label="3D city view"
        aria-hidden={mode !== '3d'}
        tabIndex={mode === '3d' ? 0 : -1}
        style={{ position: 'absolute', inset: 0, visibility: mode === '3d' ? 'visible' : 'hidden' }}
      />
      <div ref={parkingRef} className="map-parking-chips" hidden={mode !== '3d'} />
      <div ref={calloutsRef} className="map-callouts" hidden={mode !== '3d'} />
      <div ref={vehicleLabelsRef} className="map-vehicle-labels" />
    </>
  );
}
