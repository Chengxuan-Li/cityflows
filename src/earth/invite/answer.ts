/** What a visitor's AI agent answered, read as data only: it is searched for one JSON object, which
 * is parsed and checked (rules/validate.ts, rules/edit.ts). Nothing in it is run, and no more of it is kept. */
import type { Rules } from '../contract';
import { applyEdit, validateEdit, validateRules } from '../rules';
import { isObject, limits, type Validated } from '../rules/validate';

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

/** The rules of an answer: `now` with its edit made to them, and `edited`; or a whole set, which an
 * answer to an older prompt may be. */
export function readAnswer(text: string, now: Rules): Validated & { edited?: true } {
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
  if (!isObject(json) || !('set' in json || 'clear' in json)) return validateRules(json);
  const read = validateEdit(json);
  return read.ok ? { ok: true, rules: applyEdit(now, read.edit), edited: true } : read;
}
