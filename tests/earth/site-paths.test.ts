import { existsSync, globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The site stands under a path of its own host (`/cityflows/`, `/cityflows/preview/`): the build
 * puts that before what it finds in a page or an import, and before nothing else. */
const pages = ['earth.html', 'earth-bring.html'];

describe('the built pages under a sub-path', () => {
  it('are both built', () => {
    const config = readFileSync('vite.config.ts', 'utf8');
    for (const page of pages) expect(config).toContain(`'${page}'`);
  });

  it.each(pages)('%s links to its own files only so that they are found there', (page) => {
    const links = [...readFileSync(page, 'utf8').matchAll(/\s(?:href|src|poster)="([^"]*)"/g)];
    expect(links.length).toBeGreaterThan(5);
    for (const [, link = ''] of links) {
      if (/^(https:|data:|#)/.test(link)) continue;
      // The build knows the first kind; the second is another page of the site beside this one.
      const known = link.startsWith('/src/') ? link.slice(1) : /^\.\/([a-z-]+\.html)?$/.exec(link);
      expect(known, link).toBeTruthy();
      const file = typeof known === 'string' ? known : known![1];
      if (file) expect(existsSync(file), link).toBe(true);
    }
  });

  it('ask for nothing at the root of the host in the code either', () => {
    const files = globSync('src/earth/**/*.{ts,css}');
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const bad =
        /(?:(?:href|src|poster)=\\?["']|fetch\(['"`]|url\(['"]?|location\.origin)\/(?!\/)/;
      expect(bad.exec(text)?.[0], file).toBeUndefined();
    }
  });
});
