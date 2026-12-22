import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Module layers (see AGENTS.md). Lower layers never import higher ones.
const coreModules =
  'src/{geo,schema,network,editor,routing,demand,sim,importers,project,fixtures,transit}/**/*.ts';
const deterministicModules = 'src/{sim,routing,demand,editor,network,transit}/**/*.ts';
const uiLibraries = ['react', 'react-dom', 'react/*', 'react-dom/*', 'zustand', 'zustand/*'];

export default defineConfig([
  // lidar-data/ is git-ignored local survey data and throwaway probes (TASK-589).
  globalIgnores([
    'dist',
    'dist-production',
    'node_modules',
    'playwright-report',
    'test-results',
    'lidar-data',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.browser } },
  },
  {
    files: [coreModules],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [...uiLibraries, 'pixi.js', 'pixi.js/*'],
              message: 'Core modules stay free of UI and renderer dependencies.',
            },
            {
              regex: '(^|/)(render|ui|host)(/|$)',
              message: 'Core modules must not depend on render, ui or host.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [deterministicModules],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded RNG (src/geo/random.ts).' },
        { object: 'Date', property: 'now', message: 'Simulation code uses simulation time only.' },
        {
          object: 'performance',
          property: 'now',
          message: 'Simulation code uses simulation time only.',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'NewExpression[callee.name="Date"]',
          message: 'Simulation code uses simulation time only.',
        },
      ],
    },
  },
  {
    // TASK-461: the street generator imports `geo` only and uses exact or correctly rounded
    // operations only, so the same options give the same XML bytes on every engine.
    files: ['src/citygen/**/*.ts'],
    ignores: ['src/citygen/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // geo/random only: geo's other modules use trigonometry and hypot.
              regex: '^(?!\\./|\\.\\./geo/random$)',
              message: 'src/citygen depends on src/geo/random only.',
            },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        ...[
          'random',
          'sin',
          'cos',
          'tan',
          'asin',
          'acos',
          'atan',
          'atan2',
          'sinh',
          'cosh',
          'tanh',
          'asinh',
          'acosh',
          'atanh',
          'log',
          'log2',
          'log10',
          'log1p',
          'exp',
          'expm1',
          'pow',
          'hypot',
          'cbrt',
        ].map((property) => ({
          object: 'Math',
          property,
          message:
            'src/citygen uses + - * /, sqrt, imul, floor, round, trunc, min, max, abs and bit operations only.',
        })),
        { object: 'Date', property: 'now', message: 'The generator takes no wall clock.' },
        { object: 'performance', property: 'now', message: 'The generator takes no wall clock.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'BinaryExpression[operator="**"]', message: 'No ** in src/citygen.' },
        { selector: 'AssignmentExpression[operator="**="]', message: 'No ** in src/citygen.' },
        {
          selector:
            'CallExpression[callee.property.name=/^(localeCompare|toLocaleLowerCase|toLocaleUpperCase|toLocaleString)$/]',
          message: 'No locale-dependent calls in src/citygen.',
        },
        {
          selector: 'CallExpression[callee.property.name="normal"]',
          message: 'Random.normal uses log and cos: uniform draws only, or their sums.',
        },
        {
          selector: 'Identifier[name="Intl"]',
          message: 'No locale-dependent calls in src/citygen.',
        },
        {
          selector: 'NewExpression[callee.name="Date"]',
          message: 'The generator takes no wall clock.',
        },
      ],
    },
  },
  {
    // TASK-556: the morphology generator, one folder down, keeps the same rule: citygen's own
    // modules and geo/random only.
    files: ['src/citygen/morphology/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./|\\.\\./[\\w-]+$|\\.\\./\\.\\./geo/random$)',
              message: 'src/citygen depends on src/geo/random only.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/render/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: uiLibraries, message: 'The renderer does not depend on React or the store.' },
            { regex: '(^|/)ui(/|$)', message: 'The renderer must not depend on ui.' },
          ],
        },
      ],
    },
  },
]);
