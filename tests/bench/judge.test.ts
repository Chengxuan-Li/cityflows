import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode } from 'fast-png';
import { afterEach, expect, test } from 'vitest';
import {
  aggregate,
  answerJsonSchema,
  DIMENSIONS,
  FACADE_DIMENSIONS,
  FACADE_VIEWS,
  fingerprintTable,
  firstIsA,
  judgePair,
  mergeFindings,
  morphologyPairs,
  pairOf,
  parseAnswer,
  readSeries,
  stripPng,
  summarize,
  tokensOf,
  type Answer,
  type Ask,
  type RunRecord,
  type Series,
} from '../../bench/judge/judge';

// TASK-563. Never calls Codex: the answers are recorded ones (judge-answers.json, from the
// calibration of 2026-12-17) or built here.
const recorded = JSON.parse(
  readFileSync(new URL('./judge-answers.json', import.meta.url), 'utf8'),
) as { a: string; b: string; raw: string }[];

const series = (id: string, kind: Series['kind'], morphology: string, seed: number | null) =>
  ({ id, dir: `/s/${id}`, kind, morphology, seed, views: {}, fingerprint: null }) as Series;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-test-'));
  dirs.push(dir);
  return dir;
};

test('pairs every reference of a morphology with its first generated seeds', () => {
  const all = [
    series('ref-b', 'reference', 'medieval', null),
    series('ref-a', 'reference', 'medieval', null),
    series('gen-3', 'generated', 'medieval', 3),
    series('gen-1', 'generated', 'medieval', 1),
    series('gen-2', 'generated', 'medieval', 2),
    series('ref-grid', 'reference', 'grid', null),
    series('gen-grid', 'generated', 'grid', 1),
  ];
  expect(morphologyPairs(all, 'medieval', 2).map((p) => p.id)).toEqual([
    'ref-b__gen-1',
    'ref-b__gen-2',
    'ref-a__gen-1',
    'ref-a__gen-2',
  ]);
  expect(morphologyPairs(all, 'grid', 3).map((p) => p.id)).toEqual(['ref-grid__gen-grid']);
});

test('A and B are seeded per pair and alternate over the runs', () => {
  for (const pair of ['x__y', 'ref__gen', 'p__q']) {
    const sides = [1, 2, 3].map((run) => firstIsA(7, pair, run));
    expect(sides).toEqual([1, 2, 3].map((run) => firstIsA(7, pair, run)));
    expect(new Set(sides).size).toBe(2);
    expect(sides[0]).not.toBe(sides[1]);
  }
  const firsts = Array.from({ length: 40 }, (_, seed) => firstIsA(seed, 'ref__gen', 1));
  expect(firsts.filter(Boolean).length).toBeGreaterThan(5);
  expect(firsts.filter((v) => !v).length).toBeGreaterThan(5);
});

test('the fingerprint table carries numbers only, never a name, place or seed', () => {
  const table = fingerprintTable(
    {
      coverage: 0.59,
      seed: 4,
      source: 'generated',
      bbox: [7.8, 47.9, 7.9, 48],
      blocks: { medianM2: 2412.345, originLat: 47.99 },
      heights: [3, 4, 5],
      name: 'Freiburg',
    },
    { coverage: 0.3, streetKmPerKm2: 21 },
  );
  expect(table.split('\n').slice(2)).toEqual([
    '| coverage | 0.59 | 0.3 |',
    '| blocks.medianM2 | 2412 | - |',
    '| heights | 3, 4, 5 | - |',
    '| streetKmPerKm2 | - | 21 |',
  ]);
});

test('parses recorded answers, wrapped ones too, and says why a broken one fails', () => {
  for (const r of recorded) expect(parseAnswer(r.raw)).toMatchObject({ ok: true });
  const wrapped = parseAnswer('Here is my review:\n```json\n' + recorded[0]!.raw + '\n```');
  expect(wrapped.ok).toBe(true);
  const broken = JSON.parse(recorded[0]!.raw) as Answer;
  broken.rubric.grain.score = 7;
  const failed = parseAnswer(JSON.stringify(broken));
  expect(failed.ok).toBe(false);
  expect(!failed.ok && failed.reason).toMatch(/rubric\.grain\.score/);
  expect(parseAnswer('I cannot compare these.')).toEqual({
    ok: false,
    reason: 'no JSON object in the answer',
  });
  // The schema Codex is given is the one the answers are checked against.
  const schema = answerJsonSchema() as { required: string[]; additionalProperties: boolean };
  expect(schema.required).toEqual(['real', 'rubric', 'differences', 'metrics', 'summary']);
  expect(schema.additionalProperties).toBe(false);
});

/** A small answer: `pick`, one score for every dimension, and the given differences. */
function answer(
  pick: 'A' | 'B',
  confidence: number,
  score: number,
  differences: Partial<Answer['differences'][number]>[] = [],
  dimensions: readonly string[] = DIMENSIONS,
): Answer {
  return {
    real: { pick, confidence, cues: [`{${pick}} has irregular plots`] },
    rubric: Object.fromEntries(
      dimensions.map((d) => [d, { score, note: `{A} and {B} on ${d}` }]),
    ) as Answer['rubric'],
    differences: differences.map((d) => ({
      dimension: 'blockSize',
      view: 'figure-ground',
      image: 'both',
      location: 'centre',
      aspect: 'block length along the street',
      more: 'A',
      rule: '{B} blocks are shorter along the street than {A} blocks',
      ...d,
    })),
    metrics: [{ measurement: 'coverage', images: 'confirmed', view: 'figure-ground', note: '' }],
    summary: '{A} is denser than {B}.',
  };
}

const record = (run: number, a: string, b: string, value: Answer | null): RunRecord => ({
  pair: 'ref__gen',
  run,
  a,
  b,
  model: 'm',
  effort: 'medium',
  briefSha256: 'x',
  promptSha256: 'y',
  views: ['figure-ground'],
  exitCode: 0,
  durationS: 1,
  tokens: 1,
  raw: '',
  answer: value,
  error: value ? null : 'exit 1: no JSON object in the answer',
});

test('aggregates runs in terms of the series, whichever side each was shown on', () => {
  const pair = pairOf(
    series('ref', 'reference', 'medieval', null),
    series('gen', 'generated', 'medieval', 1),
  );
  const verdict = aggregate(pair, [
    // Run 1 shows the reference as A and picks it; run 2 shows it as B and picks it; run 3
    // shows it as A and picks B, the generated one. The same difference each time, in A/B terms
    // that flip with the sides.
    record(1, 'ref', 'gen', answer('A', 80, 2, [{}])),
    record(
      2,
      'gen',
      'ref',
      answer('B', 70, 3, [
        { more: 'B', rule: '{A} blocks are shorter along the street than {B} blocks' },
      ]),
    ),
    record(
      3,
      'ref',
      'gen',
      answer('B', 60, 4, [
        {},
        { dimension: 'greenery', aspect: 'trees', more: 'neither', rule: 'no street trees in {B}' },
      ]),
    ),
    record(4, 'gen', 'ref', null),
  ]);
  expect(verdict.identification.picks.map((p) => p.picked)).toEqual(['ref', 'ref', 'gen']);
  expect(verdict.identification.rate).toBe(0.67);
  expect(verdict.identification.meanConfidence).toBe(70);
  expect(verdict.identification.unanimous).toBe(false);
  expect(verdict.failedRuns).toEqual([{ run: 4, error: 'exit 1: no JSON object in the answer' }]);
  expect(verdict.rubric.grain).toEqual({ median: 3, min: 2, max: 4, scores: [2, 3, 4] });
  expect(verdict.similarity).toEqual({ median: 3, perRun: [2, 3, 4], spread: 2 });
  expect(verdict.findings[0]).toMatchObject({
    dimension: 'blockSize',
    more: 'ref',
    rule: 'generated blocks are shorter along the street than reference blocks',
    reportedBy: ['1', '2', '3'],
  });
  expect(verdict.findings[1]).toMatchObject({
    rule: 'no street trees in generated',
    reportedBy: ['3'],
  });
  expect(verdict.metrics).toEqual([
    { measurement: 'coverage', confirmed: 3, contradicted: 0, notVisible: 0 },
  ]);
});

test('TASK-570: the facade rubric scores its own dimensions, from the 3D views only', async () => {
  const facade = answer('A', 60, 4, [{ dimension: 'windows' }], FACADE_DIMENSIONS);
  const text = JSON.stringify(facade);
  expect(parseAnswer(text, FACADE_DIMENSIONS)).toMatchObject({ ok: true });
  expect(parseAnswer(text)).toMatchObject({ ok: false });
  expect(parseAnswer(JSON.stringify(answer('A', 60, 4)), FACADE_DIMENSIONS)).toMatchObject({
    ok: false,
  });
  const pair = pairOf(
    series('ref', 'reference', 'haussmann', null),
    series('gen', 'generated', 'haussmann', 1),
  );
  const verdict = aggregate(pair, [record(1, 'ref', 'gen', facade)]);
  expect(Object.keys(verdict.rubric)).toEqual([...FACADE_DIMENSIONS]);
  expect(Object.keys(summarize('h', [{ verdict, path: 'v.md' }]).rubric)).toEqual([
    ...FACADE_DIMENSIONS,
  ]);
  // judgePair shows the rubric's views only, and checks the answer against its dimensions.
  const root = tempDir();
  const png = encode({ width: 2, height: 2, data: new Uint8Array(4), channels: 1 });
  for (const [id, kind, seed] of [
    ['ref-paris', 'reference', null],
    ['gen-haussmann-1', 'generated', 1],
  ] as const) {
    mkdirSync(join(root, id));
    for (const view of ['figure-ground', 'oblique-a', 'street'])
      writeFileSync(join(root, id, `${view}.png`), png);
    writeFileSync(
      join(root, id, 'meta.json'),
      JSON.stringify({ kind, morphology: 'haussmann', seed }),
    );
    writeFileSync(join(root, id, 'fingerprint.json'), '{}');
  }
  const [gen, ref] = readSeries(root);
  const shown: string[][] = [];
  const ask: Ask = async (_prompt, images, _schema, workDir) => {
    shown.push(images.map((i) => i.slice(workDir.length + 1)));
    return { exitCode: 0, last: text, log: '' };
  };
  const { verdict: judged } = await judgePair(pairOf(ref!, gen!), {
    out: tempDir(),
    runs: 1,
    seed: 1,
    brief: 'Compare the buildings.',
    model: 'm',
    effort: 'medium',
    ask,
    dimensions: FACADE_DIMENSIONS,
    views: FACADE_VIEWS,
  });
  expect(shown).toEqual([['A-oblique-a.png', 'B-oblique-a.png', 'A-street.png', 'B-street.png']]);
  expect(judged.failedRuns).toEqual([]);
  expect(judged.rubric.windows!.median).toBe(4);
});

test('two references have no identification rate, and keep their own names', () => {
  const pair = pairOf(
    series('freiburg', 'reference', 'medieval', null),
    series('luebeck', 'reference', 'medieval', null),
  );
  const verdict = aggregate(pair, [record(1, 'luebeck', 'freiburg', answer('A', 55, 4))]);
  expect(verdict.identification.rate).toBeNull();
  expect(verdict.identification.picks[0]!.picked).toBe('luebeck');
  expect(verdict.summaries).toEqual(['luebeck is denser than freiburg.']);
});

test('findings merge by dimension, side and wording, and never across sides', () => {
  const d = (aspect: string, rule: string, more = 'gen') => ({
    dimension: 'grain' as const,
    view: 'figure-ground' as const,
    image: 'both',
    location: '',
    aspect,
    more,
    rule,
  });
  const merged = mergeFindings([
    { by: '1', differences: [d('building footprint size', 'gen has larger footprints')] },
    { by: '2', differences: [d('footprint size of buildings', 'buildings in gen are larger')] },
    { by: '3', differences: [d('building footprint size', 'ref has larger footprints', 'ref')] },
  ]);
  expect(merged.map((f) => [f.more, f.reportedBy])).toEqual([
    ['gen', ['1', '2']],
    ['ref', ['3']],
  ]);
});

test('PNGs reach the judge without text chunks', () => {
  const png = Buffer.from(
    encode({
      width: 2,
      height: 2,
      data: new Uint8Array(4),
      channels: 1,
      text: { Title: 'Lübeck' },
    }),
  );
  expect(png.includes('Lübeck', 0, 'latin1')).toBe(true);
  const stripped = stripPng(png);
  expect(stripped.includes('tEXt', 0, 'latin1')).toBe(false);
  expect(stripped.length).toBeLessThan(png.length);
});

test('reads the token count Codex prints', () => {
  expect(tokensOf('codex\n{}\ntokens used\n19,154\n{}')).toBe(19154);
  expect(tokensOf('no count')).toBeNull();
});

test('judges a pair end to end with a recorded judge, blind, and reuses answered runs', async () => {
  const root = tempDir();
  const png = encode({ width: 2, height: 2, data: new Uint8Array(4), channels: 1 });
  for (const [id, kind, seed] of [
    ['ref-freiburg', 'reference', null],
    ['gen-medieval-1', 'generated', 1],
  ] as const) {
    mkdirSync(join(root, id));
    for (const view of ['figure-ground', 'map2d', 'street'])
      writeFileSync(join(root, id, `${view}.png`), png);
    writeFileSync(
      join(root, id, 'meta.json'),
      // As dev/reference/capture.ts writes it: `kind`, and `source` the extract or the options.
      JSON.stringify({
        series: id,
        kind,
        morphology: 'medieval',
        seed,
        bbox: [0, 0, 1, 1],
        source: kind === 'reference' ? { file: `${id}.osm.gz` } : { options: { seed } },
      }),
    );
    writeFileSync(
      join(root, id, 'fingerprint.json'),
      JSON.stringify({ coverage: seed ? 0.3 : 0.59 }),
    );
  }
  const [gen, ref] = readSeries(root);
  expect(gen!.views.street).toBe(join(root, 'gen-medieval-1', 'street.png'));
  const asked: { prompt: string; images: string[]; workDir: string; files: string[] }[] = [];
  const ask: Ask = async (prompt, images, schema, workDir) => {
    asked.push({ prompt, images, workDir, files: [...images, schema] });
    const r = recorded[asked.length - 1]!;
    return { exitCode: 0, last: r.raw, log: 'tokens used\n1,000\n' };
  };
  const out = tempDir();
  const options = { out, runs: 3, seed: 1, brief: 'Compare.', model: 'm', effort: 'medium', ask };
  const { verdict, path } = await judgePair(pairOf(ref!, gen!), options);
  expect(asked).toHaveLength(3);
  for (const { prompt, images, workDir } of asked) {
    // Nothing that names the series or where it came from reaches the judge.
    for (const text of [prompt, workDir, ...images])
      expect(text).not.toMatch(/freiburg|medieval|gen-|ref-|reference|generated/i);
    expect(images.map((i) => i.slice(workDir.length + 1))).toEqual([
      'A-figure-ground.png',
      'B-figure-ground.png',
      'A-map2d.png',
      'B-map2d.png',
      'A-street.png',
      'B-street.png',
    ]);
    expect(prompt).toContain('| coverage |');
  }
  const runs = [1, 2, 3].map(
    (n) =>
      JSON.parse(
        readFileSync(join(out, verdict.pair, 'runs', `run-${n}.json`), 'utf8'),
      ) as RunRecord,
  );
  expect(runs.map((r) => r.a)).toEqual(
    [1, 2, 3].map((n) => (firstIsA(1, verdict.pair, n) ? ref!.id : gen!.id)),
  );
  expect(runs.every((r) => r.answer && r.tokens === 1000)).toBe(true);
  expect(readFileSync(path, 'utf8')).toContain(join(root, 'ref-freiburg', 'figure-ground.png'));

  // A second call keeps the answered runs and asks nothing.
  await judgePair(pairOf(ref!, gen!), options);
  expect(asked).toHaveLength(3);
  const summary = summarize('medieval', [{ verdict, path }]);
  expect(summary.pairs[0]!.identificationRate).toBe(verdict.identification.rate);
  expect(summary.findings.length).toBeGreaterThan(0);
});
