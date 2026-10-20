/**
 * The DeckWerk docs, opened from the editor. The desktop app shows them in a
 * window of their own; the browser editor (netApi) opens the collab server's
 * /docs/ in a new tab. `anchor` is a feature id on the docs page, such as
 * `rulers` or `animations`.
 */
export function openDocs(anchor?: string): void {
  void (window.api as Partial<Window['api']>).openDocs?.(anchor);
}

/** Cmd+? (Shift+Cmd+/) as on macOS, or F1 as everywhere else. */
export function isDocsShortcut(event: KeyboardEvent): boolean {
  if (event.key === 'F1') return !event.metaKey && !event.ctrlKey && !event.altKey;
  return (event.metaKey || event.ctrlKey) && !event.altKey
    && (event.key === '?' || (event.shiftKey && event.code === 'Slash'));
}

/**
 * The browser editor's shortcut. The desktop app has none here: its Help
 * menu carries the same accelerator for every window.
 */
export function bindDocsShortcut(): void {
  window.addEventListener('keydown', (event) => {
    if (!isDocsShortcut(event)) return;
    event.preventDefault();
    openDocs();
  });
}

/** A small "?" that opens the docs at one feature, for a panel header. */
export function docsLinkButton(anchor: string, topic: string): HTMLButtonElement {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'icon-button docs-link';
  link.textContent = '?';
  link.title = `${topic} in the DeckWerk docs`;
  link.setAttribute('aria-label', `Open the DeckWerk docs on ${topic.toLowerCase()}`);
  link.addEventListener('click', () => openDocs(anchor));
  return link;
}
