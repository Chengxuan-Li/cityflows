import type { Vec2 } from '../geo/vec2';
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
 * Tiled region, phase B: the demo camera on the tiled page, as `src/ui/demo-camera-control.ts`
 * has it on the cells map (the tour, the icon to drag, the heading handle, the height slider,
 * Resume tour, the owner's view following), with the cells' hulls from the core in place of the
 * compiled city's. Display only: it never reaches the traffic's worker.
 */
export function createTiledDemoCamera(
  canvas: HTMLCanvasElement,
  hulls: readonly (readonly Vec2[])[],
  extent: { minX: number; minY: number; maxX: number; maxY: number },
) {
  const startedMs = performance.now();
  const tour = tourFor(extent);
  let manual: DemoCameraPose | null = null;
  let follow = true;
  let pose: DemoCameraPose = tourPose(0, tour);
  let activated: number[] = [];
  const lastInMs = new Map<number, number>();
  let toWorld: ((p: Vec2) => Vec2) | null = null;

  const parent = canvas.parentElement!;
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
      bottom: '16px',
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
  Object.assign(followLabel.style, { display: 'flex', gap: '4px', alignItems: 'center' });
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
  // The owner's own pan or zoom ends the following (the camera's handles are not on the canvas).
  const stopFollowing = () => setFollow(false);
  canvas.addEventListener('wheel', stopFollowing, { passive: true });
  canvas.addEventListener('pointerdown', stopFollowing);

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
    const box = canvas.getBoundingClientRect();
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
    if (!toWorld || !manual) return;
    const at = toWorld(screen);
    const dx = at.x - manual.x,
      dy = at.y - manual.y;
    if (dx || dy) manual.headingDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  });

  return {
    /** The pose, the activated cells and the handles for this frame. */
    update(nowMs: number, view: { toScreen: (p: Vec2) => Vec2; toWorld: (p: Vec2) => Vec2 }) {
      pose = manual ?? tourPose((nowMs - startedMs) / 1000, tour);
      activated = activateCells(
        lastInMs,
        cellsInNearZone(pose, hulls),
        nowMs,
        pose.heightM >= DEMO_CUTOFF_M,
      );
      toWorld = view.toWorld;
      const at = view.toScreen(pose);
      icon.style.left = `${at.x - 14}px`;
      icon.style.top = `${at.y - 14}px`;
      const rad = (pose.headingDeg * Math.PI) / 180;
      const ahead = view.toScreen({ x: pose.x + Math.sin(rad), y: pose.y - Math.cos(rad) });
      const length = Math.hypot(ahead.x - at.x, ahead.y - at.y) || 1;
      knob.style.left = `${at.x + ((ahead.x - at.x) / length) * KNOB_PX - 9}px`;
      knob.style.top = `${at.y + ((ahead.y - at.y) / length) * KNOB_PX - 9}px`;
      if (document.activeElement !== slider) slider.value = String(sliderOf(pose.heightM));
      readout.textContent = `${Math.round(pose.heightM).toLocaleString('en')} m`;
      resume.disabled = !manual;
    },
    pose: () => pose,
    touring: () => !manual,
    activated: () => activated,
    footprint: () => demoFootprint(pose),
    /** What the owner's view frames: the footprint while the camera tours and the view follows. */
    followBounds: () => (follow && !manual ? demoBounds(pose) : null),
    /** A pose given by a script (null: back to the tour). */
    set(next: DemoCameraPose | null) {
      manual = next && { ...next };
      if (!next) setFollow(true);
    },
    stopFollowing,
    destroy() {
      canvas.removeEventListener('wheel', stopFollowing);
      canvas.removeEventListener('pointerdown', stopFollowing);
      icon.remove();
      knob.remove();
      panel.remove();
    },
  };
}
export type TiledDemoCamera = ReturnType<typeof createTiledDemoCamera>;
