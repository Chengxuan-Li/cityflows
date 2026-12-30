import type { BuildReply, BuildRequest } from './contract';
import { answer } from './build/queue';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<BuildRequest>) => void) | null;
  postMessage: (reply: BuildReply, transfer: ArrayBuffer[]) => void;
};
scope.onmessage = answer((reply, transfer) => scope.postMessage(reply, transfer));
