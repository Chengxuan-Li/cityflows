import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createRandom } from '../../src/geo/random';

/**
 * TASK-563: a blind judge for generated towns. A reviewer outside this project (the Codex CLI,
 * another vendor's model) compares a reference series with a generated one of the same
 * morphology from matched images and fingerprint tables, without being told which is which,
 * and reports which looks real, a similarity rubric and concrete differences.
 *
 * Series follow TASK-562's layout: `<root>/<series-id>/{figure-ground,map2d,oblique-a,oblique-b,
 * street}.png`, `fingerprint.json`, and `meta.json` as `dev/reference/capture.ts` writes it: `kind` (reference or
 * generated), `morphology`, `seed`; its `source` (the extract or the generator's options) is never read.
 */

export const VIEWS = ['figure-ground', 'map2d', 'oblique-a', 'oblique-b', 'street'] as const;
export type View = (typeof VIEWS)[number];
const VIEW_NAMES: Record<View, string> = {
  'figure-ground': 'figure-ground',
  map2d: '2D map',
  'oblique-a': 'first oblique view',
  'oblique-b': 'second oblique view',
  street: 'street view',
};
export const DIMENSIONS = [
  'streetPattern',
  'blockSize',
  'grain',
  'coverage',
  'heights',
  'streetWall',
  'parking',
  'greenery',
  'character',
] as const;
/** TASK-570: the facade rubric (`--rubric facade`, brief-facade.txt): the buildings' design only,
 *  from the 3D views; a run answers one rubric or the other, and the reports list its own. */
export const FACADE_DIMENSIONS = [
  'wallFinish',
  'windows',
  'groundStorey',
  'ornament',
  'balconies',
  'roofs',
  'roofObjects',
  'relatedObjects',
  'character',
] as const;
export const FACADE_VIEWS = ['oblique-a', 'oblique-b', 'street'] as const satisfies View[];
export type Dimension = (typeof DIMENSIONS)[number] | (typeof FACADE_DIMENSIONS)[number];
/** The dimensions a set of answers scored: the first answer's, else the morphology rubric. */
const dimensionsOf = (rubric: object | undefined): readonly Dimension[] =>
  rubric ? (Object.keys(rubric) as Dimension[]) : DIMENSIONS;
export type Kind = 'reference' | 'generated';

export interface Series {
  id: string;
  dir: string;
  kind: Kind;
  morphology: string;
  seed: number | null;
  /** The views present, by name, as absolute paths. */
  views: Partial<Record<View, string>>;
  fingerprint: unknown;
}

const metaSchema = z.object({
  kind: z.enum(['reference', 'generated']),
  morphology: z.string().min(1),
  seed: z.number().nullish(),
});

export function readSeries(root: string): Series[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, 'meta.json')))
    .map((e) => {
      const dir = join(root, e.name);
      const meta = metaSchema.parse(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')));
      const views: Series['views'] = {};
      for (const view of VIEWS)
        if (existsSync(join(dir, `${view}.png`))) views[view] = join(dir, `${view}.png`);
      const fp = join(dir, 'fingerprint.json');
      return {
        id: e.name,
        dir,
        kind: meta.kind,
        morphology: meta.morphology,
        seed: meta.seed ?? null,
        views,
        fingerprint: existsSync(fp) ? JSON.parse(readFileSync(fp, 'utf8')) : null,
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface Pair {
  id: string;
  /** The reference, or for a calibration pair of two references, the first named. */
  first: Series;
  second: Series;
}

export const pairOf = (first: Series, second: Series): Pair => ({
  id: `${first.id}__${second.id}`,
  first,
  second,
});

/** Every reference of the morphology against its first `generated` generated series by seed. */
export function morphologyPairs(series: Series[], morphology: string, generated: number): Pair[] {
  const of = (kind: Kind) => series.filter((s) => s.morphology === morphology && s.kind === kind);
  const generatedSeries = of('generated')
    .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0) || (a.id < b.id ? -1 : 1))
    .slice(0, generated);
  return of('reference').flatMap((r) => generatedSeries.map((g) => pairOf(r, g)));
}

/** Which series is shown as A in a run: seeded by the pair, alternating over the runs so three
 *  runs show each side first at least once. */
export function firstIsA(seed: number, pairId: string, run: number): boolean {
  const flip = createRandom(seed).derive(pairId).next() < 0.5 ? 1 : 0;
  return (run + flip) % 2 === 1;
}

/** The views both series have, in the fixed order. */
export const sharedViews = (a: Series, b: Series) => VIEWS.filter((v) => a.views[v] && b.views[v]);

/** Names that could say where a place is or how it was made never reach the judge. */
const LEAKY = /seed|source|osm|name|bbox|lat|lon|origin|centre|center|version|hash|date|time|url/i;

function numericLeaves(value: unknown, prefix = '', out = new Map<string, string>()) {
  if (typeof value === 'number' && Number.isFinite(value)) out.set(prefix, formatNumber(value));
  else if (
    Array.isArray(value) &&
    value.length <= 12 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  )
    out.set(prefix, value.map(formatNumber).join(', '));
  else if (value && typeof value === 'object' && !Array.isArray(value))
    for (const [k, v] of Object.entries(value)) {
      if (LEAKY.test(k)) continue;
      numericLeaves(v, prefix ? `${prefix}.${k}` : k, out);
    }
  return out;
}

const formatNumber = (v: number) => String(Number(v.toPrecision(4)));

/** The two fingerprints as one Markdown table, numeric values only, A then B. */
export function fingerprintTable(a: unknown, b: unknown): string {
  const ra = numericLeaves(a);
  const rb = numericLeaves(b);
  const keys = [...new Set([...ra.keys(), ...rb.keys()])];
  if (!keys.length) return '(no measurements)';
  return [
    '| measurement | A | B |',
    '| --- | --- | --- |',
    ...keys.map((k) => `| ${k} | ${ra.get(k) ?? '-'} | ${rb.get(k) ?? '-'} |`),
  ].join('\n');
}

/** The brief, then the image order and the table: the whole prompt of one run. */
export function promptOf(brief: string, views: readonly View[], table: string): string {
  const order = views.flatMap((v) => [`A: ${VIEW_NAMES[v]}`, `B: ${VIEW_NAMES[v]}`]);
  return [
    brief.trim(),
    '',
    'THIS COMPARISON',
    '',
    `The ${order.length} attached images, in order:`,
    ...order.map((o, i) => `${i + 1}. ${o}`),
    '',
    'Measurements:',
    '',
    table,
  ].join('\n');
}

const side = z.enum(['A', 'B']);
const score = (n: z.ZodType) => z.object({ score: n, note: z.string() });

/** The judge's answer. Also its JSON Schema (`--output-schema`), so the two never disagree.
 *  TASK-570: on a rubric's dimensions (the morphology rubric's by default). */
export const answerSchemaFor = (dimensions: readonly Dimension[]) =>
  z.object({
    real: z.object({
      pick: side,
      confidence: z.int().min(50).max(100),
      cues: z.array(z.string()),
    }),
    rubric: z.object(
      Object.fromEntries(dimensions.map((d) => [d, score(z.int().min(1).max(5))])) as Record<
        Dimension,
        ReturnType<typeof score>
      >,
    ),
    differences: z.array(
      z.object({
        dimension: z.enum(dimensions as [Dimension, ...Dimension[]]),
        view: z.enum(VIEWS),
        image: z.enum(['A', 'B', 'both']),
        location: z.string(),
        aspect: z.string(),
        more: z.enum(['A', 'B', 'neither']),
        rule: z.string(),
      }),
    ),
    metrics: z.array(
      z.object({
        measurement: z.string(),
        images: z.enum(['confirmed', 'contradicted', 'not visible']),
        view: z.enum([...VIEWS, 'none']),
        note: z.string(),
      }),
    ),
    summary: z.string(),
  });
export const answerSchema = answerSchemaFor(DIMENSIONS);
export type Answer = z.infer<typeof answerSchema> & {
  rubric: Record<Dimension, { score: number; note: string }>;
};
export const answerJsonSchema = (dimensions: readonly Dimension[] = DIMENSIONS) =>
  z.toJSONSchema(answerSchemaFor(dimensions));

/** The judge's last message as an answer: the JSON object, or the first `{` to the last `}` of
 *  the text when the model wrapped it. */
export function parseAnswer(
  text: string,
  dimensions: readonly Dimension[] = DIMENSIONS,
): { ok: true; answer: Answer } | { ok: false; reason: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return { ok: false, reason: 'no JSON object in the answer' };
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    return { ok: false, reason: `invalid JSON: ${(error as Error).message}` };
  }
  const parsed = answerSchemaFor(dimensions).safeParse(value);
  if (!parsed.success)
    return { ok: false, reason: `not the answer schema: ${z.prettifyError(parsed.error)}` };
  return { ok: true, answer: parsed.data as Answer };
}

export interface RunRecord {
  pair: string;
  run: number;
  /** Series id shown as A, and as B. */
  a: string;
  b: string;
  model: string;
  effort: string;
  briefSha256: string;
  promptSha256: string;
  views: View[];
  exitCode: number | null;
  durationS: number;
  tokens: number | null;
  /** The judge's last message, as written. */
  raw: string;
  answer: Answer | null;
  error: string | null;
}

/** What a run said, with A and B replaced by the series. */
export interface Unblinded {
  run: number;
  picked: string;
  confidence: number;
  cues: string[];
  scores: Record<Dimension, number>;
  notes: Record<Dimension, string>;
  differences: {
    dimension: Dimension;
    view: View;
    /** The series the difference is seen in, or `both`. */
    image: string;
    location: string;
    aspect: string;
    /** The series with more of the aspect, or `neither`. */
    more: string;
    rule: string;
  }[];
  metrics: Answer['metrics'];
  summary: string;
}

/** Names for the report: the kind when the two differ, else the series ids. */
export function labelsOf(pair: Pair): Record<string, string> {
  const distinct = pair.first.kind !== pair.second.kind;
  return {
    [pair.first.id]: distinct ? pair.first.kind : pair.first.id,
    [pair.second.id]: distinct ? pair.second.kind : pair.second.id,
  };
}

export function unblind(record: RunRecord, labels: Record<string, string>): Unblinded {
  const answer = record.answer!;
  const series = (s: 'A' | 'B') => (s === 'A' ? record.a : record.b);
  const text = (t: string) =>
    t.replaceAll('{A}', labels[record.a]!).replaceAll('{B}', labels[record.b]!);
  const scores = {} as Record<Dimension, number>;
  const notes = {} as Record<Dimension, string>;
  for (const d of dimensionsOf(answer.rubric)) {
    scores[d] = answer.rubric[d].score;
    notes[d] = text(answer.rubric[d].note);
  }
  return {
    run: record.run,
    picked: series(answer.real.pick),
    confidence: answer.real.confidence,
    cues: answer.real.cues.map(text),
    scores,
    notes,
    differences: answer.differences.map((d) => ({
      dimension: d.dimension,
      view: d.view,
      image: d.image === 'both' ? 'both' : series(d.image),
      location: text(d.location),
      aspect: text(d.aspect),
      more: d.more === 'neither' ? 'neither' : series(d.more),
      rule: text(d.rule),
    })),
    metrics: answer.metrics.map((m) => ({ ...m, note: text(m.note) })),
    summary: text(answer.summary),
  };
}

const STOP = new Set(
  'a an the of and or in on at to is are as than more less about its it their them this that with by for from has have be been roughly approximately around'.split(
    ' ',
  ),
);
const words = (t: string) =>
  new Set(
    t
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
function jaccard(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.max(1, a.size + b.size - shared);
}

export interface Finding {
  dimension: Dimension;
  more: string;
  aspect: string;
  rule: string;
  views: View[];
  /** The runs (or, across pairs, `pair#run`) that reported it. */
  reportedBy: string[];
  variants: string[];
}

/** Merges differences that name the same dimension, the same side with more, and a similar
 *  aspect or rule; counts how many runs reported each. */
export function mergeFindings(
  reports: { by: string; differences: Unblinded['differences'] }[],
): Finding[] {
  const found: Finding[] = [];
  /** Each finding's aspects and rules as word sets, in `found`'s order. */
  const sets: { aspects: Set<string>[]; rules: Set<string>[] }[] = [];
  for (const { by, differences } of reports)
    for (const d of differences) {
      const aspect = words(d.aspect);
      const rule = words(d.rule);
      const i = found.findIndex(
        (f, i) =>
          f.dimension === d.dimension &&
          f.more === d.more &&
          (sets[i]!.aspects.some((a) => jaccard(a, aspect) >= 0.5) ||
            sets[i]!.rules.some((r) => jaccard(r, rule) >= 0.4)),
      );
      if (i < 0) {
        found.push({
          dimension: d.dimension,
          more: d.more,
          aspect: d.aspect,
          rule: d.rule,
          views: [d.view],
          reportedBy: [by],
          variants: [],
        });
        sets.push({ aspects: [aspect], rules: [rule] });
        continue;
      }
      const same = found[i]!;
      if (!same.views.includes(d.view)) same.views.push(d.view);
      if (!same.reportedBy.includes(by)) same.reportedBy.push(by);
      same.variants.push(d.rule);
      sets[i]!.aspects.push(aspect);
      sets[i]!.rules.push(rule);
    }
  return found.sort((a, b) => b.reportedBy.length - a.reportedBy.length);
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const round = (v: number, places = 2) => Number(v.toFixed(places));

export interface PairVerdict {
  pair: string;
  first: { id: string; kind: Kind; dir: string };
  second: { id: string; kind: Kind; dir: string };
  labels: Record<string, string>;
  model: string;
  effort: string;
  briefSha256: string;
  runs: number;
  failedRuns: { run: number; error: string }[];
  identification: {
    picks: { run: number; picked: string; confidence: number; shownAs: 'A' | 'B' }[];
    /** Runs that picked the reference, over the valid runs; null when both are references. */
    rate: number | null;
    meanConfidence: number | null;
    /** Whether every run picked the same series. */
    unanimous: boolean;
  };
  rubric: Record<Dimension, { median: number; min: number; max: number; scores: number[] }>;
  /** Each run's mean over the dimensions, and their median: one similarity number for the pair. */
  similarity: { median: number; perRun: number[]; spread: number } | null;
  findings: Finding[];
  metrics: { measurement: string; confirmed: number; contradicted: number; notVisible: number }[];
  summaries: string[];
}

export function aggregate(pair: Pair, records: RunRecord[]): PairVerdict {
  const labels = labelsOf(pair);
  const valid = records.filter((r) => r.answer);
  const runs = valid.map((r) => unblind(r, labels));
  const bothReal = pair.first.kind === 'reference' && pair.second.kind === 'reference';
  const rubric = {} as PairVerdict['rubric'];
  const dimensions = dimensionsOf(valid[0]?.answer?.rubric);
  for (const d of dimensions) {
    const scores = runs.map((r) => r.scores[d]);
    rubric[d] = scores.length
      ? { median: median(scores), min: Math.min(...scores), max: Math.max(...scores), scores }
      : { median: NaN, min: NaN, max: NaN, scores };
  }
  const perRun = runs.map((r) => round(mean(dimensions.map((d) => r.scores[d]))));
  const metrics = new Map<string, PairVerdict['metrics'][number]>();
  for (const r of runs)
    for (const m of r.metrics) {
      const key = m.measurement.trim().toLowerCase();
      const row = metrics.get(key) ?? {
        measurement: m.measurement,
        confirmed: 0,
        contradicted: 0,
        notVisible: 0,
      };
      if (m.images === 'confirmed') row.confirmed++;
      else if (m.images === 'contradicted') row.contradicted++;
      else row.notVisible++;
      metrics.set(key, row);
    }
  const references = new Set(
    [pair.first, pair.second].filter((s) => s.kind === 'reference').map((s) => s.id),
  );
  return {
    pair: pair.id,
    first: { id: pair.first.id, kind: pair.first.kind, dir: pair.first.dir },
    second: { id: pair.second.id, kind: pair.second.kind, dir: pair.second.dir },
    labels,
    model: records[0]?.model ?? '',
    effort: records[0]?.effort ?? '',
    briefSha256: records[0]?.briefSha256 ?? '',
    runs: records.length,
    failedRuns: records
      .filter((r) => !r.answer)
      .map((r) => ({ run: r.run, error: r.error ?? 'no answer' })),
    identification: {
      picks: valid.map((r, i) => ({
        run: r.run,
        picked: runs[i]!.picked,
        confidence: runs[i]!.confidence,
        shownAs: runs[i]!.picked === r.a ? 'A' : 'B',
      })),
      rate:
        bothReal || !runs.length
          ? null
          : round(runs.filter((r) => references.has(r.picked)).length / runs.length),
      meanConfidence: runs.length ? round(mean(runs.map((r) => r.confidence)), 1) : null,
      unanimous: new Set(runs.map((r) => r.picked)).size <= 1,
    },
    rubric,
    similarity: perRun.length
      ? {
          median: median(perRun),
          perRun,
          spread: round(Math.max(...perRun) - Math.min(...perRun)),
        }
      : null,
    findings: mergeFindings(runs.map((r) => ({ by: String(r.run), differences: r.differences }))),
    metrics: [...metrics.values()].sort(
      (a, b) => b.confirmed + b.contradicted - (a.confirmed + a.contradicted),
    ),
    summaries: runs.map((r) => r.summary),
  };
}

const cell = (t: string) => t.replaceAll('|', '/').replaceAll('\n', ' ');

export function verdictMarkdown(v: PairVerdict, pair: Pair, records: RunRecord[]): string {
  const name = (id: string) => `${v.labels[id]}${v.labels[id] === id ? '' : ` (${id})`}`;
  const lines = [
    `# Judge verdict: ${name(pair.first.id)} vs ${name(pair.second.id)}`,
    '',
    `Model ${v.model}, reasoning ${v.effort}, brief sha256 ${v.briefSha256.slice(0, 12)}; ` +
      `${v.runs - v.failedRuns.length} of ${v.runs} runs answered.`,
    '',
    '## Images',
    '',
    '| view | ' + [pair.first, pair.second].map((s) => name(s.id)).join(' | ') + ' |',
    '| --- | --- | --- |',
    ...VIEWS.map(
      (view) =>
        `| ${view} | ${pair.first.views[view] ?? '-'} | ${pair.second.views[view] ?? '-'} |`,
    ),
    '',
    '## Which is real',
    '',
    v.identification.rate === null
      ? 'Both are references, so no pick is right; a confidence near 50 is the right answer.'
      : `Picked the reference in ${Math.round(v.identification.rate * 100)} % of runs, ` +
        `mean confidence ${v.identification.meanConfidence}.`,
    '',
    '| run | shown as A | picked | confidence |',
    '| --- | --- | --- | --- |',
    ...records.map((r) => {
      const pick = v.identification.picks.find((p) => p.run === r.run);
      return `| ${r.run} | ${name(r.a)} | ${pick ? name(pick.picked) : `failed: ${cell(r.error ?? '')}`} | ${pick?.confidence ?? '-'} |`;
    }),
    '',
    '## Similarity (1 unrelated, 5 indistinguishable)',
    '',
    v.similarity
      ? `Mean over dimensions, median of runs: **${v.similarity.median}** (runs ${v.similarity.perRun.join(', ')}; spread ${v.similarity.spread}).`
      : 'No run answered.',
    '',
    '| dimension | median | runs |',
    '| --- | --- | --- |',
    ...dimensionsOf(v.rubric).map(
      (d) => `| ${d} | ${v.rubric[d].median} | ${v.rubric[d].scores.join(', ')} |`,
    ),
    '',
    '## Differences, by how many runs reported them',
    '',
    '| runs | dimension | views | difference |',
    '| --- | --- | --- | --- |',
    ...v.findings.map(
      (f) =>
        `| ${f.reportedBy.length}/${v.runs} | ${f.dimension} | ${f.views.join(', ')} | ${cell(f.rule)} |`,
    ),
    '',
    '## Measurements seen in the images',
    '',
    '| measurement | confirmed | contradicted | not visible |',
    '| --- | --- | --- | --- |',
    ...v.metrics.map(
      (m) => `| ${cell(m.measurement)} | ${m.confirmed} | ${m.contradicted} | ${m.notVisible} |`,
    ),
    '',
    '## Summaries',
    '',
    ...v.summaries.map((s, i) => `${i + 1}. ${s}`),
    '',
  ];
  return lines.join('\n');
}

export interface Summary {
  name: string;
  pairs: {
    pair: string;
    verdict: string;
    identificationRate: number | null;
    meanConfidence: number | null;
    similarity: number | null;
    spread: number | null;
    rubric: Record<Dimension, number>;
  }[];
  /** Runs that picked the reference, over all valid runs of pairs with one. */
  identificationRate: number | null;
  rubric: Record<Dimension, number>;
  findings: Finding[];
}

export function summarize(
  name: string,
  verdicts: { verdict: PairVerdict; path: string }[],
): Summary {
  const rubric = {} as Record<Dimension, number>;
  const dimensions = dimensionsOf(verdicts[0]?.verdict.rubric);
  for (const d of dimensions) {
    const medians = verdicts.map((v) => v.verdict.rubric[d]?.median ?? NaN).filter(Number.isFinite);
    rubric[d] = medians.length ? median(medians) : NaN;
  }
  const scored = verdicts.filter((v) => v.verdict.identification.rate !== null);
  const picks = scored.flatMap((v) => v.verdict.identification.picks);
  const right = scored.reduce(
    (n, v) => n + (v.verdict.identification.rate ?? 0) * v.verdict.identification.picks.length,
    0,
  );
  return {
    name,
    pairs: verdicts.map(({ verdict: v, path }) => ({
      pair: v.pair,
      verdict: path,
      identificationRate: v.identification.rate,
      meanConfidence: v.identification.meanConfidence,
      similarity: v.similarity?.median ?? null,
      spread: v.similarity?.spread ?? null,
      rubric: Object.fromEntries(dimensions.map((d) => [d, v.rubric[d]?.median ?? NaN])) as Record<
        Dimension,
        number
      >,
    })),
    identificationRate: picks.length ? round(right / picks.length) : null,
    rubric,
    // Across pairs a finding counts every run of every pair that reported it.
    findings: mergeFindings(
      verdicts.flatMap(({ verdict: v }) =>
        v.findings.flatMap((f) =>
          f.reportedBy.map((run) => ({
            by: `${v.pair}#${run}`,
            differences: f.views.map((view) => ({
              dimension: f.dimension,
              view,
              image: 'both',
              location: '',
              aspect: f.aspect,
              more: v.labels[f.more] ?? f.more,
              rule: f.rule,
            })),
          })),
        ),
      ),
    ),
  };
}

const COLOUR_CHUNKS = new Set(['tRNS', 'gAMA', 'sRGB', 'cHRM', 'iCCP']);

/** The PNG without its text, time and EXIF chunks: only what draws the picture is sent. */
export function stripPng(png: Buffer): Buffer {
  const signature = png.subarray(0, 8);
  if (signature.toString('hex') !== '89504e470d0a1a0a') throw new Error('Not a PNG file');
  const kept = [signature];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (/^[A-Z]/.test(type) || COLOUR_CHUNKS.has(type)) kept.push(png.subarray(at, end));
    at = end;
  }
  return Buffer.concat(kept);
}

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

export interface Ask {
  /** The prompt, the images in order (absolute paths), the response schema's path and an
   *  empty working directory holding only those files. */
  (
    prompt: string,
    images: string[],
    schema: string,
    workDir: string,
  ): Promise<{
    exitCode: number | null;
    last: string;
    log: string;
  }>;
}

export const CODEX_DEFAULT = join(
  process.env.LOCALAPPDATA ?? '',
  'Programs/OpenAI/Codex/bin/codex.exe',
);

/**
 * One fresh, read-only Codex session: the user's config, plugins, hooks and rules are not
 * loaded (auth still comes from CODEX_HOME), the shell, web search, browser and apps are off,
 * the sandbox is read-only and nothing is ever approved, so the judge can only look at the
 * images it is given and answer. The session is not saved (`--ephemeral`).
 */
export function codexAsk(options: {
  bin: string;
  model: string;
  effort: string;
  timeoutS: number;
}): Ask {
  return (prompt, images, schema, workDir) =>
    new Promise((resolve, reject) => {
      const last = join(workDir, 'last-message.txt');
      const args = [
        'exec',
        '-m',
        options.model,
        '-c',
        `model_reasoning_effort="${options.effort}"`,
        '-c',
        'approval_policy="never"',
        '-c',
        'web_search="disabled"',
        '-s',
        'read-only',
        ...[
          'shell_tool',
          'plugins',
          'apps',
          'browser_use',
          'computer_use',
          'image_generation',
          'hooks',
          'goals',
        ].flatMap((f) => ['--disable', f]),
        '--ignore-user-config',
        '--ignore-rules',
        '--strict-config',
        '--ephemeral',
        '--skip-git-repo-check',
        '--color',
        'never',
        '-C',
        workDir,
        '--output-schema',
        schema,
        '-o',
        last,
        ...images.flatMap((image) => ['-i', image]),
        '-',
      ];
      const child = spawn(options.bin, args, { cwd: workDir, windowsHide: true });
      let log = '';
      child.stdout.on('data', (d) => (log += String(d)));
      child.stderr.on('data', (d) => (log += String(d)));
      const timer = setTimeout(() => child.kill(), options.timeoutS * 1000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({ exitCode, last: existsSync(last) ? readFileSync(last, 'utf8') : '', log });
      });
      child.stdin.end(prompt);
    });
}

/** The `tokens used` count Codex prints at the end of a session. */
export function tokensOf(log: string): number | null {
  const match = /tokens used\s*\n\s*([\d,]+)/.exec(log);
  return match ? Number(match[1]!.replaceAll(',', '')) : null;
}

export interface JudgeOptions {
  out: string;
  runs: number;
  seed: number;
  brief: string;
  model: string;
  effort: string;
  ask: Ask;
  /** Ask again even where a run with this brief and model already answered. */
  fresh?: boolean;
  /** TASK-570: the rubric's dimensions (the morphology rubric's by default) and the views it
   *  shows (every view the two series share by default). */
  dimensions?: readonly Dimension[];
  views?: readonly View[];
  log?: (line: string) => void;
}

/** Runs the judge on one pair, `options.runs` fresh sessions, and writes
 *  `<out>/<pair>/runs/run-<n>.json` (and `.log`), `verdict.json` and `verdict.md`. */
export async function judgePair(pair: Pair, options: JudgeOptions) {
  const views = sharedViews(pair.first, pair.second).filter(
    (v) => !options.views || options.views.includes(v),
  );
  if (!views.length) throw new Error(`${pair.id}: the two series share no view`);
  const dir = join(options.out, pair.id);
  mkdirSync(join(dir, 'runs'), { recursive: true });
  const briefSha256 = sha256(options.brief);
  const records: RunRecord[] = [];
  for (let run = 1; run <= options.runs; run++) {
    const file = join(dir, 'runs', `run-${run}.json`);
    if (!options.fresh && existsSync(file)) {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
      if (
        kept.answer &&
        kept.briefSha256 === briefSha256 &&
        kept.model === options.model &&
        kept.effort === options.effort
      ) {
        records.push(kept);
        continue;
      }
    }
    const [a, b] = firstIsA(options.seed, pair.id, run)
      ? [pair.first, pair.second]
      : [pair.second, pair.first];
    const prompt = promptOf(options.brief, views, fingerprintTable(a.fingerprint, b.fingerprint));
    // A neutral directory outside the output: its path is part of what the judge sees.
    const work = mkdtempSync(join(tmpdir(), 'judge-'));
    try {
      const images = views.flatMap((view) =>
        [
          ['A', a],
          ['B', b],
        ].map(([name, s]) => {
          const path = join(work, `${name as string}-${view}.png`);
          writeFileSync(path, stripPng(readFileSync((s as Series).views[view]!)));
          return path;
        }),
      );
      const schema = join(work, 'schema.json');
      writeFileSync(schema, JSON.stringify(answerJsonSchema(options.dimensions)));
      options.log?.(`${pair.id} run ${run}: A = ${a.id}, B = ${b.id}`);
      const started = Date.now();
      const reply = await options.ask(prompt, images, schema, work);
      const parsed = parseAnswer(reply.last, options.dimensions);
      const record: RunRecord = {
        pair: pair.id,
        run,
        a: a.id,
        b: b.id,
        model: options.model,
        effort: options.effort,
        briefSha256,
        promptSha256: sha256(prompt),
        views,
        exitCode: reply.exitCode,
        durationS: Math.round((Date.now() - started) / 1000),
        tokens: tokensOf(reply.log),
        raw: reply.last,
        answer: parsed.ok ? parsed.answer : null,
        error: parsed.ok ? null : `exit ${reply.exitCode}: ${parsed.reason}`,
      };
      writeFileSync(file, JSON.stringify(record, null, 2));
      writeFileSync(join(dir, 'runs', `run-${run}.log`), reply.log);
      options.log?.(
        `${pair.id} run ${run}: ${record.error ?? `picked ${record.answer!.real.pick} at ${record.answer!.real.confidence}`} (${record.durationS} s, ${record.tokens ?? '?'} tokens)`,
      );
      records.push(record);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const verdict = aggregate(pair, records);
  writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict, null, 2));
  writeFileSync(join(dir, 'verdict.md'), verdictMarkdown(verdict, pair, records));
  return { verdict, path: join(dir, 'verdict.md') };
}

export function summaryMarkdown(s: Summary): string {
  const pct = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)} %`);
  return [
    `# Judge summary: ${s.name}`,
    '',
    `Picked the reference in ${pct(s.identificationRate)} of the runs of pairs with one ` +
      '(50 % is chance: the judge cannot tell them apart).',
    '',
    '| pair | picked reference | mean confidence | similarity (1-5) | run spread | verdict |',
    '| --- | --- | --- | --- | --- | --- |',
    ...s.pairs.map(
      (p) =>
        `| ${p.pair} | ${pct(p.identificationRate)} | ${p.meanConfidence ?? '-'} | ${p.similarity ?? '-'} | ${p.spread ?? '-'} | ${p.verdict} |`,
    ),
    '',
    "## Rubric, median over pairs of each pair's median",
    '',
    '| dimension | ' + s.pairs.map((p) => p.pair).join(' | ') + ' | all |',
    '| --- | ' + s.pairs.map(() => '---').join(' | ') + ' | --- |',
    ...dimensionsOf(s.rubric).map(
      (d) => `| ${d} | ${s.pairs.map((p) => p.rubric[d]).join(' | ')} | ${s.rubric[d]} |`,
    ),
    '',
    '## Findings across pairs, by runs reporting them',
    '',
    '| runs | dimension | views | difference |',
    '| --- | --- | --- | --- |',
    ...s.findings.map(
      (f) =>
        `| ${f.reportedBy.length} | ${f.dimension} | ${f.views.join(', ')} | ${cell(f.rule)} |`,
    ),
    '',
  ].join('\n');
}
