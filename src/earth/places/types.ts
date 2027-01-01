/** A place file: what people and their agents have said of one place, one entry for each thing said.
 * Plain data, one JSON file a place, read by `readPlace` (read.ts) and never run. A draft: README.md
 * explains it to an agent. */
import type { RuleEdit, RuleName } from '../contract';
import type { Control, RoofShape } from '../../schema/city';

/** The draft's number; a file of another draft is refused. */
export const FORMAT = 'earth-place-draft-2';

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

interface Common {
  why: string;
  /** What shows that it is so, or the word `estimate`. */
  evidence: 'estimate' | Evidence[];
  /** Who made it, as they are to be credited; of an agent, the exact model too. */
  author: string;
  /** What it was made from. */
  source: string;
  licence: string;
  /** ISO 8601, a day. */
  date: string;
  history: History;
}
export interface Evidence {
  /** What is to be seen there, and when it was taken. */
  what: string;
  url?: string;
  /** Who made it, and its terms. */
  credit?: string;
}

/** The rules of some blocks, for those of their buildings that the filter lets through. */
export interface AreaEntry extends Common {
  affects: { area: LonLat[]; only?: Filter };
  /** Of one subject (`subjectsOf`): else a guess at the walls would make an estimate of roofs that
   * were counted, and nobody could revise the one without the other. */
  edit: Pick<RuleEdit, 'set' | 'clear'>;
}
const subjects: Record<RuleName, 'heights' | 'roofs' | 'walls'> = {
  ...{ defaultHeightM: 'heights', apartmentHeightM: 'heights' },
  ...{ roofShapes: 'roofs', apartmentRoofShapes: 'roofs', roofPitchDeg: 'roofs' },
  ...{ roofColours: 'roofs', flatRoofColours: 'roofs', wallColours: 'walls' },
};
/** What an area's edit says something of. */
export const subjectsOf = ({ set = {}, clear = [] }: AreaEntry['edit']) => [
  ...new Set([...(Object.keys(set) as RuleName[]), ...clear].map((name) => subjects[name])),
];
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
/** How a building is found again: by its ids, then by where it stands. */
export interface BuildingMark {
  /** `ContextAreaFeature.ref`: `overture:building/...`. */
  ref: string;
  /** The map object its outline is from: `osm:way/...`. */
  osm?: string;
  /** Its outline when the entry was made, the first corner not repeated. */
  outline: LonLat[];
  /** Whose the outline is and on what terms: it is copied, so the entry's own licence is not its. */
  outlineSource: string;
  outlineLicence: string;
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
  /** A `.glb` beside the place file, in the building's own frame: metres, x east, y up, z south, its
   * origin at the middle of the box round the outline, on the ground. */
  file: string;
  /** SHA-256 of the file, hex. */
  sha256: string;
  heightM: number;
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
/** An entry is never rewritten: a change is an entry of its own, based on the one before. */
export interface History {
  /** Its own, for good: small letters, digits and hyphens. */
  id: string;
  /** The entry it was made from; null for a first one. */
  basedOn: string | null;
  /** What was tried and not taken, so that nobody tries it again. */
  rejected: { tried: string; why: string }[];
  /** As the last line of the log has it. */
  state: State;
  log: Step[];
}
export interface Step {
  state: State;
  /** Who did it; of an agent, the exact model. */
  by: string;
  /** `by` is a person. */
  person?: true;
  date: string;
  why?: string;
}

export const isArea = (entry: Entry): entry is AreaEntry => 'area' in entry.affects;
export const isModel = (entry: Entry): entry is ModelEntry => 'model' in entry.edit;
export const isBuilding = (entry: Entry): entry is BuildingEntry =>
  'building' in entry.affects && !isModel(entry);
export const hasEvidence = ({ evidence }: Entry) => evidence !== 'estimate';
/** Whether it is drawn: a locked entry was accepted and stays until a person decides. */
export const stands = ({ history: { state } }: Entry) => state === 'accepted' || state === 'locked';
