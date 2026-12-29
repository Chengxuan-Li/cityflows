// Prototype (not for main): what the page's first code takes in with the contract of a street pack
// (dev/globe/street-pack.ts) and with who fetches one: no three.js, and nothing of node.
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

/** The files that a bundle of one file has something of. */
async function bundled(name: string) {
  const made = await build({
    ...{ configFile: false, logLevel: 'error' },
    build: {
      ...{ write: false, minify: false, copyPublicDir: false },
      lib: { entry: `dev/globe/${name}.ts`, formats: ['es'], fileName: name },
    },
  });
  return ([made].flat() as Rolldown.RolldownOutput[])
    .flatMap(({ output }) => output)
    .flatMap((chunk) => (chunk.type === 'chunk' ? Object.keys(chunk.modules) : []))
    .map((id) => id.replaceAll('\\', '/'));
}
const heavy = /node_modules\/three\/|near-summary|render3d\/terrain|browser-external/;

it.each(['street-pack', 'pack-source'])('%s needs neither three.js nor a summary', async (name) => {
  const files = await bundled(name);
  expect(files.some((file) => file.endsWith(`dev/globe/${name}.ts`))).toBe(true);
  expect(files.filter((file) => heavy.test(file))).toEqual([]);
});

it('pack-file, which reads a summary, has them and nothing of node', async () => {
  const files = await bundled('pack-file');
  expect(files.some((file) => file.includes('node_modules/three/'))).toBe(true);
  expect(files.filter((file) => file.includes('browser-external'))).toEqual([]);
});
