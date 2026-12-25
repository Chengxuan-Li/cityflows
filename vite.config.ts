import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { cards, siteName } from './src/site/pages';

// Test tiers (TASK-090): `npm test` (unit) runs the unit tests, the synthetic cities and
// Sindelfingen; `test:city` Munich's geometry and import; `test:traffic` the Munich mornings.
// A file that imports `tests/tier.ts` runs in both the unit and the city tier, each with its own
// cities (`tierCities`, `cityTest`, `unitTest`); a `*.city.test.ts` file only in the city tier.
const tiered = globSync('tests/**/*.test.ts')
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /from '\.\.\/tier'/.test(readFileSync(file, 'utf8')));

// TASK-523: the long tier of Lübeck and surroundings' showcase gate, outside `test:traffic`.
const regionMorning = 'tests/traffic/luebeck-region-showcase.test.ts';
// Its fixtures stay on the machines that build it, never in git (owner, 2026-12-21): the city
// tests that read only the region run where they are present (`localPlace` for the others).
const regionOnly = existsSync('fixtures/projects/luebeck-region/core.cityflows.json.gz')
  ? []
  : [
      'tests/city/luebeck-region.city.test.ts',
      'tests/city/T523-detail.city.test.ts',
      'tests/city/T523-edhl-airside.city.test.ts',
      'tests/city/T523-map-detail.city.test.ts',
      'tests/city/T523-walk-patch.city.test.ts',
    ];

// The per-test limit; tests/timeouts.ts scales every limit written in a test file by the same ratio.
const timeoutMs = Number(process.env.CITYFLOWS_TEST_TIMEOUT_MS ?? 60_000);

// Test files run on at most eight workers (four for the Munich tier, whose files each compile a
// whole city); vitest's default is one fewer than the cores. On a shared machine every extra
// worker is starved by the other runs and a Munich test then outlasts its limit. CI has four
// cores and is unaffected. CITYFLOWS_TEST_WORKERS=1 runs the files one at a time.
const workers = Number(
  process.env.CITYFLOWS_TEST_WORKERS ?? Math.min(8, Math.max(1, availableParallelism() - 1)),
);

// TASK-530: the static pages (index.html, which is also the app's page, and docs.html) get the
// site's name, version, date and channel and the front page's city cards at build time, so the
// front page needs no script to show them. The date is the built commit's: a public build is
// rebuilt from its release on every deploy (TASK-528). The channel reads as TASK-527's does.
function sitePages(): Plugin {
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  let day = new Date().toISOString().slice(0, 10);
  try {
    day = execFileSync('git', ['log', '-1', '--format=%cs'], { encoding: 'utf8' }).trim();
  } catch {
    // Not a git checkout: the build's own date.
  }
  const values: Record<string, string> = {
    '%SITE_NAME%': siteName,
    '%SITE_VERSION%': version,
    '%SITE_DATE%': new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
    '%SITE_CHANNEL%': process.env.VITE_CITYFLOWS_CHANNEL === 'public' ? 'public' : 'preview',
    // The Cloudflare site names its tiled region's tiles (pages.ts `tiledRegions`) and lists it.
    '<!-- cards:city -->': cards('city', process.env.VITE_CITYFLOWS_TILED_TILES),
    '<!-- cards:airport -->': cards('airport'),
  };
  return {
    name: 'cityflows-site-pages',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html.replace(/%SITE_[A-Z]+%|<!-- cards:\w+ -->/g, (key) => values[key] ?? key),
    },
  };
}

export default defineConfig({
  base: process.env.CITYFLOWS_BASE_PATH ?? '/',
  plugins: [react(), sitePages()],
  worker: { format: 'es' },
  build: { rolldownOptions: { input: ['index.html', 'docs.html'] } },
  test: {
    environment: 'node',
    // Real-city imports (corridors, relaxation, junction polygons) take 5 to 25 s per test on
    // CI; the 5 s default timed out six of them on every push since TASK-085.
    // Shared-host validation may extend wall time without changing assertions or CI defaults.
    testTimeout: timeoutMs,
    hookTimeout: (timeoutMs / 60_000) * 10_000,
    maxWorkers: workers,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          globalSetup: 'tests/warm-cache.ts',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: ['tests/e2e/**', 'tests/traffic/**', 'tests/**/*.city.test.ts'],
          provide: { munich: false },
        },
      },
      {
        extends: true,
        test: {
          name: 'city',
          maxWorkers: Math.min(workers, 4),
          // TASK-523: importing Lübeck and surroundings whole takes about 8 GB of heap.
          execArgv: ['--max-old-space-size=16384'],
          globalSetup: 'tests/warm-cache.ts',
          include: [...tiered, 'tests/**/*.city.test.ts'],
          exclude: regionOnly,
          provide: { munich: true },
        },
      },
      {
        extends: true,
        test: {
          name: 'traffic',
          globalSetup: 'tests/warm-cache.ts',
          include: ['tests/traffic/**/*.test.ts'],
          exclude: [regionMorning],
        },
      },
      {
        extends: true,
        test: {
          // TASK-523: Lübeck and surroundings' whole morning, about 8 GB of heap: on its own, so
          // it never runs beside Munich's full demand on a 16 GB runner (test:traffic:region).
          name: 'traffic-region',
          execArgv: ['--max-old-space-size=16384'],
          globalSetup: 'tests/warm-cache.ts',
          include: [regionMorning],
        },
      },
    ],
  },
});
