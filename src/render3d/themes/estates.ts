import type { Theme } from '.';

// TASK-570, group B: Barcelona and the estates (docs/tasks/TASK-570.md). Stubs: group B writes
// them; until then their buildings keep the Model city's own facades.

export const estates = {
  eixample: {},
  microdistrict: {},
  hdb: {},
  condo: {},
  xiaoqu: {},
} satisfies Record<'eixample' | 'microdistrict' | 'hdb' | 'condo' | 'xiaoqu', Theme>;
