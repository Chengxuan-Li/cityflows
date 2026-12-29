// Prototype (not for main): what a bench takes for a failure of the page it opened: what the page's console
// says, tiles that failed, and near detail that is not there. Every bench that opens a page ends with exit
// code 1 if there was any (`exitCode`). What is wrong at the end counts: a tile whose first try failed and
// that came with the next is only noted. So is near detail that the memory budget has no room for, or that is
// without the car parks its importer leaves out each time: the page draws and stores it.
// Notes go to the standard error, since a bench may print its results on the other.

// --- The near detail, from the page's own `report().near` (dev/globe/tile-plan.ts) ---

export interface Near {
  tile: string;
  state: string;
  /** Why it failed; of one that is done, the layers it lacks, and why. */
  reason?: string;
  /** That is no more than car parks which the importer leaves out each time. */
  lasting?: boolean;
}

const noCarParks = 'without car parks';
const states = ['queued', 'building', 'failed', 'no room'];

/** Near details by what became of them: `done` are those with every layer. */
export const nearCounts = (near: readonly Near[]) => {
  const count = (is: (near: Near) => boolean) => near.filter(is).length;
  return {
    done: count(({ state, reason }) => state === 'done' && !reason),
    lacking: count(({ state, reason, lasting }) => state === 'done' && !!reason && !lasting),
    [noCarParks]: count(({ lasting }) => !!lasting),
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

/** Whether a file that did not come belongs to a tile that is asked for again, or is told as failed or
 * `short` by the page's report. Not where the server says that there is none (fetcher.ts `goneStatus`): that
 * is no fault of the moment. */
export const isTry = (url: string, status?: number) =>
  status !== 404 &&
  status !== 410 &&
  /^https:\/\/tiles\.(?:overturemaps\.org|mapterhorn\.com)\//.test(url);
/** The page's own line for each try of a tile that failed (tiles.ts): `tile L1 14/1/2 ...`. */
const TRY = /^(?:tile|detail) [\w-]+ \d+\/\d+\/\d+ /;
const note = (what: string) => console.error(`note: ${what}`);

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

/** Whether a line only says that a try of a tile failed. */
function saysTry(message: Said) {
  const text = message.text();
  if (message.type() !== 'error') return false;
  if (!text.startsWith('Failed to load resource')) return TRY.test(text);
  return isTry(message.location().url, Number(/\bstatus of (\d+)/.exec(text)?.[1]));
}

/** Puts into `problems` what goes wrong on a page from now on, and notes each try of a tile that failed:
 * `pageProblems` says what did not come in the end. `types`: of the lines that count. */
export function listenTo(
  page: Listened,
  problems: { push(problem: string): unknown },
  types?: readonly string[],
) {
  page.on('pageerror', (error) => problems.push(`page error: ${String(error).slice(0, 300)}`));
  page.on('console', (message) => {
    const problem = problemOf(message, types);
    if (!problem) return;
    if (saysTry(message)) note(problem.replace(/^console error: /, ''));
    else problems.push(problem);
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
  /** `short`: it is complete but for something that did not come, tried so many times. `level`: `N` where
   * its near detail is drawn, which hides that. */
  tiles: readonly {
    tile: string;
    state: string;
    error?: string;
    short?: number;
    level?: string;
    wanted?: boolean;
  }[];
  near?: readonly Near[] | null;
}
/** Whether a near detail that is not whole is only noted: it is no fault of the page. */
const isNoted = ({ state, lasting }: Near) => state === 'no room' || !!lasting;
/** What is wrong with a page's tiles by its report. `atRest`: the near detail was waited for, so one that is
 * still to come is missing too. One that `isNoted` is not among them: `pageProblems` notes it. */
export const problemsIn = ({ tiles, near }: Report, atRest = true) => [
  ...tiles
    .filter(({ state }) => state === 'failed')
    .map(({ tile, error }) => `tile ${tile} failed${error ? ` (${error.slice(0, 300)})` : ''}`),
  ...tiles
    .filter(({ short, level }) => short && level !== 'N')
    .map(({ tile, short }) => `tile ${tile} lacks what did not come (tried: ${short})`),
  ...nearMissing(
    near?.filter((one) => !isNoted(one)),
    atRest,
  ).map((said) => `near detail ${said.slice(0, 300)}`),
];

interface Asked {
  evaluate<T>(work: () => T): Promise<T>;
}
/** Waits until a page tries no tile again within seconds, and is at rest with what came: it rests between two
 * tries too. Without `atRest` the near detail is not waited for. A tile's four tries take 28 s and what the
 * network needs; after `UNTIL_MS` the page is taken as it is, and if it is not at rest then, that is the
 * problem it gives: a tile on its way has neither come nor failed. Nothing is waited for on a sound page, nor
 * for a tile that had its tries. */
export async function untilTried(page: Asked, atRest = true): Promise<string[]> {
  for (let waited = 0; ; waited += 1000) {
    const { trying, settled, idle, coming } = await page.evaluate(() => {
      const { globe } = window as unknown as {
        globe: {
          report(): Pick<Report, 'tiles'> & { trying?: number };
          settled?(): boolean;
          idle?(): boolean;
        };
      };
      const { tiles, trying } = globe.report();
      const coming = tiles
        .filter(({ state, wanted }) => wanted && state !== 'complete' && state !== 'failed')
        .map(({ tile, state }) => `tile ${tile} is still ${state}`);
      return { trying, settled: globe.settled?.(), idle: globe.idle?.(), coming };
    });
    const rests = (atRest ? settled : idle) !== false;
    if (rests && (!trying || waited >= UNTIL_MS)) return [];
    if (waited >= UNTIL_MS)
      return [
        `not at rest after ${UNTIL_MS / 1000} s${coming.length ? `: ${coming.join(', ')}` : ''}`,
      ];
    if (!waited) note('a tile is tried again: waiting for it');
    await new Promise((done) => setTimeout(done, 1000));
  }
}
const UNTIL_MS = 40_000;

/** `problemsIn` of a page that is open, once it has tried again what failed (`untilTried`). */
export async function pageProblems(page: Asked, atRest = true) {
  const late = await untilTried(page, atRest);
  const report = await page.evaluate(() => {
    const { globe } = window as unknown as { globe: { report(): Report } };
    const { tiles, near } = globe.report();
    const told = tiles.map(({ tile, state, error, short, level }) => {
      return { tile, state, error, short, level };
    });
    return { tiles: told, near };
  });
  for (const said of nearMissing(report.near?.filter(isNoted) ?? []))
    note(`near detail ${said.slice(0, 300)}`);
  return [...late, ...problemsIn(report, atRest)];
}

/** Says each problem once, and gives the exit code: 1 if there is one that is no mere warning. */
export function exitCode(problems: readonly string[], say: (line: string) => void = console.error) {
  for (const problem of new Set(problems)) say(`problem: ${problem}`);
  return problems.some((problem) => !isWarning(problem)) ? 1 : 0;
}
