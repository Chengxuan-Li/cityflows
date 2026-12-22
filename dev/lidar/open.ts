import { parseSidecar } from '../../src/importers/lidar/sidecar';
import { openLidar, useDebug, useLidar } from '../../src/ui/lighting-store';
import { useAppStore } from '../../src/ui/store';
import {
  classPoints,
  manifestPath,
  needsManifest,
  parseManifest,
  readLink,
  resolveLink,
} from './link';
import type { LidarCamera } from './link';

// TASK-589: `/?city=lidar&debug` in dev and test builds (src/main.tsx): the project and surveys the
// manifest (or the link) names, opened in 3D with the Debug section's LiDAR view on, no click.

const root = () => new URL(import.meta.env.BASE_URL, location.origin);

/** A file the server has at `path`. Asked for as data, so a dev or preview server answers a
 * missing file with 404 rather than the app's page; a page that comes anyway is a missing file. */
async function fetchFile(path: string, signal?: AbortSignal): Promise<File | null> {
  const response = await fetch(new URL(path, root()), {
    headers: { Accept: 'application/octet-stream, application/json' },
    signal,
  });
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) return null;
  return new File([await response.blob()], path.split('/').at(-1)!);
}

const missing = (path: string) =>
  `${path} is not on the dev server (a path relative to the worktree, as in ${manifestPath})`;

/** The surveys one after the other, each with its class files if the manifest names them
 * (TASK-591) and the crown ids its `.classes.json` declares beside it (TASK-592), the progress in
 * the LiDAR group. */
async function fetchSurveys(
  paths: readonly string[],
  classes: readonly string[] | undefined,
  signal: AbortSignal,
) {
  const files: File[] = [];
  for (const [i, path] of paths.entries()) {
    useLidar.setState({
      loading: `Fetching file ${i + 1} of ${paths.length}: ${path.split('/').at(-1)}`,
      error: null,
    });
    for (const each of classes ? [path, classes[i]!, classPoints(classes[i]!)] : [path]) {
      const file = await fetchFile(each, signal);
      if (!file) throw new Error(missing(each));
      files.push(file);
      const crowns = each === classes?.[i] && parseSidecar(await file.text(), each).crowns?.file;
      if (!crowns) continue;
      const path = `${each.slice(0, each.lastIndexOf('/') + 1)}${crowns}`;
      const ids = await fetchFile(path, signal);
      if (!ids) throw new Error(missing(path));
      files.push(ids);
    }
  }
  return files;
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** The view the link asks for, once the 3D build has begun and the first points are in: both aim
 * the camera themselves first (map-view's `aim3D`). */
async function frame(camera: LidarCamera) {
  await new Promise<void>((resolve) => {
    const ready = () => {
      const { session, opening } = useAppStore.getState();
      return !!useLidar.getState().cloud && !!session && (!opening || !!opening.stages.view3d);
    };
    if (ready()) return resolve();
    const stops = [useAppStore.subscribe(check), useLidar.subscribe(check)];
    function check() {
      if (!ready()) return;
      for (const stop of stops) stop();
      resolve();
    }
  });
  await nextFrame();
  await nextFrame();
  const { centre, zoom, pitch, bearing } = camera;
  window.cityflows?.setView3D?.(centre, zoom, pitch, bearing);
}

/** The LiDAR group, last on the Develop page, scrolled to the panel's top as far as it goes. */
async function revealGroup() {
  for (let frames = 0; frames < 600; frames++) {
    const legend = [...document.querySelectorAll('.debug-views legend')].find(
      ({ textContent }) => textContent === 'LiDAR',
    );
    if (legend) return legend.parentElement!.scrollIntoView({ block: 'start' });
    await nextFrame();
  }
}

export async function openLidarLink(search: string) {
  const { reportError } = useAppStore.getState();
  const link = readLink(search);
  let target: ReturnType<typeof resolveLink>;
  try {
    let manifest = null;
    if (needsManifest(link)) {
      const file = await fetchFile(manifestPath);
      manifest = file && parseManifest(await file.text());
    }
    target = resolveLink(link, manifest);
  } catch (error) {
    return reportError(error);
  }

  const abort = new AbortController();
  const surveys = fetchSurveys(target.las, target.classes, abort.signal);
  // Read once the city is in the store, while it opens and its 3D view builds (TASK-588).
  const city = new Promise<void>((resolve) => {
    if (useAppStore.getState().session) return resolve();
    const stop = useAppStore.subscribe(({ session }) => {
      if (!session) return;
      stop();
      resolve();
    });
  });
  void surveys.then(
    async (files) => {
      if (abort.signal.aborted) return;
      if (!useAppStore.getState().session) useLidar.setState({ loading: 'Waiting for the city' });
      await city;
      await openLidar(files, useAppStore.getState().session?.project.city);
      // Again with the view's controls, which the group now shows.
      await nextFrame();
      await revealGroup();
      if (target.camera) await frame(target.camera);
    },
    (error: Error) => {
      if (!abort.signal.aborted) useLidar.setState({ loading: null, error: error.message });
    },
  );

  const project = await fetchFile(target.project).catch(() => null);
  if (!project) {
    abort.abort();
    useLidar.setState({ loading: null });
    return reportError(new Error(missing(target.project)));
  }

  // The 3D view, the Develop panel (its Debug section opens with `?debug`) and the points on,
  // coloured by height above ground (by our classes once a survey's come, TASK-591), for this
  // visit: the stored debug settings stay as they were.
  useAppStore.setState({ viewMode: '3d', panel: 'develop' });
  const { debug } = useDebug.getState();
  useDebug.setState({
    debug: { ...debug, lidar: { ...debug.lidar, shown: true, colour: 'height' } },
  });

  void revealGroup();
  await useAppStore.getState().open(project);
  // The open failed (its error is shown): the surveys have no city.
  if (!useAppStore.getState().session) {
    abort.abort();
    useLidar.setState({ loading: null });
  }
}
