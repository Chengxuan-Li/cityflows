import { useEffect } from 'react';
import type { FollowTarget } from '../render/follow';
import {
  describeFollowed,
  plainLabel,
  speedWords,
  type VehicleWords,
} from '../render/vehicle-describe';
import { CloseButton, Switch } from './controls';
import { followedOf, useAppStore } from './store';

/** TASK-710: the inspector's switch that has the camera follow the selected vehicle. */
export function FollowSwitch({ target }: { target: FollowTarget }) {
  const following = useAppStore((s) => followedOf(s) !== null);
  return (
    <Switch
      label="Follow with camera"
      checked={following}
      onChange={(event) =>
        event.currentTarget.checked
          ? useAppStore.getState().startFollow(target)
          : useAppStore.getState().stopFollow()
      }
    />
  );
}

/** How long the note of a follow that ended by itself stays. */
const noteMs = 6000;

/** TASK-711: what a followed vehicle is, in its label's words (`render/vehicle-describe.ts`): a
 * train's line badge and destination, an aircraft's callsign, its registration (where there is
 * room) and what it does; a road vehicle as its inspector names it. `data-words` holds them as the
 * labels' `plainLabel`, for the scripts. */
export function FollowWhat({ words }: { words: VehicleWords }) {
  const { badge } = words;
  return (
    <span className="follow-what" title={words.more ?? undefined} data-words={plainLabel(words)}>
      {badge && (
        <span
          className="follow-badge"
          style={{ background: badge.background, color: badge.color, borderColor: badge.border }}
        >
          {badge.text}
        </span>
      )}
      <strong>{words.text}</strong>
      {words.aside && <span className="follow-aside"> {words.aside}</span>}
      {words.detail && <span className="follow-detail"> {words.detail}</span>}
    </span>
  );
}

/** TASK-710: over the map's top while the camera follows a vehicle: what it is, where it goes,
 * its speed, the chase view (3D) and Stop; after the vehicle left the run, why, for a moment. */
export function FollowPanel() {
  const followed = useAppStore(followedOf);
  const note = useAppStore((s) => s.followNote);
  const speedMps = useAppStore((s) => s.followSpeed);
  const chase = useAppStore((s) => s.followChase);
  const view3D = useAppStore((s) => s.viewMode === '3d');
  const session = useAppStore((s) => s.session);
  const detail = useAppStore((s) => s.vehicle);
  // TASK-711: the words the map gave from the drawn snapshot (map-view.tsx `followCheck`).
  const shown = useAppStore((s) => s.followWords);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => {
      if (useAppStore.getState().followNote === note) useAppStore.setState({ followNote: null });
    }, noteMs);
    return () => clearTimeout(timer);
  }, [note]);

  if (!followed) {
    if (!note) return null;
    return (
      <div className="map-follow" role="status">
        <span>{note}</span>
        <CloseButton label="Dismiss" onClick={() => useAppStore.setState({ followNote: null })} />
      </div>
    );
  }
  if (!session) return null;
  const words =
    shown ?? describeFollowed(followed, session.loadedCompiled, session.project.city, { detail });
  return (
    <div className="map-follow" role="region" aria-label="Following">
      <FollowWhat words={words} />
      {speedMps !== null && <span className="follow-speed">{speedWords(followed, speedMps)}</span>}
      {view3D && (
        <button
          className="map-button"
          aria-pressed={chase}
          title="Keep the camera behind the vehicle"
          onClick={() => useAppStore.getState().setFollowChase(!chase)}
        >
          Chase
        </button>
      )}
      <button
        className="map-button"
        title="Stop following · Escape"
        onClick={() => useAppStore.getState().stopFollow()}
      >
        Stop
      </button>
    </div>
  );
}
