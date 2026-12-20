import type { Scene3D } from '../render3d/scene';
import { activeDebug } from '../render/debug-settings';
import type { CompiledCity } from '../network';
import type { DebugPanel } from '../render/debug-canvas';
import {
  cellExtent,
  cellsMapDetailBand,
  demoActivatedColour,
  demoCameraColour,
  cellsMapSummary,
  punctualityColours,
  punctualityNames,
  cellRates,
  cellSummary,
  heldCellsLayout,
  flatHeights,
  inks,
  type DebugPalette,
} from '../render/debug-geometry';
import {
  DebugOverlays,
  debugDataset,
  debugRequest,
  type DebugViewSnapshot,
} from '../render/debug-view';
import type { createScene } from '../render/scene';
import type { Pick } from '../render/types';
import { createDemoCamera, type DemoCamera } from './demo-camera-control';
import { DEMO_CUTOFF_M } from '../render/demo-camera';
import { PUPPET_CAP } from '../sim/puppets';
import { developerTools, useDebug } from './lighting-store';
import type { Session } from './store';

type Scene2D = ReturnType<typeof createScene>;

let palette: { appearance: string; palette: DebugPalette } | undefined;
/** The `--debug-*` tokens of the current appearance, as map colours. */
function debugPalette(): DebugPalette {
  const appearance = document.documentElement.dataset.appearance ?? 'light';
  if (palette?.appearance === appearance) return palette.palette;
  const css = getComputedStyle(document.documentElement);
  // A built page's CSS may shorten a colour (`#ffffff` to `#fff`): each digit stands for two.
  const token = (name: string) => {
    const digits = css.getPropertyValue(name).trim().slice(1);
    return parseInt(digits.length === 3 ? digits.replace(/./g, '$&$&') : digits, 16);
  };
  const value: DebugPalette = {
    ink: Object.fromEntries(
      inks.map((ink) => [ink, token(`--debug-${ink}`)]),
    ) as DebugPalette['ink'],
    halo: token('--debug-halo'),
    ramp: [0, 1, 2, 3, 4].map((i) => token(`--debug-ramp-${i}`)),
  };
  palette = { appearance, palette: value };
  return value;
}

/** Traffic cells: the stats readout's rows for the busiest cells (most records), with the Cells
 * overlay on. */
function busiestCells(snapshot: DebugViewSnapshot | null, city: CompiledCity) {
  const cells = snapshot?.debug?.cells;
  if (!cells) return [];
  const held = heldCellsLayout();
  const entries =
    held?.id === cells.layout && held.cellOfRoad.length === city.roads.length
      ? cellExtent(city, held).entries.reduce((sum, roads) => sum + roads.length, 0)
      : null;
  const busiest = cells.cells
    .map((cell, c) => [cell, c] as const)
    .filter(([cell]) => cell.records > 0)
    .sort((a, b) => b[0].records - a[0].records || a[1] - b[1])
    .slice(0, 5);
  const records = cells.cells.reduce((sum, cell) => sum + cell.records, 0);
  return [
    `Cells: ${records.toLocaleString('en')} records · ${cells.fifos.length} exits waiting` +
      (entries === null ? '' : ` · ${entries.toLocaleString('en')} entry roads`),
    ...busiest.map(([cell, c]) => `${cellSummary(c, cell)} · ${cellRates(cell)}`),
  ];
}

/**
 * TASK-400: the debug views in the map's frame loop: the active view's settings, the overlay
 * canvas, the stats readout, the hover tooltip and the data attributes. Nothing is created and
 * no scene changes until developer tools are turned on.
 */
export function createDebugFrame(canvas2D: HTMLCanvasElement, canvas3D: HTMLCanvasElement) {
  let overlays: DebugOverlays | undefined;
  let tooltip: HTMLElement | undefined;
  let pointer: { x: number; y: number } | null = null;
  let hovered = '';
  let reported = false;
  let frameMs = 0;
  let fps = 0;
  let lastFrame = 0;
  let readoutAt = 0;
  let readout: string[] | null = null;
  let demo: DemoCamera | null = null;

  let surface = canvas2D;
  const clearDataset = (canvas: HTMLCanvasElement) => {
    for (const key of Object.keys(canvas.dataset))
      if (key.startsWith('debug')) delete canvas.dataset[key];
  };
  /** The active canvas carries the debug state as data attributes; the other none. */
  const report = (values: Record<string, string>) => {
    clearDataset(surface === canvas2D ? canvas3D : canvas2D);
    Object.assign(surface.dataset, values);
  };
  const move = (event: PointerEvent) => {
    const box = canvas2D.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const leave = () => (pointer = null);
  for (const surface of [canvas2D, canvas3D]) {
    surface.addEventListener('pointermove', move);
    surface.addEventListener('pointerleave', leave);
  }

  /** The sim clock against the wall clock over the last few seconds, for the speed shown. */
  const clockSamples: { wallMs: number; timeS: number }[] = [];
  /** Traffic cells, the cells map's summary and legend, at the map's top left past the
   *  inspector. */
  function cellsMapPanel(
    snapshot: DebugViewSnapshot | null,
    projector: { bounds: { minX: number; minY: number; maxX: number; maxY: number } },
    now: number,
  ): DebugPanel | null {
    const counts = snapshot && cellsMapSummary(snapshot, projector.bounds);
    if (!snapshot || !counts)
      return { left: 8, rows: [{ text: 'Cells map: no cells yet (open the city with ?cells)' }] };
    if (clockSamples.at(-1)?.timeS !== snapshot.timeS)
      clockSamples.push({ wallMs: now, timeS: snapshot.timeS });
    while (clockSamples.length > 2 && now - clockSamples[0]!.wallMs > 3000) clockSamples.shift();
    const first = clockSamples[0]!,
      last = clockSamples.at(-1)!;
    const speed =
      last.wallMs > first.wallMs
        ? ((last.timeS - first.timeS) * 1000) / (last.wallMs - first.wallMs)
        : 0;
    const canvas = canvas2D.getBoundingClientRect();
    const inspector = document.getElementById('inspector')?.getBoundingClientRect();
    const left =
      inspector &&
      inspector.width &&
      inspector.left < canvas.left + 40 &&
      inspector.top < canvas.top + 200
        ? Math.max(8, inspector.right - canvas.left + 8)
        : 8;
    const n = (value: number) => value.toLocaleString('en');
    const share = (value: number) => `${Math.round((100 * value) / Math.max(1, counts.onRoad))}%`;
    const minutes = (value: number | null) =>
      value === null ? '—' : `${(value / 60).toFixed(1)} min`;
    surface.dataset.cellsMap = JSON.stringify({ ...counts, timeS: snapshot.timeS, speed });
    const seconds = Math.floor(snapshot.timeS);
    const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((v) => String(v).padStart(2, '0'))
      .join(':');
    return {
      left,
      rows: [
        { text: `Cells map · ${clock} · ×${speed.toFixed(1)} real time` },
        {
          text: `Cars simulated in detail: ${n(counts.detailed)} (in view ${n(counts.detailedInView)})`,
        },
        { text: `Detailed outside view: ${n(counts.detailedOutsideView)}` },
        { text: `In queues: ${n(counts.queued)}` },
        { text: `In cells (coarse): ${n(counts.records)}` },
        { text: `Cars on the road in total: ${n(counts.onRoad)}` },
        { text: `Coarse cars in view: ${n(counts.coarseInView)}` },
        {
          text: `On time ${share(counts.bands[0]!)} · median ${minutes(counts.medianDelayS)} · 90th percentile ${minutes(counts.p90DelayS)}`,
        },
        ...punctualityNames.map((name, band) => ({
          text: `${name}: ${share(counts.bands[band]!)} (${n(counts.bands[band]!)})`,
          swatch: band < 4 ? punctualityColours[band] : debugPalette().ink.grey,
        })),
        {
          text: `Cells: ${n(counts.cellTiers[0]!)} in detail · ${n(counts.cellTiers[1]!)} queue · ${n(counts.cellTiers[2]!)} coarse (of ${n(counts.cellTiers.reduce((x, y) => x + y, 0))})`,
        },
        {
          text: 'Simulated in detail: roads on a sand band, cell outlined dashed',
          swatch: cellsMapDetailBand,
        },
        { text: 'Lines: thin detail · dashed queue · thick coarse · light grey outside cells' },
        { text: 'Dots: filled circle lanes · square queue · dark rim cell record' },
        ...demoRows(snapshot, n),
      ],
    };
  }

  /** Traffic cells, the demo camera's rows of the cells map's summary (note section 20). */
  function demoRows(snapshot: DebugViewSnapshot, n: (value: number) => string) {
    if (!demo) return [];
    const pose = demo.pose();
    const activated = demo.activated();
    const above = pose.heightM >= DEMO_CUTOFF_M;
    const puppets = snapshot.debug?.cells?.puppets;
    const micro = snapshot.debug?.cells?.cells.filter((cell) => cell.tier === 0).length ?? 0;
    const count = (flags?: Uint8Array) => flags?.reduce((sum, flag) => sum + flag, 0) ?? 0;
    surface.dataset.demoCamera = JSON.stringify({
      pose,
      touring: demo.touring(),
      activated,
      puppets: puppets?.id.length ?? 0,
      queued: count(puppets?.queued),
      held: count(puppets?.held),
      capped: puppets?.capped ?? 0,
      microCells: micro,
    });
    const shown =
      activated.length > 8
        ? `${activated
            .slice(0, 8)
            .map((c) => `C${c}`)
            .join(', ')}, …`
        : activated.map((c) => `C${c}`).join(', ');
    return [
      {
        text: `Demo camera (${demo.touring() ? 'tour' : 'by hand'}): ${n(Math.round(pose.heightM))} m, ${
          above
            ? `above the ${n(DEMO_CUTOFF_M)} m cut-off: nothing activated`
            : `under the ${n(DEMO_CUTOFF_M)} m cut-off`
        }`,
        swatch: demoCameraColour,
      },
      {
        text: `Activated cells: ${activated.length}${activated.length ? ` (${shown})` : ''}`,
        swatch: demoActivatedColour,
      },
      {
        text: `Puppets shown: ${n(puppets?.id.length ?? 0)} (diamonds; display, from cell records; at most ${n(PUPPET_CAP)}${
          puppets?.capped ? `, ${n(puppets.capped)} past it` : ''
        })`,
      },
      {
        text: micro
          ? `The run has ${micro} detailed cells: open with &demo=camera for an all-coarse run`
          : 'The run: all coarse (no cell in detail)',
      },
    ];
  }

  function hideTooltip() {
    hovered = '';
    if (tooltip) tooltip.hidden = true;
  }

  return {
    /** The settings in force for the view: null with developer tools off. */
    settings(view3D: boolean) {
      return activeDebug(useDebug.getState().debug, developerTools(), view3D);
    },
    request(view3D: boolean) {
      const request = debugRequest(this.settings(view3D));
      // The demo camera: its activated cells' records come as puppets.
      if (request && demo && this.demoRunning(view3D)) request.puppetCells = demo.activated();
      return request;
    },
    /** Traffic cells, the demo camera (note section 20): whether it runs, so that the owner's
     *  view does not reach the run (no detail move, no focus). */
    demoRunning(view3D: boolean) {
      return !!this.settings(view3D)?.overlays.demoCamera;
    },
    /** While the demo camera runs, the vehicle of the overlay's mark under `screen` (a puppet is
     *  drawn there only). */
    overlayPick(screen: { x: number; y: number }, view3D: boolean): Pick | null {
      if (!overlays || !this.demoRunning(view3D)) return null;
      const pick = overlays.hit(screen.x, screen.y)?.pick;
      return pick?.kind === 'vehicle' ? pick : null;
    },
    /** Traffic cells, the demo camera: what the owner's 2D view should frame (its footprint while
     *  it tours and the owner lets the view follow), else null. */
    demoFollow(view3D: boolean) {
      return demo && !view3D && this.demoRunning(view3D) ? demo.followBounds() : null;
    },
    /** The snapshots' view while the demo camera runs: its footprint, not the owner's view. */
    coarseView(view3D: boolean) {
      return demo && this.demoRunning(view3D) ? demo.view() : undefined;
    },
    /** Before the scene draws: what it should draw. */
    prepare(view: Scene2D, three: Scene3D | undefined, view3D: boolean) {
      const settings = this.settings(view3D);
      const colours = settings ? debugPalette() : null;
      view.setDebugScene(
        view3D || !settings || (settings.rendered && settings.shading !== 'heights'),
      );
      three?.setDebug(view3D ? settings : null, colours);
    },
    /** After the scene drew: the overlays, the readout and the tooltip. `startMs`: when the
     *  frame's work began, for the readout's frame time. */
    draw(
      view: Scene2D,
      three: Scene3D | undefined,
      view3D: boolean,
      session: Session,
      snapshot: DebugViewSnapshot | null,
      selection: Pick | null,
      startMs: number,
    ) {
      const settings = this.settings(view3D);
      const now = performance.now();
      // Traffic cells, the demo camera: its handles only while it runs.
      if (!settings?.overlays.demoCamera) {
        demo?.destroy();
        demo = null;
      }
      if (!settings) {
        overlays?.clear();
        hideTooltip();
        if (reported) for (const canvas of [canvas2D, canvas3D]) clearDataset(canvas);
        reported = false;
        return;
      }
      reported = true;
      if (lastFrame) {
        frameMs = frameMs * 0.9 + (now - startMs) * 0.1;
        fps = fps * 0.9 + (1000 / Math.max(1, now - lastFrame)) * 0.1;
      }
      lastFrame = now;
      surface = view3D ? canvas3D : canvas2D;
      overlays ??= new DebugOverlays(canvas3D, report);
      if (settings.overlays.stats && now - readoutAt > 250) {
        readoutAt = now;
        const stats = view3D && three ? three.debugStats() : view.debugStats();
        readout = [
          `Frame ${frameMs.toFixed(1)} ms · ${fps.toFixed(0)} fps`,
          `Draw calls ${stats.calls} · triangles ${Math.round(stats.triangles).toLocaleString('en')}`,
          'geometries' in stats
            ? `Geometries ${stats.geometries} · textures ${stats.textures}`
            : `Buffers ${stats.buffers} · textures ${stats.textures}`,
          ...busiestCells(snapshot, session.loadedCompiled),
        ];
        surface.dataset.debugStats = JSON.stringify({ frameMs, fps, ...stats });
      } else if (!settings.overlays.stats) readout = null;
      const { compiled, loadedCompiled } = session;
      const heights = view3D && three ? three.debugHeights(compiled) : flatHeights;
      const projector = view3D && three ? three.debugProjector() : view.debugProjector();
      if (settings.overlays.demoCamera) {
        demo ??= createDemoCamera(canvas2D);
        demo.update(now, loadedCompiled, projector);
      }
      overlays.draw(
        {
          city: compiled,
          simCity: loadedCompiled,
          source: session.project.city,
          heights,
          // The run's indices are the loaded city's; the scene's heights follow the edited one.
          simHeights: compiled === loadedCompiled ? heights : flatHeights,
          view3D,
          settings,
          palette: debugPalette(),
          snapshot,
          selection,
          extra:
            view3D && three && settings.overlays.detailRanges ? three.debugRanges() : undefined,
          readout,
          demo: demo ? demo.layer(loadedCompiled, flatHeights) : null,
          panel: settings.overlays.cellsMap
            ? cellsMapPanel(snapshot, demo ? { bounds: demo.view() } : projector, now)
            : null,
        },
        projector,
      );
      report(debugDataset(settings)!);
      const target = pointer && overlays.hit(pointer.x, pointer.y);
      if (!target) return hideTooltip();
      if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.className = 'tooltip debug-tip';
        tooltip.setAttribute('role', 'tooltip');
        canvas3D.after(tooltip);
      }
      if (hovered !== target.label) tooltip.textContent = hovered = target.label;
      tooltip.hidden = false;
      tooltip.style.translate = `${pointer!.x + 12}px ${pointer!.y + 14}px`;
    },
    destroy() {
      for (const surface of [canvas2D, canvas3D]) {
        surface.removeEventListener('pointermove', move);
        surface.removeEventListener('pointerleave', leave);
      }
      overlays?.destroy();
      demo?.destroy();
      tooltip?.remove();
    },
  };
}
