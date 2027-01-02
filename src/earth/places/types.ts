/** A place file: what people and their agents have said of one place, one entry for each thing said.
 * Plain data, one JSON file a place, read by `readPlace` (read.ts) and never run. README.md explains it
 * to an agent, and schema.json is the same for a program. */
import type { RuleEdit } from '../contract';
import type { Control, RoofShape } from '../../schema/city';

/** A file of another format is refused. */
export const FORMAT = 'earth-place-3';

/** Degrees: longitude, then latitude. */
export type LonLat = [lon: number, lat: number];

export interface Place {
  format: typeof FORMAT;
  name: string;
  /** What the file is about: entries lie within it. An outline, its first corner not repeated. */
  area: LonLat[];
  entries: Entry[];
}

export type Entry = AreaEntry | BuildingEntry | ModelEntry | JunctionEntry;

interface Common extends Words {
  /** Who made it, as they are to be credited; of an agent, the exact model too. */
  author: string;
  /** What it was made from. */
  source: string;
  licence: string;
  /** ISO 8601, a day. */
  date: string;
  history: History;
}
/** What an entry says of itself, in words, as much as its author likes. Nothing of it decides what is
 * drawn: that is for whoever reviews the entry. */
export const wordFields = ['why', 'method', 'evidence', 'confidence'] as const;
export type Words = Partial<Record<(typeof wordFields)[number], string>>;

/** The rules of some blocks, for those of their buildings that the filter lets through. */
export interface AreaEntry extends Common {
  affects: { area: LonLat[]; only?: Filter };
  edit: Pick<RuleEdit, 'set' | 'clear'>;
}
/** All that is given must hold. */
export interface Filter {
  /** The building's kind as mapped (`house`, `apartments`); `untagged` for one without. */
  kinds?: string[];
  /** The ground it covers, from and up to, m². */
  groundM2?: [number, number];
  /** Its height as mapped; a building without one is not let through. */
  heightM?: [number, number];
}

/** One building by its values. */
export interface BuildingEntry extends Common {
  affects: { building: BuildingMark };
  edit: { set?: BuildingSet; clear?: BuildingField[] };
}
/** One building as a model of its own, where values cannot say it. */
export interface ModelEntry extends Common {
  affects: { building: BuildingMark };
  edit: { model: Model };
}
/** How a building is found again: by its ids, then by where it stands. One of `at` and `outline` is
 * there, so that an id of another building is found out. */
export interface BuildingMark {
  /** A point within it. */
  at?: LonLat;
  /** The map object its outline is from: `osm:way/...`. */
  osm?: string;
  /** `ContextAreaFeature.ref`: `overture:building/...`. */
  ref?: string;
  /** Its outline when the entry was made, the first corner not repeated. */
  outline?: LonLat[];
  /** Whose the outline is and on what terms: it is copied, so the entry's own licence is not its. */
  outlineSource?: string;
  outlineLicence?: string;
}
/** The fields of `ContextAreaFeature` by their names; each part of its roof is a field of its own. */
export interface BuildingSet {
  sub?: string;
  heightM?: number;
  levels?: number;
  /** `#rrggbb`. */
  colour?: string;
  material?: string;
  roof?: {
    shape?: RoofShape;
    /** From the eaves to the ridge. */
    heightM?: number;
    levels?: number;
    colour?: string;
    material?: string;
    orientation?: 'along' | 'across';
    directionDeg?: number;
  };
}
export const buildingFields = [
  ...(['sub', 'heightM', 'levels', 'colour', 'material'] as const),
  ...(['roof.shape', 'roof.heightM', 'roof.levels', 'roof.colour', 'roof.material'] as const),
  ...(['roof.orientation', 'roof.directionDeg'] as const),
] as const;
export type BuildingField = (typeof buildingFields)[number];
export interface Model {
  /** A `.glb` beside the place file. In metres, x east, y up, z south, its origin at the middle of the
   * box round the building's outline, on the ground; what follows is for one that is made otherwise. */
  file: string;
  /** SHA-256 of the file, hex. */
  sha256: string;
  /** Of its highest point over the ground, as it stands: shows that its units were understood. */
  heightM: number;
  /** So many times its own size, then turned clockwise as seen from above, then moved. */
  scale?: number;
  turnDeg?: number;
  offsetM?: [east: number, north: number, up: number];
}

/** One junction as it is. */
export interface JunctionEntry extends Common {
  affects: { junction: { osm: string; at: LonLat } };
  edit: { set?: JunctionSet; clear?: JunctionField[] };
}
/** In the terms of the editor's commands (`setControl`, `setCrossing`), with the map's ways in place of
 * the city's roads, whose numbers change with each import. */
export interface JunctionSet {
  control?: Control;
  /** Of `yield` and `stop`: the ways that give way, `osm:way/...`. */
  minorWays?: string[];
  /** Whether there is a crossing over each way at this junction. */
  crossings?: { way: string; crossing: boolean }[];
}
export const junctionFields = ['control', 'minorWays', 'crossings'] as const;
export type JunctionField = (typeof junctionFields)[number];

export const states = ['proposed', 'accepted', 'replaced', 'locked'] as const;
export type State = (typeof states)[number];
/** An entry is never rewritten: a change is an entry of its own, based on the one before. In a file all
 * but `id` may be left out: the entry is then a first one, and proposed. */
export interface History {
  /** Its own, for good: small letters, digits and hyphens. */
  id: string;
  /** The entry it was made from; null for a first one. */
  basedOn: string | null;
  /** What was tried and not taken, for whoever comes next. */
  rejected: { tried: string; why: string }[];
  /** As the last line of the log has it. */
  state: State;
  log: Step[];
}
export interface Step {
  state: State;
  /** Who did it; of an agent, the exact model. */
  by: string;
  /** Of whoever decided: a person or an AI. */
  reviewer?: 'person' | 'AI';
  date: string;
  why?: string;
}

export const isArea = (entry: Entry): entry is AreaEntry => 'area' in entry.affects;
export const isModel = (entry: Entry): entry is ModelEntry => 'model' in entry.edit;
export const isBuilding = (entry: Entry): entry is BuildingEntry =>
  'building' in entry.affects && !isModel(entry);
/** Who accepted it: a person, wherever one did. Not what was taken back since. */
export const reviewOf = ({ history: { log } }: Entry): Step | undefined => {
  const back = log.findLastIndex(({ state }) => state === 'replaced');
  const taken = log.slice(back + 1).filter(({ state }) => state === 'accepted');
  return taken.find(({ reviewer }) => reviewer === 'person') ?? taken.at(-1);
};
/** Whether it is drawn: a locked entry was accepted and stays until a person decides. */
export const stands = ({ history: { state } }: Entry) => state === 'accepted' || state === 'locked';
