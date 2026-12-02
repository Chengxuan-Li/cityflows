import { useEffect, useRef } from 'react';
import type { StreetPlan, WayClass } from '../../citygen/streets';

const widths: Record<WayClass, number> = { arterial: 3, collector: 2, local: 1, ring: 2 };

/** TASK-464: the street skeleton of a plan and its river on a canvas, before anything is imported. */
export function PlanPreview({ plan, label }: { plan: StreetPlan; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current!;
    function draw() {
      const ratio = window.devicePixelRatio || 1;
      const { width, height } = element.getBoundingClientRect();
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const context = element.getContext('2d')!;
      const style = getComputedStyle(element);
      const major = style.getPropertyValue('--label').trim();
      const minor = style.getPropertyValue('--label-secondary').trim();
      const water = style.getPropertyValue('--preview-water').trim();
      const { west, south, east, north } = plan.bounds;
      const scale = Math.min(width / (east - west), height / (north - south));
      const offsetX = (width - (east - west) * scale) / 2;
      const offsetY = (height - (north - south) * scale) / 2;
      const nodes = new Map(plan.nodes.map((node) => [node.id, node]));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      // The city ends at the bounds; the arterials' runs past them become gateways.
      context.beginPath();
      context.rect(offsetX, offsetY, (east - west) * scale, (north - south) * scale);
      context.clip();
      const point = (id: number) => {
        const node = nodes.get(id)!;
        return [offsetX + (node.x - west) * scale, offsetY + (north - node.y) * scale] as const;
      };
      // The river's water under the streets; bridges draw over it.
      context.fillStyle = water;
      context.beginPath();
      for (const way of plan.ways) {
        if (way.class !== 'area') continue;
        way.nodes.forEach((id, index) => {
          const [x, y] = point(id);
          if (index === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        });
        context.closePath();
      }
      context.fill();
      context.lineCap = 'round';
      context.lineJoin = 'round';
      // Local streets first, so the major ones draw over their crossings.
      const order: WayClass[] = ['local', 'collector', 'ring', 'arterial'];
      for (const kind of order) {
        context.strokeStyle = kind === 'local' ? minor : major;
        context.lineWidth = widths[kind];
        context.beginPath();
        for (const way of plan.ways) {
          if (way.class !== kind) continue;
          way.nodes.forEach((id, index) => {
            const [x, y] = point(id);
            if (index === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          });
        }
        context.stroke();
      }
    }
    draw();
    // The colours follow the appearance; the size follows the sheet.
    const appearance = new MutationObserver(draw);
    appearance.observe(document.documentElement, { attributes: true });
    const resize = new ResizeObserver(draw);
    resize.observe(element);
    return () => {
      appearance.disconnect();
      resize.disconnect();
    };
  }, [plan]);
  return <canvas ref={canvas} className="plan-preview" role="img" aria-label={label} />;
}
