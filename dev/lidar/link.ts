import type { Vec2 } from '../../src/geo/vec2';

// TASK-589: `/?city=lidar&debug` in dev and test builds (src/main.tsx) opens a LiDAR city with its
// surveys (dev/lidar/open.ts). The files are named in a manifest the dev server serves from the
// git-ignored lidar-data/, written by bench/lidar/link.ts; `&project=` and `&las=` override it,
// `&area=` frames one of its views.

export const manifestPath = 'lidar-data/view.json';
export const writeManifest =
  'node --experimental-strip-types --import ./bench/register.ts bench/lidar/link.ts';

/** A 3D camera as `setView3D` takes it: zoom in pixels a metre, pitch and bearing in degrees. */
export interface LidarCamera {
  centre: Vec2;
  zoom: number;
  pitch: number;
  bearing: number;
}

/** Paths are relative to the server's root. */
export interface LidarManifest {
  project: string;
  las: string[];
  views: Record<string, LidarCamera>;
  /** TASK-591: each survey's `.classes.json`, in the order of `las`, its `.classes.bin` beside
   * it (bench/lidar/sidecars.ts). */
  classes?: string[];
}

/** TASK-591: the `.classes.bin` beside a sidecar's `.classes.json`. */
export const classPoints = (table: string) => table.replace(/\.json$/, '.bin');

export interface LidarLink {
  project?: string;
  las?: string[];
  area?: string;
}

export function readLink(search: string): LidarLink {
  const query = new URLSearchParams(search);
  const las = query
    .get('las')
    ?.split(',')
    .map((path) => path.trim())
    .filter(Boolean);
  return {
    project: query.get('project') || undefined,
    las: las?.length ? las : undefined,
    area: query.get('area') || undefined,
  };
}

/** The manifest is read for a file the link does not name, or for a view. */
export const needsManifest = (link: LidarLink) => !link.project || !link.las || !!link.area;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function parseCamera(name: string, value: unknown): LidarCamera {
  const { centre, zoom, pitch, bearing } = (value ?? {}) as Record<string, unknown>;
  const { x, y } = (centre ?? {}) as Record<string, unknown>;
  if (!finite(x) || !finite(y) || !finite(zoom) || zoom <= 0 || !finite(pitch) || !finite(bearing))
    throw new Error(
      `${manifestPath}: view "${name}" needs centre {x, y}, zoom > 0, pitch and bearing`,
    );
  return { centre: { x, y }, zoom, pitch, bearing };
}

/** The manifest's text, checked: each problem names the file and the field. */
export function parseManifest(text: string): LidarManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${manifestPath} is not JSON (${(error as Error).message})`, { cause: error });
  }
  const { project, las, views, classes } = (value ?? {}) as Record<string, unknown>;
  if (typeof project !== 'string' || !project)
    throw new Error(`${manifestPath}: "project" must name the project file`);
  if (!Array.isArray(las) || !las.every((path) => typeof path === 'string' && path))
    throw new Error(`${manifestPath}: "las" must list the survey files`);
  if (views !== undefined && (typeof views !== 'object' || views === null || Array.isArray(views)))
    throw new Error(`${manifestPath}: "views" must map names to cameras`);
  if (
    classes !== undefined &&
    (!Array.isArray(classes) ||
      classes.length !== las.length ||
      !classes.every((path) => typeof path === 'string' && path.endsWith('.classes.json')))
  )
    throw new Error(
      `${manifestPath}: "classes" must list a .classes.json for each survey of "las", in its order`,
    );
  return {
    project,
    las: las as string[],
    ...(classes && { classes: classes as string[] }),
    views: Object.fromEntries(
      Object.entries(views ?? {}).map(([name, camera]) => [name, parseCamera(name, camera)]),
    ),
  };
}

/** What the link opens: the link's own files over the manifest's, and the view it asks for.
 * `manifest` is null when the server has none. */
export function resolveLink(link: LidarLink, manifest: LidarManifest | null) {
  if (!manifest && needsManifest(link))
    throw new Error(
      `No ${manifestPath} on the dev server: it names the LiDAR project and surveys. Write it with ` +
        `${writeManifest}, or name both files in the link (&project=<path>&las=<a,b>).`,
    );
  const camera = link.area ? manifest!.views[link.area] : undefined;
  if (link.area && !camera) {
    const names = Object.keys(manifest!.views);
    throw new Error(
      `No view "${link.area}" in ${manifestPath}${names.length ? `: ${names.join(', ')}` : ''}`,
    );
  }
  return {
    project: link.project ?? manifest!.project,
    las: link.las ?? manifest!.las,
    // The manifest's classes are its surveys': none for the link's own.
    classes: link.las ? undefined : manifest!.classes,
    camera,
  };
}
