/**
 * The DeckWerk docs, opened from the editor. The desktop app shows them in a
 * window of their own; the browser editor (netApi) opens the collab server's
 * /docs/ in a new tab. `anchor` is a feature id on the docs page, such as
 * `rulers` or `animations`.
 */
export function openDocs(anchor?: string): void {
  void (window.api as Partial<Window['api']>).openDocs?.(anchor);
}

/**
 * Keep the docs window in the editor chrome's theme. uiTheme.ts sets the
 * resolved theme on <html> whichever way it changes — the DeckWerk menu,
 * another window, the OS appearance under System — so that attribute is what
 * is followed. The desktop bridge alone listens; the browser editor passes
 * the theme on the tab's URL when it opens one (netApi).
 */
export function followUiThemeForDocs(): void {
  const report = (window.api as Partial<Window['api']>).setDocsTheme;
  if (!report) return;
  const root = document.documentElement;
  const send = (): void => {
    const theme = root.dataset.uiTheme;
    if (theme === 'dark' || theme === 'light') report(theme);
  };
  send();
  new MutationObserver(send).observe(root, { attributes: true, attributeFilter: ['data-ui-theme'] });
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
