import { OverlayLegend } from './overlay-legend';
import type { CSSProperties } from 'react';
import { speeds, useAppStore } from './store';
import { useEnabled } from './commands';
import { featureEnabled, isPreview } from './features';
import { MenuButton, MenuItem, SegmentedControl, ToolbarButton } from './controls';
import { Icon } from './icons';
import { usePhone } from './phone';
import { labels, withShortcut } from './shortcuts';

function clock(timeS: number) {
  const pad = (value: number) => String(Math.floor(value)).padStart(2, '0');
  const tenths = Math.round(timeS * 10);
  return [
    `${pad(tenths / 36000)}:${pad((tenths / 600) % 60)}:${pad((tenths / 10) % 60)}`,
    `.${tenths % 10}`,
  ];
}

/** TASK-531: Play or Pause (one button that shows the action), the speed menu with Step and
 *  Restart the day, and the clock. On a phone they float over the map (app.css). */
export function RunControls() {
  const run = useAppStore((state) => state.run);
  const can = useEnabled();
  const { control, setSpeed } = useAppStore.getState();
  const playing = run?.status === 'playing';
  const [time, tenths] = run ? clock(run.timeS) : ['—', ''];
  return (
    <div className="run-controls" role="group" aria-label="Run controls">
      <ToolbarButton
        icon={playing ? 'pause' : 'play'}
        label={playing ? 'Pause' : 'Play'}
        tooltip={playing ? 'Pause the simulation' : 'Run the simulation'}
        command="playPause"
        className="play boxed"
        disabled={!can.playPause}
        onClick={() => void control(playing ? 'pause' : 'play')}
      />
      <MenuButton
        label="Speed"
        text={`×${run?.speed ?? 1}`}
        tooltip={`Speed, Step and Restart the day · ${labels('slower')[0]} slower · ${labels('faster')[0]} faster`}
        className="speed"
        disabled={!can.restart}
        width={200}
      >
        <div className="speed-options" role="group" aria-label="Playback speed">
          {speeds.map((speed) => (
            <button
              key={speed}
              className="menu-item"
              aria-pressed={(run?.speed ?? 1) === speed}
              onClick={(event) => {
                event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
                void setSpeed(speed);
              }}
            >
              ×{speed}
            </button>
          ))}
        </div>
        <MenuItem
          icon="step"
          label="Step"
          tooltip="Advance one step"
          command="step"
          disabled={!can.step}
          onClick={() => void control('step')}
        />
        <MenuItem
          icon="restart"
          label="Restart"
          tooltip="Restart the day"
          command="restart"
          className="restart-item"
          disabled={!can.restart}
          onClick={() => void control('restart')}
        />
      </MenuButton>
      <output className="clock" aria-label="Simulation clock">
        {time}
        <small>{tenths}</small>
      </output>
      {run?.status === 'finished' && <span className="run-finished">Day finished</span>}
    </div>
  );
}

/** 2D or 3D, as a segmented control so the current view reads at a glance (V switches). */
export function ViewSwitch() {
  const mode = useAppStore((state) => state.viewMode);
  const can = useEnabled();
  return (
    <SegmentedControl
      label="View"
      className="view-switch"
      options={[
        { value: '2d', label: '2D', tooltip: withShortcut('Flat map', 'view3d') },
        { value: '3d', label: '3D', tooltip: withShortcut('3D view', 'view3d') },
      ]}
      value={mode}
      disabled={!can.restart}
      onChange={(next) => {
        if (next !== useAppStore.getState().viewMode) useAppStore.getState().toggleView();
      }}
    />
  );
}

/** The map's corners: the run notices, the synthetic-traffic notice and the preview note at the
 *  start; Fit city and the map attribution at the end. */
export function MapCorners() {
  const run = useAppStore((state) => state.run);
  const session = useAppStore((state) => state.session !== null);
  // TASK-580: the import's credit, then each other source's (City.sources), as the manifest lists
  // them.
  const attribution = useAppStore((state) => {
    const city = state.session?.project.city;
    const credits = [
      city?.geo?.source.attribution,
      ...Object.values(city?.sources ?? {}).map((source) => source.attribution),
    ].filter(Boolean);
    return [...new Set(credits)].join('; ') || undefined;
  });
  const phone = usePhone();
  // TASK-535: on a phone the credits stand above an open sheet rather than under it.
  const sheetHeight = useAppStore((state) => state.sheetHeight);
  const fit = session && (
    <button
      className="map-button"
      title={withShortcut('Fit city in view', 'fit')}
      aria-label={phone ? 'Fit city' : undefined}
      onClick={() => useAppStore.getState().fitCity()}
    >
      <Icon name="fit" />
      {!phone && 'Fit city'}
    </button>
  );
  return (
    <>
      <div className="map-corner start">
        {featureEnabled('editing') && run?.stale && (
          <span className="chip restart-notice" role="status">
            Restart to apply changes
          </span>
        )}
        {featureEnabled('editing') && !run?.stale && run?.patch && (
          <span key={run.patch.version} className="chip live-edit-notice" role="status">
            Edit applied · {run.patch.rerouted} cars rerouted · {run.patch.stranded} removed
          </span>
        )}
        <OverlayLegend />
        <small className="chip traffic-notice">Synthetic traffic, not observed traffic</small>
        {isPreview && (
          <small className="chip preview-note">Preview: unreleased features from main</small>
        )}
      </div>
      {/* TASK-534: on a phone, Fit city is an icon at the map's top right, clear of the sheets. */}
      {phone && <div className="map-corner fit-corner">{fit}</div>}
      <div
        className="map-corner end"
        data-above-sheet={phone && sheetHeight !== null ? '' : undefined}
        style={
          phone && sheetHeight !== null
            ? ({ '--sheet-cover': `${sheetHeight}px` } as CSSProperties)
            : undefined
        }
      >
        {!phone && fit}
        {attribution && <small className="chip attribution">{attribution}</small>}
      </div>
    </>
  );
}
