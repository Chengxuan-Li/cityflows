import type { Vec2 } from '../geo/vec2';
import type { CompiledCity } from '../network';
import type { DebugProjector } from '../render/debug-canvas';
import { cellExtent, demoLayer, heldCellsLayout, type DebugItem } from '../render/debug-geometry';
import {
  DEMO_CUTOFF_M,
  activateCells,
  cellsInNearZone,
  demoBounds,
  demoFootprint,
  tourFor,
  tourPose,
  type DemoCameraPose,
} from '../render/demo-camera';

const MIN_HEIGHT_M = 30;
const MAX_HEIGHT_M = 12_000;
/** The heading handle's distance from the camera's icon, px. */
const KNOB_PX = 46;

/**
 * Traffic cells, the demo camera on the page (note section 20): its tour or the pose the owner
 * gave it by hand, the cells it activates, its layer on the cells map, the snapshots' view and
 * cells for the puppets, and its handles (the icon to drag, a heading handle, a height slider and
 * Resume tour). Display state only: the owner's own view never reaches it, and it reaches the run
 * only as the snapshots' read-only view and puppet cells.
 */
export function createDemoCamera(beside: HTMLCanvasElement) {
  const startedMs = performance.now();
  let manual: DemoCameraPose | null = null;
  /** The owner's view follows the touring camera until the owner pans or zooms it. */
  let follow = true;
  let pose: DemoCameraPose = tourPose(0);
  let activated: number[] = [];
  const lastInMs = new Map<number, number>();
  let tour: ReturnType<typeof tourFor> | null = null;
  let tourOf: CompiledCity | null = null;
  let hulls: { key: string; polygons: Vec2[][] } | null = null;
  /** The last view's screen mapping, for dragging: world to screen and back (affine). */
  let toScreen: ((p: Vec2) => Vec2) | null = null;
  let toWorld: ((p: Vec2) => Vec2) | null = null;

  const parent = beside.parentElement!;
  const element = (tag: string, style: Partial<CSSStyleDeclaration>, label: string) => {
    const node = document.createElement(tag);
    Object.assign(node.style, style);
    node.setAttribute('aria-label', label);
    node.title = label;
    parent.append(node);
    return node;
  };
  const icon = element(
    'div',
    {
      position: 'absolute',
      width: '22px',
      height: '22px',
      borderRadius: '50%',
      background: '#1f4e9c',
      border: '3px solid #ffffff',
      boxShadow: '0 1px 4px rgba(0,0,0,0.45)',
      cursor: 'grab',
      zIndex: '6',
      touchAction: 'none',
    },
    'Demo camera: drag to move it',
  );
  icon.setAttribute('role', 'button');
  const knob = element(
    'div',
    {
      position: 'absolute',
      width: '12px',
      height: '12px',
      borderRadius: '50%',
      background: '#ffffff',
      border: '3px solid #1f4e9c',
      cursor: 'crosshair',
      zIndex: '6',
      touchAction: 'none',
    },
    'Demo camera heading: drag to turn it',
  );
  knob.setAttribute('role', 'button');
  const panel = element(
    'div',
    {
      position: 'absolute',
      left: '50%',
      bottom: '44px',
      transform: 'translateX(-50%)',
      display: 'flex',
      gap: '10px',
      alignItems: 'center',
      padding: '6px 10px',
      background: 'rgba(255,255,255,0.94)',
      border: '1px solid #c8c8c8',
      borderRadius: '6px',
      font: '12px Arimo, sans-serif',
      zIndex: '6',
    },
    'Demo camera controls',
  );
  const caption = document.createElement('span');
  caption.textContent = 'Demo camera height';
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1000';
  slider.setAttribute('aria-label', 'Demo camera height');
  const readout = document.createElement('span');
  readout.style.minWidth = '64px';
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.textContent = 'Resume tour';
  const followLabel = document.createElement('label');
  followLabel.style.display = 'flex';
  followLabel.style.gap = '4px';
  followLabel.style.alignItems = 'center';
  const followBox = document.createElement('input');
  followBox.type = 'checkbox';
  followBox.checked = follow;
  followBox.setAttribute('aria-label', 'My view follows the demo camera');
  followLabel.append(followBox, 'My view follows');
  panel.append(caption, slider, readout, resume, followLabel);
  const setFollow = (on: boolean) => {
    follow = on;
    followBox.checked = on;
  };
  followBox.addEventListener('change', () => setFollow(followBox.checked));
  // The owner's own pan or zoom on the map ends the following (the camera's handles are not on
  // the canvas, so dragging them does not).
  const stopFollowing = () => setFollow(false);
  beside.addEventListener('wheel', stopFollowing, { passive: true });
  beside.addEventListener('pointerdown', stopFollowing);

  const sliderOf = (heightM: number) =>
    Math.round((1000 * Math.log(heightM / MIN_HEIGHT_M)) / Math.log(MAX_HEIGHT_M / MIN_HEIGHT_M));
  const heightOf = (value: number) =>
    MIN_HEIGHT_M * (MAX_HEIGHT_M / MIN_HEIGHT_M) ** (value / 1000);
  const takeOver = () => (manual ??= { ...pose });

  slider.addEventListener('input', () => {
    takeOver().heightM = heightOf(Number(slider.value));
  });
  resume.addEventListener('click', () => {
    manual = null;
    setFollow(true);
  });
  const local = (event: PointerEvent): Vec2 => {
    const box = beside.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const drag = (handle: HTMLElement, onMove: (screen: Vec2) => void) => {
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);
      takeOver();
      const moveTo = (e: PointerEvent) => onMove(local(e));
      const end = () => {
        handle.removeEventListener('pointermove', moveTo);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
      };
      handle.addEventListener('pointermove', moveTo);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  };
  drag(icon, (screen) => {
    if (!toWorld || !manual) return;
    const p = toWorld(screen);
    manual.x = p.x;
    manual.y = p.y;
  });
  drag(knob, (screen) => {
    if (!toScreen || !toWorld || !manual) return;
    const at = toWorld(screen);
    const dx = at.x - manual.x,
      dy = at.y - manual.y;
    if (dx || dy) manual.headingDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  });

  /** The cells' hulls as polygons, by cell, for the layout the cells map holds. */
  function polygons(city: CompiledCity) {
    const layout = heldCellsLayout();
    if (!layout || layout.cellOfRoad.length !== city.roads.length) return null;
    const key = `${layout.id}:${city.roads.length}`;
    if (hulls?.key !== key)
      hulls = {
        key,
        polygons: cellExtent(city, layout).hull.map((ring) => ring.map((n) => city.nodes[n]!.pos)),
      };
    return hulls.polygons;
  }

  if (window.cityflows)
    window.cityflows.setDemoCamera = (next) => {
      manual = next && { ...next };
    };

  return {
    /** The pose, activation and handles for this frame. */
    update(nowMs: number, city: CompiledCity, projector: DebugProjector) {
      if (tourOf !== city) {
        tourOf = city;
        const xs = city.nodes.map((n) => n.pos.x),
          ys = city.nodes.map((n) => n.pos.y);
        tour = tourFor({
          minX: Math.min(...xs),
          minY: Math.min(...ys),
          maxX: Math.max(...xs),
          maxY: Math.max(...ys),
        });
      }
      pose = manual ?? tourPose((nowMs - startedMs) / 1000, tour!);
      const shapes = polygons(city);
      activated = activateCells(
        lastInMs,
        shapes ? cellsInNearZone(pose, shapes) : [],
        nowMs,
        pose.heightM >= DEMO_CUTOFF_M,
      );
      // The view's mapping, from three points (the 2D map: affine).
      const out = new Float64Array(2);
      const project = (x: number, y: number): Vec2 => {
        projector.project(x, y, 0, out);
        return { x: out[0]!, y: out[1]! };
      };
      const o = project(0, 0),
        ex = project(1, 0),
        ey = project(0, 1);
      const a = ex.x - o.x,
        b = ey.x - o.x,
        c = ex.y - o.y,
        d = ey.y - o.y;
      const det = a * d - b * c;
      toScreen = (p) => ({ x: o.x + a * p.x + b * p.y, y: o.y + c * p.x + d * p.y });
      toWorld = det
        ? (s) => {
            const u = s.x - o.x,
              v = s.y - o.y;
            return { x: (d * u - b * v) / det, y: (a * v - c * u) / det };
          }
        : null;
      const box = beside.getBoundingClientRect(),
        host = parent.getBoundingClientRect();
      const offset = { x: box.left - host.left, y: box.top - host.top };
      const at = toScreen(pose);
      icon.style.left = `${offset.x + at.x - 14}px`;
      icon.style.top = `${offset.y + at.y - 14}px`;
      const ahead = toScreen({
        x: pose.x + Math.sin((pose.headingDeg * Math.PI) / 180),
        y: pose.y - Math.cos((pose.headingDeg * Math.PI) / 180),
      });
      const length = Math.hypot(ahead.x - at.x, ahead.y - at.y) || 1;
      knob.style.left = `${offset.x + at.x + ((ahead.x - at.x) / length) * KNOB_PX - 9}px`;
      knob.style.top = `${offset.y + at.y + ((ahead.y - at.y) / length) * KNOB_PX - 9}px`;
      if (document.activeElement !== slider) slider.value = String(sliderOf(pose.heightM));
      readout.textContent = `${Math.round(pose.heightM).toLocaleString('en')} m`;
      resume.disabled = !manual;
    },
    pose: () => pose,
    touring: () => !manual,
    activated: () => activated,
    /** The snapshots' view: the camera's footprint. */
    view: () => demoBounds(pose),
    /** What the owner's view should frame this frame: the footprint while the camera tours and
     *  the owner lets the view follow, else null. Display only (the owner's view reaches nothing
     *  of the run while the demo camera runs). */
    followBounds: () => (follow && !manual ? demoBounds(pose) : null),
    /** The camera's layer on the cells map, keyed by what it is drawn from. */
    layer(city: CompiledCity, heights: Parameters<typeof demoLayer>[5]) {
      const footprint = demoFootprint(pose);
      const headingEnd = {
        x: pose.x + Math.sin((pose.headingDeg * Math.PI) / 180) * Math.max(60, pose.heightM * 0.4),
        y: pose.y - Math.cos((pose.headingDeg * Math.PI) / 180) * Math.max(60, pose.heightM * 0.4),
      };
      const items: DebugItem[] = demoLayer(city, activated, footprint, pose, headingEnd, heights);
      return { key: `${JSON.stringify(pose)}:${activated.join()}`, items };
    },
    destroy() {
      if (window.cityflows) delete window.cityflows.setDemoCamera;
      beside.removeEventListener('wheel', stopFollowing);
      beside.removeEventListener('pointerdown', stopFollowing);
      icon.remove();
      knob.remove();
      panel.remove();
    },
  };
}
export type DemoCamera = ReturnType<typeof createDemoCamera>;
