import type { Editor, EditorWork } from '../editor';
import type { CommandPatch } from '../editor/commands/types';
import type { HostPatchResult } from '../host/protocol';
import type { CompiledCity, CompileResult } from '../network';
import { Assembler, chunksOf } from './chunks';
import { receiveCompiledReply, type EditReply, type EditRequest } from './edit-wire';

/** Track 4: the page's slice of time before it lets other tasks run, while it sends the city. */
const SEND_MS = 30;

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Where the requests go and the replies come from: the edit worker, or (tests) a copy here. */
export interface EditTransport {
  send(request: EditRequest, transfer?: Transferable[]): void;
  onReply(listener: (reply: EditReply) => void): void;
}

/**
 * Traffic cells, Track 4: the page's side of an edit worker (`edit-wire.ts`). It copies the
 * editor's city a few pieces a task, then follows it (`Editor.onChange`); `work` is the
 * `EditorWork` the editor's `applyWith`, `undoWith` and `redoWith` take; `engineKey` names, for a
 * compiled city `work` made, the city the worker sent the engine with it.
 */
export function createEditClient(editor: Editor, transport: EditTransport) {
  let nextId = 1;
  const waiting = new Map<number, (reply: EditReply) => void>();
  let failure: string | undefined;
  transport.onReply((reply) => {
    const match = waiting.get(reply.id);
    if (match) match(reply);
    else if (reply.type === 'error') failure = reply.message;
  });
  const fail = (message: string) => {
    failure = message;
    for (const match of waiting.values()) match({ type: 'error', id: -1, message });
    waiting.clear();
  };

  // The city as it is now; its changes from here on wait until it is all there.
  const held: EditRequest[] = [];
  let copying = true;
  const stop = editor.onChange((patch, version) => {
    const request: EditRequest = { type: 'advance', patch, version };
    if (copying) held.push(request);
    else transport.send(request);
  });
  const ready = (async () => {
    let slice = performance.now();
    for (const chunk of chunksOf(editor.city as unknown as Record<string, unknown>)) {
      transport.send({ type: 'city', chunk });
      if (performance.now() - slice > SEND_MS) {
        await yieldTask();
        slice = performance.now();
      }
    }
    transport.send({ type: 'cityDone' });
    for (const request of held) transport.send(request);
    held.length = 0;
    copying = false;
  })();

  /** Sends `make(id)`; `onReply` takes each reply to it until it returns true. */
  async function request(
    make: (id: number) => EditRequest,
    onReply: (reply: EditReply) => boolean,
  ) {
    await ready;
    if (failure) throw new Error(failure);
    const id = nextId++;
    await new Promise<void>((resolve, reject) => {
      waiting.set(id, (reply) => {
        try {
          if (reply.type === 'error') throw new Error(reply.message);
          if (!onReply(reply)) return;
          waiting.delete(id);
          resolve();
        } catch (error) {
          waiting.delete(id);
          reject(error);
        }
      });
      transport.send(make(id));
    });
    return id;
  }

  const keys = new WeakMap<CompiledCity, number>();
  const work: EditorWork = {
    async patch(command) {
      let patch: CommandPatch | undefined;
      await request(
        (id) => ({ type: 'patch', id, command }),
        (reply) => {
          if (reply.type !== 'patch') throw new Error(`Unexpected ${reply.type}`);
          patch = reply.patch;
          return true;
        },
      );
      return patch!;
    },
    async compile(patch, candidate, options) {
      const pieces = new Assembler();
      let failed: CompileResult | undefined;
      const key = await request(
        (id) => ({ type: 'compile', id, patch, version: candidate.version, options }),
        (reply) => {
          if (reply.type === 'chunk') {
            pieces.add(reply.chunk);
            return false;
          }
          if (reply.type !== 'compiled') throw new Error(`Unexpected ${reply.type}`);
          failed = reply.failed;
          return true;
        },
      );
      if (failed) return failed;
      const result = receiveCompiledReply(pieces, candidate);
      if (result.ok) keys.set(result.compiled, key);
      return result;
    },
  };
  return {
    work,
    ready,
    engineKey: (compiled: CompiledCity) => keys.get(compiled),
    fail,
    stop,
  };
}

/** Track 4: in Chrome a page and its workers share one JS heap (`jsHeapSizeLimit`, about 3.7 GB
 * whatever the flags: the V8 sandbox's cage), and a renderer that runs out dies whole. The edit
 * worker's copy of the city and its compile take about what the page's city and compiled city
 * take, so it is started only while the page uses under half the heap, and only where the heap
 * can be read; otherwise the place edits on the page as before. The region's page uses 3.3 to
 * 3.7 GB. */
export function editWorkerFits() {
  const { memory } = performance as {
    memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
  };
  return !!memory && memory.usedJSHeapSize < memory.jsHeapSizeLimit / 2;
}

/** The engine's side of an edit worker (`EngineClient`'s). */
interface EnginePort {
  attachEditPort(port: MessagePort): Promise<void>;
  patchFrom(key: number, compiled: CompiledCity): Promise<HostPatchResult>;
}

/** Traffic cells, Track 4: a session's edit worker (`edit-worker.ts`), its engine's worker sent
 * the compiled cities over a channel between the two; `patchEngine` patches the engine with a city
 * `work` made, undefined for any other (patched as before). */
export function startEditWorker(editor: Editor, engine: EnginePort) {
  const worker = new Worker(new URL('./edit-worker.ts', import.meta.url), { type: 'module' });
  const client = createEditClient(editor, {
    send: (request, transfer = []) => worker.postMessage(request, transfer),
    onReply: (listener) =>
      worker.addEventListener('message', ({ data }: MessageEvent<EditReply>) => listener(data)),
  });
  worker.addEventListener('error', (event) =>
    client.fail(event.message || 'The edit worker failed'),
  );
  const channel = new MessageChannel();
  worker.postMessage({ type: 'engine', port: channel.port1 } satisfies EditRequest, [
    channel.port1,
  ]);
  const attached = engine.attachEditPort(channel.port2);
  return {
    work: client.work,
    ready: Promise.all([client.ready, attached]).then(() => {}),
    patchEngine(compiled: CompiledCity) {
      const key = client.engineKey(compiled);
      return key === undefined ? undefined : engine.patchFrom(key, compiled);
    },
    terminate() {
      client.stop();
      worker.terminate();
      // An edit waiting on it ends (the store drops it: its session is gone).
      client.fail('The edit worker was closed');
    },
  };
}
export type EditWorker = ReturnType<typeof startEditWorker>;
