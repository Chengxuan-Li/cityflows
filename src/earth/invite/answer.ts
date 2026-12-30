/** What a visitor's AI agent answered, read as data only: it is searched for one JSON object, which
 * is parsed and checked (rules/validate.ts). Nothing in it is run, and no more of it is kept. */
import { named, validateRules } from '../rules';
import { limits, type Validated } from '../rules/validate';

/** The first `{...}` whose brackets are balanced, whatever stands round it; null when none ends. */
export function firstObject(text: string): string | null {
  const start = text.indexOf('{');
  let depth = 0;
  let quoted = false;
  for (let i = start; i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

const refused = (reason: string): Validated => ({ ok: false, errors: [reason] });
const count = (n: number) => n.toLocaleString('en');

export function readAnswer(text: string): Validated {
  if (text.length > limits.file)
    return refused(
      `This text has ${count(text.length)} characters. At most ${count(limits.file)} are read: paste only the agent's answer.`,
    );
  if (!text.trim()) return refused("Paste the agent's answer first.");
  if (!text.includes('{'))
    return refused('There are no rules in this text. They start with { and end with }.');
  const object = firstObject(text);
  if (!object) return refused('The rules are cut off: the last } is missing.');
  let json: unknown;
  try {
    json = JSON.parse(object);
  } catch {
    return refused('What stands between { and } is not valid JSON. Ask the agent to correct it.');
  }
  const read = validateRules(json);
  if (!read.ok) return read;
  const { author, ...rest } = read.rules;
  // The prompt's example, left as it was, is nobody's name.
  return author && /^your name$/i.test(author) ? { ok: true, rules: named(rest) } : read;
}
