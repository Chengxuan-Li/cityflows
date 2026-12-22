import { gunzipped } from './gunzip';

/** Traffic cells, phase 4: a worker that reads a sharded place's members (`shardedBundle`): each
 * request names an asset's URL, and the reply is its text, or the error. A fetch on the page takes
 * its bytes in on the page, so while the page works (the walk graph, the trips, the post) the
 * download waits behind it. */
export type TileReaderRequest = { id: number; url: string };
export type TileReaderReply = { id: number; text: string } | { id: number; error: string };

self.onmessage = async ({ data: { id, url } }: MessageEvent<TileReaderRequest>) => {
  let reply: TileReaderReply;
  try {
    reply = { id, text: await gunzipped(url) };
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply);
};
