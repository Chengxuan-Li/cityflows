import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Rules } from '../../src/earth/contract';
import { firstObject, readAnswer } from '../../src/earth/invite/answer';
import { copy } from '../../src/earth/invite/dialog';
import { creditLine } from '../../src/earth/invite/credit';
import { whose } from '../../src/earth/page/whose';
import {
  MAX_URL,
  REPOSITORY,
  RULES_OFFER,
  reconstructionQuestions,
  rulesFile,
  rulesIssue,
} from '../../src/earth/invite/issue';
import { basisOf } from '../../src/earth/rules/origin';
import { rulesFor } from '../../src/earth/rules/regional';
import { applyEdit, limits, named, plain, validateRules } from '../../src/earth/rules';

const file = { name: 'Test town', author: 'Zoë', defaultHeightM: 7, wallColours: ['#aabbcc'] };
const text = JSON.stringify(file);
const rulesOf = (answer: string): Rules => {
  const read = readAnswer(answer, plain);
  if (!read.ok) throw new Error(read.errors.join(' '));
  return read.rules;
};
const reasonsOf = (answer: string) => {
  const read = readAnswer(answer, plain);
  return read.ok ? '' : read.errors.join(' ');
};
const at = { lat: 47.99591, lon: 7.85222 };
const place = { name: 'Freiburg im Breisgau', country: 'DE', subdivision: 'DE-BW' };
const link = 'https://x.test/earth.html#at=47.99591,7.85222,15.60,0,60&r=r~7';
const bodyOf = (rules: Rules, name = place.name) => {
  const { url, paste } = rulesIssue({ place: { ...place, name }, at, rules, link });
  return paste ?? new URL(url).searchParams.get('body')!;
};

describe("an agent's answer", () => {
  it('is read from a clean object, a code fence and prose', () => {
    expect(rulesOf(`Here you are:\n\`\`\`json\n${text}\n\`\`\`\nHope it helps {really}!`)).toEqual(
      rulesOf(text),
    );
    expect(rulesOf(text)).toMatchObject({ name: 'Test town', author: 'Zoë', defaultHeightM: 7 });
  });

  it('changes only what it names when it is an edit, in prose or not', () => {
    const edit = { set: { roofPitchDeg: 38 }, why: 'Steep slate roofs', evidence: 'estimate' };
    const read = readAnswer(`Sure! ${JSON.stringify(edit)}`, plain);
    expect(read).toEqual({ ok: true, edited: true, rules: applyEdit(plain, edit) });
    expect(reasonsOf('{"set": {"roofPitchDeg": 99}}')).toContain('from 0 to 70');
    // A whole set is none: what it leaves out is the generator's, as ever.
    expect(readAnswer('{"roofPitchDeg": 38}', plain)).not.toHaveProperty('edited');
    expect(rulesOf('{"roofPitchDeg": 38}').wallColours).toEqual([]);
  });

  it('gives the first of two objects, and is not misled by brackets in texts', () => {
    expect(rulesOf(`${text} or ${JSON.stringify({ defaultHeightM: 30 })}`).defaultHeightM).toBe(7);
    const odd = JSON.stringify({ name: 'a } " { \\', roofPitchDeg: 3 });
    expect(firstObject(`x ${odd} }`)).toBe(odd);
  });

  it('is refused before it is parsed when it is too long', () => {
    const long = `${text}${' '.repeat(100_000)}`;
    expect(reasonsOf(long)).toContain('20,000');
    expect(rulesOf(text.padEnd(limits.file)).defaultHeightM).toBe(7);
  });

  it.each([
    ['nothing', '  ', 'first'],
    ['no JSON', 'I cannot do that.', 'no rules'],
    ['JSON that is cut off', text.slice(0, -1), 'cut off'],
    ['code', '{ alert(1) }', 'not valid JSON'],
    ['NaN', '{"defaultHeightM": NaN}', 'not valid JSON'],
    ['a number as text', '{"defaultHeightM": "7"}', 'must be a number'],
    ['a number without end', '{"defaultHeightM": 1e999}', 'must be a number'],
    ['a huge list', `{"wallColours": [${'"#aabbcc",'.repeat(1500)}"#aabbcc"]}`, 'at most 12'],
    ['deep brackets', '{"a":'.repeat(3000) + '1' + '}'.repeat(3000), 'not a rule'],
    ['a prototype', '{"__proto__": {"x": 1}, "defaultHeightM": 7}', 'not a rule'],
    [
      'a constructor',
      '{"constructor": {"prototype": {"x": 1}}, "defaultHeightM": 7}',
      'not a rule',
    ],
    ['a prototype among shapes', '{"roofShapes": {"__proto__": 1}}', 'not a roof shape'],
  ])('is refused with a reason: %s', (_, answer, reason) => {
    expect(reasonsOf(answer)).toContain(reason);
  });

  it('is copied by known fields: a prototype inside a colour reaches nothing', () => {
    const rules = rulesOf(
      '{"wallColours": [{"colour": "#aabbcc", "__proto__": {"x": 1}, "constructor": 2}]}',
    );
    expect(Object.keys(rules.wallColours[0]!)).toEqual(['colour', 'share']);
    expect(Object.getPrototypeOf(rules.wallColours[0]!)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(rules)).toBe(Object.prototype);
    expect(({} as { x?: number }).x).toBeUndefined();
  });
});

describe('the issue that proposes rules', () => {
  it('holds the place, the credit, our own copy of the rules and the link', () => {
    const { url, paste } = rulesIssue({ place, at, rules: rulesOf(text), link });
    const { origin, pathname, searchParams } = new URL(url);
    expect(paste).toBeUndefined();
    expect(origin + pathname).toBe(`${REPOSITORY}/issues/new`);
    expect(searchParams.get('title')).toBe('Rules for Freiburg im Breisgau');
    const body = searchParams.get('body')!;
    expect(body).toContain('Country and subdivision: Germany (DE), DE-BW');
    expect(body).toContain('47.996, 7.852');
    expect(body).toContain('Your name (as it should be credited): `Zoë`');
    expect(body).toContain(`<${link}>`);
    expect(body).toContain('CC BY 4.0');
    const json = /^```json\n([^]*?)\n```$/m.exec(body)![1]!;
    expect(validateRules(json)).toEqual({ ok: true, rules: rulesOf(text) });
    expect(json).toContain('{ "colour": "#aabbcc", "share": 1 }');
  });

  it('keeps markup, mentions and fences of a name as inert text', () => {
    const bad = '<img src=x onerror=alert(1)> @someone [x](//y) ` ```\n``` <script>';
    const rules = rulesOf(JSON.stringify({ ...file, name: bad, author: bad }));
    const lines = bodyOf(rules, bad).split('\n');
    const credit = lines.find((line) => line.startsWith('Your name'))!;
    expect(credit).toMatch(/^[^`]*`[^`]+`$/);
    expect(lines[0]).toBe('Place: not named');
    // Only our own fence opens and closes a block.
    expect(lines.filter((line) => /^\s*```/.test(line))).toEqual(['```json', '```']);
    expect(lines.filter((line) => line.includes('<')).length).toBe(4);
  });

  it('is told as the page tells it: what the file says of itself is its claim', () => {
    expect(creditLine(whose(rulesOf(text), 'pasted', plain))).toBe(
      'Pasted rules: Test town\nsays: by Zoë',
    );
    expect(creditLine(whose(named({ ...plain, defaultHeightM: 9 }), 'pasted', plain))).toMatch(
      /^Pasted rules: /,
    );
  });

  it('says what the rules of the prompt were made from, under the name', () => {
    const own = rulesFor('DE', 'DE-BW');
    const lines = (shown: Rules) => {
      const { url } = rulesIssue({ place, at, rules: rulesOf(text), link, basis: basisOf(shown) });
      return new URL(url).searchParams.get('body')!.split('\n').slice(3, 5);
    };
    const name = 'Your name (as it should be credited): `Zoë`';
    expect(lines(own)).toEqual([name, `Based on: ${own.name}, ${own.credit}`]);
    const moved = named({ ...own, name: `${own.name} (changed)`, defaultHeightM: 20 });
    expect(lines(moved)).toEqual([name, `Based on: ${own.name} (changed), ${own.credit}`]);
    // A visitor's rules have no credit to pass on.
    expect(lines(rulesOf(text))).toEqual([name, '']);
  });

  it('stays under the length an address may have, also for the largest file', () => {
    const colours = Array.from({ length: limits.colours }, () => ({ colour: '#aabbcc', share: 1 }));
    const most = { ...plain, roofColours: colours, flatRoofColours: colours, wallColours: colours };
    expect(rulesIssue({ place, at, rules: named(most), link }).paste).toBeUndefined();
    const wordy = named({
      ...most,
      name: '界'.repeat(200),
      author: '界'.repeat(200),
      source: '界',
    });
    const { url, paste } = rulesIssue({ place, at, rules: wordy, link });
    expect(url.length).toBeLessThan(MAX_URL);
    expect(new URL(url).searchParams.get('body')).toContain('Paste');
    expect(paste).toContain(rulesFile(wordy));
  });
});

it('marks the text to copy where the page has no clipboard', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', {});
  const box = { value: 'the prompt', select: vi.fn() };
  const button = { textContent: 'Copy the prompt', disabled: false };
  await copy(box, button);
  expect(box.select).toHaveBeenCalled();
  expect(button.textContent).toMatch(/^Marked/);
  vi.advanceTimersByTime(3000);
  expect(button).toEqual({ textContent: 'Copy the prompt', disabled: false });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the forms on GitHub', () => {
  const form = (name: string) =>
    readFileSync(new URL(`../../.github/ISSUE_TEMPLATE/${name}.yml`, import.meta.url), 'utf8');

  it("ask what the page's own links ask, on the same terms", () => {
    const asked = [...form('reconstruction').matchAll(/^ {6}label: (.+)$/gm)].map(([, l]) => l);
    expect(asked).toEqual([...reconstructionQuestions]);
    const terms = /- label: (I offer .+)/.exec(form('rules'))![1]!;
    expect(RULES_OFFER.endsWith(terms)).toBe(true);
  });
});
