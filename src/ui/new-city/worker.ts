import { importGenerated } from '../../importers/generated';
import type { ImportMessage } from '../../importers/worker';
import type { GeneratedCityOptions } from '../../schema';

// TASK-464: generate and import a city off the main thread, with TASK-461's one function, so the
// dialog makes the city the gates measure. Cancel terminates the worker.
self.onmessage = (event: MessageEvent<GeneratedCityOptions>) => {
  self.postMessage({
    type: 'progress',
    message: 'Generating streets and checking connections…',
  } satisfies ImportMessage);
  try {
    self.postMessage({
      type: 'result',
      result: importGenerated(event.data),
    } satisfies ImportMessage);
  } catch (error) {
    self.postMessage({
      type: 'result',
      result: {
        ok: false,
        diagnostics: [
          {
            severity: 'error',
            code: 'import_failed',
            refs: [],
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      },
    } satisfies ImportMessage);
  }
};
