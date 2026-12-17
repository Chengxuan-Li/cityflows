import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Vec2 } from '../../geo/vec2';
import { view3D } from '../view3d';
import type { Picked, Shapes } from './plan';
import type { Layer } from './settings';

// TASK-556: the plan drawn over the 3D view: streets, block lot lines, plots, footprints, parking
// and greenery as outlines on a canvas above the map, projected through the scene's camera
// whenever the view moves. It takes no pointer events (the map keeps its controls); a click
// that does not drag picks the footprint or plot under it.

const STYLE: Record<Layer, { stroke: string; fill?: string; width: number }> = {
  streets: { stroke: 'rgba(214, 93, 48, 0.95)', width: 2 },
  blocks: { stroke: 'rgba(40, 110, 200, 0.95)', width: 1.5 },
  plots: { stroke: 'rgba(236, 160, 40, 0.95)', width: 1 },
  footprints: { stroke: 'rgba(20, 20, 24, 0.9)', fill: 'rgba(255, 255, 255, 0.18)', width: 1.2 },
  parking: { stroke: 'rgba(120, 90, 200, 0.95)', fill: 'rgba(120, 90, 200, 0.18)', width: 1.5 },
  greenery: { stroke: 'rgba(40, 150, 60, 0.95)', fill: 'rgba(40, 150, 60, 0.15)', width: 1.2 },
};

function inside(p: Vec2, ring: Vec2[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!,
      b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      hit = !hit;
  }
  return hit;
}

const area = (r: Vec2[]) =>
  Math.abs(
    r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0),
  ) / 2;

export function PlanOverlay({
  shapes,
  layers,
  selected,
  onPick,
}: {
  shapes: Shapes | null;
  layers: Record<Layer, boolean>;
  selected: Picked;
  onPick: (picked: Picked) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef({ shapes, layers, selected, onPick, key: '' });
  // The drawing loop reads the latest inputs; a change of any redraws (the key is cleared).
  useLayoutEffect(() => {
    state.current = { shapes, layers, selected, onPick, key: '' };
  });

  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const el = canvas.current,
        scene = view3D.scene;
      const { shapes, layers, selected } = state.current;
      if (!el || !scene) return;
      const ratio = devicePixelRatio || 1;
      const w = el.clientWidth,
        h = el.clientHeight;
      // Redrawn only when the view, the size or the inputs change.
      const a = scene.worldToScreen({ x: 0, y: 0 }, 0),
        b = scene.worldToScreen({ x: 100, y: 100 }, 30);
      const key = `${w}x${h}:${a.x},${a.y},${b.x},${b.y}`;
      if (key === state.current.key) return;
      state.current.key = key;
      if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
        el.width = Math.round(w * ratio);
        el.height = Math.round(h * ratio);
      }
      const ctx = el.getContext('2d')!;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!shapes) return;
      const screen = (p: Vec2, heightM = 0.3) => scene.worldToScreen(p, heightM);
      const path = (r: Vec2[], close: boolean, heightM?: number) => {
        ctx.beginPath();
        r.forEach((p, i) => {
          const s = screen(p, heightM);
          if (i) ctx.lineTo(s.x, s.y);
          else ctx.moveTo(s.x, s.y);
        });
        if (close) ctx.closePath();
      };
      const stroke = (layer: Layer, rings: Vec2[][], close = true) => {
        if (!layers[layer]) return;
        const s = STYLE[layer];
        ctx.strokeStyle = s.stroke;
        ctx.lineWidth = s.width;
        for (const r of rings) {
          path(r, close);
          if (s.fill && close) {
            ctx.fillStyle = s.fill;
            ctx.fill();
          }
          ctx.stroke();
        }
      };
      stroke('greenery', shapes.greens);
      if (layers.greenery) {
        ctx.fillStyle = STYLE.greenery.stroke;
        for (const t of shapes.trees) {
          const s = screen(t);
          ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);
        }
      }
      stroke('blocks', shapes.lots);
      stroke(
        'plots',
        shapes.plots.map((p) => p.ring),
      );
      stroke('parking', shapes.parking);
      stroke(
        'footprints',
        shapes.buildings.map((b) => b.ring),
      );
      stroke('streets', shapes.streets, false);
      const accent =
        getComputedStyle(el).getPropertyValue('--ui-accent').trim() || 'rgb(0, 120, 255)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3;
      if (selected?.kind === 'plot') {
        const p = shapes.plots.find((x) => x.id === selected.id);
        if (p) {
          path(p.ring, true);
          ctx.stroke();
        }
      }
      if (selected?.kind === 'building') {
        const b = shapes.buildings.find((x) => x.id === selected.id);
        if (b) {
          path(b.ring, true, b.heightM);
          ctx.stroke();
          path(b.ring, true);
          ctx.stroke();
        }
      }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  // A click without a drag picks: a footprint under it (its roof, then its ground), else a plot.
  useEffect(() => {
    const el = canvas.current?.parentElement;
    if (!el) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      const start = down;
      down = null;
      const { shapes, onPick } = state.current;
      const scene = view3D.scene;
      if (!start || !shapes || !scene || !canvas.current) return;
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 4) return;
      if (!(e.target instanceof HTMLCanvasElement)) return;
      const box = canvas.current.getBoundingClientRect();
      const p = { x: e.clientX - box.left, y: e.clientY - box.top };
      const project = (r: Vec2[], h: number) => r.map((q) => scene.worldToScreen(q, h));
      let best: { picked: Picked; size: number } | null = null;
      for (const b of shapes.buildings)
        for (const h of [b.heightM, 0.3]) {
          const r = project(b.ring, h);
          if (inside(p, r) && (!best || area(r) < best.size))
            best = { picked: { kind: 'building', id: b.id }, size: area(r) };
        }
      if (!best)
        for (const plot of shapes.plots) {
          const r = project(plot.ring, 0.3);
          if (inside(p, r) && (!best || area(r) < best.size))
            best = { picked: { kind: 'plot', id: plot.id }, size: area(r) };
        }
      onPick(best?.picked ?? null);
    };
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointerup', onUp, true);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointerup', onUp, true);
    };
  }, []);

  return <canvas ref={canvas} className="genlab-overlay" aria-hidden="true" />;
}
