import type { Theme } from '.';

// TASK-570, group C: the UK (docs/tasks/TASK-570.md). Stubs: group C writes them; until then
// their buildings keep the Model city's own facades.

export const uk = {
  'uk-terrace': {},
  'back-to-back': {},
  'uk-postwar': {},
} satisfies Record<'uk-terrace' | 'back-to-back' | 'uk-postwar', Theme>;
