import type { Theme } from '.';

// TASK-570, group D: the Americas and Japan (docs/tasks/TASK-570.md). Stubs: group D writes them;
// until then their buildings keep the Model city's own facades.

export const americasJapan = {
  'us-grid': {},
  sprawl: {},
  tokyo: {},
  machiya: {},
} satisfies Record<'us-grid' | 'sprawl' | 'tokyo' | 'machiya', Theme>;
