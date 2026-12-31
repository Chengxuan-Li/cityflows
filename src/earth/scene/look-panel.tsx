/** The app's own Look panel over the town: the first part of its page (src/ui/look-blocks.tsx) with the
 * app's own markup. */
import type { LonLat } from '../../geo/projection';
import { CloseButton } from '../../ui/controls';
import { useVisual } from '../../ui/lighting-store';
import { LookBlocks, TimeFields } from '../../ui/look-blocks';
import { useUpdate } from '../../ui/visual-fields';

export interface Shown {
  origin: LonLat;
  onClose(): void;
}

/** `aside.side-panel` as src/ui/side-panel.tsx has it, whose other pages need the app's store. */
export function LookPanel({ origin, onClose }: Shown) {
  const { update, confirm } = useUpdate();
  const mode = useVisual((state) => state.visual.mode);
  return (
    <aside className="side-panel" aria-label="Look">
      <div className="sheet-grabber-bar" aria-hidden="true" />
      <div className="panel-head">
        <h2 className="ui-label">Look</h2>
        <CloseButton label="Close Look" onClick={onClose} />
      </div>
      <div className="panel-body">
        <section className="look-page">
          <LookBlocks
            view3d
            gpu={null}
            origin={origin}
            clock="the time at this place now"
            where="below"
            update={update}
          />
          <div className="sep" />
          <TimeFields dated={mode === 'clock' || mode === 'fixed'} update={update} />
          {confirm}
        </section>
      </div>
    </aside>
  );
}
