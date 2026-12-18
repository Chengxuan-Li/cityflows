import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import {
  FACADE_DIMENSIONS,
  FACADE_VIEWS,
  mergeFindings,
  sha256,
  stripPng,
  tokensOf,
  type Ask,
  type Dimension,
  type Finding,
  type Series,
  type View,
} from './judge';

/**
 * TASK-570: the facade judge against a written description. The judge sees one generated town's
 * oblique and street views and a written, sourced description of a place's buildings (one file
 * per theme, bench/judge/places/<id>.txt), and scores how well the buildings match it on the
 * facade rubric (`FACADE_DIMENSIONS`). No rendered reference and no photograph: the renderer
 * draws real cities without themes, so a rendered reference shows the renderer's guess, not the
 * place's facades.
 *
 * A description file is the text the judge reads, then a line `---`, then its sources (where each
 * statement comes from). The sources stay out of the prompt.
 *
 * A control: the same town against another place's description (Haussmann's town against Tokyo's)
 * must score clearly lower, so that a score says the judge read the description.
 */

export interface Description {
  /** The file's name without `.txt`: the theme id. */
  id: string;
  /** What the judge reads. */
  text: string;
  sources: string;
}

/** A description file: `places/<id>.txt` by id, or a path. */
export function readDescription(nameOrPath: string): Description {
  const path = existsSync(nameOrPath)
    ? nameOrPath
    : new URL(`./places/${nameOrPath}.txt`, import.meta.url);
  const raw = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  const at = raw.search(/^---$/m);
  const text = (at < 0 ? raw : raw.slice(0, at)).trim();
  if (!text) throw new Error(`${String(path)}: no description before ---`);
  return {
    id: basename(typeof path === 'string' ? path : path.pathname).replace(/\.txt$/, ''),
    text,
    sources: at < 0 ? '' : raw.slice(at + 4).trim(),
  };
}

const VIEW_NAMES: Record<View, string> = {
  'figure-ground': 'figure-ground',
  map2d: '2D map',
  'oblique-a': 'first oblique view',
  'oblique-b': 'second oblique view',
  street: 'street view',
};

/** The brief, the description and the image order: the whole prompt of one run. */
export function describePromptOf(brief: string, description: string, views: readonly View[]) {
  return [
    brief.trim(),
    '',
    'THE DESCRIPTION',
    '',
    description.trim(),
    '',
    'THIS TOWN',
    '',
    `The ${views.length} attached images, in order:`,
    ...views.map((v, i) => `${i + 1}. ${VIEW_NAMES[v]}`),
  ].join('\n');
}

const score = z.object({ score: z.int().min(1).max(5), note: z.string() });

/** The judge's answer on a description. Also its JSON Schema, so the two never disagree. */
export const describeSchema = z.object({
  rubric: z.object(
    Object.fromEntries(FACADE_DIMENSIONS.map((d) => [d, score])) as Record<
      (typeof FACADE_DIMENSIONS)[number],
      typeof score
    >,
  ),
  mismatches: z.array(
    z.object({
      dimension: z.enum(FACADE_DIMENSIONS),
      view: z.enum(FACADE_VIEWS),
      location: z.string(),
      described: z.string(),
      seen: z.string(),
      rule: z.string(),
    }),
  ),
  summary: z.string(),
});
export type DescribeAnswer = z.infer<typeof describeSchema>;

export function parseDescribeAnswer(
  text: string,
): { ok: true; answer: DescribeAnswer } | { ok: false; reason: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return { ok: false, reason: 'no JSON object in the answer' };
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    return { ok: false, reason: `invalid JSON: ${(error as Error).message}` };
  }
  const parsed = describeSchema.safeParse(value);
  return parsed.success
    ? { ok: true, answer: parsed.data }
    : { ok: false, reason: `not the answer schema: ${z.prettifyError(parsed.error)}` };
}

export interface DescribeRecord {
  series: string;
  description: string;
  run: number;
  model: string;
  effort: string;
  briefSha256: string;
  descriptionSha256: string;
  promptSha256: string;
  views: View[];
  exitCode: number | null;
  durationS: number;
  tokens: number | null;
  raw: string;
  answer: DescribeAnswer | null;
  error: string | null;
}

export interface DescribeVerdict {
  id: string;
  series: string;
  description: string;
  model: string;
  effort: string;
  runs: number;
  failedRuns: { run: number; error: string }[];
  rubric: Record<string, { median: number; scores: number[] }>;
  /** Each run's mean over the dimensions, and their median: how well the town matches. */
  match: { median: number; perRun: number[] } | null;
  findings: Finding[];
  summaries: string[];
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const round = (v: number) => Number(v.toFixed(2));

export function aggregateDescribed(records: DescribeRecord[]): DescribeVerdict {
  const valid = records.filter((r) => r.answer);
  const rubric: DescribeVerdict['rubric'] = {};
  for (const d of FACADE_DIMENSIONS) {
    const scores = valid.map((r) => r.answer!.rubric[d].score);
    rubric[d] = { median: scores.length ? median(scores) : NaN, scores };
  }
  const perRun = valid.map((r) =>
    round(mean(FACADE_DIMENSIONS.map((d) => r.answer!.rubric[d].score))),
  );
  const first = records[0];
  return {
    id: `${first?.series ?? ''}__${first?.description ?? ''}`,
    series: first?.series ?? '',
    description: first?.description ?? '',
    model: first?.model ?? '',
    effort: first?.effort ?? '',
    runs: records.length,
    failedRuns: records
      .filter((r) => !r.answer)
      .map((r) => ({ run: r.run, error: r.error ?? 'no answer' })),
    rubric,
    match: perRun.length ? { median: median(perRun), perRun } : null,
    findings: mergeFindings(
      valid.map((r) => ({
        by: String(r.run),
        differences: r.answer!.mismatches.map((m) => ({
          dimension: m.dimension as Dimension,
          view: m.view,
          image: 'both',
          location: m.location,
          aspect: `${m.described} / ${m.seen}`,
          more: 'neither',
          rule: m.rule,
        })),
      })),
    ),
    summaries: valid.map((r) => r.answer!.summary),
  };
}

const cell = (t: string) => t.replaceAll('|', '/').replaceAll('\n', ' ');

export function describeMarkdown(v: DescribeVerdict, series: Series, description: Description) {
  return [
    `# Facade judge: ${v.series} against the ${v.description} description`,
    '',
    `Model ${v.model}, reasoning ${v.effort}; ${v.runs - v.failedRuns.length} of ${v.runs} runs answered.`,
    `Views: ${FACADE_VIEWS.filter((view) => series.views[view])
      .map((view) => series.views[view])
      .join(', ')}.`,
    '',
    '## Match (1 contradicts the description, 5 matches it)',
    '',
    v.match
      ? `Mean over dimensions, median of runs: **${v.match.median}** (runs ${v.match.perRun.join(', ')}).`
      : 'No run answered.',
    '',
    '| dimension | median | runs |',
    '| --- | --- | --- |',
    ...Object.entries(v.rubric).map(([d, r]) => `| ${d} | ${r.median} | ${r.scores.join(', ')} |`),
    '',
    '## Mismatches, by how many runs reported them',
    '',
    '| runs | dimension | views | described / seen | rule |',
    '| --- | --- | --- | --- | --- |',
    ...v.findings.map(
      (f) =>
        `| ${f.reportedBy.length}/${v.runs} | ${f.dimension} | ${f.views.join(', ')} | ${cell(f.aspect)} | ${cell(f.rule)} |`,
    ),
    '',
    '## Summaries',
    '',
    ...v.summaries.map((s, i) => `${i + 1}. ${s}`),
    '',
    '## The description and its sources',
    '',
    description.text,
    '',
    description.sources || '(no sources given)',
    '',
  ].join('\n');
}

export interface DescribeOptions {
  out: string;
  runs: number;
  brief: string;
  model: string;
  effort: string;
  ask: Ask;
  fresh?: boolean;
  log?: (line: string) => void;
}

/** Runs the judge on one generated series against one description, `options.runs` fresh
 *  sessions, and writes `<out>/<series>__<description>/runs/run-<n>.json`, `verdict.json` and
 *  `verdict.md`. A run already answered with the same brief, description, model and effort is
 *  kept unless `fresh`. */
export async function judgeDescribed(
  series: Series,
  description: Description,
  options: DescribeOptions,
) {
  const views = FACADE_VIEWS.filter((v) => series.views[v]);
  if (!views.length) throw new Error(`${series.id}: no oblique or street view`);
  const dir = join(options.out, `${series.id}__${description.id}`);
  mkdirSync(join(dir, 'runs'), { recursive: true });
  const briefSha256 = sha256(options.brief);
  const descriptionSha256 = sha256(description.text);
  const prompt = describePromptOf(options.brief, description.text, views);
  const records: DescribeRecord[] = [];
  for (let run = 1; run <= options.runs; run++) {
    const file = join(dir, 'runs', `run-${run}.json`);
    if (!options.fresh && existsSync(file)) {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as DescribeRecord;
      if (
        kept.answer &&
        kept.briefSha256 === briefSha256 &&
        kept.descriptionSha256 === descriptionSha256 &&
        kept.model === options.model &&
        kept.effort === options.effort
      ) {
        records.push(kept);
        continue;
      }
    }
    // A neutral directory outside the output: its path is part of what the judge sees.
    const work = mkdtempSync(join(tmpdir(), 'judge-'));
    try {
      const images = views.map((view, i) => {
        const path = join(work, `${i + 1}-${view}.png`);
        writeFileSync(path, stripPng(readFileSync(series.views[view]!)));
        return path;
      });
      const schema = join(work, 'schema.json');
      writeFileSync(schema, JSON.stringify(z.toJSONSchema(describeSchema)));
      options.log?.(`${series.id} against ${description.id}, run ${run}`);
      const started = Date.now();
      const reply = await options.ask(prompt, images, schema, work);
      const parsed = parseDescribeAnswer(reply.last);
      const record: DescribeRecord = {
        series: series.id,
        description: description.id,
        run,
        model: options.model,
        effort: options.effort,
        briefSha256,
        descriptionSha256,
        promptSha256: sha256(prompt),
        views: [...views],
        exitCode: reply.exitCode,
        durationS: Math.round((Date.now() - started) / 1000),
        tokens: tokensOf(reply.log),
        raw: reply.last,
        answer: parsed.ok ? parsed.answer : null,
        error: parsed.ok ? null : `exit ${reply.exitCode}: ${parsed.reason}`,
      };
      writeFileSync(file, JSON.stringify(record, null, 2));
      writeFileSync(join(dir, 'runs', `run-${run}.log`), reply.log);
      records.push(record);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const verdict = aggregateDescribed(records);
  writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict, null, 2));
  writeFileSync(join(dir, 'verdict.md'), describeMarkdown(verdict, series, description));
  options.log?.(`${verdict.id}: match ${verdict.match?.median ?? 'none'}`);
  return { verdict, path: join(dir, 'verdict.md') };
}

/** Every series against every description: match medians, the first description the theme's
 *  own and the others controls, which should score clearly lower. */
export function describeSummaryMarkdown(
  name: string,
  verdicts: { verdict: DescribeVerdict; path: string }[],
) {
  const descriptions = [...new Set(verdicts.map((v) => v.verdict.description))];
  const series = [...new Set(verdicts.map((v) => v.verdict.series))];
  const match = (s: string, d: string) =>
    verdicts.find((v) => v.verdict.series === s && v.verdict.description === d)?.verdict.match
      ?.median ?? '-';
  return [
    `# Facade judge against descriptions: ${name}`,
    '',
    `Match, 1 to 5, median of runs. The first description is the theme's own; the others are ` +
      'controls and should score clearly lower.',
    '',
    `| series | ${descriptions.join(' | ')} |`,
    `| --- | ${descriptions.map(() => '---').join(' | ')} |`,
    ...series.map((s) => `| ${s} | ${descriptions.map((d) => match(s, d)).join(' | ')} |`),
    '',
    ...verdicts.map((v) => `- ${v.verdict.id}: ${v.path}`),
    '',
  ].join('\n');
}
