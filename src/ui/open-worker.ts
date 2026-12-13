import { prepareCity, type OpenMessage, type OpenRequest } from './open-city';

/** TASK-529: the open worker. Parsing, compiling and trip scheduling run here, off the page's
 * thread; an archive is downloaded here too, its progress reported as it arrives. */
const post = (message: OpenMessage) => self.postMessage(message);

function download(url: string) {
  return new Promise<string>((resolve, reject) => {
    const request = new XMLHttpRequest();
    let reported = 0;
    request.open('GET', url);
    request.responseType = 'text';
    // `loaded` counts the bytes as sent (compressed); `total` is known when the length is.
    request.onprogress = ({ loaded, lengthComputable, total }) => {
      const now = performance.now();
      if (now - reported < 100) return;
      reported = now;
      post({ type: 'download', loaded, total: lengthComputable ? total : 0 });
    };
    request.onload = () => {
      if (request.status !== 200 && request.status !== 0)
        return reject(
          new Error(`The city's file could not be downloaded (HTTP ${request.status})`),
        );
      resolve(request.responseText);
    };
    request.onerror = () => reject(new Error("The city's file could not be downloaded"));
    request.send();
  });
}

self.addEventListener('message', ({ data }: MessageEvent<OpenRequest>) => {
  prepareCity(data, post, download).catch((error: unknown) =>
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) }),
  );
});
