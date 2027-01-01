import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { siteName } from '../../src/site/pages';

/** The site's name is `siteName` and nothing else a visitor sees spells it out, nor a name it had
 * before: with another name there the whole site has it. */
const repository = 'CityFlows';
const names = [...new Set([siteName, 'Citywright', repository])];
const spelled = (text: string, among = names) => among.filter((name) => text.includes(name));

const posix = (file: string) => file.replaceAll('\\', '/');
const read = (file: string) => readFileSync(file, 'utf8');

/** Where a name has to stand in the code. */
const allowed: Record<string, string[]> = {
  // The definition.
  'src/site/pages.ts': [siteName],
  // Who wrote the rules the page comes with, and changed 3DGeo-Tiles' packs, as NOTICE says it.
  'src/earth/rules/credit.ts': [repository],
  // What wrote the file, in generated map files: a change would change those files' bytes.
  'src/citygen/xml.ts': ['<osm version="0.6" generator="CityFlows citygen">'],
  'src/ui/lab/town.ts': ['<osm version="0.6" generator="CityFlows building lab">'],
};

/** The texts of a module, without its comments and its identifiers. */
function texts(file: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node))
      found.push(node.text.trim());
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, false));
  return found;
}

describe("the site's name", () => {
  it.each(globSync('*.html'))('%s has it from the build, in its title too', (page) => {
    const html = read(page);
    expect(spelled(html)).toEqual([]);
    expect(/<title>(.*)<\/title>/.exec(html)?.[1]).toContain('%SITE_NAME%');
  });

  it('is spelled out in no text of the code', () => {
    const files = globSync('src/**/*.{ts,tsx}')
      .map(posix)
      .filter((file) => !file.endsWith('.test.ts') && spelled(read(file)).length);
    expect(files).toContain('src/site/pages.ts');
    const found = files.flatMap((file) =>
      texts(file)
        .filter((text) => spelled(text).length && !allowed[file]?.includes(text))
        .map((text) => `${file}: ${text}`),
    );
    expect(found).toEqual([]);
  });

  it('is in no style sheet, nor in what the site gives away or asks on GitHub', () => {
    const files = [
      ...globSync('src/**/*.{css,json}'),
      ...globSync('docs/skills/*.md'),
      ...globSync('.github/ISSUE_TEMPLATE/*.yml'),
    ];
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((file) => spelled(read(file)).length)).toEqual([]);
  });

  it('is not in the README, which goes by the name of the repository', () => {
    const others = names.filter((name) => name !== repository);
    expect(spelled(read('README.md'), others)).toEqual([]);
  });
});
