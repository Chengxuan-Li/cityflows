/** The keys that undo and redo: Ctrl or Cmd with Z, with Shift to redo, and Ctrl+Y. */

/** What a visitor types nothing into. */
const noText = ['range', 'color', 'radio', 'checkbox', 'button', 'submit', 'reset'];

/** Whether keys go into a text there, which has the browser's own undo. */
function takesText(target?: EventTarget) {
  const { tagName, type, isContentEditable } = (target ?? {}) as Partial<HTMLInputElement>;
  return (
    !!isContentEditable ||
    tagName === 'TEXTAREA' ||
    (tagName === 'INPUT' && !noText.includes(type ?? 'text'))
  );
}

export function undoKey(event: KeyboardEvent): 'undo' | 'redo' | undefined {
  const { ctrlKey, metaKey, shiftKey, altKey } = event;
  // With Alt it is AltGr, which writes a letter on some keyboards.
  if (ctrlKey === metaKey || altKey || event.defaultPrevented) return;
  // The first of the path: a shadow root hides its own fields behind itself.
  if (takesText(event.composedPath()[0])) return;
  const key = event.key.toLowerCase();
  if (key === 'z') return shiftKey ? 'redo' : 'undo';
  if (key === 'y' && ctrlKey && !shiftKey) return 'redo';
}
