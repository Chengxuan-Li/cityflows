import { PanelDisclosure } from './controls';
import { LookBlocks } from './look-blocks';
import { MoreLook } from './look-more';
import { RenderingSettings } from './look-advanced';
import { moreText, useUpdate } from './visual-fields';
import { useAppearance } from './appearance-store';
import { useAppStore } from './store';

// TASK-341: lighting by date, time and place, light by source, shadows, trees and render quality,
// with presets and cost hints; a per-viewer view preference. TASK-531: the panel's Look page (style,
// quality, time of day, weather, season, then More) and Advanced page (what quality sets, and the
// interface), after the TASK-526 inventory.

/** The Look page: style and quality first, then the time of day, weather and season; everything
 *  else about the light and the look one level down, under More. */
export function LookPage() {
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const gpu = useAppStore((state) => state.gpu);
  const origin = useAppStore((state) => state.session?.project.city.geo?.origin);
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const hasRail = useAppStore((state) => Boolean(state.session?.compiled.rail));
  const expanded = useAppStore((state) => state.expanded);
  const { toggleExpanded } = useAppStore.getState();
  const { update, confirm } = useUpdate();
  return (
    <section className="look-page">
      <LookBlocks
        view3d={view3d}
        gpu={gpu}
        origin={origin}
        clock="the simulation clock"
        where="under More"
        update={update}
      />
      <div className="sep" />
      <PanelDisclosure
        title="More"
        open={Boolean(expanded['look.more'])}
        onToggle={() => toggleExpanded('look.more')}
        sub={moreText(view3d)}
      >
        <MoreLook {...{ view3d, origin, hasAirside, hasRail, update }} />
      </PanelDisclosure>
      {confirm}
    </section>
  );
}

/** The Advanced page: every rendering setting a quality preset sets, each tagged where it differs
 *  from the preset, and the interface's appearance. */
export function AdvancedPage() {
  const view3d = useAppStore((state) => state.viewMode === '3d');
  const hasAirside = useAppStore((state) => Boolean(state.session?.compiled.airside));
  const { settings, setAppearance } = useAppearance();
  const { update, confirm } = useUpdate();
  return (
    <section className="advanced-page">
      <RenderingSettings {...{ view3d, hasAirside, update }} />
      <div className="sep" />
      <div className="section-label">
        <span>Interface</span>
      </div>
      <p className="panel-hint">
        Light or dark: the switch in the top bar. It changes the bars and panels only; the city
        keeps its own light.
      </p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={settings.matchLighting}
          onChange={(event) => setAppearance({ matchLighting: event.currentTarget.checked })}
        />
        Follow the city&apos;s light instead
      </label>
      {confirm}
    </section>
  );
}
