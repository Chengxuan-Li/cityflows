import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode } from 'fast-png';
import { afterEach, expect, test } from 'vitest';
import {
  describePromptOf,
  describeSummaryMarkdown,
  judgeDescribed,
  readDescription,
  type DescribeAnswer,
} from '../../bench/judge/describe';
import { FACADE_DIMENSIONS, readSeries, type Ask } from '../../bench/judge/judge';

// TASK-570: the facade judge against a written description. Never calls Codex.

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-describe-'));
  dirs.push(dir);
  return dir;
};

const answer = (score: number): DescribeAnswer => ({
  rubric: Object.fromEntries(
    FACADE_DIMENSIONS.map((d) => [d, { score, note: `on ${d}` }]),
  ) as DescribeAnswer['rubric'],
  mismatches: [
    {
      dimension: 'roofs',
      view: 'oblique-a',
      location: 'upper left',
      described: 'zinc mansards',
      seen: 'flat roofs',
      rule: 'mansards on most buildings',
    },
  ],
  summary: 'Close.',
});

test('the places have a description and sources, and the sources stay out of the prompt', () => {
  for (const id of ['haussmann', 'tokyo']) {
    const d = readDescription(id);
    expect(d.id).toBe(id);
    expect(d.text.length).toBeGreaterThan(400);
    expect(d.sources).toMatch(/Sources/);
    const prompt = describePromptOf('Brief.', d.text, ['oblique-a', 'street']);
    expect(prompt).toContain(d.text);
    expect(prompt).not.toContain('Sources');
    expect(prompt).toMatch(/1\. first oblique view\n2\. street view$/);
  }
});

test('judges a town against descriptions, its views only, and keeps answered runs', async () => {
  const root = tempDir();
  const png = encode({ width: 2, height: 2, data: new Uint8Array(4), channels: 1 });
  const id = 'gen-haussmann-s1-600';
  mkdirSync(join(root, id));
  for (const view of ['figure-ground', 'map2d', 'oblique-a', 'oblique-b', 'street'])
    writeFileSync(join(root, id, `${view}.png`), png);
  writeFileSync(
    join(root, id, 'meta.json'),
    JSON.stringify({ kind: 'generated', morphology: 'haussmann', seed: 1 }),
  );
  const [town] = readSeries(root);
  const asked: { prompt: string; images: string[] }[] = [];
  const ask: Ask = async (prompt, images, schema, workDir) => {
    asked.push({ prompt, images: images.map((i) => i.slice(workDir.length + 1)) });
    expect(JSON.parse(readFileSync(schema, 'utf8')).required).toEqual([
      'rubric',
      'mismatches',
      'summary',
    ]);
    const own = prompt.includes('Haussmann');
    return { exitCode: 0, last: JSON.stringify(answer(own ? 4 : 1)), log: 'tokens used\n10\n' };
  };
  const out = tempDir();
  const options = { out, runs: 2, brief: 'Brief.', model: 'm', effort: 'medium', ask };
  const verdicts = [];
  for (const d of ['haussmann', 'tokyo'])
    verdicts.push(await judgeDescribed(town!, readDescription(d), options));
  expect(asked).toHaveLength(4);
  for (const { prompt, images } of asked) {
    expect(images).toEqual(['1-oblique-a.png', '2-oblique-b.png', '3-street.png']);
    // Nothing names the series or how it was made.
    expect(prompt).not.toMatch(/gen-|generated|seed/i);
  }
  const [own, control] = verdicts.map((v) => v.verdict);
  expect(own!.match).toEqual({ median: 4, perRun: [4, 4] });
  expect(control!.match!.median).toBe(1);
  expect(own!.rubric.roofs).toEqual({ median: 4, scores: [4, 4] });
  expect(own!.findings[0]).toMatchObject({ dimension: 'roofs', reportedBy: ['1', '2'] });
  const markdown = readFileSync(verdicts[0]!.path, 'utf8');
  expect(markdown).toContain('**4**');
  expect(markdown).toContain('Sources');
  expect(describeSummaryMarkdown('haussmann', verdicts)).toContain(`| ${id} | 4 | 1 |`);

  // Again: the answered runs are kept.
  await judgeDescribed(town!, readDescription('haussmann'), options);
  expect(asked).toHaveLength(4);
});
