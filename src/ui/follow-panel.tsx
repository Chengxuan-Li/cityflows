import { useEffect, useState } from 'react';
import type { FollowTarget } from '../render/follow';
import { CloseButton, Switch } from './controls';
import { followedOf, useAppStore } from './store';
import { speedWords, vehicleWords } from './vehicle-words';

/** TASK-593: the inspector's switch that has the camera follow the selected vehicle. */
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

/** TASK-593: over the map's top while the camera follows a vehicle: what it is, where it goes,
 * its speed, the chase view (3D) and Stop; after the vehicle left the run, why, for a moment. */
export function FollowPanel() {
  const followed = useAppStore(followedOf);
  const note = useAppStore((s) => s.followNote);
  const speedMps = useAppStore((s) => s.followSpeed);
  const chase = useAppStore((s) => s.followChase);
  const view3D = useAppStore((s) => s.viewMode === '3d');
  const session = useAppStore((s) => s.session);
  const detail = useAppStore((s) => s.vehicle);
  // An aircraft's registration and type, from one snapshot (they do not change).
  const [aircraft, setAircraft] = useState<{
    id: number;
    registration: string;
    typeId: string;
  } | null>(null);
  const aircraftId = followed?.kind === 'aircraft' ? followed.id : null;
  useEffect(() => {
    if (aircraftId === null || !session) return;
    let active = true;
    void session.engine.snapshot().then((snapshot) => {
      const pose = snapshot.aircraft?.find((a) => a.id === aircraftId);
      if (active && pose)
        setAircraft({ id: aircraftId, registration: pose.registration, typeId: pose.typeId });
    });
    return () => {
      active = false;
    };
  }, [aircraftId, session]);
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
  const words = vehicleWords(
    followed,
    session.loadedCompiled,
    session.project.city,
    detail,
    aircraft?.id === aircraftId ? aircraft : null,
  );
  return (
    <div className="map-follow" role="region" aria-label="Following">
      <span className="follow-what">
        <strong>{words.name}</strong>
        {words.detail && <span> {words.detail}</span>}
      </span>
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
