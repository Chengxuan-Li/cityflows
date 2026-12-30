// The build worker (src/earth/build.worker.ts) for node's worker_threads, for bench/earth-stream.ts.
import { parentPort } from 'node:worker_threads';
import { answer } from '../src/earth/build/queue.ts';

const port = parentPort!;
const handle = answer((reply, transfer) => port.postMessage(reply, transfer));
port.on('message', (data) => handle({ data }));
