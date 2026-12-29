// Prototype (not for main): what a bench takes for a failure of the page it opened: what the page's console
// says, tiles that failed, and near detail that is not there. Every bench that opens a page ends with exit
// code 1 if there was any (`exitCode`).

// --- The near detail, from the page's own `report().near` (dev/globe/tile-plan.ts) ---

export interface Near {
  tile: string;
  state: string;
  /** Why it failed; of one that is done, the layers it lacks, and why. */
  reason?: string;
}

const states = ['queued', 'building', 'failed', 'no room'];

/** Near details by what became of them: `done` are those with every layer. */
export const nearCounts = (near: readonly Near[]) => {
  const count = (is: (near: Near) => boolean) => near.filter(is).length;
  return {
    done: count(({ state, reason }) => state === 'done' && !reason),
    lacking: count(({ state, reason }) => state === 'done' && !!reason),
    ...Object.fromEntries(states.map((name) => [name, count(({ state }) => state === name)])),
  };
};

/** Each that is not whole, and why. Without `atRest` one that is still to come is none of them. */
export const nearMissing = (near?: readonly Near[] | null, atRest = true) =>
  near
    ? near
        .filter(({ state, reason }) => (state === 'done' ? reason : atRest || state === 'failed'))
        .map(({ tile, state, reason }) =>
          state === 'done'
            ? `${tile} done, lacks ${reason}`
            : `${tile} ${state}${reason ? ` (${reason})` : ''}`,
        )
    : ['unknown'];

/** How many there are, whole, of those that are to be, and each that is not. */
export const nearText = (near?: readonly Near[] | null) =>
  near
    ? [`${nearCounts(near).done} of ${near.length}`, ...nearMissing(near)].join(', ')
    : 'unknown';

// --- What goes wrong ---

/** Whether an answer 404 from this address says no more than that there is no such tile. The heights of the
 * ground are files of their own, and there is none for the open sea. A tile of the map lies inside an
 * archive, which has a list of what it holds: a 404 of the archive, or of a file of the page, is a failure. */
export const saysNoTile = (url: string) =>
  /^https:\/\/tiles\.mapterhorn\.com\/\d+\/\d+\/\d+\.webp$/.test(url);

/** What Playwright gives of a line in the page's console. */
interface Said {
  type(): string;
  text(): string;
  location(): { url: string };
}
interface Listened {
  on(event: 'pageerror', heard: (error: Error) => void): unknown;
  on(event: 'console', heard: (message: Said) => void): unknown;
}
const isWarning = (problem: string) => problem.startsWith('console warning: ');

/** A line of the console as a problem; nothing if it is none. */
export function problemOf(message: Said, types: readonly string[] = ['error']) {
  const type = message.type(),
    text = message.text(),
    { url } = message.location();
  if (!types.includes(type)) return undefined;
  // The browser says so of any file that does not come, and names it only as the place of the line.
  const isFile = text.startsWith('Failed to load resource');
  if (isFile && /\bstatus of 404\b/.test(text) && saysNoTile(url)) return undefined;
  return `console ${type}: ${text.slice(0, 300)}${isFile ? ` ${url.slice(0, 200)}` : ''}`;
}

/** Puts into `problems` what goes wrong on a page from now on. `types`: of the lines that count. */
export function listenTo(
  page: Listened,
  problems: { push(problem: string): unknown },
  types?: readonly string[],
) {
  page.on('pageerror', (error) => problems.push(`page error: ${String(error).slice(0, 300)}`));
  page.on('console', (message) => {
    const problem = problemOf(message, types);
    if (problem) problems.push(problem);
  });
}

/** A list that says each problem as it comes too: a bench that ends in the middle has told what it saw. */
export const saidAtOnce = (problems: string[]) => ({
  push(problem: string) {
    console.log(problem);
    return problems.push(problem);
  },
});

interface Report {
  tiles: readonly { tile: string; state: string; error?: string }[];
  near?: readonly Near[] | null;
}
/** What is wrong with a page's tiles by its report. `atRest`: the near detail was waited for, so one that is
 * still to come is missing too. */
export const problemsIn = ({ tiles, near }: Report, atRest = true) => [
  ...tiles
    .filter(({ state }) => state === 'failed')
    .map(({ tile, error }) => `tile ${tile} failed${error ? ` (${error.slice(0, 300)})` : ''}`),
  ...nearMissing(near, atRest).map((said) => `near detail ${said.slice(0, 300)}`),
];

interface Asked {
  evaluate<T>(work: () => T): Promise<T>;
}
/** `problemsIn` of a page that is open. */
export const pageProblems = async (page: Asked, atRest = true) =>
  problemsIn(
    await page.evaluate(() => {
      const { globe } = window as unknown as { globe: { report(): Report } };
      const { tiles, near } = globe.report();
      return { tiles: tiles.map(({ tile, state, error }) => ({ tile, state, error })), near };
    }),
    atRest,
  );

/** Says each problem once, and gives the exit code: 1 if there is one that is no mere warning. */
export function exitCode(problems: readonly string[], say: (line: string) => void = console.error) {
  for (const problem of new Set(problems)) say(`problem: ${problem}`);
  return problems.some((problem) => !isWarning(problem)) ? 1 : 0;
}
