import { createEditCopy, type EditReply, type EditRequest } from './edit-wire';

/** Traffic cells, Track 4: the worker an edit's patch and compile run in (`edit-wire.ts`). */
const post = (reply: EditReply) => self.postMessage(reply);
let engine: MessagePort | undefined;
const handle = createEditCopy(post, (patch) => engine!.postMessage(patch));

self.addEventListener('message', ({ data }: MessageEvent<EditRequest>) => {
  try {
    if (data.type === 'engine') engine = data.port;
    else handle(data);
  } catch (error) {
    const id = 'id' in data ? data.id : -1;
    post({ type: 'error', id, message: error instanceof Error ? error.message : String(error) });
  }
});
