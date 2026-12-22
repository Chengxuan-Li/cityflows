/** TASK-400: the developer debug views, a per-viewer view preference (local storage). Nothing
 * here reaches the simulation, its hashes or the project. */
export const overlayGroups = [
  {
    heading: 'Networks',
    overlays: [
      ['roadGraph', 'Road graph'],
      ['lanes', 'Lanes and movements'],
      ['railGraph', 'Rail graph'],
      ['airsideGraph', 'Airside graph'],
      ['walkNetwork', 'Walk network'],
      ['places', 'Places and access'],
    ],
  },
  {
    heading: 'Geometry',
    overlays: [
      ['wireframe', 'Wireframe'],
      ['detailRanges', 'Detail ranges'],
    ],
  },
  {
    heading: 'Sim state',
    overlays: [
      ['vehicles', 'Vehicles'],
      ['signals', 'Signals'],
      ['aircraft', 'Aircraft'],
      ['gridlock', 'Gridlock'],
      ['stats', 'Stats readout'],
    ],
  },
] as const;

export type DebugOverlay = (typeof overlayGroups)[number]['overlays'][number][0];
export const overlayKeys: readonly DebugOverlay[] = overlayGroups.flatMap(({ overlays }) =>
  overlays.map(([key]) => key),
);

/** "Contact shadows only" joins once ambient occlusion exists (a later TASK-341 phase). */
export const shadings = [
  ['normal', 'Normal'],
  ['unlit', 'Unlit colour'],
  ['light', 'Light only'],
  ['heights', 'Heights and grades'],
  ['normals', 'Face direction'],
  ['overdraw', 'Overdraw'],
] as const;
export type DebugShading = (typeof shadings)[number][0];

/** Views that exist only in 3D; they are hidden in 2D. */
export const only3D: ReadonlySet<DebugOverlay | DebugShading> = new Set([
  'wireframe',
  'detailRanges',
  'unlit',
  'light',
  'normals',
  'overdraw',
]);

/** TASK-585: the LiDAR view's class groups, by the survey's ASPRS class: 2 ground; 3 to 5
 * vegetation; 6 building; 9 water; 0 and 1 never classified or unclassified; the rest (noise,
 * bridge decks, wires) other. */
export const lidarClasses = [
  ['ground', 'Ground'],
  ['vegetation', 'Vegetation'],
  ['building', 'Building'],
  ['water', 'Water'],
  ['unclassified', 'Unclassified'],
  ['other', 'Other'],
] as const;
export type LidarClass = (typeof lidarClasses)[number][0];
export const lidarClassKeys: readonly LidarClass[] = lidarClasses.map(([key]) => key);

/** TASK-591: "ours", by the classes of the survey's sidecars (`importers/lidar/sidecar.ts`);
 * TASK-592: "crowns", each crown of the sidecars' crown ids its own colour. */
export const lidarColours = [
  ['class', 'Class'],
  ['height', 'Height above ground'],
  ['return', 'Return'],
  ['ours', 'Our classes'],
  ['crowns', 'Crowns'],
] as const;
export type LidarColour = (typeof lidarColours)[number][0];

/** The colour drawn: "Crowns" falls back on "Our classes" without crown ids (TASK-592), and that
 * on the survey's classes without sidecars (TASK-591). */
export function lidarColourShown(colour: LidarColour, ours: boolean, crowns: boolean): LidarColour {
  const shown = colour === 'crowns' && !crowns ? 'ours' : colour;
  return shown === 'ours' && !ours ? 'class' : shown;
}

/** Points drawn at most (render speed) and their size in pixels (weight). */
export const lidarBudgets = [250_000, 500_000, 1_000_000, 2_000_000, 4_000_000, 8_000_000];
export const lidarSizes = [1, 2, 3, 4, 6];

export interface LidarSettings {
  shown: boolean;
  budget: number;
  size: number;
  colour: LidarColour;
  classes: Record<LidarClass, boolean>;
  /** TASK-591: the sidecar class codes hidden, ascending. */
  hidden: number[];
}

export interface DebugSettings {
  rendered: boolean;
  shading: DebugShading;
  overlays: Record<DebugOverlay, boolean>;
  lidar: LidarSettings;
}

export const defaultLidar: LidarSettings = {
  shown: true,
  budget: 2_000_000,
  size: 2,
  colour: 'class',
  classes: Object.fromEntries(lidarClassKeys.map((key) => [key, true])) as Record<
    LidarClass,
    boolean
  >,
  hidden: [],
};

export const defaultDebug: DebugSettings = {
  rendered: true,
  shading: 'normal',
  overlays: Object.fromEntries(overlayKeys.map((key) => [key, false])) as Record<
    DebugOverlay,
    boolean
  >,
  lidar: defaultLidar,
};

function parseLidar(value: unknown): LidarSettings {
  if (typeof value !== 'object' || value === null) return defaultLidar;
  const { shown, budget, size, colour, classes, hidden } = value as Record<string, unknown>;
  const checked = (typeof classes === 'object' && classes) as Record<string, unknown> | false;
  return {
    shown: typeof shown === 'boolean' ? shown : defaultLidar.shown,
    budget: lidarBudgets.includes(budget as number) ? (budget as number) : defaultLidar.budget,
    size: lidarSizes.includes(size as number) ? (size as number) : defaultLidar.size,
    colour: lidarColours.some(([key]) => key === colour)
      ? (colour as LidarColour)
      : defaultLidar.colour,
    classes: Object.fromEntries(
      lidarClassKeys.map((key) => [key, checked ? checked[key] !== false : true]),
    ) as Record<LidarClass, boolean>,
    hidden: Array.isArray(hidden)
      ? [
          ...new Set(hidden.filter((c): c is number => Number.isInteger(c) && c >= 0 && c <= 255)),
        ].sort((a, b) => a - b)
      : [],
  };
}

/** Settings from storage; each malformed field falls back on its own. */
export function parseDebug(value: unknown): DebugSettings {
  if (typeof value !== 'object' || value === null) return defaultDebug;
  const { rendered, shading, overlays, lidar } = value as Record<string, unknown>;
  const checked = (typeof overlays === 'object' && overlays) as Record<string, unknown> | false;
  return {
    rendered: typeof rendered === 'boolean' ? rendered : defaultDebug.rendered,
    shading: shadings.some(([key]) => key === shading)
      ? (shading as DebugShading)
      : defaultDebug.shading,
    overlays: Object.fromEntries(
      overlayKeys.map((key) => [key, checked ? checked[key] === true : false]),
    ) as Record<DebugOverlay, boolean>,
    lidar: parseLidar(lidar),
  };
}

/** What a view draws: 3D-only views drop out in 2D, and nothing is on without developer tools. */
export function activeDebug(settings: DebugSettings, enabled: boolean, view3D: boolean) {
  if (!enabled) return null;
  const overlays = { ...settings.overlays };
  if (!view3D) for (const key of overlayKeys) if (only3D.has(key)) overlays[key] = false;
  const plain = !settings.rendered || (!view3D && only3D.has(settings.shading));
  return {
    rendered: settings.rendered,
    shading: plain ? 'normal' : settings.shading,
    overlays,
    // The LiDAR points are drawn in 3D only.
    lidar: view3D ? settings.lidar : { ...settings.lidar, shown: false },
  } satisfies DebugSettings;
}

/** `?debug` in the address turns developer tools on for the visit, as the switch does. */
export function debugFromUrl(search: string) {
  return new URLSearchParams(search).has('debug');
}
