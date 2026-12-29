// Prototype (not for main): serves this worktree on a free port for the length of one command, so
// that several worktrees can take pictures at the same time.
//   node bench/globe-with-server.mjs <command> [args ...]
// for example
//   node bench/globe-with-server.mjs node bench/globe-shots.mjs <out-dir> "" "Freiburg|7.8522|47.9959|900|38|20"
// The command finds the server's address in GLOBE_URL; its exit code is this script's. It is run
// without a shell, so an argument may hold any character, but `npx` and `npm` do not start on Windows.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node bench/globe-with-server.mjs <command> [args ...]');
  process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const cwd = process.cwd();
// Of this run alone: apart from that of a server started by hand in the same worktree, or of another run.
const cacheDir = `node_modules/.vite-globe-${process.pid}`;
// vite.config.ts reads files relative to the working directory.
process.chdir(root);
// Vite's notice about how the config's imports are written says nothing about the command.
process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ??= 'true';

let child;
let signalled;
const stop = (signal) => {
  signalled ??= signal;
  // Not `signal` itself: Windows cannot send SIGHUP or SIGBREAK.
  child?.kill();
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, stop);

let server;
let code = 1;
try {
  server = await createServer({
    root,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    cacheDir,
    logLevel: 'warn',
    // The page and its worker: a package found only once the page runs would reload it.
    optimizeDeps: { entries: ['dev/globe.html', 'dev/globe/worker.ts'] },
    // Not watched: an edit during the command must not reload the page under it.
    server: { host: '127.0.0.1', port: 0, open: false, watch: null },
  });
  await server.listen();
  const { port } = server.httpServer.address();
  if (!signalled)
    code = await new Promise((resolve, reject) => {
      child = spawn(command, args, {
        cwd,
        stdio: 'inherit',
        env: { ...process.env, GLOBE_URL: `http://127.0.0.1:${port}` },
      });
      child.on('error', reject);
      child.on('exit', (status, signal) => resolve(status ?? 128 + constants.signals[signal]));
    });
} catch (error) {
  console.error('globe-with-server:', error);
}
// Whatever fails here, the command's exit code is this script's.
await server?.close().catch(console.error);
try {
  rmSync(join(root, cacheDir), { recursive: true, force: true, maxRetries: 5 });
} catch (error) {
  console.error(`the server's cache is left behind: ${error.code}`);
}
process.exit(signalled ? 128 + constants.signals[signalled] : code);
