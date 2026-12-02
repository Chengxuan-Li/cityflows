import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { expect, test, type Page } from '@playwright/test';

// TASK-461: a generated city in Chromium against Node. The XML is the same bytes. The exact
// `City` is not: the importer's projection and fillets call sin, cos, tan, atan2 and log, whose
// last bits differ between V8 versions (Node 24's V8 13.6 against Chromium 156 to 159), so it is
// compared at 0.1 mm (`roundedCityJson`); the exact hashes are recorded. Within Chromium, both
// default locales give the same exact `City`. Firefox and Safari are not promised. Each pattern,
// and each with a river and its bridges.

type Options = { pattern: 'organic' | 'radial'; seed: number; blocks: number; river?: boolean };
const cases: Options[] = [
  { pattern: 'organic', seed: 5, blocks: 7 },
  { pattern: 'radial', seed: 1, blocks: 7 },
  { pattern: 'organic', seed: 2, blocks: 7, river: true },
  { pattern: 'radial', seed: 3, blocks: 7, river: true },
];

function nodeHashes(options: Options) {
  const out = execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--import',
      './bench/register.ts',
      'bench/gc-probe.ts',
      '--pattern',
      options.pattern,
      '--seed',
      String(options.seed),
      '--blocks',
      String(options.blocks),
      ...(options.river ? ['--river'] : []),
      '--json',
    ],
    { encoding: 'utf8' },
  );
  const { xmlSha, citySha, cityRoundedSha } = JSON.parse(out) as Record<string, string>;
  return { xml: xmlSha!, city: citySha!, cityRounded: cityRoundedSha! };
}

async function browserHashes(page: Page, locale: string) {
  await page.goto('/?city=grid5x5');
  expect(await page.evaluate(() => navigator.language)).toBe(locale);
  await page.waitForFunction(() => window.cityflows !== undefined);
  const readings = [];
  for (const options of cases)
    readings.push(await page.evaluate((o) => window.cityflows!.generatedHashes(o), options));
  return readings;
}

test("T461 XML and City hash in Chromium equal Node's", async ({ browser }) => {
  test.setTimeout(180_000);
  const node = cases.map(nodeHashes);
  const readings = [];
  for (const locale of ['en-US', 'da-DK']) {
    const context = await browser.newContext({ locale });
    readings.push(await browserHashes(await context.newPage(), locale));
    await context.close();
  }
  const [english, danish] = readings;
  expect(danish).toEqual(english);
  for (const [k, options] of cases.entries()) {
    const label = JSON.stringify(options);
    expect(english![k]!.xml, label).toBe(node[k]!.xml);
    expect(english![k]!.cityRounded, label).toBe(node[k]!.cityRounded);
    test.info().annotations.push({
      type: 'exact City hash',
      description: `${label}: Chromium ${english![k]!.city}, Node ${node[k]!.city}`,
    });
  }
});
