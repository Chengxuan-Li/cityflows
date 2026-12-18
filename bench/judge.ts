import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  CODEX_DEFAULT,
  codexAsk,
  FACADE_DIMENSIONS,
  FACADE_VIEWS,
  judgePair,
  morphologyPairs,
  pairOf,
  readSeries,
  summarize,
  summaryMarkdown,
} from './judge/judge';
import {
  describeSummaryMarkdown,
  judgeDescribed,
  readDescription,
  type DescribeVerdict,
} from './judge/describe';

// TASK-563: the blind judge. Never run in CI: every pair costs Codex sessions.
//   npm run judge -- --series <dir> --morphology <id> [--generated 3] [--runs 3] [--out <dir>]
//   npm run judge -- --series <dir> --pair <id>,<id> [--pair ...] --name <summary name>
// Options: --seed (A/B assignment, default 1), --model (gpt-6.3-astra), --effort (medium),
// --codex <path to codex.exe>, --timeout <s per run, 900>, --fresh (ask again where answered),
// --rubric facade (TASK-570: the buildings' facades and roofs only, brief-facade.txt, from the 3D
// views; its runs and summaries go to <out>/facade unless --out says otherwise),
// --describe <id or file> [--describe ...] (TASK-570, with --rubric facade: the morphology's
// generated series against written descriptions, bench/judge/places/<id>.txt, instead of rendered
// references; the first is the theme's own, the others controls; to <out>/describe).
const { values } = parseArgs({
  options: {
    series: { type: 'string' },
    morphology: { type: 'string' },
    pair: { type: 'string', multiple: true },
    name: { type: 'string' },
    generated: { type: 'string', default: '3' },
    runs: { type: 'string', default: '3' },
    out: { type: 'string' },
    seed: { type: 'string', default: '1' },
    model: { type: 'string', default: 'gpt-6.3-astra' },
    effort: { type: 'string', default: 'medium' },
    codex: { type: 'string', default: process.env.CODEX_BIN ?? CODEX_DEFAULT },
    timeout: { type: 'string', default: '900' },
    fresh: { type: 'boolean', default: false },
    rubric: { type: 'string', default: 'morphology' },
    describe: { type: 'string', multiple: true },
  },
});
if (!values.series || (!values.morphology && !values.pair))
  throw new Error('Expected --series <dir> and --morphology <id> or --pair <id>,<id>');
const root = resolve(values.series);
const series = readSeries(root);
if (values.describe) {
  if (values.rubric !== 'facade') throw new Error('--describe goes with --rubric facade');
  if (!values.morphology) throw new Error('--describe needs --morphology <id>');
  const descriptions = values.describe.map(readDescription);
  const towns = series
    .filter((s) => s.kind === 'generated' && s.morphology === values.morphology)
    .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0) || (a.id < b.id ? -1 : 1))
    .slice(0, Number(values.generated));
  if (!towns.length) throw new Error(`No generated ${values.morphology} series in ${root}`);
  const out = resolve(values.out ?? join(root, '..', 'judge', 'describe'));
  mkdirSync(out, { recursive: true });
  const ask = codexAsk({
    bin: values.codex,
    model: values.model,
    effort: values.effort,
    timeoutS: Number(values.timeout),
  });
  const brief = readFileSync(new URL('./judge/brief-describe.txt', import.meta.url), 'utf8');
  const verdicts: { verdict: DescribeVerdict; path: string }[] = [];
  for (const town of towns)
    for (const description of descriptions)
      verdicts.push(
        await judgeDescribed(town, description, {
          out,
          runs: Number(values.runs),
          brief,
          model: values.model,
          effort: values.effort,
          ask,
          fresh: values.fresh,
          log: (line) => console.info(line),
        }),
      );
  const name = values.name ?? values.morphology;
  writeFileSync(join(out, `summary-${name}.json`), JSON.stringify(verdicts, null, 2));
  writeFileSync(join(out, `summary-${name}.md`), describeSummaryMarkdown(name, verdicts));
  console.info(`Summary: ${join(out, `summary-${name}.md`)}`);
  process.exit(0);
}
const byId = new Map(series.map((s) => [s.id, s]));
const pairs = values.pair
  ? values.pair.map((p) => {
      const [first, second] = p.split(',').map((id) => {
        const s = byId.get(id.trim());
        if (!s) throw new Error(`No series ${id} in ${root}`);
        return s;
      });
      if (!second) throw new Error(`--pair takes two series ids: ${p}`);
      return pairOf(first!, second);
    })
  : morphologyPairs(series, values.morphology!, Number(values.generated));
if (!pairs.length) throw new Error(`No pairs for ${values.morphology ?? values.pair} in ${root}`);
if (values.rubric !== 'morphology' && values.rubric !== 'facade')
  throw new Error(`--rubric is morphology or facade: ${values.rubric}`);
const facade = values.rubric === 'facade';
const name = values.name ?? values.morphology!;
const out = resolve(values.out ?? join(root, '..', 'judge', ...(facade ? ['facade'] : [])));
mkdirSync(out, { recursive: true });
const brief = readFileSync(
  new URL(facade ? './judge/brief-facade.txt' : './judge/brief.txt', import.meta.url),
  'utf8',
);
const ask = codexAsk({
  bin: values.codex,
  model: values.model,
  effort: values.effort,
  timeoutS: Number(values.timeout),
});
const verdicts = [];
for (const pair of pairs)
  verdicts.push(
    await judgePair(pair, {
      out,
      runs: Number(values.runs),
      seed: Number(values.seed),
      brief,
      model: values.model,
      effort: values.effort,
      ask,
      fresh: values.fresh,
      ...(facade && { dimensions: FACADE_DIMENSIONS, views: FACADE_VIEWS }),
      log: (line) => console.info(line),
    }),
  );
const summary = summarize(name, verdicts);
writeFileSync(join(out, `summary-${name}.json`), JSON.stringify(summary, null, 2));
writeFileSync(join(out, `summary-${name}.md`), summaryMarkdown(summary));
console.info(`Summary: ${join(out, `summary-${name}.md`)}`);
