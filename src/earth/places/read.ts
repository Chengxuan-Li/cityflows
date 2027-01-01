/** Reads a place file. As rules/validate.ts reads rules: known fields within limits alone, copied one
 * by one into a new object; nothing in the file is run or followed. */
import { validateEdit } from '../rules';
import { cleanText, isObject, limits as ruleLimits } from '../rules/validate';
import type { RoofShape } from '../../schema/city';
import {
  FORMAT,
  buildingFields,
  hasEvidence,
  junctionFields,
  states,
  subjectsOf,
  type BuildingSet,
  type Entry,
  type Evidence,
  type Filter,
  type History,
  type JunctionSet,
  type LonLat,
  type Place,
} from './types';

export const limits = {
  /** Characters of the file. */
  file: 2_000_000,
  entries: 2000,
  corners: 500,
  text: 400,
  list: 50,
  levels: [0.5, 150],
  roofM: [0, 80],
  /** A place is a town at most, degrees from side to side. */
  acrossDeg: 0.5,
} as const;

const shapes = [
  ...(['flat', 'gabled', 'hipped', 'pyramidal', 'skillion', 'mansard', 'gambrel'] as const),
  ...(['half-hipped', 'round', 'dome', 'onion'] as const),
] satisfies RoofShape[];
/** Those that the generator draws (facade-style.ts `mappedMaterial`, roof-finish.ts `mappedFinish`): another word
 * would be taken and change nothing. */
const wallMaterials = [
  ...['brick', 'bricks', 'clay', 'plaster', 'render', 'stucco', 'cement_block', 'stone'],
  ...['sandstone', 'limestone', 'granite', 'marble', 'concrete', 'reinforced_concrete', 'panel'],
  ...['metal', 'steel', 'glass', 'wood', 'timber_framing'],
];
const roofMaterials = [
  ...['tile', 'tiles', 'roof_tiles', 'metal', 'concrete', 'slate', 'glass', 'gravel'],
  ...['copper', 'zinc', 'asphalt', 'asphalt_shingle', 'tar_paper', 'bitumen', 'wood', 'grass'],
];

export type ReadPlace = { ok: true; place: Place } | { ok: false; errors: string[] };
type Json = Record<string, unknown>;

/** Collects what is wrong, each with where it is. */
class Reading {
  readonly errors: string[] = [];
  say(at: string, what: string) {
    if (this.errors.length < 100) this.errors.push(`${at}: ${what}`);
  }
  object(at: string, value: unknown, known: readonly string[]): Json {
    if (!isObject(value)) {
      this.say(at, 'must be an object.');
      return {};
    }
    for (const key of Object.keys(value).slice(0, limits.list))
      if (!known.includes(key)) this.say(at, `"${key.slice(0, 40)}" is not known here.`);
    return value;
  }
  list(at: string, value: unknown, most: number): unknown[] {
    if (Array.isArray(value) && value.length <= most) return value;
    this.say(at, `must be a list of at most ${most}.`);
    return [];
  }
  text(at: string, value: unknown, most: number = limits.text): string {
    const text = typeof value === 'string' && value.length <= most ? cleanText(value) : undefined;
    if (!text) this.say(at, `must be a text of 1 to ${most} characters.`);
    return text ?? '';
  }
  match(at: string, value: unknown, pattern: RegExp, like: string): string {
    if (typeof value === 'string' && pattern.test(value)) return value;
    this.say(at, `must be like ${like}.`);
    return '';
  }
  number(at: string, value: unknown, [low, high]: readonly [number, number]): number {
    if (typeof value === 'number' && value >= low && value <= high) return value;
    this.say(at, `must be a number from ${low} to ${high}.`);
    return low;
  }
  oneOf<T extends string>(at: string, value: unknown, of: readonly T[]): T {
    const found = of.find((one) => one === value);
    if (!found) this.say(at, `must be one of ${of.join(', ')}.`);
    return found ?? of[0]!;
  }
  day(at: string, value: unknown): string {
    const day = this.match(at, value, /^\d{4}-\d\d-\d\d$/, '2027-01-31');
    if (day && Number.isNaN(Date.parse(day))) this.say(at, 'is no day.');
    return day;
  }
  lonLat(at: string, value: unknown): LonLat {
    const [lon, lat] = this.list(at, value, 2);
    return [this.number(at, lon, [-180, 180]), this.number(at, lat, [-85, 85])];
  }
  outline(at: string, value: unknown): LonLat[] {
    const ring = this.list(at, value, limits.corners).map((point) => this.lonLat(at, point));
    if (ring.length < 3) this.say(at, 'must have three corners or more.');
    for (const i of [0, 1] as const) {
      const along = ring.map((point) => point[i]);
      if (Math.max(...along) - Math.min(...along) > limits.acrossDeg) this.say(at, 'is too large.');
    }
    return ring;
  }
}

/** The fields that are there, each by its reader. */
function fields<T extends object>(
  of: Json,
  readers: { [K in keyof T]-?: (value: unknown) => T[K] },
): T {
  const taken = {} as T;
  for (const key of Object.keys(readers) as (keyof T & string)[])
    if (Object.hasOwn(of, key) && of[key] !== undefined) taken[key] = readers[key](of[key]);
  return taken;
}

const colour = (r: Reading, at: string) => (value: unknown) =>
  r.match(at, value, /^#[0-9a-f]{6}$/i, '#c8b9a0').toLowerCase();

function buildingSet(r: Reading, at: string, value: unknown): BuildingSet {
  const keys = ['sub', 'heightM', 'levels', 'colour', 'material', 'roof'];
  const readers = (at: string, materials: string[], metres: readonly [number, number]) => ({
    heightM: (v: unknown) => r.number(`${at}.heightM`, v, metres),
    levels: (v: unknown) => r.number(`${at}.levels`, v, limits.levels),
    colour: colour(r, `${at}.colour`),
    material: (v: unknown) => r.oneOf(`${at}.material`, v, materials),
  });
  return fields<BuildingSet>(r.object(at, value, keys), {
    sub: (v) => r.match(`${at}.sub`, v, /^[a-z_]{2,40}$/, 'house'),
    ...readers(at, wallMaterials, ruleLimits.heightM),
    roof: (v) => {
      const roof = `${at}.roof`;
      const keys = ['shape', 'heightM', 'levels', 'colour', 'material'];
      return fields<NonNullable<BuildingSet['roof']>>(
        r.object(roof, v, [...keys, 'orientation', 'directionDeg']),
        {
          shape: (v) => r.oneOf(`${roof}.shape`, v, shapes),
          ...readers(roof, roofMaterials, limits.roofM),
          orientation: (v) => r.oneOf(`${roof}.orientation`, v, ['along', 'across'] as const),
          directionDeg: (v) => r.number(`${roof}.directionDeg`, v, [0, 360]),
        },
      );
    },
  });
}

const way = /^osm:way\/\d+$/;
function junctionSet(r: Reading, at: string, value: unknown): JunctionSet {
  return fields<JunctionSet>(r.object(at, value, junctionFields), {
    control: (v) =>
      r.oneOf(`${at}.control`, v, ['uncontrolled', 'yield', 'stop', 'signal'] as const),
    minorWays: (v) =>
      r
        .list(`${at}.minorWays`, v, limits.list)
        .map((one) => r.match(`${at}.minorWays`, one, way, 'osm:way/123')),
    crossings: (v) =>
      r.list(`${at}.crossings`, v, limits.list).map((one) => {
        const given = r.object(`${at}.crossings`, one, ['way', 'crossing']);
        if (typeof given.crossing !== 'boolean') r.say(`${at}.crossings`, 'needs true or false.');
        return {
          way: r.match(`${at}.crossings.way`, given.way, way, 'osm:way/123'),
          crossing: given.crossing === true,
        };
      }),
  });
}

/** `set` and `clear` of a building or a junction; of an area, rules/edit.ts reads them. */
function changes<S extends object, F extends string>(
  r: Reading,
  at: string,
  edit: Json,
  known: readonly F[],
  set: (at: string, value: unknown) => S,
): { set?: S; clear?: F[] } {
  const made = {
    ...(edit.set !== undefined && { set: set(`${at}.set`, edit.set) }),
    ...(edit.clear !== undefined && {
      clear: r
        .list(`${at}.clear`, edit.clear, known.length)
        .map((one) => r.oneOf(`${at}.clear`, one, known)),
    }),
  };
  if (!Object.keys(made.set ?? {}).length && !made.clear?.length) r.say(at, 'changes nothing.');
  for (const field of made.clear ?? []) {
    const value = field
      .split('.')
      .reduce<unknown>((from, key) => (from as Json | undefined)?.[key], made.set);
    if (value !== undefined) r.say(at, `"${field}" is both set and cleared.`);
  }
  return made;
}

const range = (r: Reading, at: string) => (value: unknown) => {
  const [low, high] = r.list(at, value, 2).map((n) => r.number(at, n, [0, 1_000_000]));
  if (low === undefined || high === undefined || low > high) r.say(at, 'must be [from, up to].');
  return [low ?? 0, high ?? 0] as [number, number];
};

const affected = ['area', 'building', 'junction'] as const;
function target(r: Reading, at: string, entry: Json): Pick<Entry, 'affects' | 'edit'> {
  const affects = r.object(`${at}.affects`, entry.affects, [...affected, 'only']);
  const kinds = affected.filter((kind) => Object.hasOwn(affects, kind));
  if (kinds.length !== 1)
    r.say(`${at}.affects`, 'must name one area, one building or one junction.');
  const [kind] = kinds;
  if (affects.only !== undefined && kind !== 'area') r.say(`${at}.affects`, '"only" is for areas.');

  if (kind === 'area') {
    const only =
      affects.only === undefined
        ? undefined
        : fields<Filter>(r.object(`${at}.only`, affects.only, ['kinds', 'groundM2', 'heightM']), {
            kinds: (v) =>
              r
                .list(`${at}.only.kinds`, v, limits.list)
                .map((one) => r.match(`${at}.only.kinds`, one, /^[a-z_]{2,40}$/, 'house')),
            groundM2: range(r, `${at}.only.groundM2`),
            heightM: range(r, `${at}.only.heightM`),
          });
    const given = r.object(`${at}.edit`, entry.edit, ['set', 'clear']);
    const edit = validateEdit({ ...given });
    if (!edit.ok) for (const error of edit.errors) r.say(`${at}.edit`, error);
    const about = edit.ok ? subjectsOf(edit.edit) : [];
    if (about.length > 1)
      r.say(at, `says something of ${about.join(' and ')}: make an entry of each.`);
    return {
      affects: { area: r.outline(`${at}.affects.area`, affects.area), ...(only && { only }) },
      edit: edit.ok ? edit.edit : {},
    };
  }

  if (kind === 'junction') {
    const mark = r.object(`${at}.affects.junction`, affects.junction, ['osm', 'at']);
    const edit = r.object(`${at}.edit`, entry.edit, ['set', 'clear']);
    return {
      affects: {
        junction: {
          osm: r.match(`${at}.affects.junction.osm`, mark.osm, /^osm:node\/\d+$/, 'osm:node/123'),
          at: r.lonLat(`${at}.affects.junction.at`, mark.at),
        },
      },
      edit: changes(r, `${at}.edit`, edit, junctionFields, (at, v) => junctionSet(r, at, v)),
    };
  }

  const where = `${at}.affects.building`;
  const terms = ['outlineSource', 'outlineLicence'] as const;
  const mark = r.object(where, affects.building, ['ref', 'osm', 'outline', ...terms]);
  const building = {
    ref: r.match(`${where}.ref`, mark.ref, /^[a-z]+:[\w./#-]{1,120}$/, 'overture:building/...'),
    ...(mark.osm !== undefined && {
      osm: r.match(`${where}.osm`, mark.osm, /^osm:(way|relation)\/\d+$/, 'osm:way/123'),
    }),
    outline: r.outline(`${where}.outline`, mark.outline),
    outlineSource: r.text(`${where}.outlineSource`, mark.outlineSource),
    outlineLicence: r.text(`${where}.outlineLicence`, mark.outlineLicence),
  };
  const edit = r.object(`${at}.edit`, entry.edit, ['set', 'clear', 'model']);
  if (edit.model === undefined)
    return {
      affects: { building },
      edit: changes(r, `${at}.edit`, edit, buildingFields, (at, v) => buildingSet(r, at, v)),
    };
  if (edit.set !== undefined || edit.clear !== undefined)
    r.say(`${at}.edit`, 'is a model or values, not both.');
  const model = r.object(`${at}.edit.model`, edit.model, ['file', 'sha256', 'heightM']);
  return {
    affects: { building },
    edit: {
      model: {
        // A name alone: no folder above, and no address of elsewhere.
        file: r.match(`${at}.edit.model.file`, model.file, /^[a-z0-9-]{1,80}\.glb$/, 'hall.glb'),
        sha256: r.match(`${at}.edit.model.sha256`, model.sha256, /^[0-9a-f]{64}$/, '64 hex digits'),
        heightM: r.number(`${at}.edit.model.heightM`, model.heightM, ruleLimits.heightM),
      },
    },
  };
}

function evidence(r: Reading, at: string, value: unknown): 'estimate' | Evidence[] {
  if (value === 'estimate') return value;
  if (typeof value === 'string' || (Array.isArray(value) && !value.length)) {
    r.say(at, 'must be the word "estimate" or a list of what shows it.');
    return 'estimate';
  }
  return r.list(at, value, limits.list).map((one) =>
    fields<Evidence>(r.object(at, one, ['what', 'url', 'credit']), {
      what: (v) => r.text(`${at}.what`, v),
      url: (v) => r.match(`${at}.url`, v, /^https:\/\/[^\s"'<>]{4,500}$/, 'https://...'),
      credit: (v) => r.text(`${at}.credit`, v),
    }),
  );
}

const ID = /^[a-z0-9][a-z0-9-]{2,79}$/;
function history(r: Reading, at: string, value: unknown): History {
  const given = r.object(at, value, ['id', 'basedOn', 'rejected', 'state', 'log']);
  const log = r.list(`${at}.log`, given.log, limits.list).map((one, i) => {
    const where = `${at}.log[${i}]`;
    const step = r.object(where, one, ['state', 'by', 'person', 'date', 'why']);
    if (step.person !== undefined && step.person !== true)
      r.say(where, '"person" is true or left out.');
    return {
      state: r.oneOf(`${where}.state`, step.state, states),
      by: r.text(`${where}.by`, step.by),
      ...(step.person === true && { person: true as const }),
      date: r.day(`${where}.date`, step.date),
      ...(step.why !== undefined && { why: r.text(`${where}.why`, step.why) }),
    };
  });
  const state = r.oneOf(`${at}.state`, given.state, states);
  if (log[0]?.state !== 'proposed') r.say(`${at}.log`, 'must begin with "proposed".');
  if (log.at(-1)?.state !== state) r.say(`${at}.state`, 'must be the last one of the log.');
  if (log.some(({ date }, i) => i && date < log[i - 1]!.date))
    r.say(`${at}.log`, 'must be in the order of its days.');
  return {
    id: r.match(`${at}.id`, given.id, ID, 'linden-120-roof'),
    basedOn:
      given.basedOn === null ? null : r.match(`${at}.basedOn`, given.basedOn, ID, 'an id, or null'),
    rejected: r.list(`${at}.rejected`, given.rejected, limits.list).map((one) => {
      const given = r.object(`${at}.rejected`, one, ['tried', 'why']);
      return {
        tried: r.text(`${at}.rejected.tried`, given.tried),
        why: r.text(`${at}.rejected.why`, given.why),
      };
    }),
    state,
    log,
  };
}

const entryFields = [
  ...['affects', 'edit', 'why', 'evidence', 'author', 'source', 'licence', 'date', 'history'],
];

/** The text of a place file, or its parsed content. */
export function readPlace(json: unknown): ReadPlace {
  const r = new Reading();
  let given = json;
  if (typeof json === 'string') {
    if (json.length > limits.file) return { ok: false, errors: ['The file is too long.'] };
    try {
      given = JSON.parse(json);
    } catch {
      return { ok: false, errors: ['The file is not valid JSON.'] };
    }
  }
  const file = r.object('file', given, ['format', 'name', 'area', 'entries']);
  if (file.format !== FORMAT)
    return { ok: false, errors: [`The file must have the "format" "${FORMAT}".`] };

  const entries = r.list('entries', file.entries, limits.entries).map((one, i) => {
    const id = isObject(one) && isObject(one.history) ? one.history.id : undefined;
    const at = typeof id === 'string' && ID.test(id) ? id : `entries[${i}]`;
    const entry = r.object(at, one, entryFields);
    return {
      ...target(r, at, entry),
      why: r.text(`${at}.why`, entry.why),
      evidence: evidence(r, `${at}.evidence`, entry.evidence),
      author: r.text(`${at}.author`, entry.author),
      source: r.text(`${at}.source`, entry.source),
      licence: r.text(`${at}.licence`, entry.licence),
      date: r.day(`${at}.date`, entry.date),
      history: history(r, `${at}.history`, entry.history),
    } as Entry;
  });
  const place: Place = {
    format: FORMAT,
    name: r.text('name', file.name),
    area: r.outline('area', file.area),
    entries,
  };
  if (!r.errors.length) together(r, place);
  return r.errors.length ? { ok: false, errors: r.errors } : { ok: true, place };
}

/** What only the entries together can show. */
function together(r: Reading, { entries }: Place) {
  const byId = new Map<string, Entry>();
  for (const entry of entries) {
    const { id, basedOn, log } = entry.history;
    if (byId.has(id)) r.say(id, 'is there twice.');
    // In the file's order an entry comes after the one it was made from, so there is no circle.
    if (basedOn && !byId.has(basedOn))
      r.say(id, `is based on "${basedOn}", which is not above it.`);
    byId.set(id, entry);
    for (const { state, by, person } of log)
      if (state === 'accepted' && by === entry.author && !person)
        r.say(id, 'was accepted by the run that made it.');
    for (const one of hasEvidence(entry) ? (entry.evidence as Evidence[]) : [])
      if (!one.what) r.say(id, 'has evidence that does not say what it shows.');
  }
}
