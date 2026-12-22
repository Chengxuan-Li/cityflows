// TASK-591: a survey's point classes beside it, as the bench's classifier wrote them, so that the
// LiDAR view colours and filters by our classes without running a classifier. For `<name>.las`:
// `<name>.classes.bin`, one byte a point in the file's point order, its class code; and
// `<name>.classes.json`, which says what the codes are. Any classifier writes the same two files.

export const sidecarFormat = 'cityflows-lidar-classes/1';

export interface ClassEntry {
  code: number;
  key: string;
  name: string;
  /** `#rrggbb`. */
  colour: string;
  /** The ASPRS code a reader that knows only those falls back to. */
  parent?: number;
}

export interface Sidecar {
  format: typeof sidecarFormat;
  /** The survey's file name. */
  las: string;
  /** Its point count: the `.bin`'s length. */
  points: number;
  source: {
    classifier: string;
    version: string;
    /** SHA-256 of what decided the classes: the classifier's source files and its inputs. */
    sources: string;
  };
  table: ClassEntry[];
  /** Points by code, as the `.bin` holds them. */
  counts: Record<string, number>;
}

/** The ASPRS codes `classify()` (TASK-580) gives, coloured as TASK-590's table. */
export const asprsTable: readonly ClassEntry[] = [
  { code: 1, key: 'unresolved', name: 'Unresolved', colour: '#9e9e9e' },
  { code: 2, key: 'ground', name: 'Ground', colour: '#a1887f' },
  { code: 3, key: 'low', name: 'Low vegetation', colour: '#c5e1a5' },
  { code: 4, key: 'medium', name: 'Medium vegetation', colour: '#7cb342' },
  { code: 5, key: 'high', name: 'High vegetation', colour: '#2e7d32' },
  { code: 6, key: 'building', name: 'Building', colour: '#e53935' },
  { code: 7, key: 'noise', name: 'Noise', colour: '#e040fb' },
  { code: 9, key: 'water', name: 'Water', colour: '#1e88e5' },
  { code: 17, key: 'bridge', name: 'Bridge deck', colour: '#8d6e63' },
  { code: 18, key: 'highNoise', name: 'High noise', colour: '#aa00ff' },
];

/** What a file is to the view: a survey, or one of a survey's two class files; null otherwise. */
export function surveyFile(fileName: string) {
  const match = /^(.*?)(\.las|\.classes\.bin|\.classes\.json)$/i.exec(fileName);
  if (!match) return null;
  const kind = match[2]!.toLowerCase();
  return {
    survey: match[1]!,
    kind: kind === '.las' ? 'las' : kind === '.classes.bin' ? 'points' : 'table',
  } as const;
}

/** Points by code. */
export function countCodes(bytes: Uint8Array) {
  const counts = new Uint32Array(256);
  for (const code of bytes) counts[code]!++;
  return counts;
}

/** A sidecar's `.json` as written: `points` its codes, `source` what wrote them. */
export function sidecarOf(
  las: string,
  points: Uint8Array,
  source: Sidecar['source'],
  table: readonly ClassEntry[],
): Sidecar {
  const counts = countCodes(points);
  return {
    format: sidecarFormat,
    las,
    points: points.length,
    source,
    table: [...table],
    counts: Object.fromEntries(
      [...counts.keys()].filter((code) => counts[code]).map((code) => [code, counts[code]!]),
    ),
  };
}

const isCode = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255;

/** A `.classes.json`'s text, checked; each problem names `file`. */
export function parseSidecar(text: string, file: string): Sidecar {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON (${(error as Error).message})`, { cause: error });
  }
  const fail = (what: string) => new Error(`${file}: ${what}`);
  const { format, las, points, source, table, counts } = (value ?? {}) as Record<string, unknown>;
  if (format !== sidecarFormat) throw fail(`"format" must be "${sidecarFormat}"`);
  if (typeof las !== 'string' || !las) throw fail('"las" must name the survey');
  if (!Number.isInteger(points) || (points as number) < 0)
    throw fail('"points" must be the survey\'s point count');
  const { classifier, version, sources } = (source ?? {}) as Record<string, unknown>;
  if (![classifier, version, sources].every((s) => typeof s === 'string'))
    throw fail('"source" needs "classifier", "version" and "sources"');
  if (!Array.isArray(table) || !table.length) throw fail('"table" must list the classes');
  const entries = table.map((entry: unknown, i) => {
    const { code, key, name, colour, parent } = (entry ?? {}) as Record<string, unknown>;
    if (
      !isCode(code) ||
      typeof key !== 'string' ||
      !key ||
      typeof name !== 'string' ||
      !name ||
      typeof colour !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(colour) ||
      (parent !== undefined && !isCode(parent))
    )
      throw fail(
        `table entry ${i + 1} needs a code 0 to 255, a key, a name and a colour #rrggbb (and a parent code, if any)`,
      );
    return { code, key, name, colour, ...(parent !== undefined && { parent }) } as ClassEntry;
  });
  const codes = new Set(entries.map((e) => e.code));
  if (codes.size < entries.length) throw fail('"table" lists a code twice');
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts))
    throw fail('"counts" must map codes to point counts');
  let total = 0;
  for (const [code, n] of Object.entries(counts)) {
    if (!codes.has(Number(code))) throw fail(`code ${code} is counted but not in "table"`);
    if (!Number.isInteger(n) || (n as number) < 0) throw fail(`the count of code ${code}`);
    total += n as number;
  }
  if (total !== points) throw fail(`"counts" add up to ${total}, not "points" (${points})`);
  return {
    format,
    las,
    points: points as number,
    source: source as Sidecar['source'],
    table: entries,
    counts: counts as Record<string, number>,
  };
}

/** A survey's `.bin` against its `.json` and the survey's point count; each problem names it. */
export function checkSidecar(sidecar: Sidecar, bytes: Uint8Array, lasCount: number, file: string) {
  if (bytes.length !== lasCount)
    throw new Error(`${file} has ${bytes.length} classes for ${lasCount} points of ${sidecar.las}`);
  const counts = countCodes(bytes);
  for (let code = 0; code < 256; code++)
    if (counts[code] !== (sidecar.counts[code] ?? 0))
      throw new Error(
        `${file} has ${counts[code]} points of code ${code}; its .json counts ${sidecar.counts[code] ?? 0}`,
      );
}

/** The class files among `files`, paired with the surveys by name: null when there are none;
 * a survey without its two files while others have them, or a file without its survey, is an
 * error naming it. */
export function pairSidecars<F extends { name: string }>(files: readonly F[]) {
  const las: F[] = [];
  const found = new Map<string, { table?: F; points?: F }>();
  for (const file of files) {
    const kind = surveyFile(file.name);
    if (!kind) throw new Error(`${file.name} is not a survey (.las) or its classes`);
    if (kind.kind === 'las') las.push(file);
    else found.set(kind.survey, { ...found.get(kind.survey), [kind.kind]: file });
  }
  if (!found.size) return { las, classes: null };
  const names = new Set(las.map((file) => surveyFile(file.name)!.survey));
  for (const [survey, pair] of found) {
    if (!names.has(survey))
      throw new Error(`${(pair.table ?? pair.points)!.name} has no survey ${survey}.las with it`);
    if (!pair.table || !pair.points)
      throw new Error(
        `${survey}.las needs both ${survey}.classes.bin and ${survey}.classes.json; one is missing`,
      );
  }
  const classes = las.map((file) => {
    const survey = surveyFile(file.name)!.survey;
    const pair = found.get(survey);
    if (!pair)
      throw new Error(`${file.name} has no class files (${survey}.classes.bin and .classes.json)`);
    return pair as { table: F; points: F };
  });
  return { las, classes };
}

/** One table for several surveys' sidecars; two that name a code differently are an error. */
export function mergeTables(sidecars: readonly { sidecar: Sidecar; file: string }[]) {
  const table = new Map<number, { entry: ClassEntry; file: string }>();
  for (const { sidecar, file } of sidecars)
    for (const entry of sidecar.table) {
      const seen = table.get(entry.code);
      if (!seen) table.set(entry.code, { entry, file });
      else if (
        seen.entry.key !== entry.key ||
        seen.entry.name !== entry.name ||
        seen.entry.colour.toLowerCase() !== entry.colour.toLowerCase()
      )
        throw new Error(`${seen.file} and ${file} describe class ${entry.code} differently`);
    }
  return [...table.values()].map(({ entry }) => entry).sort((a, b) => a.code - b.code);
}
