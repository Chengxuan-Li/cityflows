import type { ImportMessage } from '../../importers/worker';
import type { GeneratedCityOptions } from '../../schema';
import { makeGeneratedCity } from './city';

// TASK-464: generate and import a city off the main thread, with the gates' function (TASK-461,
// with TASK-463's bus stops and lines), so the dialog makes the city the gates measure. Cancel
// terminates the worker.
self.onmessage = (event: MessageEvent<GeneratedCityOptions>) => {
  self.postMessage({
    type: 'progress',
    message: 'Generating streets and checking connections…',
  } satisfies ImportMessage);
  try {
    self.postMessage({
      type: 'result',
      result: makeGeneratedCity(event.data),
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
