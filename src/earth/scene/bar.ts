/** The bar over the town in the app's scene: the app's own look (src/ui/app.css), without its tools. */
import { copied } from '../page/copy';

export interface BarParts {
  /** The address as it is now, whole. */
  link(): string;
  /** Flies back to the whole globe. */
  toGlobe(): void;
}

/** "Link copied" stands this long, ms. */
const COPIED_MS = 2000;

export function wireBar({ link, toGlobe }: BarParts) {
  const bar = document.querySelector('.bar')!;
  const button = (text: string, onClick: () => void, className = '') => {
    const made = document.createElement('button');
    Object.assign(made, { type: 'button', textContent: text, className: `tool ${className}` });
    made.addEventListener('click', onClick);
    return made;
  };
  const tools = document.createElement('div');
  tools.className = 'tools';
  let saying: ReturnType<typeof setTimeout> | undefined;
  const copy = button('Copy link', () => {
    void copied(link()).then((done) => {
      copy.textContent = done ? 'Link copied' : 'Copy it from the address bar';
      clearTimeout(saying);
      saying = setTimeout(() => (copy.textContent = 'Copy link'), COPIED_MS);
    });
  });
  tools.append(
    button('Back to the globe', toGlobe),
    copy,
    // The dialog is the rules panel's own; the panel itself is not shown here.
    button(
      'Fix this place with your agent',
      () => document.querySelector<HTMLButtonElement>('.invite-fix')?.click(),
      'primary',
    ),
  );
  bar.append(tools);

  const news = document.createElement('p');
  news.className = 'scene-news';
  news.setAttribute('role', 'status');
  document.querySelector('.over')!.append(news);
  return {
    say: (text: string) => (news.textContent = text),
    remove() {
      tools.remove();
      news.remove();
    },
  };
}
