import type { Rules } from '../contract';

/** The line that says whose rules are shown: plain text, for `textContent`. */
export const creditLine = ({ name, author }: Pick<Rules, 'name' | 'author'>) =>
  author ? `${name}, by ${author}` : name;
