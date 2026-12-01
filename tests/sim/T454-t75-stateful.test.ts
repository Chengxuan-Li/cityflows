/** TASK-454: every T75 file on the stateful trains (`movers.ts`). */
(globalThis as { trainMover?: 'stateful' }).trainMover = 'stateful';

await import('./T75-crossing-encounter.test');
await import('./T75-crossing-interlock.test');
await import('./T75-crossing-signal-lock.test');
await import('./T75-held-service-crossing.test');
await import('./T75-operating-crossings.test');
await import('./T75-rail-egress.test');
await import('./T75-tram-backlog.test');
