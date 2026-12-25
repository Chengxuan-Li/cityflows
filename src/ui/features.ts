// TASK-527: the one list of what each build channel shows. The public site shows finished
// features only; the preview build (latest main) shows everything with a "Preview" badge.
// `VITE_CITYFLOWS_CHANNEL=public` builds the public site; unset or anything else is preview, so
// dev, tests and plain builds keep every feature.

export type Channel = 'public' | 'preview';

export const channelOf = (value: unknown): Channel => (value === 'public' ? 'public' : 'preview');

export const channel = channelOf(import.meta.env.VITE_CITYFLOWS_CHANNEL);
export const isPreview = channel === 'preview';

/** A tiled region in the app's interface (`?tiled`, src/tiled/app.tsx): streamed from its tiles,
 *  with no project, so read only. It has the run, the view and the Look page; nothing that opens,
 *  edits, saves or exports a project, and no page whose layers or data come from one. */
export const tiledRegion =
  typeof location !== 'undefined' && new URLSearchParams(location.search).has('tiled');

/** Each gated feature and the channels it shows on. A feature the owner calls finished moves to
 *  'public' (shown everywhere), and its gates can then go. */
const features = {
  /** New › Generate a city…, and a generated city's options in the empty inspector. */
  generate: 'preview',
  /** New › Test layouts, and `?city=` naming one of them. */
  testLayouts: 'preview',
  /** The OpenStreetMap import wizard. */
  import: 'preview',
  /** Open and Save project, ⌘O and ⌘S; Export data stays. */
  openSave: 'preview',
  /** Undo and Redo, ⌘Z and ⇧⌘Z. */
  undo: 'preview',
  /** The toolbox, tool keys and tool options, every edit control in the inspector, map handles,
   *  Delete, multi-select, the replace question and the edit notices. Read-only details stay. */
  editing: 'preview',
  /** The Bus lines planning section of the sidebar. */
  busLines: 'preview',
  /** The Demand section of the sidebar. */
  demand: 'preview',
  /** The Compare section and its "Comparison road usage" layer. */
  compare: 'preview',
  /** The Validation section and its "Disconnected roads" layer. */
  validation: 'preview',
  /** Developer tools: the Visual quality switch, the Debug section, `?debug`. */
  debug: 'preview',
  /** The marking style (Germany, United States, United Kingdom) in Layers. */
  markingStyle: 'preview',
} as const satisfies Record<string, Channel>;

export type Feature = keyof typeof features;
export const featureIds = Object.keys(features) as Feature[];
const shownOn: Record<Feature, Channel> = features;

/** Whether the build (or the channel given) shows the feature. */
export const featureEnabled = (id: Feature, on: Channel = channel) =>
  on === 'preview' || shownOn[id] === 'public';

/** TASK-531: the panel's Develop page holds the unfinished features of the floating panel; a build
 *  that hides them all has no such page. */
export const developFeatures: readonly Feature[] = [
  'demand',
  'busLines',
  'compare',
  'validation',
  'debug',
  'generate',
  'testLayouts',
  'markingStyle',
];
export const hasDevelop = (on: Channel = channel) =>
  developFeatures.some((id) => featureEnabled(id, on));
