import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { expect, test, type Page } from '@playwright/test';

// TASK-461: a generated city in Chromium against Node. The XML is the same bytes. The exact
// `City` is not: the importer's projection and fillets call sin, cos, tan, atan2 and log, whose
// last bits differ between V8 versions (Node 24's V8 13.6 against Chromium 156 to 159), so it is
// compared at 0.1 mm (`roundedCityJson`); the exact hashes are recorded. Within Chromium, both
// default locales give the same exact `City`. Firefox and Safari are not promised.

const options = { pattern: 'organic' as const, seed: 5, blocks: 7 };

function nodeHashes() {
  const out = execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--import',
      './bench/register.ts',
      'bench/gc-probe.ts',
      '--seed',
      String(options.seed),
      '--blocks',
      String(options.blocks),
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
  return page.evaluate((o) => window.cityflows!.generatedHashes(o), options);
}

test("T461 XML and City hash in Chromium equal Node's", async ({ browser }) => {
  const node = nodeHashes();
  const readings = [];
  for (const locale of ['en-US', 'da-DK']) {
    const context = await browser.newContext({ locale });
    readings.push(await browserHashes(await context.newPage(), locale));
    await context.close();
  }
  const [english, danish] = readings;
  expect(danish).toEqual(english);
  expect(english!.xml).toBe(node.xml);
  expect(english!.cityRounded).toBe(node.cityRounded);
  test.info().annotations.push({
    type: 'exact City hash',
    description: `Chromium ${english!.city}, Node ${node.city}`,
  });
});
